import {
	validateSwitchboardSpec,
	type ComposerProxyRequest,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import { createValidatedJsonlStreamCompiler } from '@agent-collaboration/switchboard-genui';
import type { Spec } from '@json-render/core';
import { z } from 'zod';

import {
	applyValidatedPatchLine,
	type UpstreamComposeFailure,
	type UpstreamErrorCode,
} from './patch-frame-validator.js';
import { buildComposerSystemPrompt, buildComposerUserPrompt } from './prompt-catalog.js';

export type { UpstreamComposeFailure, UpstreamErrorCode };

z.config({ jitless: true });

export const DEFAULT_COMPOSER_MODEL = 'anthropic/claude-haiku-5.5';
export const DEFAULT_COMPOSER_MAX_TOKENS = 1024;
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

const openAiSseChunkSchema = z.object({
	choices: z
		.array(
			z.object({
				delta: z
					.object({
						content: z.string().nullable().optional(),
					})
					.optional(),
				message: z
					.object({
						content: z.string().nullable().optional(),
					})
					.optional(),
			}),
		)
		.optional(),
});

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
			readonly spec: Spec;
	  }
	| UpstreamComposeFailure;

export type UpstreamStreamOpenResult =
	| {
			readonly ok: true;
			readonly stream: ReadableStream<Uint8Array>;
	  }
	| UpstreamComposeFailure;

function extractContentFromOpenAiJson(rawJson: string): string | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return null;
	}
	const result = openAiSseChunkSchema.safeParse(parsed);
	if (!result.success) {
		return null;
	}
	const choice = result.data.choices?.[0];
	const deltaContent = choice?.delta?.content;
	if (typeof deltaContent === 'string') {
		return deltaContent;
	}
	const messageContent = choice?.message?.content;
	if (typeof messageContent === 'string') {
		return messageContent;
	}
	return '';
}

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
			readonly role: 'user';
			readonly content: string;
	  };

export interface UpstreamChatRequestBody {
	readonly model: string;
	readonly stream: true;
	readonly temperature: 0;
	readonly max_tokens: number;
	readonly reasoning: { readonly enabled: false };
	readonly messages: readonly [
		Extract<UpstreamChatMessage, { readonly role: 'system' }>,
		Extract<UpstreamChatMessage, { readonly role: 'user' }>,
	];
}

export function buildUpstreamChatRequestBody(
	request: ComposerProxyRequest,
	model: string,
): UpstreamChatRequestBody {
	const systemPrompt = buildComposerSystemPrompt();
	const systemMessage: Extract<UpstreamChatMessage, { readonly role: 'system' }> = model.startsWith(
		'anthropic/',
	)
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
		temperature: 0,
		max_tokens: DEFAULT_COMPOSER_MAX_TOKENS,
		reasoning: { enabled: false },
		messages: [
			systemMessage,
			{
				role: 'user',
				content: buildComposerUserPrompt(request),
			},
		],
	};
}

export interface RequestValidatedPatchesOptions {
	readonly request: ComposerProxyRequest;
	readonly env: ComposerProxyEnv;
	readonly fetchImpl?: FetchLike;
	readonly signal?: AbortSignal;
}

