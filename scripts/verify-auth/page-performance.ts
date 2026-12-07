/** Read-only Chromium performance verifier for public Switchboard sign-in pages. Use --help.
 * Input: --origin <https://...> [--runs <N>] [--evidence-dir <dir>] [--timeout-ms <ms>] [--routes <csv>] [--max-js-bytes <bytes>] [--help].
 * Run from the repository root: pnpm verify:sign-in:perf --origin <https://...>
 * Prints per-route median/p95, optionally writes a private page-performance-report.json, and exits 0 on PASS or 1 on FAIL.
 */
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import type { Page } from 'playwright';

import {
	launchPagePerformanceBrowser,
	observePagePerformance,
	pagePerformanceMetricNames,
	projectPagePerformanceSample,
	writePrivatePerformanceReport,
	type PagePerformanceSample,
} from '../../packages/sign-in-test-support/src/test-fixtures/page-performance-observation.js';

const defaultRuns = 3;
const maxRuns = 50;
const defaultTimeoutMs = 30_000;
const defaultRoutes = ['/sign-in', '/api/auth/error'] as const;
const reportFileName = 'page-performance-report.json';

const helpText = `Verify Switchboard sign-in: read-only Chromium page performance.
Success: every run loads the requested public page and stays within the optional JavaScript transfer budget.

Usage:
  pnpm verify:sign-in:perf --origin <https://...> [--runs <N>] [--evidence-dir <dir>]
                           [--timeout-ms <ms>] [--routes <csv>] [--max-js-bytes <bytes>] [--help]

Options:
  --origin <url>        Required http:// or https:// origin, without path, query, fragment, or credentials.
  --runs <N>            Cold Chromium samples per route, 1-${String(maxRuns)} (default: ${String(defaultRuns)}).
  --evidence-dir <dir>  Optional directory for ${reportFileName} (mode 0600).
  --timeout-ms <ms>     Browser launch, navigation and readiness timeout (default: ${String(defaultTimeoutMs)}).
  --routes <csv>        Comma-separated public paths on the origin (default: ${defaultRoutes.join(',')}).
  --max-js-bytes <n>    Optional maximum JavaScript transfer bytes per route in each run.
  --help                Show this help text and exit 0.

Output and safety:
  - Uses a fresh, signed-out Chromium context for each navigation, with no supplied credentials.
  - Prints median and nearest-rank p95. Evidence contains numeric observations and public route names.
  - Exits 0 on PASS and 1 on FAIL, invalid arguments, or a verifier error.
`;

type PagePerformanceRunArgs = {
	readonly kind: 'run';
	readonly origin: string;
	readonly runs: number;
	readonly evidenceDir?: string;
	readonly timeoutMs: number;
	readonly routes: readonly string[];
	readonly maxJsBytes?: number;
};

export type ParsedPagePerformanceArgs = { readonly kind: 'help' } | PagePerformanceRunArgs;

class PagePerformanceArgumentError extends Error {}

