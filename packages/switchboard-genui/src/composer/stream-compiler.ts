import { z } from 'zod';

import { checkJsonObjectKeysAndDepth, DEFAULT_MAX_JSON_NESTING_DEPTH } from './json-guard';

z.config({ jitless: true });

export type ComposerStreamPhase =
	| 'idle'
	| 'local-ready'
	| 'streaming'
	| 'ready'
	| 'clarified'
	| 'invalid-fallback';

export type ComposerStreamErrorCode =
	| 'aborted'
	| 'timeout'
	| 'http-error'
	| 'malformed-json'
	| 'invalid-frame'
	| 'validation-rejected'
	| 'empty-stream'
	| 'budget-exceeded'
	| 'stream-error';

export interface ComposerStreamError {
	readonly code: ComposerStreamErrorCode;
	readonly message: string;
	readonly retryable: boolean;
	readonly issues?: readonly string[];
}

export type ComposerViewValidationResult<TView> =
	| { readonly kind: 'valid'; readonly view: TView }
	| { readonly kind: 'rejected'; readonly issues: readonly string[] };

/**
 * Injectable timer contract returning a cancel callback so unit tests exercise
 * timeout behavior with synthetic clocks and zero real-time sleeps.
 */
export interface ComposerTimerAdapter {
	readonly scheduleTimeout: (callback: () => void, ms: number) => () => void;
}

export const DEFAULT_COMPOSER_STREAM_TIMEOUT_MS = 5000;
export const DEFAULT_MAX_NDJSON_LINE_BYTES = 64 * 1024;
export const DEFAULT_MAX_NDJSON_STREAM_BYTES = 512 * 1024;
export const DEFAULT_MAX_NDJSON_FRAMES = 64;

export interface NdjsonStreamBudgets {
	readonly maxLineBytes?: number;
	readonly maxStreamBytes?: number;
	readonly maxFrames?: number;
	readonly maxNestingDepth?: number;
}

export const defaultComposerTimerAdapter: ComposerTimerAdapter = {
	scheduleTimeout: (callback, ms) => {
		const handle = globalThis.setTimeout(callback, ms);
		return (): void => {
			globalThis.clearTimeout(handle);
		};
	},
};

export type ParsedNdjsonFrame<TFrame> =
	| { readonly kind: 'empty' }
	| { readonly kind: 'frame'; readonly frame: TFrame; readonly rawLine: string }
	| { readonly kind: 'error'; readonly error: ComposerStreamError };

const utf8Encoder = new TextEncoder();

export function parseStrictNdjsonFrame<TFrame>(
	rawLine: string,
	frameSchema: z.ZodType<TFrame>,
	options: { readonly maxLineBytes?: number; readonly maxNestingDepth?: number } = {},
): ParsedNdjsonFrame<TFrame> {
	const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_NDJSON_LINE_BYTES;
	const maxNestingDepth = options.maxNestingDepth ?? DEFAULT_MAX_JSON_NESTING_DEPTH;
	if (utf8Encoder.encode(rawLine).byteLength > maxLineBytes) {
		return {
			kind: 'error',
			error: {
				code: 'budget-exceeded',
				message: `Composer stream frame exceeded ${String(maxLineBytes)} byte limit.`,
				retryable: true,
			},
		};
	}
	const trimmed = rawLine.trim();
	if (trimmed.length === 0) {
		return { kind: 'empty' };
	}
	const structureCheck = checkJsonObjectKeysAndDepth(trimmed, maxNestingDepth);
	if (!structureCheck.ok) {
		if (structureCheck.reason === 'depth-exceeded') {
			return {
				kind: 'error',
				error: {
					code: 'budget-exceeded',
					message: `Composer stream frame exceeded nesting depth limit of ${String(structureCheck.maxDepth)}.`,
					retryable: true,
				},
			};
		}
		if (structureCheck.reason === 'duplicate-key') {
			return {
				kind: 'error',
				error: {
					code: 'invalid-frame',
					message: `Received duplicate JSON key "${structureCheck.key}" in composer stream frame.`,
					retryable: true,
				},
			};
		}
		return {
			kind: 'error',
			error: {
				code: 'malformed-json',
				message: 'Received a non-JSON line from the composer stream.',
				retryable: true,
			},
		};
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return {
			kind: 'error',
			error: {
				code: 'malformed-json',
				message: 'Received a non-JSON line from the composer stream.',
				retryable: true,
			},
		};
	}
	const validated = frameSchema.safeParse(parsed);
	if (!validated.success) {
		return {
			kind: 'error',
			error: {
				code: 'invalid-frame',
				message: 'Received an invalid NDJSON frame from the composer stream.',
				retryable: true,
				issues: validated.error.issues.map((issue) => issue.message),
			},
		};
	}
	return { kind: 'frame', frame: validated.data, rawLine: trimmed };
}

