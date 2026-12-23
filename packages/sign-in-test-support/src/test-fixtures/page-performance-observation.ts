import { open } from 'node:fs/promises';

import { chromium, type Browser, type Page, type CDPSession } from 'playwright';
import { z } from 'zod';

const nonnegative = z.number().nonnegative();
const startupMetricsSchema = z.object({
	serverTimingTotalMs: nonnegative.nullable().default(null),
	serverTimingColdStart: z.boolean().nullable().default(null),
	shellMountedMs: nonnegative.nullable().default(null),
	wsDialStartOffsetMs: nonnegative.nullable().default(null),
	wsOpenOffsetMs: nonnegative.nullable().default(null),
	approvalsWaitingMs: nonnegative.nullable().default(null),
	cumulativeLayoutShift: nonnegative.nullable().default(null),
});
const pagePerformanceMetricsSchema = startupMetricsSchema.extend({
	htmlTtfbMs: nonnegative,
	domContentLoadedMs: nonnegative,
	loadMs: nonnegative,
	jsTransferBytes: nonnegative,
	jsDecodedBytes: nonnegative,
	jsRequestCount: nonnegative,
	firstContentfulPaintMs: nonnegative.nullable(),
	largestContentfulPaintMs: nonnegative.nullable(),
	timeToUsefulInteractionMs: nonnegative.nullable(),
	modulePreloadCount: nonnegative,
	duplicateJsRequestCount: nonnegative,
	cssTransferBytes: nonnegative,
	fontTransferBytes: nonnegative,
	getSessionCount: nonnegative,
	wsTokenMintCount: nonnegative,
	wsMintStartOffsetMs: nonnegative.nullable(),
	wsMintDurationMs: nonnegative.nullable(),
	wsConnectCount: nonnegative,
	consoleErrors: nonnegative,
	pageErrors: nonnegative,
	failedAssetRequests: nonnegative,
});

export type PagePerformanceMetrics = Readonly<z.infer<typeof pagePerformanceMetricsSchema>>;
export const pagePerformanceMetricNames = pagePerformanceMetricsSchema.keyof().options;

export const pagePerformanceSampleSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('measured'), metrics: pagePerformanceMetricsSchema }),
	z.object({
		kind: z.literal('unavailable'),
		reason: z.enum(['navigation-failed', 'unexpected-document', 'observation-failed']),
		status: z.number().int().nullable(),
	}),
]);

export type PagePerformanceSample = Readonly<z.infer<typeof pagePerformanceSampleSchema>>;

export function projectPagePerformanceSample(sample: PagePerformanceSample): PagePerformanceSample {
	return pagePerformanceSampleSchema.parse(sample);
}

export function launchPagePerformanceBrowser(timeoutMs: number): Promise<Browser> {
	return chromium.launch({ timeout: timeoutMs });
}

export async function writePrivatePerformanceReport(
	reportPath: string,
	serializedReport: string,
): Promise<void> {
	const reportFile = await open(reportPath, 'w', 0o600);
	try {
		await reportFile.chmod(0o600);
		await reportFile.writeFile(serializedReport, 'utf8');
	} finally {
		await reportFile.close();
	}
}

export interface ObservedConsoleMessage {
	type(): string;
}

export interface ObservedAssetRequest {
	resourceType(): string;
	url(): string;
	method(): string;
	sizes(): Promise<{ readonly responseHeadersSize: number; readonly responseBodySize: number }>;
	timing(): { readonly startTime: number; readonly responseEnd: number };
}

export interface ObservedAssetResponse {
	status(): number;
	url(): string;
	ok(): boolean;
	headers(): Readonly<Record<string, string>>;
	request(): ObservedAssetRequest;
	body(): Promise<Uint8Array>;
}

export interface ObservedWebSocket {
	url(): string;
}

export interface ObservedNavigationTiming extends z.infer<typeof startupMetricsSchema> {
	readonly htmlTtfbMs: number;
	readonly domContentLoadedMs: number;
	readonly loadMs: number;
	readonly firstContentfulPaintMs: number | null;
	readonly largestContentfulPaintMs: number | null;
	readonly timeToUsefulInteractionMs: number | null;
	readonly modulePreloadCount: number;
}

