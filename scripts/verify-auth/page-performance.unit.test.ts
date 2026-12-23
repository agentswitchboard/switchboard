import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	observePagePerformance,
	type ObservedAssetRequest,
	type ObservedAssetResponse,
	type ObservedNavigationTiming,
	type ObservedPage,
	type PagePerformanceMetrics,
} from '../../packages/sign-in-test-support/src/test-fixtures/page-performance-observation.js';
import { collectSignInTestTimeViolations } from '../audit-portal-architecture.js';
import { localPerformanceReports, formatPerformanceMarkdown } from './export-local-perf-report.js';
import { exportPerformanceReports } from './page-performance-otlp.js';
import {
	samplingProfile,
	buildPagePerformanceReport,
	builtInRouteObservationOptions,
	evaluatePerformanceBudgets,
	formatPagePerformanceSummaryTable,
	parsePagePerformanceArgs,
	summarizeSamples,
} from './page-performance.js';

const origin = 'https://switchboard.example.invalid';
const timestamp = '2026-12-07T12:00:00.000Z';
const startupMetrics = {
	serverTimingTotalMs: null,
	serverTimingColdStart: null,
	shellMountedMs: null,
	wsDialStartOffsetMs: null,
	wsOpenOffsetMs: null,
	approvalsWaitingMs: null,
	cumulativeLayoutShift: null,
};
const measuredMetrics: PagePerformanceMetrics = {
	...startupMetrics,
	htmlTtfbMs: 20,
	domContentLoadedMs: 50,
	loadMs: 100,
	jsTransferBytes: 50_000,
	jsDecodedBytes: 70_000,
	jsRequestCount: 2,
	firstContentfulPaintMs: 30,
	largestContentfulPaintMs: 60,
	timeToUsefulInteractionMs: 80,
	modulePreloadCount: 2,
	duplicateJsRequestCount: 0,
	cssTransferBytes: 5_000,
	fontTransferBytes: 8_000,
	getSessionCount: 0,
	wsTokenMintCount: 0,
	wsMintStartOffsetMs: null,
	wsMintDurationMs: null,
	wsConnectCount: 0,
	consoleErrors: 0,
	pageErrors: 0,
	failedAssetRequests: 0,
};

describe('page performance arguments', () => {
	it('supports help without an origin and defaults to the two public pages', () => {
		expect(parsePagePerformanceArgs(['--help'])).toEqual({ kind: 'help' });
		expect(parsePagePerformanceArgs(['-h'])).toEqual({ kind: 'help' });
		expect(parsePagePerformanceArgs(['--origin', `${origin}/`])).toEqual({
			kind: 'run',
			profile: 'desktop',
			origin,
			runs: 3,
			timeoutMs: 30_000,
			routes: ['/sign-in', '/api/auth/error'],
		});
	});

	it('parses explicit options and deduplicates routes in input order', () => {
		expect(
			parsePagePerformanceArgs([
				'--origin',
				'http://localhost:4321',
				'--runs',
				'4',
				'--timeout-ms',
				'1234',
				'--routes',
				'/sign-in, /status, /sign-in',
				'--evidence-dir',
				'private perf',
				'--max-js-bytes',
				'0',
			]),
		).toEqual({
			kind: 'run',
			profile: 'desktop',
			origin: 'http://localhost:4321',
			runs: 4,
			timeoutMs: 1234,
			routes: ['/sign-in', '/status'],
			evidenceDir: 'private perf',
			maxJsBytes: 0,
		});
	});

	it('requires an origin for a live run', () => {
		expect(() => parsePagePerformanceArgs([])).toThrow('Missing required flag --origin');
	});

	it.each([
		'ftp://switchboard.example.invalid',
		'https:switchboard.example.invalid',
		'https://switchboard.example.invalid/sign-in',
		'https://switchboard.example.invalid/..',
		'https://switchboard.example.invalid/?',
		'https://switchboard.example.invalid/#',
		'https://switchboard.example.invalid/?query=fixture',
		'https://user:fixture-password@switchboard.example.invalid',
	])('rejects invalid origin %s without echoing the value', (invalidOrigin) => {
		const parse = (): unknown => parsePagePerformanceArgs(['--origin', invalidOrigin]);
		expect(parse).toThrow('--origin must be an HTTP(S) origin');
		expect(parse).not.toThrow(invalidOrigin);
	});

	it('accepts --runs at the 1..50 bounds', () => {
		expect(parsePagePerformanceArgs(['--origin', origin, '--runs', '1'])).toMatchObject({
			kind: 'run',
			runs: 1,
		});
		expect(parsePagePerformanceArgs(['--origin', origin, '--runs', '50'])).toMatchObject({
			kind: 'run',
			runs: 50,
		});
	});

	it.each(['0', '-1', '51', '4294967296', '1.2', '1e3', 'NaN', '9007199254740992'])(
		'rejects invalid run count %s',
		(runs) => {
			expect(() => parsePagePerformanceArgs(['--origin', origin, '--runs', runs])).toThrow(
				'--runs must be an integer between 1 and 50',
			);
		},
	);

	it.each([
		'//foreign.invalid/path',
		'https://foreign.invalid',
		'/sign-in?x=y',
		'/sign-in#top',
		'/sign-in,',
		'/\\foreign.invalid',
		'/x/../sign-in',
	])('rejects invalid route selection %s', (routes) => {
		expect(() => parsePagePerformanceArgs(['--origin', origin, '--routes', routes])).toThrow(
			'--routes requires',
		);
	});

	it('rejects malformed timeout, budget, missing values and unknown arguments', () => {
		expect(() => parsePagePerformanceArgs(['--origin', origin, '--timeout-ms', '0'])).toThrow(
			'--timeout-ms must be a positive integer',
		);
		expect(() => parsePagePerformanceArgs(['--origin', origin, '--max-js-bytes', '-1'])).toThrow(
			'--max-js-bytes must be a nonnegative integer',
		);
		expect(() => parsePagePerformanceArgs(['--origin', origin, '--runs'])).toThrow(
			'Every option requires a value',
		);
		expect(() => parsePagePerformanceArgs(['--origin', origin, '--unknown', 'fixture'])).toThrow(
			'Unknown argument',
		);
	});
});

