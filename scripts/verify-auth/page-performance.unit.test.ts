import { describe, expect, it } from 'vitest';

import type { PagePerformanceMetrics } from '../../packages/sign-in-test-support/src/test-fixtures/page-performance-observation.js';
import {
	buildPagePerformanceReport,
	evaluatePerformanceBudgets,
	formatPagePerformanceSummaryTable,
	parsePagePerformanceArgs,
	summarizeSamples,
} from './page-performance.js';

const origin = 'https://switchboard.example.invalid';
const timestamp = '2026-12-07T12:00:00.000Z';
const measuredMetrics: PagePerformanceMetrics = {
	htmlTtfbMs: 20,
	domContentLoadedMs: 50,
	loadMs: 100,
	jsTransferBytes: 50_000,
	jsDecodedBytes: 70_000,
	jsRequestCount: 2,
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

	it.each(['0', '-1', '1.2', '1e3', 'NaN', '9007199254740992'])(
		'rejects invalid run count %s',
		(runs) => {
			expect(() => parsePagePerformanceArgs(['--origin', origin, '--runs', runs])).toThrow(
				'--runs must be a positive integer',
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
