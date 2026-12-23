import { readFile, stat } from 'node:fs/promises';

import { z } from 'zod';

import { scrubSignInSpanRoute } from '../../packages/sign-in-core/dist/index.js';
import {
	pagePerformanceMetricNames,
	projectPagePerformanceSample,
	pagePerformanceSampleSchema,
	type PagePerformanceSample,
} from '../../packages/sign-in-test-support/src/test-fixtures/page-performance-observation.js';

export const profileSchema = z.enum(['desktop', 'mobile-wan']);
export type PerformanceProfile = z.infer<typeof profileSchema>;
export type TargetMode = 'signed-out' | 'staging-authenticated';
export interface Budgets {
	readonly maxJsBytes?: number;
	readonly maxJsRequests?: number;
}

export function reportRoute(path: string): string {
	return path === '/api/auth/error' ? path : scrubSignInSpanRoute(path);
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

export interface PagePerformanceRouteRuns {
	readonly route: string;
	readonly samples: readonly PagePerformanceSample[];
}

type PagePerformanceBudgetFailure =
	| { readonly route: string; readonly observedJsBytes: number; readonly maxJsBytes: number }
	| { readonly route: string; readonly observedJsRequests: number; readonly maxJsRequests: number };

export function evaluatePerformanceBudgets(
	routes: readonly PagePerformanceRouteRuns[],
	maxJsBytes?: number,
	maxJsRequests?: number,
): readonly PagePerformanceBudgetFailure[] {
	const failures: PagePerformanceBudgetFailure[] = [];
	for (const { route, samples } of routes) {
		let observedJsBytes = 0;
		let observedJsRequests = 0;
		for (const sample of samples) {
			if (sample.kind !== 'measured') continue;
			observedJsBytes = Math.max(observedJsBytes, sample.metrics.jsTransferBytes);
			observedJsRequests = Math.max(observedJsRequests, sample.metrics.jsRequestCount);
		}
		if (maxJsBytes !== undefined && observedJsBytes > maxJsBytes)
			failures.push({ route, observedJsBytes, maxJsBytes });
		if (maxJsRequests !== undefined && observedJsRequests > maxJsRequests)
			failures.push({ route, observedJsRequests, maxJsRequests });
	}
	return failures;
}

type PagePerformanceMetricName = (typeof pagePerformanceMetricNames)[number];
interface RoutePerformanceReport extends PagePerformanceRouteRuns {
	readonly summaries: Readonly<Partial<Record<PagePerformanceMetricName, SampleSummary>>>;
}

export interface PagePerformanceReport extends Budgets {
	readonly profile: PerformanceProfile;
	readonly mode: TargetMode;
	readonly host?: 'node' | 'cloudflare';
	readonly origin: string;
	readonly timestamp: string;
	readonly verdict: 'PASS' | 'FAIL';
	readonly budgetFailures: readonly PagePerformanceBudgetFailure[];
	readonly routes: readonly RoutePerformanceReport[];
}

export function buildPagePerformanceReport(
	options: Budgets & {
		readonly profile?: PerformanceProfile;
		readonly mode?: TargetMode;
		readonly host?: 'node' | 'cloudflare';
		readonly origin: string;
		readonly timestamp: string;
		readonly routes: readonly PagePerformanceRouteRuns[];
	},
): PagePerformanceReport {
	const routes = options.routes.map(({ route, samples: rawSamples }): RoutePerformanceReport => {
		const samples = rawSamples.map(projectPagePerformanceSample);
		const summaries: Partial<Record<PagePerformanceMetricName, SampleSummary>> = {};
		for (const metric of pagePerformanceMetricNames) {
			const summary = summarizeSamples(
				samples.flatMap((sample) => {
					const value = sample.kind === 'measured' ? sample.metrics[metric] : null;
					return typeof value === 'number' ? [value] : [];
				}),
			);
			if (summary !== null) summaries[metric] = summary;
		}
		return {
			route: options.mode === 'staging-authenticated' || options.host ? reportRoute(route) : route,
			samples,
			summaries,
		};
	});
	const budgetFailures = evaluatePerformanceBudgets(
		routes,
		options.maxJsBytes,
		options.maxJsRequests,
	);
	const allMeasured =
		routes.length > 0 &&
		routes.every(
			({ samples }) => samples.length > 0 && samples.every((sample) => sample.kind === 'measured'),
		);
	return {
		origin: options.host ?? (options.mode === 'staging-authenticated' ? 'staging' : options.origin),
		profile: options.profile ?? 'desktop',
		mode: options.mode ?? 'signed-out',
		...(options.host ? { host: options.host } : {}),
		...(options.maxJsRequests === undefined ? {} : { maxJsRequests: options.maxJsRequests }),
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
		if ('observedJsRequests' in failure) {
			lines.push(
				'  ' +
					failure.route +
					': ' +
					String(failure.observedJsRequests) +
					' JS requests exceeds ' +
					String(failure.maxJsRequests),
			);
			continue;
		}
		lines.push(
			`  ${failure.route}: ${String(failure.observedJsBytes)} JS bytes exceeds ${String(failure.maxJsBytes)}`,
		);
	}
	return `${lines.join('\n')}\n`;
}

const hostReportSchema = z.object({
	hosts: z
		.array(
			z.object({
				host: z.enum(['cloudflare', 'node']),
				profile: profileSchema.optional(),
				routes: z
					.array(z.object({ route: z.string(), sample: pagePerformanceSampleSchema }))
					.min(1),
			}),
		)
		.min(1),
});
const baselineSchema = z.object({
	profile: profileSchema.default('desktop'),
	routes: z
		.array(z.object({ route: z.string(), samples: z.array(pagePerformanceSampleSchema).min(1) }))
		.min(1),
});

export function localPerformanceReports(
	input: unknown,
	timestamp: string,
	budgets: Budgets = {},
): readonly PagePerformanceReport[] {
	const { hosts } = hostReportSchema.parse(input);
	return hosts.map(({ host, profile, routes }, index) => {
		// Before profile labels, the populated WAN case followed the complete Cloudflare route set.
		const legacyWan =
			host === 'cloudflare' &&
			index > 0 &&
			routes.length === 1 &&
			routes[0]?.route === '/approvals';
		return buildPagePerformanceReport({
			origin: host,
			host,
			timestamp,
			profile: profile ?? (legacyWan ? 'mobile-wan' : 'desktop'),
			mode: routes.some(({ route }) => route !== '/sign-in' && route !== '/api/auth/error')
				? 'staging-authenticated'
				: 'signed-out',
			routes: routes.map(({ route, sample }) => ({ route, samples: [sample] })),
			...(budgets.maxJsBytes === undefined ? {} : { maxJsBytes: budgets.maxJsBytes }),
			...(budgets.maxJsRequests === undefined ? {} : { maxJsRequests: budgets.maxJsRequests }),
		});
	});
}

export async function readPerformanceReports(
	file: string,
	kind: 'baseline' | 'local',
	budgets?: Budgets,
): Promise<readonly PagePerformanceReport[]> {
	const data: unknown = JSON.parse(await readFile(file, 'utf8'));
	const timestamp = new Date((await stat(file)).mtimeMs).toISOString();
	if (kind === 'baseline' && typeof data === 'object' && data !== null && 'routes' in data) {
		const { routes, profile } = baselineSchema.parse(data);
		return [buildPagePerformanceReport({ origin: 'baseline', routes, profile, timestamp })];
	}
	return localPerformanceReports(data, timestamp, budgets);
}

const columns = [
	['TTFB ms', 'htmlTtfbMs'],
	['Server-Timing ms', 'serverTimingTotalMs'],
	['FCP ms', 'firstContentfulPaintMs'],
	['LCP ms', 'largestContentfulPaintMs'],
	['CLS', 'cumulativeLayoutShift'],
	['TTUI ms', 'timeToUsefulInteractionMs'],
	['JS requests', 'jsRequestCount'],
	['JS transfer B', 'jsTransferBytes'],
	['JS decoded B', 'jsDecodedBytes'],
	['WS mint ms', 'wsMintDurationMs'],
	['WS open ms', 'wsOpenOffsetMs'],
] as const;

export function formatPerformanceMarkdown(
	report: PagePerformanceReport,
	baselines?: readonly PagePerformanceReport[],
): string {
	const baseline = baselines?.find(
		(candidate) =>
			candidate.profile === report.profile && (!candidate.host || candidate.host === report.host),
	);
	const label = [report.host, report.profile, report.verdict].filter(Boolean).join(' · ');
	const lines = [
		'### ' + label,
		'',
		baselines ? 'Median BEFORE → AFTER (Δ)' : 'Median per route',
		'',
		'| Route | ' + columns.map(([heading]) => heading).join(' | ') + ' |',
		'| --- |' + ' ---: |'.repeat(columns.length),
	];
	for (const { route, summaries } of report.routes) {
		const prior = baseline?.routes.find((candidate) => candidate.route === route);
		const cells = columns.map(([, key]) => {
			const digits = key === 'cumulativeLayoutShift' ? 4 : 1;
			const before = prior?.summaries[key]?.median;
			const after = summaries[key]?.median;
			const current = after?.toFixed(digits) ?? '—';
			if (!baselines) return current;
			const delta =
				before === undefined || after === undefined
					? ''
					: ' (' + (after > before ? '+' : '') + (after - before).toFixed(digits) + ')';
			return (before?.toFixed(digits) ?? '—') + ' → ' + current + delta;
		});
		lines.push('| ' + reportRoute(route) + ' | ' + cells.join(' | ') + ' |');
	}
	return lines.join('\n') + '\n\n';
}
