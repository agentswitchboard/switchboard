import { z } from 'zod';

import type { UpstreamComposeFailure } from './streaming-json-emitter.js';

z.config({ jitless: true });

export const MAX_UPSTREAM_RESPONSE_BYTES = 512 * 1024;
export const MAX_SSE_LINE_BYTES = 64 * 1024;

export interface UpstreamTransportBudgets {
	readonly maxResponseBytes?: number;
	readonly maxSseLineBytes?: number;
}

const upstreamErrorObjectSchema = z.union([
	z.string(),
	z.object({
		message: z.string().optional(),
		code: z.union([z.string(), z.number()]).optional(),
	}),
]);

const openAiSseChunkSchema = z.object({
	error: upstreamErrorObjectSchema.optional(),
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
				finish_reason: z.string().nullable().optional(),
			}),
		)
		.optional(),
});

export type UpstreamReadStep =
	| { readonly kind: 'delta'; readonly text: string }
	| { readonly kind: 'complete' }
	| UpstreamComposeFailure;

export interface ContentDeltaSource {
	readonly nextStep: () => Promise<UpstreamReadStep>;
	readonly cancel: () => Promise<void>;
}

const utf8Encoder = new TextEncoder();

function makeTransportFailure(
	code: UpstreamComposeFailure['code'],
	message: string,
): UpstreamComposeFailure {
	return { ok: false, status: 502, code, message };
}

function formatUpstreamError(errorValue: z.infer<typeof upstreamErrorObjectSchema>): string {
	if (typeof errorValue === 'string') {
		return errorValue.trim() || 'Upstream LLM returned an error event.';
	}
	return errorValue.message?.trim() || 'Upstream LLM returned an error event.';
}

type ParsedSseEvent =
	| {
			readonly kind: 'ok';
			readonly content: string;
			readonly finishReason: string | null;
	  }
	| UpstreamComposeFailure;

function parseOpenAiPayloadJson(rawJson: string): ParsedSseEvent {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return makeTransportFailure('invalid-json', 'Malformed JSON event in upstream LLM response.');
	}
	const result = openAiSseChunkSchema.safeParse(parsed);
	if (!result.success) {
		return makeTransportFailure(
			'invalid-json',
			'Upstream LLM event did not match OpenAI/OpenRouter response shape.',
		);
	}
	if (result.data.error !== undefined) {
		return makeTransportFailure('upstream-http-error', formatUpstreamError(result.data.error));
	}
	const choice = result.data.choices?.[0];
	const rawFinishReason = choice?.finish_reason;
	if (typeof rawFinishReason === 'string' && rawFinishReason.trim().length === 0) {
		return makeTransportFailure(
			'upstream-incomplete',
			'Upstream LLM terminated with an empty finish_reason.',
		);
	}
	const finishReason = typeof rawFinishReason === 'string' ? rawFinishReason : null;
	if (finishReason !== null && finishReason !== 'stop') {
		return makeTransportFailure(
			'upstream-incomplete',
			`Upstream LLM terminated abnormally with finish_reason "${finishReason}".`,
		);
	}
	const deltaContent = choice?.delta?.content;
	if (typeof deltaContent === 'string') {
		return { kind: 'ok', content: deltaContent, finishReason };
	}
	const messageContent = choice?.message?.content;
	if (typeof messageContent === 'string') {
		return { kind: 'ok', content: messageContent, finishReason };
	}
	return { kind: 'ok', content: '', finishReason };
}