describe('page performance evidence', () => {
	it('computes median, nearest-rank p95, min and max without mutating samples', () => {
		const samples = [9, 1, 5, 3];
		expect(summarizeSamples(samples)).toEqual({ median: 4, p95: 9, min: 1, max: 9 });
		expect(samples).toEqual([9, 1, 5, 3]);
		expect(summarizeSamples([5, 1, 3])).toEqual({ median: 3, p95: 5, min: 1, max: 5 });
		expect(summarizeSamples([5])).toEqual({ median: 5, p95: 5, min: 5, max: 5 });
		expect(summarizeSamples(Array.from({ length: 20 }, (_, index) => 20 - index))).toEqual({
			median: 10.5,
			p95: 19,
			min: 1,
			max: 20,
		});
		expect(summarizeSamples([])).toBeNull();
	});

	it('passes an exact budget and fails when a single route sample exceeds it', () => {
		const routes = [
			{ route: '/sign-in', samples: [{ kind: 'measured', metrics: measuredMetrics }] },
			{
				route: '/api/auth/error',
				samples: [
					{ kind: 'measured', metrics: measuredMetrics },
					{ kind: 'measured', metrics: measuredMetrics },
					{ kind: 'measured', metrics: { ...measuredMetrics, jsTransferBytes: 90_000 } },
				],
			},
		] as const;
		expect(evaluatePerformanceBudgets(routes)).toEqual([]);
		expect(evaluatePerformanceBudgets(routes, 90_000)).toEqual([]);
		expect(evaluatePerformanceBudgets(routes, 80_000)).toEqual([
			{ route: '/api/auth/error', observedJsBytes: 90_000, maxJsBytes: 80_000 },
		]);
		expect(
			buildPagePerformanceReport({ origin, timestamp, routes, maxJsBytes: 90_000 }).verdict,
		).toBe('PASS');
		const failed = buildPagePerformanceReport({ origin, timestamp, routes, maxJsBytes: 80_000 });
		expect(failed.verdict).toBe('FAIL');
		const table = formatPagePerformanceSummaryTable(failed);
		expect(table).toContain(`Page performance: FAIL (${origin})`);
		expect(table).toMatch(
			/\/api\/auth\/error +3\/3 +20\.0\/20\.0 +50\.0\/50\.0 +100\.0\/100\.0 +50000\/90000/u,
		);
		expect(table).toContain('/api/auth/error: 90000 JS bytes exceeds 80000');
	});

	it('fails an unavailable navigation and summarizes only measured samples', () => {
		const unavailable = {
			kind: 'unavailable',
			reason: 'unexpected-document',
			status: 403,
			detail: 'fixture-secret',
		} as const;
		const navFailed = { kind: 'unavailable', reason: 'navigation-failed', status: null } as const;
		const routes = [
			{ route: '/sign-in', samples: [{ kind: 'measured', metrics: measuredMetrics }, unavailable] },
			{ route: '/api/auth/error', samples: [navFailed] },
		] as const;
		expect(evaluatePerformanceBudgets(routes, 50_000)).toEqual([]);
		const report = buildPagePerformanceReport({ origin, timestamp, routes });
		expect(report.verdict).toBe('FAIL');
		expect(report.routes[0]?.summaries.jsTransferBytes).toEqual({
			median: 50_000,
			p95: 50_000,
			min: 50_000,
			max: 50_000,
		});
		expect(report.routes[1]?.summaries).toEqual({});
		expect(JSON.stringify(report)).not.toContain('fixture-secret');
		const table = formatPagePerformanceSummaryTable(report);
		expect(table).toContain('/sign-in: unexpected-document (HTTP 403)');
		expect(table).toContain('/api/auth/error: navigation-failed\n');
		expect(table).toMatch(/\/api\/auth\/error +0\/1 +- +- +- +-/u);
		expect(table).not.toContain('fixture-secret');
	});

	it('serializes only public metadata and allowlisted numeric browser observations', () => {
		const sample = {
			kind: 'measured',
			metrics: {
				...measuredMetrics,
				cookie: 'fixture-cookie',
				token: 'fixture-token',
				secret: 'fixture-secret',
			},
			headers: { 'set-cookie': 'fixture-set-cookie', authorization: 'fixture-bearer' },
			responseBody: 'fixture-response',
		} as const;
		const route = { route: '/sign-in', samples: [sample], cookieJar: 'fixture-jar' };
		const input = { origin, timestamp, routes: [route], secret: 'fixture-top-level' };
		const report = buildPagePerformanceReport(input);
		const serialized = JSON.stringify(report);
		expect(report.routes[0]?.samples).toEqual([{ kind: 'measured', metrics: measuredMetrics }]);
		expect(serialized).not.toMatch(
			/fixture-|"(?:cookie|cookieJar|headers|authorization|secret|token|responseBody)"/iu,
		);
		expect(serialized).toContain('"jsDecodedBytes":70000');
	});
});

