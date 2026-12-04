import { z } from 'zod';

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

export function parseStrictNdjsonFrame<TFrame>(
	rawLine: string,
	frameSchema: z.ZodType<TFrame>,
): ParsedNdjsonFrame<TFrame> {
	const trimmed = rawLine.trim();
	if (trimmed.length === 0) {
		return { kind: 'empty' };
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

export type FrameApplyResult<TView> =
	| {
			readonly ok: true;
			readonly partialView: TView | null;
			readonly complete?: boolean;
	  }
	| { readonly ok: false; readonly error: ComposerStreamError };

export interface NdjsonStreamAssembler<TView, TFrame> {
	readonly applyFrame: (frame: TFrame) => FrameApplyResult<TView>;
	readonly buildFinalCandidate: () => unknown;
	readonly isDone: () => boolean;
}

export interface CreateValidatedNdjsonStreamCompilerOptions<TView, TFrame> {
	readonly frameSchema: z.ZodType<TFrame>;
	readonly createAssembler: () => NdjsonStreamAssembler<TView, TFrame>;
	readonly requireDoneFrame?: boolean;
}

export type StreamPushResult<TView> =
	| {
			readonly ok: true;
			readonly appliedCount: number;
			readonly partialViews: readonly TView[];
			readonly latestPartialView: TView | null;
	  }
	| { readonly ok: false; readonly error: ComposerStreamError };

export type StreamFinishResult<TView> =
	| { readonly kind: 'complete'; readonly view: TView; readonly frameCount: number }
	| { readonly kind: 'error'; readonly error: ComposerStreamError };

export interface ValidatedNdjsonStreamCompiler<TView> {
	readonly pushChunk: (chunk: string) => StreamPushResult<TView>;
	readonly finish: (
		validateView: (candidate: unknown) => ComposerViewValidationResult<TView>,
	) => StreamFinishResult<TView>;
	readonly getFrameCount: () => number;
	readonly getLatestPartialView: () => TView | null;
}

export function createValidatedNdjsonStreamCompiler<TView, TFrame>(
	options: CreateValidatedNdjsonStreamCompilerOptions<TView, TFrame>,
): ValidatedNdjsonStreamCompiler<TView> {
	const assembler = options.createAssembler();
	const requireDoneFrame = options.requireDoneFrame ?? true;
	let lineBuffer = '';
	let totalFrames = 0;
	let latestPartialView: TView | null = null;

	const applyLine = (rawLine: string, emittedPartials: TView[]): ComposerStreamError | null => {
		const parsed = parseStrictNdjsonFrame(rawLine, options.frameSchema);
		if (parsed.kind === 'empty') {
			return null;
		}
		if (parsed.kind === 'error') {
			return parsed.error;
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
		pushChunk: (chunk: string): StreamPushResult<TView> => {
			lineBuffer += chunk;
			const lines = lineBuffer.split(/\r?\n/u);
			lineBuffer = lines.pop() ?? '';
			const startFrames = totalFrames;
			const partialViews: TView[] = [];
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
				const trailingPartials: TView[] = [];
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

export interface ConsumeComposerNdjsonStreamOptions<TView, TFrame> {
	readonly stream: ComposerStreamSource;
	readonly frameSchema: z.ZodType<TFrame>;
	readonly createAssembler: () => NdjsonStreamAssembler<TView, TFrame>;
	readonly validateView: (candidate: unknown) => ComposerViewValidationResult<TView>;
	readonly requireDoneFrame?: boolean;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
	readonly timer?: ComposerTimerAdapter;
	readonly onProgress?: (partialView: TView) => void;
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

export async function consumeComposerNdjsonStream<TView, TFrame>(
	options: ConsumeComposerNdjsonStreamOptions<TView, TFrame>,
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
	});
	const decoder = new TextDecoder();

	const emitPartials = (partialViews: readonly TView[]): void => {
		if (aborted || timedOut || isSignalAborted() || options.onProgress === undefined) {
			return;
		}
		for (const candidate of partialViews) {
			const validated = options.validateView(candidate);
			if (validated.kind === 'valid') {
				options.onProgress(validated.view);
			}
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
		const decodedChunk =
			typeof rawChunk === 'string' ? rawChunk : decoder.decode(rawChunk, { stream: true });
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

		const tail = decoder.decode();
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