async function readBoundedResponseText(
	response: Response,
	maxBytes: number,
): Promise<{ readonly ok: true; readonly text: string } | UpstreamComposeFailure> {
	const body = response.body;
	if (body === null) {
		return { ok: true, text: '' };
	}
	const reader = body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let totalBytes = 0;
	let text = '';

	const readNext = async (): Promise<
		{ readonly ok: true; readonly text: string } | UpstreamComposeFailure
	> => {
		const chunk = await reader.read();
		if (chunk.done) {
			try {
				text += decoder.decode();
			} catch {
				reader.releaseLock();
				return makeTransportFailure(
					'invalid-json',
					'Upstream JSON response contained invalid UTF-8 bytes.',
				);
			}
			reader.releaseLock();
			return { ok: true, text };
		}
		totalBytes += chunk.value.byteLength;
		if (totalBytes > maxBytes) {
			await reader.cancel().catch(() => {});
			return makeTransportFailure(
				'budget-exceeded',
				`Upstream response exceeded ${String(maxBytes)} byte budget.`,
			);
		}
		try {
			text += decoder.decode(chunk.value, { stream: true });
		} catch {
			await reader.cancel().catch(() => {});
			return makeTransportFailure(
				'invalid-json',
				'Upstream JSON response contained invalid UTF-8 bytes.',
			);
		}
		return await readNext();
	};

	return await readNext();
}

/**
 * Explicit bounded SSE / JSON reader (P1-4 + P1-5):
 * - Enforces max response byte budget and max SSE line byte budget before buffering.
 * - Immediately finishes on `[DONE]` without hanging for transport close.
 * - Rejects malformed SSE `data:` JSON, provider `error` objects, non-`"stop"` `finish_reason`,
 *   and premature transport EOF lacking `[DONE]` or `finish_reason: "stop"`.
 */