interface FakePageEmitter {
	readonly emitRequest: (request: ObservedAssetRequest) => void;
	readonly emitResponse: (response: ObservedAssetResponse) => void;
	readonly emitRequestFinished: (request: ObservedAssetRequest) => void;
	readonly emitRequestFailed: (request: ObservedAssetRequest) => void;
}

function createFakeAsset(options: {
	readonly url: string;
	readonly resourceType: 'script' | 'stylesheet' | 'font' | 'document';
	readonly contentType: string;
	readonly transferBytes: number;
	readonly decodedBytes: number;
	readonly status?: number;
	readonly body?: () => Promise<Uint8Array>;
}): { readonly request: ObservedAssetRequest; readonly response: ObservedAssetResponse } {
	const status = options.status ?? 200;
	const request: ObservedAssetRequest = {
		resourceType: (): string => options.resourceType,
		url: (): string => options.url,
		method: (): string => 'GET',
		sizes: (): Promise<{
			readonly responseHeadersSize: number;
			readonly responseBodySize: number;
		}> => Promise.resolve({ responseHeadersSize: 0, responseBodySize: options.transferBytes }),
		timing: (): { readonly startTime: number; readonly responseEnd: number } => ({
			startTime: 10,
			responseEnd: 20,
		}),
	};
	const response: ObservedAssetResponse = {
		status: (): number => status,
		url: (): string => options.url,
		ok: (): boolean => status >= 200 && status < 300,
		headers: (): Readonly<Record<string, string>> => ({ 'content-type': options.contentType }),
		request: (): ObservedAssetRequest => request,
		body: (): Promise<Uint8Array> =>
			options.body?.() ?? Promise.resolve(new Uint8Array(options.decodedBytes)),
	};
	return { request, response };
}