function parseOrigin(value: string): string {
	const origin = value.trim();
	if (!/^https?:\/\/[^/?#\\@\s]+\/?$/iu.test(origin)) {
		throw new PagePerformanceArgumentError(
			'--origin must be an HTTP(S) origin without path, query, fragment, or credentials',
		);
	}
	try {
		return new URL(origin).origin;
	} catch {
		throw new PagePerformanceArgumentError('--origin must be a valid HTTP(S) origin');
	}
}

function parseIntegerOption(
	flag: string,
	value: string,
	minimum: number,
	maximum?: number,
): number {
	const integer = Number(value);
	if (
		!/^\d+$/u.test(value) ||
		!Number.isSafeInteger(integer) ||
		integer < minimum ||
		(maximum !== undefined && integer > maximum)
	) {
		const range =
			maximum === undefined
				? `a ${minimum === 0 ? 'nonnegative' : 'positive'} integer`
				: `an integer between ${String(minimum)} and ${String(maximum)}`;
		throw new PagePerformanceArgumentError(`${flag} must be ${range}`);
	}
	return integer;
}

function parseRoutes(value: string): readonly string[] {
	const routeOrigin = 'https://routes.invalid';
	const paths = value.split(',').map((route) => route.trim());
	for (const route of paths) {
		if (!route.startsWith('/') || route.startsWith('//') || /[?#\\\s]/u.test(route)) {
			throw new PagePerformanceArgumentError(
				'--routes requires comma-separated absolute paths on the target origin',
			);
		}
		if (new URL(route, routeOrigin).pathname !== route) {
			throw new PagePerformanceArgumentError('--routes requires canonical URL paths');
		}
	}
	return [...new Set(paths)];
}

export function parsePagePerformanceArgs(argv: readonly string[]): ParsedPagePerformanceArgs {
	if (argv.includes('--help') || argv.includes('-h')) return { kind: 'help' };
	let origin: string | undefined;
	let runs = defaultRuns;
	let evidenceDir: string | undefined;
	let timeoutMs = defaultTimeoutMs;
	let routes: readonly string[] = defaultRoutes;
	let maxJsBytes: number | undefined;

	for (let index = 0; index < argv.length; index += 2) {
		const flag = argv[index];
		const value = argv[index + 1];
		if (value === undefined || value.trim().length === 0 || value.startsWith('--')) {
			throw new PagePerformanceArgumentError('Every option requires a value. See --help.');
		}
		switch (flag) {
			case '--origin':
				origin = parseOrigin(value);
				break;
			case '--runs':
				runs = parseIntegerOption(flag, value, 1, maxRuns);
				break;
			case '--evidence-dir':
				evidenceDir = value;
				break;
			case '--timeout-ms':
				timeoutMs = parseIntegerOption(flag, value, 1);
				break;
			case '--routes':
				routes = parseRoutes(value);
				break;
			case '--max-js-bytes':
				maxJsBytes = parseIntegerOption(flag, value, 0);
				break;
			default:
				throw new PagePerformanceArgumentError('Unknown argument. See --help.');
		}
	}
	if (origin === undefined)
		throw new PagePerformanceArgumentError('Missing required flag --origin <https://...>');
	return {
		kind: 'run',
		origin,
		runs,
		timeoutMs,
		routes,
		...(evidenceDir === undefined ? {} : { evidenceDir }),
		...(maxJsBytes === undefined ? {} : { maxJsBytes }),
	};
}

interface SampleSummary {
	readonly median: number;
	readonly p95: number;
	readonly min: number;
	readonly max: number;
}

/** Even-length medians average the middle pair. p95 uses rank ceil(0.95 × N). */
export function summarizeSamples(samples: readonly number[]): SampleSummary | null {
	const sorted = samples.toSorted((left, right) => left - right);
	const middle = Math.floor(sorted.length / 2);
	const min = sorted[0];
	const max = sorted.at(-1);
	const upperMiddle = sorted[middle];
	const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
	if (min === undefined || max === undefined || upperMiddle === undefined || p95 === undefined)
		return null;
	const lowerMiddle = sorted[middle - 1] ?? upperMiddle;
	return {
		median: sorted.length % 2 === 0 ? lowerMiddle + (upperMiddle - lowerMiddle) / 2 : upperMiddle,
		p95,
		min,
		max,
	};
}

interface PagePerformanceRouteRuns {
	readonly route: string;
	readonly samples: readonly PagePerformanceSample[];
}

interface PagePerformanceBudgetFailure {
	readonly route: string;
	readonly observedJsBytes: number;
	readonly maxJsBytes: number;
}

export function evaluatePerformanceBudgets(
	routes: readonly PagePerformanceRouteRuns[],
	maxJsBytes?: number,
): readonly PagePerformanceBudgetFailure[] {
	if (maxJsBytes === undefined) return [];
	return routes.flatMap(({ route, samples }) => {
		const observedJsBytes = samples.reduce(
			(largest, sample) =>
				sample.kind === 'measured' ? Math.max(largest, sample.metrics.jsTransferBytes) : largest,
			0,
		);
		return observedJsBytes > maxJsBytes ? [{ route, observedJsBytes, maxJsBytes }] : [];
	});
}

type PagePerformanceMetricName = (typeof pagePerformanceMetricNames)[number];
interface RoutePerformanceReport extends PagePerformanceRouteRuns {
	readonly summaries: Readonly<Partial<Record<PagePerformanceMetricName, SampleSummary>>>;
}

interface PagePerformanceReport {
	readonly origin: string;
	readonly timestamp: string;
	readonly verdict: 'PASS' | 'FAIL';
	readonly maxJsBytes?: number;
	readonly budgetFailures: readonly PagePerformanceBudgetFailure[];
	readonly routes: readonly RoutePerformanceReport[];
}

export function buildPagePerformanceReport(options: {
	readonly origin: string;
	readonly timestamp: string;
	readonly routes: readonly PagePerformanceRouteRuns[];
	readonly maxJsBytes?: number;
}): PagePerformanceReport {
	const routes = options.routes.map(({ route, samples: rawSamples }): RoutePerformanceReport => {
		const samples = rawSamples.map(projectPagePerformanceSample);
		const summaries: Partial<Record<PagePerformanceMetricName, SampleSummary>> = {};
		for (const metric of pagePerformanceMetricNames) {
			const summary = summarizeSamples(
				samples.flatMap((sample) => {
					const value = sample.kind === 'measured' ? sample.metrics[metric] : null;
					return value === null ? [] : [value];
				}),
			);
			if (summary !== null) summaries[metric] = summary;
		}
		return { route, samples, summaries };
	});
	const budgetFailures = evaluatePerformanceBudgets(routes, options.maxJsBytes);
	const allMeasured =
		routes.length > 0 &&
		routes.every(
			({ samples }) => samples.length > 0 && samples.every((sample) => sample.kind === 'measured'),
		);
	return {
		origin: options.origin,
		timestamp: options.timestamp,
		verdict: allMeasured && budgetFailures.length === 0 ? 'PASS' : 'FAIL',
		...(options.maxJsBytes === undefined ? {} : { maxJsBytes: options.maxJsBytes }),
		budgetFailures,
		routes,
	};
}

function formatMedianAndP95(summary: SampleSummary | undefined, digits: number): string {
	return summary === undefined
		? '-'
		: `${summary.median.toFixed(digits)}/${summary.p95.toFixed(digits)}`;
}

export function formatPagePerformanceSummaryTable(report: PagePerformanceReport): string {
	const width = report.routes.reduce(
		(largest, { route }) => Math.max(largest, route.length),
		'Route'.length,
	);
	const lines = [
		`Page performance: ${report.verdict} (${report.origin})`,
		`${'Route'.padEnd(width)}  Samples  TTFB ms (med/p95)  DCL ms (med/p95)   Load ms (med/p95)  JS bytes (med/p95)`,
	];
	for (const { route, samples, summaries } of report.routes) {
		const measured = samples.filter((sample) => sample.kind === 'measured').length;
		lines.push(
			[
				route.padEnd(width),
				`${String(measured)}/${String(samples.length)}`.padEnd(7),
				formatMedianAndP95(summaries.htmlTtfbMs, 1).padEnd(17),
				formatMedianAndP95(summaries.domContentLoadedMs, 1).padEnd(17),
				formatMedianAndP95(summaries.loadMs, 1).padEnd(17),
				formatMedianAndP95(summaries.jsTransferBytes, 0),
			].join('  '),
		);
		for (const sample of samples) {
			if (sample.kind === 'unavailable') {
				lines.push(
					`  ${route}: ${sample.reason}${sample.status === null ? '' : ` (HTTP ${String(sample.status)})`}`,
				);
			}
		}
	}
	for (const failure of report.budgetFailures) {
		lines.push(
			`  ${failure.route}: ${String(failure.observedJsBytes)} JS bytes exceeds ${String(failure.maxJsBytes)}`,
		);
	}
	return `${lines.join('\n')}\n`;
}

function parseHttpDateHeader(rawDate: string | undefined): string | null {
	if (rawDate === undefined || rawDate.trim().length === 0) return null;
	const parsed = new Date(rawDate);
	return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function runSequential<TItem, TResult>(
	items: readonly TItem[],
	run: (item: TItem) => Promise<TResult>,
): Promise<readonly TResult[]> {
	return items.reduce<Promise<readonly TResult[]>>(
		async (pending, item) => [...(await pending), await run(item)],
		Promise.resolve([]),
	);
}

export function builtInRouteObservationOptions(
	route: string,
	timeoutMs: number,
): {
	readonly settlePage?: (page: Page) => Promise<void>;
	readonly minJsRequests?: number;
} {
	switch (route) {
		case '/sign-in':
			return {
				settlePage: (page): Promise<void> =>
					page
						.locator('[data-sign-in-island-mounted] [data-sb-view="sign-in-card"]')
						.waitFor({ timeout: timeoutMs }),
				minJsRequests: 1,
			};
		case '/api/auth/error':
			return {
				settlePage: (page): Promise<void> =>
					page
						.locator('[data-sign-in-island-mounted] [data-sb-view="auth-error"]')
						.waitFor({ timeout: timeoutMs }),
				minJsRequests: 1,
			};
		default:
			return {};
	}
}

async function runPagePerformance(options: PagePerformanceRunArgs): Promise<PagePerformanceReport> {
	const browser = await launchPagePerformanceBrowser(options.timeoutMs);
	let observedServerTimestamp: string | null = null;
	let routes: readonly PagePerformanceRouteRuns[];
	try {
		const runIndexes = Array.from({ length: options.runs }, (_, index) => index);
		routes = await runSequential(
			options.routes,
			async (route): Promise<PagePerformanceRouteRuns> => {
				const routeOptions = builtInRouteObservationOptions(route, options.timeoutMs);
				const samples = await runSequential(
					runIndexes,
					async (): Promise<PagePerformanceSample> => {
						const context = await browser.newContext({ serviceWorkers: 'block' });
						try {
							const page = await context.newPage();
							page.setDefaultTimeout(options.timeoutMs);
							page.on('response', (response): void => {
								if (observedServerTimestamp === null) {
									observedServerTimestamp = parseHttpDateHeader(response.headers()['date']);
								}
							});
							return await observePagePerformance({
								page,
								origin: options.origin,
								route,
								timeoutMs: options.timeoutMs,
								...routeOptions,
							});
						} finally {
							await context.close();
						}
					},
				);
				return { route, samples };
			},
		);
	} finally {
		await browser.close();
	}
	return buildPagePerformanceReport({
		origin: options.origin,
		timestamp: observedServerTimestamp ?? 'unavailable',
		routes,
		...(options.maxJsBytes === undefined ? {} : { maxJsBytes: options.maxJsBytes }),
	});
}

async function main(): Promise<void> {
	try {
		const options = parsePagePerformanceArgs(process.argv.slice(2));
		if (options.kind === 'help') {
			process.stdout.write(helpText);
			return;
		}
		const report = await runPagePerformance(options);
		process.stdout.write(formatPagePerformanceSummaryTable(report));
		if (options.evidenceDir !== undefined) {
			await mkdir(options.evidenceDir, { recursive: true, mode: 0o700 });
			let reportToWrite = report;
			if (reportToWrite.timestamp === 'unavailable') {
				const dirStats = await stat(options.evidenceDir);
				reportToWrite = {
					...reportToWrite,
					timestamp: new Date(dirStats.mtimeMs).toISOString(),
				};
			}
			await writePrivatePerformanceReport(
				path.join(options.evidenceDir, reportFileName),
				`${JSON.stringify(reportToWrite, null, '\t')}\n`,
			);
			process.stdout.write(`Evidence: ${reportFileName}\n`);
		}
		if (report.verdict === 'FAIL') process.exitCode = 1;
	} catch (error) {
		const detail =
			error instanceof PagePerformanceArgumentError
				? error.message
				: 'Could not complete Chromium sampling or write evidence.';
		process.stderr.write(`page-performance error: ${detail}\n`);
		process.exitCode = 1;
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	await main();
}
