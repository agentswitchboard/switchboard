import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

import {
	isClosedSwitchboardActionName,
	validateSwitchboardSpec,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	consumeComposerJsonlStream,
	parseStrictJsonPatchLine,
} from '@agent-collaboration/switchboard-genui';
import type { Spec } from '@json-render/core';

import {
	resolveComposerModel,
	resolveComposerUpstreamUrl,
	type ComposerProxyEnv,
	type FetchLike,
} from '../upstream-client.js';
import { handleComposerProxyRequest } from '../worker.js';
import { GOLDEN_30_INTENTS, type GoldenEvalIntent } from './golden-30-intents.js';

export interface ComposerEvalIntentResult {
	readonly id: string;
	readonly category: GoldenEvalIntent['category'];
	readonly status: number;
	readonly firstPatchMs: number;
	readonly latencyMs: number;
	readonly zodValid: boolean;
	readonly closedActionAdherent: boolean;
	readonly zeroProseLeakage: boolean;
	readonly modeMatched: boolean;
	readonly failureReason?: string;
}

export const LANE_D_LATENCY_THRESHOLD_MS = 1200;

export interface ComposerEvalReport {
	readonly model: string;
	readonly upstreamUrl: string;
	readonly totalIntents: number;
	readonly passedIntents: number;
	readonly zodValidityRate: number;
	readonly closedActionAdherenceRate: number;
	readonly zeroProseLeakageRate: number;
	readonly p50FirstPatchMs: number;
	readonly p95FirstPatchMs: number;
	readonly p50LatencyMs: number;
	readonly p95LatencyMs: number;
	readonly firstPatchLatencyMet: boolean;
	readonly fullStreamLatencyMet: boolean;
	readonly qualityThresholdsMet: boolean;
	readonly thresholdsMet: boolean;
	readonly results: readonly ComposerEvalIntentResult[];
}

export interface RunComposerEvalOptions {
	readonly env: ComposerProxyEnv;
	readonly intents?: readonly GoldenEvalIntent[];
	readonly fetchImpl?: FetchLike;
	readonly now?: () => number;
}

function classifyCompiledSpecMode(spec: Spec): 'show' | 'propose' | 'clarify' {
	const elements = Object.values(spec.elements);
	if (elements.some((element) => element.type === 'EditableProposalCard')) {
		return 'propose';
	}
	if (elements.some((element) => element.type === 'ClarifyChoices')) {
		return 'clarify';
	}
	return 'show';
}

function checkAllActionsClosed(spec: Spec): boolean {
	for (const element of Object.values(spec.elements)) {
		for (const bindings of [element.on, element.watch]) {
			if (bindings === undefined) {
				continue;
			}
			for (const bindingOrList of Object.values(bindings)) {
				const list = Array.isArray(bindingOrList) ? bindingOrList : [bindingOrList];
				for (const item of list) {
					if (!isClosedSwitchboardActionName(item.action)) {
						return false;
					}
				}
			}
		}
	}
	return true;
}

function percentile(values: readonly number[], pct: number): number {
	if (values.length === 0) {
		return 0;
	}
	const sorted = [...values].toSorted((left, right) => left - right);
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(pct * sorted.length) - 1));
	return sorted[index] ?? 0;
}

interface StreamReadTiming {
	readonly ok: true;
	readonly bodyText: string;
	readonly firstPatchMs: number;
	readonly latencyMs: number;
}

interface StreamReadFailure {
	readonly ok: false;
	readonly firstPatchMs: number;
	readonly latencyMs: number;
	readonly message: string;
}

async function readStreamWithTiming(
	response: Response,
	startedAt: number,
	now: () => number,
): Promise<StreamReadTiming | StreamReadFailure> {
	const body = response.body;
	if (body === null) {
		const elapsed = Math.max(0, now() - startedAt);
		return { ok: true, bodyText: '', firstPatchMs: elapsed, latencyMs: elapsed };
	}

	const reader = body.getReader();
	const decoder = new TextDecoder();
	let firstPatchMs: number | null = null;
	let bodyText = '';

	const readNext = async (): Promise<void> => {
		const chunk = await reader.read();
		if (chunk.done) {
			bodyText += decoder.decode();
			return;
		}
		if (chunk.value.byteLength > 0 && firstPatchMs === null) {
			firstPatchMs = Math.max(0, now() - startedAt);
		}
		bodyText += decoder.decode(chunk.value, { stream: true });
		await readNext();
	};

	try {
		await readNext();
		const latencyMs = Math.max(0, now() - startedAt);
		return {
			ok: true,
			bodyText,
			firstPatchMs: firstPatchMs ?? latencyMs,
			latencyMs,
		};
	} catch (error) {
		const latencyMs = Math.max(0, now() - startedAt);
		return {
			ok: false,
			firstPatchMs: firstPatchMs ?? latencyMs,
			latencyMs,
			message: error instanceof Error ? error.message : 'Stream terminated with validation error.',
		};
	} finally {
		reader.releaseLock();
	}
}