function createFakeObservedPage(options: {
	readonly url: string;
	readonly contentType: string;
	readonly status?: number;
	readonly onGoto?: (emitter: FakePageEmitter) => void;
}): { readonly page: ObservedPage; readonly emitter: FakePageEmitter } {
	const bus = new EventEmitter();
	const emitter: FakePageEmitter = {
		emitRequest: (request) => bus.emit('request', request),
		emitResponse: (response) => bus.emit('response', response),
		emitRequestFinished: (request) => bus.emit('requestfinished', request),
		emitRequestFailed: (request) => bus.emit('requestfailed', request),
	};
	const documentAsset = createFakeAsset({
		url: options.url,
		resourceType: 'document',
		contentType: options.contentType,
		transferBytes: 512,
		decodedBytes: 512,
		...(options.status === undefined ? {} : { status: options.status }),
	});
	const page: ObservedPage = {
		addInitScript: async (): Promise<void> => undefined,
		context: (): never => {
			throw new Error('CDP is outside this event fixture');
		},
		on: bus.on.bind(bus),
		goto: (): Promise<ObservedAssetResponse | null> => {
			options.onGoto?.(emitter);
			return Promise.resolve(documentAsset.response);
		},
		url: (): string => options.url,
		waitForFunction: (): Promise<unknown> => Promise.resolve(true),
		evaluate: (): Promise<ObservedNavigationTiming> =>
			Promise.resolve({
				...startupMetrics,
				htmlTtfbMs: 12,
				domContentLoadedMs: 25,
				loadMs: 40,
				firstContentfulPaintMs: 20,
				largestContentfulPaintMs: 30,
				timeToUsefulInteractionMs: 35,
				modulePreloadCount: 1,
			}),
	};
	return { page, emitter };
}

describe('browser paint observation', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it.each([
		{ delivery: 'split', expected: 42, expectedFrame: 65 },
		{ delivery: 'silent', expected: null, expectedFrame: null },
		{ delivery: 'stalled frame', expected: 42, expectedFrame: null },
	])('collects FCP with $delivery delivery', async ({ delivery, expected, expectedFrame }) => {
		const cutoff = new AbortController();
		const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(cutoff.signal);
		const observing = Promise.withResolvers<Observer>();
		const disconnected = vi.fn();
		class NavigationTiming {
			serverTiming = [
				{ name: 'total', duration: 8 },
				{ name: 'cold', description: '0' },
			];
			responseStart = 12;
			domContentLoadedEventEnd = 25;
			loadEventEnd = 40;
		}
		class Observer {
			static readonly supportedEntryTypes = ['layout-shift'];
			private active = true;
			private type = '';
			constructor(private readonly notify: (list: { getEntries(): readonly unknown[] }) => void) {}
			observe({ type, buffered }: PerformanceObserverInit): void {
				this.type = type ?? '';
				if (!buffered) return;
				if (type === 'navigation') this.notify({ getEntries: () => [new NavigationTiming()] });
				if (type === 'mark')
					this.notify({
						getEntries: () => [
							{ name: 'sb:ws-open', startTime: 9 },
							{ name: 'sb:ws-open', startTime: 99 },
						],
					});
				if (type === 'layout-shift')
					this.notify({
						getEntries: () => [
							{ hadRecentInput: false, value: 0.125 },
							{ hadRecentInput: true, value: 2 },
						],
					});
				if (type === 'paint') observing.resolve(this);
			}
			emit(name: string, startTime: number): void {
				if (this.active) this.notify({ getEntries: () => [{ name, startTime }] });
			}
			takeRecords(): readonly unknown[] {
				return [];
			}
			disconnect(): void {
				this.active = false;
				if (this.type === 'paint') disconnected();
			}
		}
		vi.stubGlobal('PerformanceObserver', Observer);
		vi.stubGlobal('PerformanceNavigationTiming', NavigationTiming);
		vi.stubGlobal('window', globalThis);
		vi.stubGlobal('document', { querySelectorAll: () => [] });
		const frames = new Map<number, FrameRequestCallback>();
		let nextFrameId = 0;
		vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
			nextFrameId += 1;
			frames.set(nextFrameId, callback);
			return nextFrameId;
		});
		vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
		function runFrame(timestamp: number): void {
			const callbacks = [...frames.values()];
			frames.clear();
			for (const callback of callbacks) callback(timestamp);
		}
		const route = '/sign-in';
		const { page } = createFakeObservedPage({ url: origin + route, contentType: 'text/html' });
		page.evaluate = (evaluate, timeoutMs) => evaluate(timeoutMs);

		const sample = observePagePerformance({ page, origin, route, timeoutMs: 100 });
		const paint = await observing.promise;
		expect(timeout).toHaveBeenCalledWith(100);
		if (delivery !== 'silent') {
			paint.emit('first-paint', 10);
			expect(disconnected).not.toHaveBeenCalled();
			expect(frames.size).toBe(0);
			paint.emit('first-contentful-paint', 42);
			expect(disconnected).toHaveBeenCalledTimes(1);
			expect(frames.size).toBe(1);
		}
		if (delivery === 'split') {
			runFrame(65);
			runFrame(80);
		} else {
			cutoff.abort();
		}
		expect(await sample).toMatchObject({
			kind: 'measured',
			metrics: {
				serverTimingColdStart: false,
				serverTimingTotalMs: 8,
				wsOpenOffsetMs: 9,
				cumulativeLayoutShift: 0.125,
				firstContentfulPaintMs: expected,
				timeToUsefulInteractionMs: expectedFrame,
			},
		});
		expect(disconnected).toHaveBeenCalledTimes(1);
		expect(frames.size).toBe(0);
	});
});