async function fetchUpstreamResponse(
	options: RequestValidatedPatchesOptions,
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

	const upstreamBody = JSON.stringify(buildUpstreamChatRequestBody(options.request, model));

	let upstreamResponse: Response;
	try {
		upstreamResponse = await fetchImpl(upstreamUrl, {
			method: 'POST',
			headers,
			body: upstreamBody,
			...(options.signal === undefined ? {} : { signal: options.signal }),
		});
	} catch (error) {
		return {
			ok: false,
			status: 502,
			code: 'upstream-http-error',
			message: error instanceof Error ? error.message : 'Upstream LLM request failed.',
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

interface ContentDeltaSource {
	readonly nextDelta: () => Promise<string | null>;
	readonly cancel: () => Promise<void>;
}

function createContentDeltaSource(response: Response): ContentDeltaSource {
	const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
	if (contentType.includes('application/json') || contentType.includes('application/x-ndjson')) {
		let delivered = false;
		return {
			nextDelta: async (): Promise<string | null> => {
				if (delivered) {
					return null;
				}
				delivered = true;
				const rawBody = await response.text();
				if (contentType.includes('application/json')) {
					return extractContentFromOpenAiJson(rawBody) ?? '';
				}
				return rawBody;
			},
			cancel: async (): Promise<void> => {},
		};
	}

	const body = response.body;
	if (body === null) {
		return {
			nextDelta: async (): Promise<string | null> => null,
			cancel: async (): Promise<void> => {},
		};
	}

	const reader = body.getReader();
	const decoder = new TextDecoder();
	let sseBuffer = '';
	let done = false;

	const extractSseDelta = (text: string, flush: boolean): string => {
		sseBuffer += text;
		const lines = sseBuffer.split(/\r?\n/u);
		sseBuffer = flush ? '' : (lines.pop() ?? '');
		let deltaText = '';
		for (const line of lines) {
			const trimmed = line.trim();
			if (!trimmed.startsWith('data:')) {
				continue;
			}
			const payload = trimmed.slice('data:'.length).trim();
			if (payload.length === 0 || payload === '[DONE]') {
				continue;
			}
			const delta = extractContentFromOpenAiJson(payload);
			if (delta !== null) {
				deltaText += delta;
			}
		}
		return deltaText;
	};

	const readNextNonEmptyDelta = async (): Promise<string | null> => {
		if (done) {
			return null;
		}
		const chunk = await reader.read();
		if (chunk.done) {
			done = true;
			reader.releaseLock();
			const remaining = decoder.decode();
			const flushed = extractSseDelta(remaining, true);
			return flushed.length > 0 ? flushed : null;
		}
		const decoded = decoder.decode(chunk.value, { stream: true });
		const delta = extractSseDelta(decoded, false);
		if (delta.length > 0) {
			return delta;
		}
		return await readNextNonEmptyDelta();
	};

	return {
		nextDelta: readNextNonEmptyDelta,
		cancel: async (): Promise<void> => {
			if (!done) {
				done = true;
				try {
					await reader.cancel();
				} catch {
					// Reader already closed.
				}
			}
		},
	};
}

/**
 * Opens a progressive RFC 6902 JSONL `ReadableStream<Uint8Array>` from OpenRouter SSE.
 * Validates each newline-terminated line incrementally before emitting it, returns HTTP 502
 * metadata if an error or prose occurs before the first valid line is emitted, and validates
 * the final compiled spec against `validateSwitchboardSpec` before closing the stream.
 */
export async function openValidatedPatchStreamFromUpstream(
	options: RequestValidatedPatchesOptions,
): Promise<UpstreamStreamOpenResult> {
	const fetched = await fetchUpstreamResponse(options);
	if (!fetched.ok) {
		return fetched;
	}

	const source = createContentDeltaSource(fetched.response);
	const compiler = createValidatedJsonlStreamCompiler();
	const pendingValidatedLines: string[] = [];
	let contentBuffer = '';
	let sourceExhausted = false;

	const drainAvailableLines = (flushTrailing: boolean): UpstreamComposeFailure | null => {
		const rawLines = contentBuffer.split(/\r?\n/u);
		contentBuffer = flushTrailing ? '' : (rawLines.pop() ?? '');
		for (const rawLine of rawLines) {
			const applied = applyValidatedPatchLine(compiler, rawLine);
			if ('ok' in applied) {
				return applied;
			}
			if (applied.kind === 'line') {
				pendingValidatedLines.push(applied.line);
			}
		}
		return null;
	};

	const readUntilReadyOrEnd = async (): Promise<UpstreamComposeFailure | null> => {
		if (pendingValidatedLines.length > 0 || sourceExhausted) {
			return null;
		}
		const delta = await source.nextDelta();
		if (delta === null) {
			sourceExhausted = true;
			return drainAvailableLines(true);
		}
		contentBuffer += delta;
		const failure = drainAvailableLines(false);
		if (failure !== null) {
			return failure;
		}
		if (pendingValidatedLines.length > 0) {
			return null;
		}
		return await readUntilReadyOrEnd();
	};

	const initialFailure = await readUntilReadyOrEnd();
	if (initialFailure !== null) {
		await source.cancel();
		return initialFailure;
	}
	if (pendingValidatedLines.length === 0) {
		await source.cancel();
		return {
			ok: false,
			status: 502,
			code: 'upstream-empty',
			message: 'Upstream LLM returned an empty response.',
		};
	}

	if (sourceExhausted) {
		const finished = compiler.finish(validateSwitchboardSpec);
		if (finished.kind === 'error') {
			return {
				ok: false,
				status: 502,
				code: finished.error.code === 'empty-stream' ? 'upstream-empty' : 'spec-rejected',
				message: finished.error.message,
				...(finished.error.issues === undefined ? {} : { issues: finished.error.issues }),
			};
		}
	}

	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller): Promise<void> {
			if (pendingValidatedLines.length === 0 && !sourceExhausted) {
				const stepFailure = await readUntilReadyOrEnd();
				if (stepFailure !== null) {
					await source.cancel();
					controller.error(new Error(stepFailure.message));
					return;
				}
			}

			const nextLine = pendingValidatedLines.shift();
			if (nextLine !== undefined) {
				controller.enqueue(encoder.encode(`${nextLine}\n`));
				return;
			}

			const finished = compiler.finish(validateSwitchboardSpec);
			if (finished.kind === 'error') {
				controller.error(new Error(finished.error.message));
				return;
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
 * Buffered helper returning all validated RFC 6902 JSONL lines and the compiled `Spec`.
 */
export async function requestValidatedPatchesFromUpstream(
	options: RequestValidatedPatchesOptions,
): Promise<UpstreamComposeResult> {
	const opened = await openValidatedPatchStreamFromUpstream(options);
	if (!opened.ok) {
		return opened;
	}

	const compiler = createValidatedJsonlStreamCompiler();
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
			compiler.pushChunk(`${trimmed}\n`);
			lines.push(trimmed);
		}
		await readAll();
	};

	try {
		await readAll();
	} catch (error) {
		return {
			ok: false,
			status: 502,
			code: 'spec-rejected',
			message: error instanceof Error ? error.message : 'Stream validation failed.',
		};
	} finally {
		reader.releaseLock();
	}

	const finished = compiler.finish(validateSwitchboardSpec);
	if (finished.kind === 'error') {
		return {
			ok: false,
			status: 502,
			code: finished.error.code === 'empty-stream' ? 'upstream-empty' : 'spec-rejected',
			message: finished.error.message,
			...(finished.error.issues === undefined ? {} : { issues: finished.error.issues }),
		};
	}

	return { ok: true, lines, spec: finished.spec };
}