export function createContentDeltaSource(
	response: Response,
	budgets: UpstreamTransportBudgets = {},
): ContentDeltaSource {
	const maxResponseBytes = budgets.maxResponseBytes ?? MAX_UPSTREAM_RESPONSE_BYTES;
	const maxSseLineBytes = budgets.maxSseLineBytes ?? MAX_SSE_LINE_BYTES;
	const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';

	if (contentType.includes('application/json')) {
		let state: 'initial' | 'emitted' | 'done' = 'initial';
		return {
			nextStep: async (): Promise<UpstreamReadStep> => {
				if (state === 'done') return { kind: 'complete' };
				if (state === 'emitted') {
					state = 'done';
					return { kind: 'complete' };
				}
				const bounded = await readBoundedResponseText(response, maxResponseBytes);
				if (!bounded.ok) {
					state = 'done';
					return bounded;
				}
				const parsed = parseOpenAiPayloadJson(bounded.text);
				if ('ok' in parsed) {
					state = 'done';
					return parsed;
				}
				state = 'emitted';
				return { kind: 'delta', text: parsed.content };
			},
			cancel: async (): Promise<void> => {
				state = 'done';
				await response.body?.cancel().catch(() => {});
			},
		};
	}

	const body = response.body;
	if (body === null) {
		return {
			nextStep: async (): Promise<UpstreamReadStep> =>
				makeTransportFailure('upstream-incomplete', 'Upstream SSE response had no readable body.'),
			cancel: async (): Promise<void> => {},
		};
	}

	const reader = body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let sseBuffer = '';
	let totalBytes = 0;
	let readerClosed = false;
	let sawDoneSentinel = false;
	let sawStopFinishReason = false;
	let completedEmitted = false;

	const cancelReader = async (): Promise<void> => {
		if (!readerClosed) {
			readerClosed = true;
			try {
				await reader.cancel();
			} catch {
				// Reader already closed.
			}
		}
	};

	const processLines = (
		lines: readonly string[],
	): { readonly deltaText: string } | UpstreamComposeFailure => {
		let deltaText = '';
		for (const line of lines) {
			if (utf8Encoder.encode(line).byteLength > maxSseLineBytes) {
				return makeTransportFailure(
					'budget-exceeded',
					`Upstream SSE line exceeded ${String(maxSseLineBytes)} byte budget.`,
				);
			}
			const trimmed = line.trim();
			if (trimmed.length === 0 || trimmed.startsWith(':')) {
				continue;
			}
			if (!trimmed.startsWith('data:')) {
				continue;
			}
			const payload = trimmed.slice('data:'.length).trim();
			if (payload.length === 0) {
				continue;
			}
			if (payload === '[DONE]') {
				sawDoneSentinel = true;
				break;
			}
			const parsed = parseOpenAiPayloadJson(payload);
			if ('ok' in parsed) {
				return parsed;
			}
			if (sawStopFinishReason) {
				if (parsed.content.length > 0) {
					return makeTransportFailure(
						'upstream-incomplete',
						'Upstream LLM emitted content after terminal finish_reason "stop".',
					);
				}
				if (parsed.finishReason !== null && parsed.finishReason !== 'stop') {
					return makeTransportFailure(
						'upstream-incomplete',
						'Upstream LLM emitted conflicting finish_reason after terminal "stop".',
					);
				}
				continue;
			}
			deltaText += parsed.content;
			if (parsed.finishReason === 'stop') {
				sawStopFinishReason = true;
			}
		}
		return { deltaText };
	};

	const readNextStep = async (): Promise<UpstreamReadStep> => {
		if (completedEmitted) {
			return { kind: 'complete' };
		}
		if (sawDoneSentinel) {
			completedEmitted = true;
			await cancelReader();
			return { kind: 'complete' };
		}

		const chunk = await reader.read();
		if (chunk.done) {
			readerClosed = true;
			reader.releaseLock();
			let remaining: string;
			try {
				remaining = decoder.decode();
			} catch {
				return makeTransportFailure(
					'invalid-json',
					'Upstream SSE stream ended with invalid UTF-8 bytes.',
				);
			}
			sseBuffer += remaining;
			const finalLines = sseBuffer.length > 0 ? sseBuffer.split(/\r?\n/u) : [];
			sseBuffer = '';
			const processed = processLines(finalLines);
			if ('ok' in processed) {
				return processed;
			}
			if (!sawDoneSentinel && !sawStopFinishReason) {
				return makeTransportFailure(
					'upstream-incomplete',
					'Upstream SSE stream ended prematurely without a terminal completion signal.',
				);
			}
			if (processed.deltaText.length > 0) {
				sawDoneSentinel = true;
				return { kind: 'delta', text: processed.deltaText };
			}
			completedEmitted = true;
			return { kind: 'complete' };
		}

		totalBytes += chunk.value.byteLength;
		if (totalBytes > maxResponseBytes) {
			await cancelReader();
			return makeTransportFailure(
				'budget-exceeded',
				`Upstream SSE response exceeded ${String(maxResponseBytes)} byte budget.`,
			);
		}

		try {
			sseBuffer += decoder.decode(chunk.value, { stream: true });
		} catch {
			await cancelReader();
			return makeTransportFailure(
				'invalid-json',
				'Upstream SSE stream contained invalid UTF-8 bytes.',
			);
		}
		const lines = sseBuffer.split(/\r?\n/u);
		sseBuffer = lines.pop() ?? '';
		if (utf8Encoder.encode(sseBuffer).byteLength > maxSseLineBytes) {
			sseBuffer = '';
			await cancelReader();
			return makeTransportFailure(
				'budget-exceeded',
				`Unterminated upstream SSE line exceeded ${String(maxSseLineBytes)} byte budget.`,
			);
		}

		const processed = processLines(lines);
		if ('ok' in processed) {
			await cancelReader();
			return processed;
		}
		if (sawDoneSentinel) {
			// Cancel transport immediately on [DONE] so delayed close cannot time out completion (P1-4).
			await cancelReader();
			if (processed.deltaText.length > 0) {
				return { kind: 'delta', text: processed.deltaText };
			}
			completedEmitted = true;
			return { kind: 'complete' };
		}
		if (processed.deltaText.length > 0) {
			return { kind: 'delta', text: processed.deltaText };
		}
		return await readNextStep();
	};

	return {
		nextStep: readNextStep,
		cancel: cancelReader,
	};
}