describe('page performance observation guards', () => {
	it('fails when an in-flight JS chunk never settles before cutoff so it cannot pass a tight budget', async () => {
		const route = '/sign-in';
		const chunk = createFakeAsset({
			url: `${origin}/assets/mount-page-islands-a1b2c3d4e5f60718.js`,
			resourceType: 'script',
			contentType: 'application/javascript',
			transferBytes: 90_000,
			decodedBytes: 120_000,
		});
		const cutoff = new AbortController();
		cutoff.abort();
		const { page } = createFakeObservedPage({
			url: `${origin}${route}`,
			contentType: 'text/html; charset=utf-8',
			onGoto: (emitter): void => {
				emitter.emitRequest(chunk.request);
				emitter.emitResponse(chunk.response);
				// Never emits requestfinished before cutoff.
			},
		});
		const sample = await observePagePerformance({
			page,
			origin,
			route,
			timeoutMs: 1_000,
			minJsRequests: 1,
			assetSettleSignal: cutoff.signal,
		});
		expect(sample).toEqual({ kind: 'unavailable', reason: 'observation-failed', status: 200 });
		const report = buildPagePerformanceReport({
			origin,
			timestamp,
			routes: [{ route, samples: [sample] }],
			maxJsBytes: 1_000,
		});
		expect(report.verdict).toBe('FAIL');
	});

	it('waits for a late-settling JS chunk and enforces the byte budget against its real size', async () => {
		const route = '/sign-in';
		const chunk = createFakeAsset({
			url: `${origin}/assets/mount-page-islands-a1b2c3d4e5f60718.js`,
			resourceType: 'script',
			contentType: 'application/javascript',
			transferBytes: 90_000,
			decodedBytes: 120_000,
		});
		const { page, emitter } = createFakeObservedPage({
			url: `${origin}${route}`,
			contentType: 'text/html; charset=utf-8',
			onGoto: (events): void => {
				events.emitRequest(chunk.request);
				events.emitResponse(chunk.response);
			},
		});
		const cutoff = new AbortController();
		const observation = observePagePerformance({
			page,
			origin,
			route,
			timeoutMs: 1_000,
			minJsRequests: 1,
			assetSettleSignal: cutoff.signal,
		});
		// Let goto/settle/fonts/evaluate reach the in-flight asset wait, then settle the chunk.
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
		emitter.emitRequestFinished(chunk.request);
		const sample = await observation;
		expect(sample.kind).toBe('measured');
		if (sample.kind !== 'measured') return;
		expect(sample.metrics.jsTransferBytes).toBe(90_000);
		expect(sample.metrics.jsDecodedBytes).toBe(120_000);
		const report = buildPagePerformanceReport({
			origin,
			timestamp,
			routes: [{ route, samples: [sample] }],
			maxJsBytes: 1_000,
		});
		expect(report.verdict).toBe('FAIL');
		expect(report.budgetFailures).toEqual([{ route, observedJsBytes: 90_000, maxJsBytes: 1_000 }]);
	});

	it('drains a second JS chunk that starts and finishes while measuring the first chunk body', async () => {
		const route = '/sign-in';
		const chunkOneBodyStarted = Promise.withResolvers<void>();
		const chunkOneBody = Promise.withResolvers<Uint8Array>();
		const chunkOne = createFakeAsset({
			url: `${origin}/assets/ceremony-island-a1b2c3d4e5f60718.js`,
			resourceType: 'script',
			contentType: 'application/javascript',
			transferBytes: 10,
			decodedBytes: 10,
			body: (): Promise<Uint8Array> => {
				chunkOneBodyStarted.resolve();
				return chunkOneBody.promise;
			},
		});
		const chunkTwo = createFakeAsset({
			url: `${origin}/assets/mount-page-islands-b1c2d3e4f5a60718.js`,
			resourceType: 'script',
			contentType: 'application/javascript',
			transferBytes: 1_100_000,
			decodedBytes: 1_100_000,
		});
		const { page, emitter } = createFakeObservedPage({
			url: `${origin}${route}`,
			contentType: 'text/html; charset=utf-8',
			onGoto: (events): void => {
				events.emitRequest(chunkOne.request);
				events.emitResponse(chunkOne.response);
				events.emitRequestFinished(chunkOne.request);
			},
		});
		const observation = observePagePerformance({
			page,
			origin,
			route,
			timeoutMs: 1_000,
			minJsRequests: 1,
		});
		await chunkOneBodyStarted.promise;
		emitter.emitRequest(chunkTwo.request);
		emitter.emitResponse(chunkTwo.response);
		emitter.emitRequestFinished(chunkTwo.request);
		chunkOneBody.resolve(new Uint8Array(10));

		const sample = await observation;
		expect(sample.kind).toBe('measured');
		if (sample.kind !== 'measured') return;
		expect(sample.metrics.jsRequestCount).toBe(2);
		expect(sample.metrics.jsTransferBytes).toBe(1_100_010);
		expect(sample.metrics.jsDecodedBytes).toBe(1_100_010);
		const report = buildPagePerformanceReport({
			origin,
			timestamp,
			routes: [{ route, samples: [sample] }],
			maxJsBytes: 1_000_000,
		});
		expect(report.verdict).toBe('FAIL');
		expect(report.budgetFailures).toEqual([
			{ route, observedJsBytes: 1_100_010, maxJsBytes: 1_000_000 },
		]);
	});

	it('rejects a generic HTTP 200 non-HTML response', async () => {
		const route = '/sign-in';
		const { page } = createFakeObservedPage({
			url: `${origin}${route}`,
			contentType: 'text/plain; charset=utf-8',
		});
		const sample = await observePagePerformance({
			page,
			origin,
			route,
			timeoutMs: 1_000,
			minJsRequests: 1,
		});
		expect(sample).toEqual({ kind: 'unavailable', reason: 'unexpected-document', status: 200 });
		const report = buildPagePerformanceReport({
			origin,
			timestamp,
			routes: [{ route, samples: [sample] }],
		});
		expect(report.verdict).toBe('FAIL');
	});

	it('rejects a generic HTTP 200 HTML fallback with zero JS requests for built-in routes', async () => {
		const signInBuiltIn = builtInRouteObservationOptions('/sign-in', 1_000);
		const errorBuiltIn = builtInRouteObservationOptions('/api/auth/error', 1_000);
		expect(signInBuiltIn.settlePage).toBeDefined();
		expect(signInBuiltIn.minJsRequests).toBe(1);
		expect(errorBuiltIn.settlePage).toBeDefined();
		expect(errorBuiltIn.minJsRequests).toBe(1);

		const { page } = createFakeObservedPage({
			url: `${origin}/sign-in`,
			contentType: 'text/html; charset=utf-8',
		});
		const sample = await observePagePerformance({
			page,
			origin,
			route: '/sign-in',
			timeoutMs: 1_000,
			...(signInBuiltIn.minJsRequests === undefined
				? {}
				: { minJsRequests: signInBuiltIn.minJsRequests }),
		});
		expect(sample).toEqual({ kind: 'unavailable', reason: 'unexpected-document', status: 200 });
		const report = buildPagePerformanceReport({
			origin,
			timestamp,
			routes: [{ route: '/sign-in', samples: [sample] }],
		});
		expect(report.verdict).toBe('FAIL');
	});
});

