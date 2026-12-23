import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { z } from 'zod';

import type { PagePerformanceMetrics } from '../../packages/sign-in-test-support/src/test-fixtures/page-performance-observation.js';
import { reportRoute, type PagePerformanceReport } from './export-local-perf-report.js';

const gauges = [
	['ttfb_ms', 'htmlTtfbMs'],
	['server_timing_total_ms', 'serverTimingTotalMs'],
	['fcp_ms', 'firstContentfulPaintMs'],
	['lcp_ms', 'largestContentfulPaintMs'],
	['ttui_ms', 'timeToUsefulInteractionMs'],
	['cls', 'cumulativeLayoutShift'],
	['js_transfer_bytes', 'jsTransferBytes'],
	['js_decoded_bytes', 'jsDecodedBytes'],
	['js_request_count', 'jsRequestCount'],
	['ws_mint_duration_ms', 'wsMintDurationMs'],
	['ws_open_offset_ms', 'wsOpenOffsetMs'],
] as const satisfies readonly (readonly [string, keyof PagePerformanceMetrics])[];

interface OtlpAttribute {
	readonly key: string;
	readonly value: { intValue: string } | { stringValue: string };
}
interface OtlpSpan {
	readonly name: string;
	readonly kind: number;
	readonly traceId: string;
	readonly spanId: string;
	readonly parentSpanId?: string;
	readonly attributes?: readonly OtlpAttribute[];
	readonly startTimeUnixNano: string;
	readonly endTimeUnixNano: string;
}
function attributes(values: Readonly<Record<string, string | number>>): readonly OtlpAttribute[] {
	return Object.entries(values).map(([key, value]) => ({
		key,
		value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: value },
	}));
}

function waterfall(
	metrics: PagePerformanceMetrics,
	labels: ReturnType<typeof attributes>,
	at: (offset: number) => string,
): readonly OtlpSpan[] {
	const traceId = randomBytes(16).toString('hex');
	const rootId = randomBytes(8).toString('hex');
	const server = metrics.serverTimingTotalMs;
	const mintStart = metrics.wsMintStartOffsetMs;
	const mintDuration = metrics.wsMintDurationMs;
	// Milestones measure elapsed time from navigation. Only measured intervals have a later start.
	const phases = [
		['html.ttfb', 0, metrics.htmlTtfbMs],
		[
			'worker.server_timing',
			server === null ? 0 : Math.max(0, metrics.htmlTtfbMs - server),
			server === null ? null : Math.max(metrics.htmlTtfbMs, server),
		],
		['shell.mount', 0, metrics.shellMountedMs],
		[
			'ws.mint',
			mintStart,
			mintStart === null || mintDuration === null ? null : mintStart + mintDuration,
		],
		['ws.open', metrics.wsDialStartOffsetMs ?? 0, metrics.wsOpenOffsetMs],
		['approvals.waiting', 0, metrics.approvalsWaitingMs],
		['page.fcp', 0, metrics.firstContentfulPaintMs],
		['page.ttui', 0, metrics.timeToUsefulInteractionMs],
	] as const;
	let end = metrics.loadMs;
	const children = phases.flatMap(([name, startMs, endMs]) => {
		if (startMs === null || endMs === null || endMs < startMs) return [];
		end = Math.max(end, endMs);
		return [
			{
				name,
				kind: 1,
				traceId,
				spanId: randomBytes(8).toString('hex'),
				parentSpanId: rootId,
				startTimeUnixNano: at(startMs),
				endTimeUnixNano: at(endMs),
			},
		];
	});
	return [
		{
			name: 'page.startup',
			kind: 1,
			traceId,
			spanId: rootId,
			attributes: labels,
			startTimeUnixNano: at(0),
			endTimeUnixNano: at(end),
		},
		...children,
	];
}

function signals(
	report: PagePerformanceReport,
	version: string,
): { metrics: object; traces: object; logs: object } {
	const base = BigInt(Date.parse(report.timestamp)) * 1_000_000n;
	const at = (offset: number): string => String(base + BigInt(Math.round(offset * 1_000_000)));
	const { profile, verdict } = report;
	const host = report.host ?? 'remote';
	const resource = {
		attributes: attributes({
			'service.name': 'switchboard-page-perf',
			'service.version': version,
			'dev.runtime.flavor': profile,
			'dev.target.mode': report.mode,
		}),
	};
	const scope = { name: 'switchboard-page-perf' };
	const measured = report.routes.flatMap(({ route, samples }) => {
		const labels = attributes({ route: reportRoute(route), profile, verdict, host });
		return samples.flatMap((sample) =>
			sample.kind === 'measured' ? [{ labels, metrics: sample.metrics }] : [],
		);
	});
	const metricSeries = gauges.flatMap(([suffix, key]) => {
		const dataPoints = measured.flatMap(({ labels, metrics }) => {
			const value = metrics[key];
			return value === null
				? []
				: [{ attributes: labels, asDouble: value, timeUnixNano: at(metrics.loadMs) }];
		});
		return dataPoints.length ? [{ name: 'switchboard_page_' + suffix, gauge: { dataPoints } }] : [];
	});
	const spans = measured.flatMap(({ labels, metrics }) => waterfall(metrics, labels, at));
	const logRecords = [
		{
			timeUnixNano: at(0),
			severityNumber: 9,
			severityText: 'INFO',
			body: { stringValue: 'page-performance' },
			attributes: attributes({
				verdict,
				profile,
				host,
				route_count: report.routes.length,
				budget_failure_count: report.budgetFailures.length,
			}),
		},
	];
	return {
		metrics: { resource, scopeMetrics: [{ scope, metrics: metricSeries }] },
		traces: { resource, scopeSpans: [{ scope, spans }] },
		logs: { resource, scopeLogs: [{ scope, logRecords }] },
	};
}

export async function exportPerformanceReports(
	reports: readonly PagePerformanceReport[],
	endpoint: string,
): Promise<void> {
	try {
		const timestamped = reports.filter((report) => !Number.isNaN(Date.parse(report.timestamp)));
		if (timestamped.length === 0) {
			process.stderr.write('OTLP export skipped (timestamp unavailable)\n');
			return;
		}
		const url = new URL(endpoint);
		if (
			!['http:', 'https:'].includes(url.protocol) ||
			url.username ||
			url.password ||
			url.search ||
			url.hash
		)
			throw new Error('Invalid endpoint');
		const manifest: unknown = JSON.parse(
			await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
		);
		const { version } = z.object({ version: z.string() }).parse(manifest);
		const payloads = timestamped.map((report) => signals(report, version));
		const bodies = {
			metrics: { resourceMetrics: payloads.map((item) => item.metrics) },
			traces: { resourceSpans: payloads.map((item) => item.traces) },
			logs: { resourceLogs: payloads.map((item) => item.logs) },
		};
		const results = await Promise.allSettled(
			Object.entries(bodies).map(async ([signal, body]) => {
				const response = await fetch(url.href.replace(/\/+$/u, '') + '/v1/' + signal, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					redirect: 'error',
					signal: AbortSignal.timeout(3000),
					body: JSON.stringify(body),
				});
				await response.body?.cancel();
				return response.ok;
			}),
		);
		if (results.every((result) => result.status === 'fulfilled' && result.value)) return;
	} catch {
		// Transport diagnostics can contain private endpoints or request data.
	}
	process.stderr.write('OTLP export skipped (collector unavailable)\n');
}