declare global {
	interface Window {
		__sbUsefulInteractionMs?: number | null;
	}
}

interface ObservedPageContext<TPage> {
	newCDPSession(page: TPage): Promise<CDPSession>;
}

export interface ObservedPage {
	addInitScript(script: (selector: string) => void, arg: string): Promise<unknown>;
	context(): ObservedPageContext<this>;
	on(event: 'console', listener: (message: ObservedConsoleMessage) => void): unknown;
	on(event: 'pageerror', listener: () => void): unknown;
	on(event: 'request', listener: (request: ObservedAssetRequest) => void): unknown;
	on(event: 'response', listener: (response: ObservedAssetResponse) => void): unknown;
	on(event: 'requestfinished', listener: (request: ObservedAssetRequest) => void): unknown;
	on(event: 'requestfailed', listener: (request: ObservedAssetRequest) => void): unknown;
	on(event: 'websocket', listener: (socket: ObservedWebSocket) => void): unknown;
	goto(
		url: string,
		options: { readonly waitUntil: 'load'; readonly timeout: number },
	): Promise<ObservedAssetResponse | null>;
	url(): string;
	waitForFunction(
		pageFunction: () => boolean,
		arg: undefined,
		options: { readonly timeout: number },
	): Promise<unknown>;
	evaluate(
		pageFunction: (timeoutMs: number) => Promise<ObservedNavigationTiming>,
		timeoutMs: number,
	): Promise<ObservedNavigationTiming>;
}

type MeasuredAsset = 'script' | 'stylesheet' | 'font';

function measuredAsset(request: ObservedAssetRequest): MeasuredAsset | undefined {
	const resourceType = request.resourceType();
	return resourceType === 'script' || resourceType === 'stylesheet' || resourceType === 'font'
		? resourceType
		: undefined;
}

function isAsset(request: ObservedAssetRequest): boolean {
	return (
		measuredAsset(request) !== undefined ||
		['image', 'media', 'manifest', 'texttrack'].includes(request.resourceType())
	);
}

function isHtmlContentType(contentType: string | undefined): boolean {
	if (contentType === undefined) return false;
	const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
	return mediaType === 'text/html';
}

async function measureAssetResponse(response: ObservedAssetResponse): Promise<{
	readonly kind: MeasuredAsset | undefined;
	readonly transferBytes: number;
	readonly decodedJsBytes: number;
}> {
	const request = response.request();
	const kind = measuredAsset(request);
	const sizes = await request.sizes();
	return {
		kind,
		transferBytes: sizes.responseHeadersSize + sizes.responseBodySize,
		decodedJsBytes: kind === 'script' && response.ok() ? (await response.body()).byteLength : 0,
	};
}

interface ObservePagePerformanceOptions<TPage extends ObservedPage = Page> {
	readonly usefulSelector?: string;
	readonly networkProfile?: {
		readonly latencyMs: number;
		readonly downloadBytesPerSec: number;
		readonly uploadBytesPerSec: number;
		readonly cpuThrottleRate: number;
	};
	readonly page: TPage;
	readonly origin: string;
	readonly route: string;
	readonly timeoutMs: number;
	readonly settlePage?: (page: TPage) => Promise<void>;
	readonly minJsRequests?: number;
	readonly assetSettleSignal?: AbortSignal;
}