it('counts duplicate module fetches by URL while retaining both actual transfer sizes', async () => {
	const makeChunk = (): ReturnType<typeof createFakeAsset> =>
		createFakeAsset({
			url: `${origin}/assets/shared-a1b2c3d4e5f60718.js`,
			resourceType: 'script',
			contentType: 'application/javascript',
			transferBytes: 10,
			decodedBytes: 20,
		});
	const { page } = createFakeObservedPage({
		url: `${origin}/approvals`,
		contentType: 'text/html',
		onGoto: (emitter) => {
			for (const asset of [makeChunk(), makeChunk()]) {
				emitter.emitRequest(asset.request);
				emitter.emitResponse(asset.response);
				emitter.emitRequestFinished(asset.request);
			}
		},
	});
	const sample = await observePagePerformance({
		page,
		origin,
		route: '/approvals',
		timeoutMs: 1000,
	});
	expect(sample).toMatchObject({
		kind: 'measured',
		metrics: {
			jsRequestCount: 2,
			duplicateJsRequestCount: 1,
			jsTransferBytes: 20,
			jsDecodedBytes: 40,
			firstContentfulPaintMs: 20,
			largestContentfulPaintMs: 30,
			timeToUsefulInteractionMs: 35,
			modulePreloadCount: 1,
		},
	});
});

