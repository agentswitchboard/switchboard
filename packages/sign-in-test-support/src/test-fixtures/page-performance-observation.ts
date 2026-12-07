import { open } from 'node:fs/promises';

import { chromium, type Browser, type Page, type Request, type Response } from 'playwright';
import { z } from 'zod';

const nonnegative = z.number().nonnegative();
const pagePerformanceMetricsSchema = z.object({
	htmlTtfbMs: nonnegative,
	domContentLoadedMs: nonnegative,
	loadMs: nonnegative,
	jsTransferBytes: nonnegative,
	jsDecodedBytes: nonnegative,
	jsRequestCount: nonnegative,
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

const pagePerformanceSampleSchema = z.discriminatedUnion('kind', [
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

type MeasuredAsset = 'script' | 'stylesheet' | 'font';

function measuredAsset(request: Request): MeasuredAsset | undefined {
	const resourceType = request.resourceType();
	return resourceType === 'script' || resourceType === 'stylesheet' || resourceType === 'font'
		? resourceType
		: undefined;
}

function isAsset(request: Request): boolean {
	return (
		measuredAsset(request) !== undefined ||
		['image', 'media', 'manifest', 'texttrack'].includes(request.resourceType())
	);
}

async function measureAssetResponse(response: Response): Promise<{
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

interface ObservePagePerformanceOptions {
	readonly page: Page;
	readonly origin: string;
	readonly route: string;
	readonly timeoutMs: number;
	readonly settlePage?: (page: Page) => Promise<void>;
}

/** Observe startup in one fresh page. Only numeric observations cross the reporting boundary. */
export async function observePagePerformance(
	options: ObservePagePerformanceOptions,
): Promise<PagePerformanceSample> {
	const { page, origin, route, timeoutMs } = options;
	const requestedUrl = new URL(route, origin);
	let consoleErrors = 0;
	let pageErrors = 0;
	let getSessionCount = 0;
	let jsRequestCount = 0;
	let wsConnectCount = 0;
	const mintRequests: Request[] = [];
	const assetResponses: Response[] = [];
	const failedAssets = new Set<Request>();
	const completedRequests = new Set<Request>();

	page.on('console', (message): void => {
		if (message.type() === 'error') consoleErrors += 1;
	});
	page.on('pageerror', (): void => {
		pageErrors += 1;
	});
	page.on('request', (request): void => {
		if (measuredAsset(request) === 'script') jsRequestCount += 1;
		const address = new URL(request.url());
		if (address.origin !== origin) return;
		if (request.method() === 'GET' && address.pathname === '/api/auth/get-session') {
			getSessionCount += 1;
		}
		if (
			request.method() === 'POST' &&
			/^\/api\/fleet\/organizations\/[^/]+\/ws\/web-token$/u.test(address.pathname)
		) {
			mintRequests.push(request);
		}
	});
	page.on('response', (response): void => {
		const request = response.request();
		if (isAsset(request) && response.status() >= 400) failedAssets.add(request);
		if (measuredAsset(request) !== undefined) assetResponses.push(response);
	});
	page.on('requestfinished', (request): void => {
		completedRequests.add(request);
	});
	page.on('requestfailed', (request): void => {
		if (isAsset(request)) failedAssets.add(request);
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

	let documentResponse: Response | null;
	try {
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
		page.url() !== requestedUrl.href
	) {
		return { kind: 'unavailable', reason: 'unexpected-document', status };
	}

	try {
		await options.settlePage?.(page);
		await page.waitForFunction(() => document.fonts.status === 'loaded', undefined, {
			timeout: timeoutMs,
		});
		const navigation = await page.evaluate(
			(): Promise<{
				readonly htmlTtfbMs: number;
				readonly domContentLoadedMs: number;
				readonly loadMs: number;
			}> =>
				new Promise((resolve, reject) => {
					const observer = new PerformanceObserver((entryList) => {
						observer.disconnect();
						const entry = entryList.getEntries()[0];
						if (!(entry instanceof PerformanceNavigationTiming)) {
							reject(new Error('Navigation timing is missing'));
							return;
						}
						resolve({
							htmlTtfbMs: entry.responseStart,
							domContentLoadedMs: entry.domContentLoadedEventEnd,
							loadMs: entry.loadEventEnd,
						});
					});
					observer.observe({ type: 'navigation', buffered: true });
				}),
		);
		const assets = await Promise.all(
			assetResponses
				.filter((response) => completedRequests.has(response.request()))
				.map(measureAssetResponse),
		);
		const mint = mintRequests[0]?.timing();
		const metrics = {
			...navigation,
			jsTransferBytes: 0,
			jsDecodedBytes: 0,
			cssTransferBytes: 0,
			fontTransferBytes: 0,
			jsRequestCount,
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
		return { kind: 'measured', metrics: pagePerformanceMetricsSchema.parse(metrics) };
	} catch {
		return { kind: 'unavailable', reason: 'observation-failed', status };
	}
}
