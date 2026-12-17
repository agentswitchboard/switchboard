import {
	SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA,
	SwitchboardTaskProviderEnvelopeSchema,
	type ComposerTaskRequest,
	type SwitchboardTaskProviderEnvelope,
	SWITCHBOARD_CARD_DECLARATIONS,
	SwitchboardTaskStreamFrameSchema,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	createTaskStreamAssembler,
	parseStrictNdjsonFrame,
} from '@agent-collaboration/switchboard-genui';
import { z } from 'zod';

import { buildComposerTaskSystemPrompt, buildComposerTaskUserPrompt } from './prompt-catalog.js';
import {
	createStreamingComposedViewEmitter,
	type StreamingEmitterBudgets,
	type UpstreamComposeFailure,
	type UpstreamErrorCode,
} from './streaming-json-emitter.js';
import { createContentDeltaSource, type UpstreamTransportBudgets } from './upstream-sse-reader.js';

export type { UpstreamComposeFailure, UpstreamErrorCode };

z.config({ jitless: true });

export const DEFAULT_COMPOSER_MODEL = 'anthropic/claude-haiku-5.5';
export const DEFAULT_COMPOSER_MAX_TOKENS = 2048;
export const DEFAULT_OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';

export interface ComposerProxyEnv {
	readonly OPENROUTER_API_KEY?: string;
	readonly CF_ACCOUNT_ID?: string;
	readonly CF_AI_GATEWAY_ID?: string;
	readonly CF_AIG_TOKEN?: string;
	readonly COMPOSER_UPSTREAM_URL?: string;
	readonly COMPOSER_MODEL?: string;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Resolves the OpenAI-compatible upstream URL per D6:
 * 1. Cloudflare AI Gateway + OpenRouter when `CF_ACCOUNT_ID` and `CF_AI_GATEWAY_ID` are set.
 * 2. Explicit `COMPOSER_UPSTREAM_URL` override when provided.
 * 3. Direct OpenRouter chat completions URL for local Lane D evals without a Gateway ID.
 */
export function resolveComposerUpstreamUrl(env: ComposerProxyEnv): string {
	const accountId = env.CF_ACCOUNT_ID?.trim() ?? '';
	const gatewayId = env.CF_AI_GATEWAY_ID?.trim() ?? '';
	if (accountId.length > 0 && gatewayId.length > 0) {
		return `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(accountId)}/${encodeURIComponent(gatewayId)}/openrouter/v1/chat/completions`;
	}
	const explicitUrl = env.COMPOSER_UPSTREAM_URL?.trim() ?? '';
	if (explicitUrl.length > 0) {
		return explicitUrl;
	}
	return DEFAULT_OPENROUTER_CHAT_URL;
}

export function resolveComposerModel(env: ComposerProxyEnv): string {
	const configured = env.COMPOSER_MODEL?.trim() ?? '';
	return configured.length > 0 ? configured : DEFAULT_COMPOSER_MODEL;
}

export type UpstreamComposeResult =
	| {
			readonly ok: true;
			readonly lines: readonly string[];
			readonly view: SwitchboardTaskProviderEnvelope;
	  }
	| UpstreamComposeFailure;

export type UpstreamStreamOpenResult =
	| {
			readonly ok: true;
			readonly stream: ReadableStream<Uint8Array>;
	  }
	| UpstreamComposeFailure;

export interface UpstreamSystemPromptTextBlock {
	readonly type: 'text';
	readonly text: string;
	readonly cache_control: { readonly type: 'ephemeral' };
}

export type UpstreamChatMessage =
	| {
			readonly role: 'system';
			readonly content: string | readonly [UpstreamSystemPromptTextBlock];
	  }
	| {
			readonly role: 'user' | 'assistant';
			readonly content: string;
	  };

export interface UpstreamChatResponseFormat {
	readonly type: 'json_schema';
	readonly json_schema: {
		readonly name: 'switchboard_composed_view';
		readonly strict: true;
		readonly schema: Readonly<Record<string, unknown>>;
	};
}

export interface UpstreamChatRequestBody {
	readonly model: string;
	readonly stream: true;
	readonly temperature?: 0;
	readonly max_tokens: number;
	readonly reasoning: { readonly enabled: false };
	readonly response_format: UpstreamChatResponseFormat;
	readonly provider: { readonly require_parameters: true };
	readonly messages: readonly [
		Extract<UpstreamChatMessage, { readonly role: 'system' }>,
		...{ readonly role: 'user' | 'assistant'; readonly content: string }[],
		{ readonly role: 'user'; readonly content: string },
	];
}

const systemPrompt = buildComposerTaskSystemPrompt(SWITCHBOARD_CARD_DECLARATIONS);

export function buildUpstreamTaskChatRequestBody(
	request: ComposerTaskRequest,
	model: string,
): UpstreamChatRequestBody {
	const isAnthropicModel = model.startsWith('anthropic/');
	const systemMessage: Extract<UpstreamChatMessage, { readonly role: 'system' }> = isAnthropicModel
		? {
				role: 'system',
				content: [
					{
						type: 'text',
						text: systemPrompt,
						cache_control: { type: 'ephemeral' },
					},
				],
			}
		: {
				role: 'system',
				content: systemPrompt,
			};

	return {
		model,
		stream: true,
		// Omit `temperature` for Anthropic models because OpenRouter `anthropic/claude-haiku-5.5`
		// does not advertise `temperature` in `supported_parameters` under `require_parameters: true`.
		...(isAnthropicModel ? {} : { temperature: 0 as const }),
		max_tokens: DEFAULT_COMPOSER_MAX_TOKENS,
		reasoning: { enabled: false },
		response_format: {
			type: 'json_schema',
			json_schema: {
				name: 'switchboard_composed_view',
				strict: true,
				schema: SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA,
			},
		},
		provider: { require_parameters: true },
		messages: [
			systemMessage,
			...request.task.turns.flatMap(
				(turn) =>
					[
						{ role: 'user', content: turn.ask },
						{ role: 'assistant', content: turn.replyText },
					] as const,
			),
			{
				role: 'user',
				content: buildComposerTaskUserPrompt(request),
			},
		],
	};
}

export interface RequestValidatedComposerOptions {
	readonly request: ComposerTaskRequest;
	readonly env: ComposerProxyEnv;
	readonly fetchImpl?: FetchLike;
	readonly signal?: AbortSignal;
	readonly transportBudgets?: UpstreamTransportBudgets;
	readonly emitterBudgets?: StreamingEmitterBudgets;
}

async function fetchUpstreamResponse(
	options: RequestValidatedComposerOptions,
): Promise<{ readonly ok: true; readonly response: Response } | UpstreamComposeFailure> {
	const apiKey = options.env.OPENROUTER_API_KEY?.trim() ?? '';
	const upstreamUrl = resolveComposerUpstreamUrl(options.env);
	const model = resolveComposerModel(options.env);
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;

	const headers = new Headers({
		'content-type': 'application/json',
		accept: 'text/event-stream, application/json',
		authorization: `Bearer ${apiKey}`,
	});
	const aigToken = options.env.CF_AIG_TOKEN?.trim() ?? '';
	if (aigToken.length > 0) {
		headers.set('cf-aig-authorization', `Bearer ${aigToken}`);
	}

	const upstreamBody = JSON.stringify(buildUpstreamTaskChatRequestBody(options.request, model));

	let upstreamResponse: Response;
	try {
		upstreamResponse = await fetchImpl(upstreamUrl, {
			method: 'POST',
			headers,
			body: upstreamBody,
			...(options.signal === undefined ? {} : { signal: options.signal }),
		});
	} catch {
		return {
			ok: false,
			status: 502,
			code: 'upstream-http-error',
			message: 'Upstream LLM request failed.',
		};
	}

	if (!upstreamResponse.ok) {
		return {
			ok: false,
			status: 502,
			code: 'upstream-http-error',
			message: `Upstream LLM returned HTTP ${String(upstreamResponse.status)}.`,
		};
	}

	return { ok: true, response: upstreamResponse };
}

/**
 * Opens a progressive typed NDJSON `ReadableStream<Uint8Array>` of task frames
 * from an upstream constrained-JSON SSE response. Requires explicit upstream terminal completion
 * (`[DONE]` or `finish_reason: "stop"`), enforces transport & scanner budgets, fails closed with
 * HTTP 502 metadata before first byte, and verifies canonical deep equality before emitting `done`.
 */
export async function openValidatedComposerStreamFromUpstream(
	options: RequestValidatedComposerOptions,
): Promise<UpstreamStreamOpenResult> {
	const fetched = await fetchUpstreamResponse(options);
	if (!fetched.ok) {
		return fetched;
	}

	const source = createContentDeltaSource(fetched.response, options.transportBudgets);
	const emitter = createStreamingComposedViewEmitter(options.emitterBudgets, options.request);
	const pendingLines: string[] = [];
	let sourceCompleted = false;
	let finishedStream = false;

	const readUntilReadyOrEnd = async (): Promise<UpstreamComposeFailure | null> => {
		if (pendingLines.length > 0 || sourceCompleted) {
			return null;
		}
		const step = await source.nextStep().catch((): UpstreamComposeFailure => ({
			ok: false,
			status: 502,
			code: 'upstream-http-error',
			message: 'Upstream LLM request failed.',
		}));
		if ('ok' in step) {
			return step;
		}
		if (step.kind === 'complete') {
			sourceCompleted = true;
			const finalResult = emitter.finish();
			if (!finalResult.ok) {
				return finalResult;
			}
			finishedStream = true;
			pendingLines.push(...finalResult.lines);
			return null;
		}
		const pushed = emitter.pushDelta(step.text);
		if (!pushed.ok) {
			return pushed;
		}
		if (pushed.lines.length > 0) {
			pendingLines.push(...pushed.lines);
			return null;
		}
		return await readUntilReadyOrEnd();
	};

	const initialFailure = await readUntilReadyOrEnd();
	if (initialFailure !== null) {
		await source.cancel();
		return initialFailure;
	}
	if (pendingLines.length === 0) {
		await source.cancel();
		return {
			ok: false,
			status: 502,
			code: 'upstream-empty',
			message: 'Upstream LLM returned an empty response.',
		};
	}

	const encoder = new TextEncoder();
	class UpstreamStreamFailureError extends Error {
		readonly code: UpstreamComposeFailure['code'];
		readonly issues: readonly string[] | undefined;

		constructor(failure: UpstreamComposeFailure) {
			super(failure.message);
			this.code = failure.code;
			this.issues = failure.issues;
		}
	}

	const stream = new ReadableStream<Uint8Array>({
		async pull(controller): Promise<void> {
			if (pendingLines.length === 0 && !sourceCompleted) {
				const stepFailure = await readUntilReadyOrEnd();
				if (stepFailure !== null) {
					await source.cancel();
					controller.error(new UpstreamStreamFailureError(stepFailure));
					return;
				}
			}

			const nextLine = pendingLines.shift();
			if (nextLine !== undefined) {
				controller.enqueue(encoder.encode(`${nextLine}\n`));
				return;
			}

			if (!finishedStream) {
				const finalResult = emitter.finish();
				if (!finalResult.ok) {
					controller.error(new UpstreamStreamFailureError(finalResult));
					return;
				}
				finishedStream = true;
				pendingLines.push(...finalResult.lines);
				const finalLine = pendingLines.shift();
				if (finalLine !== undefined) {
					controller.enqueue(encoder.encode(`${finalLine}\n`));
					return;
				}
			}
			controller.close();
		},
		async cancel(): Promise<void> {
			await source.cancel();
		},
	});

	return { ok: true, stream };
}

/**
 * Buffered helper returning all validated typed NDJSON lines and the assembled `SwitchboardTaskProviderEnvelope`.
 */
export async function requestValidatedComposedViewFromUpstream(
	options: RequestValidatedComposerOptions,
): Promise<UpstreamComposeResult> {
	const opened = await openValidatedComposerStreamFromUpstream(options);
	if (!opened.ok) {
		return opened;
	}

	const assembler = createTaskStreamAssembler<string, string, unknown, string>(
		options.request.task.draft !== null,
	);
	const reader = opened.stream.getReader();
	const decoder = new TextDecoder();
	const lines: string[] = [];

	const readAll = async (): Promise<void> => {
		const chunk = await reader.read();
		if (chunk.done) {
			return;
		}
		const text = decoder.decode(chunk.value, { stream: true });
		for (const line of text.split(/\r?\n/u)) {
			const trimmed = line.trim();
			if (trimmed.length === 0) {
				continue;
			}
			const parsed = parseStrictNdjsonFrame(trimmed, SwitchboardTaskStreamFrameSchema);
			if (parsed.kind !== 'frame') throw new Error('Invalid task stream frame.');
			const applied = assembler.applyFrame(parsed.frame);
			if (!applied.ok) throw new Error(applied.error.message);
			lines.push(trimmed);
		}
		await readAll();
	};

	try {
		await readAll();
	} catch (error) {
		const structuredCode =
			error instanceof Error &&
			'code' in error &&
			typeof error.code === 'string' &&
			(error.code === 'upstream-http-error' ||
				error.code === 'upstream-empty' ||
				error.code === 'upstream-incomplete' ||
				error.code === 'prose-rejected' ||
				error.code === 'invalid-json' ||
				error.code === 'budget-exceeded' ||
				error.code === 'view-rejected')
				? error.code
				: 'view-rejected';
		return {
			ok: false,
			status: 502,
			code: structuredCode,
			message:
				structuredCode === 'upstream-http-error'
					? 'Upstream LLM request failed.'
					: 'Stream validation failed.',
		};
	} finally {
		reader.releaseLock();
	}

	const answer = assembler.completedAnswer();
	if (answer === null)
		return { ok: false, status: 502, code: 'upstream-incomplete', message: 'Missing done frame.' };
	const view = SwitchboardTaskProviderEnvelopeSchema.safeParse({
		mode: answer.mode,
		drawerSize: answer.drawerSize,
		reply: answer.replyText,
		proposeCard: answer.proposedCard,
		fills: answer.fills,
		sections: answer.sections,
		viewActions: answer.viewActions,
	});
	if (!view.success)
		return { ok: false, status: 502, code: 'view-rejected', message: 'Invalid task answer.' };
	return { ok: true, lines, view: view.data };
}