export type FrameApplyResult<TPartial> =
	| {
			readonly ok: true;
			readonly partialView: TPartial | null;
			readonly complete?: boolean;
	  }
	| { readonly ok: false; readonly error: ComposerStreamError };

export interface NdjsonStreamAssembler<TView, TFrame, TPartial = TView> {
	readonly applyFrame: (frame: TFrame) => FrameApplyResult<TPartial>;
	readonly buildFinalCandidate: () => unknown;
	readonly isDone: () => boolean;
}

export interface CreateValidatedNdjsonStreamCompilerOptions<TView, TFrame, TPartial = TView> {
	readonly frameSchema: z.ZodType<TFrame>;
	readonly createAssembler: () => NdjsonStreamAssembler<TView, TFrame, TPartial>;
	readonly requireDoneFrame?: boolean;
	readonly budgets?: NdjsonStreamBudgets;
}

export type StreamPushResult<TPartial> =
	| {
			readonly ok: true;
			readonly appliedCount: number;
			readonly partialViews: readonly TPartial[];
			readonly latestPartialView: TPartial | null;
	  }
	| { readonly ok: false; readonly error: ComposerStreamError };

export type StreamFinishResult<TView> =
	| { readonly kind: 'complete'; readonly view: TView; readonly frameCount: number }
	| { readonly kind: 'error'; readonly error: ComposerStreamError };

export interface ValidatedNdjsonStreamCompiler<TView, TPartial = TView> {
	readonly pushChunk: (chunk: string) => StreamPushResult<TPartial>;
	readonly finish: (
		validateView: (candidate: unknown) => ComposerViewValidationResult<TView>,
	) => StreamFinishResult<TView>;
	readonly getFrameCount: () => number;
	readonly getLatestPartialView: () => TPartial | null;
}

export function createValidatedNdjsonStreamCompiler<TView, TFrame, TPartial = TView>(
	options: CreateValidatedNdjsonStreamCompilerOptions<TView, TFrame, TPartial>,
): ValidatedNdjsonStreamCompiler<TView, TPartial> {
	const assembler = options.createAssembler();
	const requireDoneFrame = options.requireDoneFrame ?? true;
	const maxLineBytes = options.budgets?.maxLineBytes ?? DEFAULT_MAX_NDJSON_LINE_BYTES;
	const maxStreamBytes = options.budgets?.maxStreamBytes ?? DEFAULT_MAX_NDJSON_STREAM_BYTES;
	const maxFrames = options.budgets?.maxFrames ?? DEFAULT_MAX_NDJSON_FRAMES;
	const maxNestingDepth = options.budgets?.maxNestingDepth ?? DEFAULT_MAX_JSON_NESTING_DEPTH;

	let lineBuffer = '';
	let totalBytes = 0;
	let totalFrames = 0;
	let latestPartialView: TPartial | null = null;

	const applyLine = (rawLine: string, emittedPartials: TPartial[]): ComposerStreamError | null => {
		const parsed = parseStrictNdjsonFrame(rawLine, options.frameSchema, {
			maxLineBytes,
			maxNestingDepth,
		});
		if (parsed.kind === 'empty') {
			return null;
		}
		if (parsed.kind === 'error') {
			return parsed.error;
		}
		if (totalFrames + 1 > maxFrames) {
			return {
				code: 'budget-exceeded',
				message: `Composer stream exceeded maximum frame budget of ${String(maxFrames)}.`,
				retryable: true,
			};
		}
		const applied = assembler.applyFrame(parsed.frame);
		if (!applied.ok) {
			return applied.error;
		}
		totalFrames += 1;
		if (applied.partialView !== null) {
			latestPartialView = applied.partialView;
			emittedPartials.push(applied.partialView);
		}
		return null;
	};

	return {
		pushChunk: (chunk: string): StreamPushResult<TPartial> => {
			totalBytes += utf8Encoder.encode(chunk).byteLength;
			if (totalBytes > maxStreamBytes) {
				return {
					ok: false,
					error: {
						code: 'budget-exceeded',
						message: `Composer stream exceeded ${String(maxStreamBytes)} byte budget.`,
						retryable: true,
					},
				};
			}
			lineBuffer += chunk;
			const lines = lineBuffer.split(/\r?\n/u);
			lineBuffer = lines.pop() ?? '';
			if (utf8Encoder.encode(lineBuffer).byteLength > maxLineBytes) {
				lineBuffer = '';
				return {
					ok: false,
					error: {
						code: 'budget-exceeded',
						message: `Unterminated composer stream line exceeded ${String(maxLineBytes)} byte budget.`,
						retryable: true,
					},
				};
			}
			const startFrames = totalFrames;
			const partialViews: TPartial[] = [];
			for (const line of lines) {
				const error = applyLine(line, partialViews);
				if (error !== null) {
					return { ok: false, error };
				}
			}
			return {
				ok: true,
				appliedCount: totalFrames - startFrames,
				partialViews,
				latestPartialView,
			};
		},
		finish: (validateView): StreamFinishResult<TView> => {
			if (lineBuffer.trim().length > 0) {
				const trailingPartials: TPartial[] = [];
				const trailingError = applyLine(lineBuffer, trailingPartials);
				lineBuffer = '';
				if (trailingError !== null) {
					return { kind: 'error', error: trailingError };
				}
			}
			if (totalFrames === 0) {
				return {
					kind: 'error',
					error: {
						code: 'empty-stream',
						message: 'Composer stream ended without producing any frames.',
						retryable: true,
					},
				};
			}
			if (requireDoneFrame && !assembler.isDone()) {
				return {
					kind: 'error',
					error: {
						code: 'invalid-frame',
						message: 'Composer stream ended before a terminal done frame arrived.',
						retryable: true,
					},
				};
			}
			const validation = validateView(assembler.buildFinalCandidate());
			if (validation.kind === 'rejected') {
				return {
					kind: 'error',
					error: {
						code: 'validation-rejected',
						message: 'The streamed view did not match the Switchboard schema.',
						retryable: true,
						issues: validation.issues,
					},
				};
			}
			return { kind: 'complete', view: validation.view, frameCount: totalFrames };
		},
		getFrameCount: () => totalFrames,
		getLatestPartialView: () => latestPartialView,
	};
}