/** Observe startup in one fresh page. Only numeric observations cross the reporting boundary. */
export async function observePagePerformance<TPage extends ObservedPage = Page>(
	options: ObservePagePerformanceOptions<TPage>,
): Promise<PagePerformanceSample> {
	const { page, origin, route, timeoutMs } = options;
	const requestedUrl = new URL(route, origin);
	let consoleErrors = 0;
	let pageErrors = 0;
	let getSessionCount = 0;
	let jsRequestCount = 0;
	const uniqueJsUrls = new Set<string>();
	let wsConnectCount = 0;
	const mintRequests: ObservedAssetRequest[] = [];
	const trackedAssetRequests = new Set<ObservedAssetRequest>();
	const assetResponses = new Map<ObservedAssetRequest, ObservedAssetResponse>();
	const failedAssets = new Set<ObservedAssetRequest>();
	const completedRequests = new Set<ObservedAssetRequest>();
	const settledAssetRequests = new Set<ObservedAssetRequest>();
	let onAssetSettled: (() => void) | undefined;

	const hasPendingAssets = (): boolean => {
		for (const request of trackedAssetRequests) {
			if (!settledAssetRequests.has(request)) return true;
		}
		return false;
	};

	const notifyAssetSettled = (): void => {
		if (!hasPendingAssets()) {
			const notify = onAssetSettled;
			onAssetSettled = undefined;
			notify?.();
		}
	};

	const waitForTrackedAssetsSettled = async (): Promise<void> => {
		if (!hasPendingAssets()) return;
		const signal = options.assetSettleSignal ?? AbortSignal.timeout(timeoutMs);
		if (signal.aborted) {
			throw new Error('Tracked asset requests did not settle before cutoff');
		}
		await new Promise<void>((resolve, reject) => {
			const onAbort = (): void => {
				onAssetSettled = undefined;
				reject(new Error('Tracked asset requests did not settle before cutoff'));
			};
			onAssetSettled = (): void => {
				signal.removeEventListener('abort', onAbort);
				resolve();
			};
			signal.addEventListener('abort', onAbort, { once: true });
		});
	};

	page.on('console', (message): void => {
		if (message.type() === 'error') consoleErrors += 1;
	});
	page.on('pageerror', (): void => {
		pageErrors += 1;
	});
	page.on('request', (request): void => {
		const assetKind = measuredAsset(request);
		if (assetKind !== undefined) trackedAssetRequests.add(request);
		if (assetKind === 'script') {
			jsRequestCount += 1;
			uniqueJsUrls.add(request.url());
		}
		const address = new URL(request.url());
		if (address.origin !== origin) return;
		if (request.method() === 'GET' && address.pathname === '/api/auth/get-session') {
			getSessionCount += 1;
		}
		if (
			request.method() === 'POST' &&
			(address.pathname === '/ws/web-token' ||
				/^\/api\/fleet\/organizations\/[^/]+\/ws\/web-token$/u.test(address.pathname))
		) {
			mintRequests.push(request);
		}
	});
	page.on('response', (response): void => {
		const request = response.request();
		if (isAsset(request) && response.status() >= 400) failedAssets.add(request);
		if (measuredAsset(request) !== undefined) assetResponses.set(request, response);
	});
	page.on('requestfinished', (request): void => {
		completedRequests.add(request);
		if (trackedAssetRequests.has(request)) {
			settledAssetRequests.add(request);
			notifyAssetSettled();
		}
	});
	page.on('requestfailed', (request): void => {
		if (isAsset(request)) failedAssets.add(request);
		if (trackedAssetRequests.has(request)) {
			settledAssetRequests.add(request);
			notifyAssetSettled();
		}
	});
	page.on('websocket', (socket): void => {
		const address = new URL(socket.url());
		if (
			(address.protocol === 'ws:' || address.protocol === 'wss:') &&
			address.pathname.endsWith('/ws/web')
		) {
			wsConnectCount += 1;
		}
	});

	let documentResponse: ObservedAssetResponse | null;
	try {
		if (options.networkProfile !== undefined) {
			const profile = options.networkProfile;
			const cdp = await page.context().newCDPSession(page);
			await cdp.send('Network.enable');
			await cdp.send('Network.emulateNetworkConditions', {
				offline: false,
				latency: profile.latencyMs,
				downloadThroughput: profile.downloadBytesPerSec,
				uploadThroughput: profile.uploadBytesPerSec,
			});
			await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpuThrottleRate });
		}
		if (options.usefulSelector !== undefined) {
			await page.addInitScript((selector: string): void => {
				window.__sbUsefulInteractionMs = null;
				let captured = false;
				const observer = new MutationObserver(() => check());
				function check(): void {
					if (captured || document.querySelector(selector) === null) return;
					captured = true;
					observer.disconnect();
					requestAnimationFrame((timestamp) => {
						window.__sbUsefulInteractionMs = timestamp;
					});
				}
				observer.observe(document, { childList: true, subtree: true, attributes: true });
				check();
			}, options.usefulSelector);
		}
		documentResponse = await page.goto(requestedUrl.href, {
			waitUntil: 'load',
			timeout: timeoutMs,
		});
	} catch {
		return { kind: 'unavailable', reason: 'navigation-failed', status: null };
	}
	const status = documentResponse?.status() ?? null;
	if (
		documentResponse === null ||
		status !== 200 ||
		documentResponse.url() !== requestedUrl.href ||
		page.url() !== requestedUrl.href ||
		!isHtmlContentType(documentResponse.headers()['content-type'])
	) {
		return { kind: 'unavailable', reason: 'unexpected-document', status };
	}

	try {
		await options.settlePage?.(page);
		await page.waitForFunction(() => document.fonts.status === 'loaded', undefined, {
			timeout: timeoutMs,
		});
		const navigation = await page.evaluate(
			async (paintTimeoutMs: number): Promise<ObservedNavigationTiming> => {
				// Observe buffered browser marks without reading the harness clock.
				const marks = new Map<string, number>();
				const milestones = new PerformanceObserver((list) => {
					for (const mark of list.getEntries())
						if (!marks.has(mark.name)) marks.set(mark.name, mark.startTime);
				});
				milestones.observe({ type: 'mark', buffered: true });
				const supportsLayoutShift =
					PerformanceObserver.supportedEntryTypes?.includes('layout-shift');
				let shiftSum = 0;
				const shifts = new PerformanceObserver((list) => {
					for (const shift of list.getEntries()) {
						if (
							'hadRecentInput' in shift &&
							shift.hadRecentInput === false &&
							'value' in shift &&
							typeof shift.value === 'number'
						)
							shiftSum += shift.value;
					}
				});
				if (supportsLayoutShift) shifts.observe({ type: 'layout-shift', buffered: true });
				let firstContentfulPaintMs: number | null = null;
				let largestContentfulPaintMs: number | null = null;
				let frame: number | null = null;
				let pendingFrame: number | undefined;
				const ready = Promise.withResolvers<void | Event>();
				const cutoff = AbortSignal.timeout(paintTimeoutMs);
				const paint = new PerformanceObserver((list) => {
					// Chromium can report first-paint in a separate, earlier batch.
					const fcp = list.getEntries().find((entry) => entry.name === 'first-contentful-paint');
					if (!fcp) return;
					paint.disconnect();
					firstContentfulPaintMs = fcp.startTime;
					pendingFrame = requestAnimationFrame((timestamp) => {
						pendingFrame = requestAnimationFrame(() => {
							pendingFrame = undefined;
							frame = timestamp;
							ready.resolve(undefined);
						});
					});
				});
				const largestPaint = new PerformanceObserver((list) => {
					largestContentfulPaintMs = list.getEntries().at(-1)?.startTime ?? null;
				});
				cutoff.addEventListener('abort', ready.resolve, { once: true });
				try {
					largestPaint.observe({ type: 'largest-contentful-paint', buffered: true });
					paint.observe({ type: 'paint', buffered: true });
					await ready.promise;
				} finally {
					cutoff.removeEventListener('abort', ready.resolve);
					if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame);
					largestPaint.disconnect();
					shifts.disconnect();
					for (const mark of milestones.takeRecords())
						if (!marks.has(mark.name)) marks.set(mark.name, mark.startTime);
					milestones.disconnect();
					if (firstContentfulPaintMs === null) {
						const queued = paint.takeRecords();
						paint.disconnect();
						firstContentfulPaintMs =
							queued.find((entry) => entry.name === 'first-contentful-paint')?.startTime ?? null;
					}
				}
				return new Promise((resolve, reject) => {
					const observer = new PerformanceObserver((entryList) => {
						observer.disconnect();
						const entry = entryList.getEntries()[0];
						if (!(entry instanceof PerformanceNavigationTiming)) {
							reject(new Error('Navigation timing is missing'));
							return;
						}
						const cold = entry.serverTiming?.find((timing) => timing.name === 'cold')?.description;
						resolve({
							serverTimingTotalMs:
								entry.serverTiming?.find((timing) => timing.name === 'total')?.duration ?? null,
							serverTimingColdStart: cold === '1' ? true : cold === '0' ? false : null,
							shellMountedMs: marks.get('sb:shell-mounted') ?? null,
							wsDialStartOffsetMs: marks.get('sb:ws-dial-start') ?? null,
							wsOpenOffsetMs: marks.get('sb:ws-open') ?? null,
							approvalsWaitingMs: marks.get('sb:approvals-waiting-loaded') ?? null,
							cumulativeLayoutShift: supportsLayoutShift ? shiftSum : null,
							firstContentfulPaintMs,
							largestContentfulPaintMs,
							timeToUsefulInteractionMs:
								window.__sbUsefulInteractionMs === undefined
									? frame
									: window.__sbUsefulInteractionMs,
							modulePreloadCount: document.querySelectorAll('link[rel="modulepreload"]').length,
							htmlTtfbMs: entry.responseStart,
							domContentLoadedMs: entry.domContentLoadedEventEnd,
							loadMs: entry.loadEventEnd,
						});
					});
					observer.observe({ type: 'navigation', buffered: true });
				});
			},
			timeoutMs,
		);
		const measuredRequests = new Set<ObservedAssetRequest>();
		const assets: Awaited<ReturnType<typeof measureAssetResponse>>[] = [];
		const drainTrackedAssets = async (): Promise<void> => {
			await waitForTrackedAssetsSettled();
			const batch: ObservedAssetResponse[] = [];
			for (const request of trackedAssetRequests) {
				if (measuredRequests.has(request)) continue;
				if (!completedRequests.has(request) && !failedAssets.has(request)) {
					throw new Error('Tracked asset request remained unsettled at observation cutoff');
				}
				measuredRequests.add(request);
				if (completedRequests.has(request)) {
					const response = assetResponses.get(request);
					if (response === undefined) {
						throw new Error('Completed asset request is missing its response');
					}
					batch.push(response);
				}
			}
			if (batch.length === 0) {
				if (!hasPendingAssets()) return;
				await drainTrackedAssets();
				return;
			}
			assets.push(...(await Promise.all(batch.map(measureAssetResponse))));
			await drainTrackedAssets();
		};
		await drainTrackedAssets();
		const mint = mintRequests[0]?.timing();
		const metrics = {
			...navigation,
			jsTransferBytes: 0,
			jsDecodedBytes: 0,
			cssTransferBytes: 0,
			fontTransferBytes: 0,
			jsRequestCount,
			duplicateJsRequestCount: jsRequestCount - uniqueJsUrls.size,
			getSessionCount,
			wsTokenMintCount: mintRequests.length,
			wsMintStartOffsetMs:
				mint === undefined || mint.startTime <= 0
					? null
					: Math.max(0, mint.startTime - documentResponse.request().timing().startTime),
			wsMintDurationMs: mint === undefined || mint.responseEnd < 0 ? null : mint.responseEnd,
			wsConnectCount,
			consoleErrors,
			pageErrors,
			failedAssetRequests: failedAssets.size,
		};
		for (const asset of assets) {
			switch (asset.kind) {
				case 'script':
					metrics.jsTransferBytes += asset.transferBytes;
					metrics.jsDecodedBytes += asset.decodedJsBytes;
					break;
				case 'stylesheet':
					metrics.cssTransferBytes += asset.transferBytes;
					break;
				case 'font':
					metrics.fontTransferBytes += asset.transferBytes;
					break;
				case undefined:
					break;
			}
		}
		if (options.minJsRequests !== undefined && metrics.jsRequestCount < options.minJsRequests) {
			return { kind: 'unavailable', reason: 'unexpected-document', status };
		}
		return { kind: 'measured', metrics: pagePerformanceMetricsSchema.parse(metrics) };
	} catch {
		return { kind: 'unavailable', reason: 'observation-failed', status };
	}
}