async function evaluateOneIntent(
	intent: GoldenEvalIntent,
	options: RunComposerEvalOptions,
): Promise<ComposerEvalIntentResult> {
	const now = options.now ?? (() => performance.now());
	const startedAt = now();
	const request = new Request('https://composer-proxy.local/compose', {
		method: 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
		body: JSON.stringify(intent.request),
	});
	const response = await handleComposerProxyRequest(
		request,
		options.env,
		options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl },
	);

	if (response.status !== 200) {
		const rawErrorBody = await response.text();
		const elapsed = Math.max(0, now() - startedAt);
		return {
			id: intent.id,
			category: intent.category,
			status: response.status,
			firstPatchMs: elapsed,
			latencyMs: elapsed,
			zodValid: false,
			closedActionAdherent: true,
			zeroProseLeakage: true,
			modeMatched: false,
			failureReason: `HTTP ${String(response.status)}: ${rawErrorBody}`,
		};
	}

	const timedRead = await readStreamWithTiming(response, startedAt, now);
	if (!timedRead.ok) {
		return {
			id: intent.id,
			category: intent.category,
			status: response.status,
			firstPatchMs: timedRead.firstPatchMs,
			latencyMs: timedRead.latencyMs,
			zodValid: false,
			closedActionAdherent: true,
			zeroProseLeakage: true,
			modeMatched: false,
			failureReason: timedRead.message,
		};
	}

	const { bodyText, firstPatchMs, latencyMs } = timedRead;
	const rawLines = bodyText.split(/\r?\n/u).filter((line) => line.trim().length > 0);
	const zeroProseLeakage =
		rawLines.length > 0 &&
		rawLines.every((line) => parseStrictJsonPatchLine(line).kind === 'patch');

	async function* singleChunk(): AsyncGenerator<string> {
		yield bodyText;
	}

	const consumed = await consumeComposerJsonlStream({
		stream: singleChunk(),
		validateSpec: validateSwitchboardSpec,
	});

	if (consumed.kind !== 'complete') {
		return {
			id: intent.id,
			category: intent.category,
			status: response.status,
			firstPatchMs,
			latencyMs,
			zodValid: false,
			closedActionAdherent: true,
			zeroProseLeakage,
			modeMatched: false,
			failureReason: consumed.kind === 'error' ? consumed.error.message : 'aborted',
		};
	}

	const closedActionAdherent = checkAllActionsClosed(consumed.spec);
	const actualMode = classifyCompiledSpecMode(consumed.spec);
	const modeMatched = actualMode === intent.expectedMode;

	return {
		id: intent.id,
		category: intent.category,
		status: response.status,
		firstPatchMs,
		latencyMs,
		zodValid: true,
		closedActionAdherent,
		zeroProseLeakage,
		modeMatched,
		...(modeMatched ? {} : { failureReason: `Expected ${intent.expectedMode}, got ${actualMode}` }),
	};
}