export type ComposerStreamSource = ReadableStream<Uint8Array> | AsyncIterable<string | Uint8Array>;

export interface ConsumeComposerNdjsonStreamOptions<TView, TFrame, TPartial = TView> {
	readonly stream: ComposerStreamSource;
	readonly frameSchema: z.ZodType<TFrame>;
	readonly createAssembler: () => NdjsonStreamAssembler<TView, TFrame, TPartial>;
	readonly validateView: (candidate: unknown) => ComposerViewValidationResult<TView>;
	readonly requireDoneFrame?: boolean;
	readonly budgets?: NdjsonStreamBudgets;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
	readonly timer?: ComposerTimerAdapter;
	readonly onProgress?: (partialView: TPartial) => void;
}

export type ConsumeComposerNdjsonStreamResult<TView> =
	| { readonly kind: 'complete'; readonly view: TView; readonly frameCount: number }
	| { readonly kind: 'aborted' }
	| { readonly kind: 'error'; readonly error: ComposerStreamError };

function isReadableStream(source: ComposerStreamSource): source is ReadableStream<Uint8Array> {
	return 'getReader' in source && typeof source.getReader === 'function';
}

interface ChunkIterator {
	readonly next: () => Promise<IteratorResult<string | Uint8Array>>;
	readonly cancel: () => Promise<void>;
}

function createChunkIterator(source: ComposerStreamSource): ChunkIterator {
	if (isReadableStream(source)) {
		const reader = source.getReader();
		return {
			next: async (): Promise<IteratorResult<string | Uint8Array>> => {
				const chunk = await reader.read();
				if (chunk.done) {
					return { done: true, value: undefined };
				}
				return { done: false, value: chunk.value };
			},
			cancel: async (): Promise<void> => {
				try {
					await reader.cancel();
				} catch {
					// Stream was already closed or errored.
				}
			},
		};
	}
	const iterator = source[Symbol.asyncIterator]();
	return {
		next: async (): Promise<IteratorResult<string | Uint8Array>> => await iterator.next(),
		cancel: async (): Promise<void> => {
			try {
				await iterator.return?.();
			} catch {
				// Iterator was already closed.
			}
		},
	};
}

function buildTimeoutResult<TView>(timeoutMs: number): ConsumeComposerNdjsonStreamResult<TView> {
	return {
		kind: 'error',
		error: {
			code: 'timeout',
			message: `Composer stream timed out after ${String(timeoutMs)}ms.`,
			retryable: true,
		},
	};
}