describe('performance profiles, reports and OTLP', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});
	const staging = ['--staging-secret-env', 'TEST_STAGING_SECRET'];
	const wan = ['--profile', 'mobile-wan'];
	const endpoint = 'http://127.0.0.1:4318';
	const metrics = {
		...measuredMetrics,
		serverTimingTotalMs: 8,
		shellMountedMs: 43,
		wsMintStartOffsetMs: 24,
		wsMintDurationMs: 7,
		wsDialStartOffsetMs: 35,
		wsOpenOffsetMs: 50,
		approvalsWaitingMs: 72,
		cumulativeLayoutShift: 0.0125,
	};
	const sample = { kind: 'measured', metrics } as const;
	const fixtureRoutes = [{ route: '/approvals', sample }];
	const routes = [{ route: '/approvals', samples: [sample] }];
	it('selects signed-in staging routes with the same mobile WAN profile as the host run', () => {
		const args = ['--origin', 'https://preview.workers.dev', ...staging, ...wan];
		expect(parsePagePerformanceArgs([...args, '--max-js-requests', '2'])).toMatchObject({
			routes: ['/approvals', '/organization-admin', '/machines', '/people', '/me'],
			maxJsRequests: 2,
			profile: 'mobile-wan',
		});
		expect(samplingProfile('mobile-wan')).toEqual({
			viewport: { width: 393, height: 852 },
			networkProfile: {
				latencyMs: 80,
				downloadBytesPerSec: 1250000,
				uploadBytesPerSec: 250000,
				cpuThrottleRate: 4,
			},
		});
		expect(samplingProfile('desktop')).toEqual({});
	});
	it.each([
		'https://getagentswitchboard.com',
		'https://auth.getagentswitchboard.dev',
		origin,
		'http://preview.workers.dev',
		'http://127.1',
	])('refuses staging access on %s', (target) => {
		expect(() => parsePagePerformanceArgs(['--origin', target, ...staging])).toThrow('canonical');
	});
	it.each([
		['--profile', 'wan'],
		['--max-js-requests', '1.2'],
		['--staging-secret-env', 'raw=canary'],
		[...staging, '--routes', '/other'],
		['--from-e2e-report', 'report'],
	])('rejects invalid live options %s', (...flags) => {
		expect(() => parsePagePerformanceArgs(['--origin', 'http://localhost', ...flags])).toThrow();
	});
	it('compares matching profiles and enforces the worst JS request count', () => {
		const args = ['--from-e2e-report', 'after', '--markdown-summary', '--baseline', 'before'];
		expect(parsePagePerformanceArgs([...args, '--otlp-endpoint', endpoint])).toEqual({
			kind: 'local',
			file: 'after',
			baseline: 'before',
			markdownSummary: true,
			otlpEndpoint: endpoint,
		});
		const host = { host: 'cloudflare', profile: 'mobile-wan', routes: fixtureRoutes };
		const reports = localPerformanceReports({ hosts: [host] }, timestamp, { maxJsRequests: 1 });
		const current = reports[0];
		if (!current) throw new Error('Missing report');
		expect(current.verdict).toBe('FAIL');
		expect(current.budgetFailures).toEqual([
			{ route: '/approvals', observedJsRequests: 2, maxJsRequests: 1 },
		]);
		expect(evaluatePerformanceBudgets(routes, undefined, 2)).toEqual([]);
		const before = { ...sample, metrics: { ...metrics, htmlTtfbMs: 15 } };
		const prior = buildPagePerformanceReport({
			origin,
			timestamp,
			profile: 'mobile-wan',
			routes: [{ route: '/approvals', samples: [before] }],
		});
		expect(
			formatPerformanceMarkdown(current, [
				buildPagePerformanceReport({ origin, timestamp, routes }),
				prior,
			]),
		).toContain('15.0 → 20.0 (+5.0)');
		expect(() => localPerformanceReports({ hosts: [] }, timestamp)).toThrow();
	});
	it('exports all gauges and linked spans with report-relative timestamps and no private payload', async () => {
		const secret = 'private-canary';
		const id = '019f0000-0000-7000-8000-00000000d242';
		const contaminated = {
			...sample,
			headers: { cookie: secret },
			metrics: { ...metrics, token: secret, path: '/private/' + secret },
		};
		const report = buildPagePerformanceReport({
			origin: 'https://private-canary.workers.dev',
			timestamp,
			mode: 'staging-authenticated',
			routes: [{ route: '/approvals/' + id + '?token=' + secret, samples: [contaminated] }],
		});
		const post = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null));
		vi.stubGlobal('fetch', post);
		const timeout = vi.spyOn(AbortSignal, 'timeout');
		await exportPerformanceReports([report], endpoint + '/');
		expect(timeout).toHaveBeenCalledWith(3000);
		expect(post.mock.calls.map(([url]) => url)).toEqual(
			['metrics', 'traces', 'logs'].map((key) => endpoint + '/v1/' + key),
		);
		const bodies = post.mock.calls.map(([, init]) =>
			typeof init?.body === 'string' ? init.body : '',
		);
		expect(JSON.stringify([report, bodies, formatPerformanceMarkdown(report)])).not.toMatch(
			/private-canary|019f0000|cookie|token=|workers.dev/u,
		);
		expect(bodies[0]?.match(/switchboard_page_/gu)).toHaveLength(11);
		expect(bodies[0]).toContain('/approvals/:id');
		expect(bodies[0]).toContain('staging-authenticated');
		for (const body of bodies)
			expect(body).toContain('"key":"host","value":{"stringValue":"remote"}');
		expect(bodies[1]?.match(/parentSpanId/gu)).toHaveLength(8);
		expect(bodies[1]).toContain('ws.mint');
		expect(bodies[1]).toContain(String(BigInt(Date.parse(timestamp) + 24) * 1000000n));
		expect(bodies[2]).toContain('budget_failure_count');
	});
	it('requires host profiles and distinguishes fixtures from remote samples on all three signals', async () => {
		const host = { host: 'node', routes: fixtureRoutes };
		expect(() => localPerformanceReports({ hosts: [host] }, timestamp)).toThrow();
		const hosts = [{ ...host, profile: 'desktop' }];
		const reports = localPerformanceReports({ hosts }, timestamp);
		const post = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null));
		vi.stubGlobal('fetch', post);
		await exportPerformanceReports(
			[...reports, buildPagePerformanceReport({ origin, timestamp: 'unavailable', routes })],
			endpoint,
		);
		expect(post).toHaveBeenCalledTimes(3);
		for (const [, init] of post.mock.calls) {
			expect(init?.body).toContain('"key":"host","value":{"stringValue":"node"}');
			expect(init?.body).toContain(
				'"key":"dev.target.mode","value":{"stringValue":"local-fixture"}',
			);
			expect(init?.body).not.toContain('remote');
		}
	});
	it('skips reports without a timestamp before making any collector request', async () => {
		const post = vi.fn();
		vi.stubGlobal('fetch', post);
		const note = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
		await exportPerformanceReports(
			[buildPagePerformanceReport({ origin, timestamp: 'unavailable', routes })],
			endpoint,
		);
		expect(note.mock.calls).toEqual([['OTLP export skipped (timestamp unavailable)\n']]);
		expect(post).not.toHaveBeenCalled();
	});
	it('reports one failure across three unavailable collector paths without changing the verdict', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('private-canary')));
		const note = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
		const report = buildPagePerformanceReport({ origin, timestamp, routes });
		await exportPerformanceReports([report], endpoint);
		expect(note.mock.calls).toEqual([['OTLP export skipped (collector unavailable)\n']]);
		expect(report.verdict).toBe('PASS');
	});
	it.each(['page-performance', 'page-performance-otlp', 'export-local-perf-report'])(
		'keeps %s inside S7',
		(file) => {
			const filePath = 'scripts/verify-auth/' + file + '.ts';
			expect(
				collectSignInTestTimeViolations({ filePath, sourceText: readFileSync(filePath, 'utf8') }),
			).toEqual([]);
		},
	);
});