export async function runComposerEvalSuite(
	options: RunComposerEvalOptions,
): Promise<ComposerEvalReport> {
	const intents = options.intents ?? GOLDEN_30_INTENTS;
	const results = await Promise.all(
		intents.map(async (intent) => await evaluateOneIntent(intent, options)),
	);
	const total = results.length;
	const zodValidCount = results.filter((item) => item.zodValid).length;
	const closedActionCount = results.filter((item) => item.closedActionAdherent).length;
	const zeroProseCount = results.filter((item) => item.zeroProseLeakage).length;
	const passedIntents = results.filter(
		(item) =>
			item.zodValid && item.closedActionAdherent && item.zeroProseLeakage && item.modeMatched,
	).length;

	const firstPatchLatencies = results.map((item) => item.firstPatchMs);
	const totalLatencies = results.map((item) => item.latencyMs);
	const p50FirstPatchMs = Number(percentile(firstPatchLatencies, 0.5).toFixed(2));
	const p95FirstPatchMs = Number(percentile(firstPatchLatencies, 0.95).toFixed(2));
	const p50LatencyMs = Number(percentile(totalLatencies, 0.5).toFixed(2));
	const p95LatencyMs = Number(percentile(totalLatencies, 0.95).toFixed(2));
	const zodValidityRate = total === 0 ? 0 : zodValidCount / total;
	const closedActionAdherenceRate = total === 0 ? 0 : closedActionCount / total;
	const zeroProseLeakageRate = total === 0 ? 0 : zeroProseCount / total;

	const qualityThresholdsMet =
		zodValidityRate >= 0.99 && closedActionAdherenceRate === 1 && zeroProseLeakageRate === 1;
	const firstPatchLatencyMet = p95FirstPatchMs < LANE_D_LATENCY_THRESHOLD_MS;
	const fullStreamLatencyMet = p95LatencyMs < LANE_D_LATENCY_THRESHOLD_MS;
	const thresholdsMet = qualityThresholdsMet && fullStreamLatencyMet;

	return {
		model: resolveComposerModel(options.env),
		upstreamUrl: resolveComposerUpstreamUrl(options.env),
		totalIntents: total,
		passedIntents,
		zodValidityRate,
		closedActionAdherenceRate,
		zeroProseLeakageRate,
		p50FirstPatchMs,
		p95FirstPatchMs,
		p50LatencyMs,
		p95LatencyMs,
		firstPatchLatencyMet,
		fullStreamLatencyMet,
		qualityThresholdsMet,
		thresholdsMet,
		results,
	};
}

export function formatComposerEvalMarkdown(report: ComposerEvalReport): string {
	return [
		`# Lane D 30-Intent Composer Eval Report`,
		'',
		`- **Model:** \`${report.model}\``,
		`- **Upstream:** \`${report.upstreamUrl}\``,
		`- **Passed intents:** ${String(report.passedIntents)} / ${String(report.totalIntents)}`,
		`- **Zod validity:** ${(report.zodValidityRate * 100).toFixed(2)}% (target >= 99%)`,
		`- **Closed-action adherence:** ${(report.closedActionAdherenceRate * 100).toFixed(2)}% (target 100%)`,
		`- **Zero prose leakage:** ${(report.zeroProseLeakageRate * 100).toFixed(2)}% (target 100%)`,
		`- **Quality thresholds met:** ${report.qualityThresholdsMet ? 'PASS' : 'FAIL'}`,
		`- **First-patch latency p50 / p95:** ${String(report.p50FirstPatchMs)}ms / ${String(report.p95FirstPatchMs)}ms (target < ${String(LANE_D_LATENCY_THRESHOLD_MS)}ms: ${report.firstPatchLatencyMet ? 'PASS' : 'FAIL'})`,
		`- **Total latency p50 / p95:** ${String(report.p50LatencyMs)}ms / ${String(report.p95LatencyMs)}ms (target < ${String(LANE_D_LATENCY_THRESHOLD_MS)}ms: ${report.fullStreamLatencyMet ? 'PASS' : 'FAIL'})`,
		`- **Thresholds met:** ${report.thresholdsMet ? 'PASS' : 'FAIL'}`,
	].join('\n');
}

async function main(): Promise<void> {
	const env: ComposerProxyEnv = {
		...(process.env.OPENROUTER_API_KEY === undefined
			? {}
			: { OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY }),
		...(process.env.CF_ACCOUNT_ID === undefined
			? {}
			: { CF_ACCOUNT_ID: process.env.CF_ACCOUNT_ID }),
		...(process.env.CF_AI_GATEWAY_ID === undefined
			? {}
			: { CF_AI_GATEWAY_ID: process.env.CF_AI_GATEWAY_ID }),
		...(process.env.CF_AIG_TOKEN === undefined ? {} : { CF_AIG_TOKEN: process.env.CF_AIG_TOKEN }),
		...(process.env.COMPOSER_UPSTREAM_URL === undefined
			? {}
			: { COMPOSER_UPSTREAM_URL: process.env.COMPOSER_UPSTREAM_URL }),
		...(process.env.COMPOSER_MODEL === undefined
			? {}
			: { COMPOSER_MODEL: process.env.COMPOSER_MODEL }),
	};
	const report = await runComposerEvalSuite({ env });
	process.stdout.write(
		`${formatComposerEvalMarkdown(report)}\n\n${JSON.stringify(report, null, 2)}\n`,
	);
	if (!report.thresholdsMet) {
		process.exitCode = 1;
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	await main();
}