export async function consumeComposerNdjsonStream<TView, TFrame, TPartial = TView>(
	options: ConsumeComposerNdjsonStreamOptions<TView, TFrame, TPartial>,
): Promise<ConsumeComposerNdjsonStreamResult<TView>> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_COMPOSER_STREAM_TIMEOUT_MS;
	const timer = options.timer ?? defaultComposerTimerAdapter;
	const iterator = createChunkIterator(options.stream);
	const isSignalAborted = (): boolean => options.signal?.aborted === true;

	if (isSignalAborted()) {
		await iterator.cancel();
		return { kind: 'aborted' };
	}

	let timedOut = false;
	let aborted = false;
	let resolveInterrupt: ((reason: 'aborted' | 'timeout') => void) | null = null;

	const interruptPromise = new Promise<'aborted' | 'timeout'>((resolve) => {
		resolveInterrupt = resolve;
	});

	const onExternalAbort = (): void => {
		aborted = true;
		resolveInterrupt?.('aborted');
		void iterator.cancel();
	};
	options.signal?.addEventListener('abort', onExternalAbort, { once: true });

	const cancelTimeout = timer.scheduleTimeout(() => {
		timedOut = true;
		resolveInterrupt?.('timeout');
		void iterator.cancel();
	}, timeoutMs);

	const compiler = createValidatedNdjsonStreamCompiler({
		frameSchema: options.frameSchema,
		createAssembler: options.createAssembler,
		...(options.requireDoneFrame === undefined
			? {}
			: { requireDoneFrame: options.requireDoneFrame }),
		...(options.budgets === undefined ? {} : { budgets: options.budgets }),
	});
	const decoder = new TextDecoder('utf-8', { fatal: true });

	const emitPartials = (partialViews: readonly TPartial[]): void => {
		if (aborted || timedOut || isSignalAborted() || options.onProgress === undefined) {
			return;
		}
		for (const partial of partialViews) {
			options.onProgress(partial);
		}
	};

	const consumeChunks = async (): Promise<ConsumeComposerNdjsonStreamResult<TView> | null> => {
		if (aborted || isSignalAborted()) {
			return { kind: 'aborted' };
		}
		if (timedOut) {
			return buildTimeoutResult(timeoutMs);
		}

		const outcome = await Promise.race([
			iterator.next().then((result) => ({ kind: 'chunk' as const, result })),
			interruptPromise.then((reason) => ({ kind: 'interrupted' as const, reason })),
		]);

		if (outcome.kind === 'interrupted') {
			return outcome.reason === 'aborted' || aborted
				? { kind: 'aborted' }
				: buildTimeoutResult(timeoutMs);
		}

		if (outcome.result.done) {
			return null;
		}

		const rawChunk = outcome.result.value;
		let decodedChunk: string;
		try {
			decodedChunk =
				typeof rawChunk === 'string' ? rawChunk : decoder.decode(rawChunk, { stream: true });
		} catch {
			await iterator.cancel();
			return {
				kind: 'error',
				error: {
					code: 'malformed-json',
					message: 'Composer NDJSON stream contained invalid UTF-8 bytes.',
					retryable: true,
				},
			};
		}
		const pushed = compiler.pushChunk(decodedChunk);
		if (!pushed.ok) {
			await iterator.cancel();
			return { kind: 'error', error: pushed.error };
		}
		if (pushed.partialViews.length > 0) {
			emitPartials(pushed.partialViews);
		}

		return await consumeChunks();
	};

	try {
		const earlyResult = await consumeChunks();
		if (earlyResult !== null) {
			return earlyResult;
		}

		if (aborted || isSignalAborted()) {
			return { kind: 'aborted' };
		}
		if (timedOut) {
			return buildTimeoutResult(timeoutMs);
		}

		let tail: string;
		try {
			tail = decoder.decode();
		} catch {
			return {
				kind: 'error',
				error: {
					code: 'malformed-json',
					message: 'Composer NDJSON stream ended with invalid UTF-8 bytes.',
					retryable: true,
				},
			};
		}
		if (tail.length > 0) {
			const pushedTail = compiler.pushChunk(tail);
			if (!pushedTail.ok) {
				return { kind: 'error', error: pushedTail.error };
			}
			if (pushedTail.partialViews.length > 0) {
				emitPartials(pushedTail.partialViews);
			}
		}

		return compiler.finish(options.validateView);
	} catch (error) {
		if (aborted || isSignalAborted()) {
			return { kind: 'aborted' };
		}
		if (timedOut) {
			return buildTimeoutResult(timeoutMs);
		}
		return {
			kind: 'error',
			error: {
				code: 'stream-error',
				message: error instanceof Error ? error.message : 'Composer stream failed unexpectedly.',
				retryable: true,
			},
		};
	} finally {
		cancelTimeout();
		options.signal?.removeEventListener('abort', onExternalAbort);
	}
}
