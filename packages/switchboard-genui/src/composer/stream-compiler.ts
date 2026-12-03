import { createSpecStreamCompiler, type Spec } from '@json-render/core';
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
	| 'invalid-patch'
	| 'validation-rejected'
	| 'empty-stream'
	| 'stream-error';

export interface ComposerStreamError {
	readonly code: ComposerStreamErrorCode;
	readonly message: string;
	readonly retryable: boolean;
	readonly issues?: readonly string[];
}

export type ComposerSpecValidationResult =
	| { readonly kind: 'valid'; readonly spec: Spec }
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

const FORBIDDEN_POINTER_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_ROOT_SEGMENTS = new Set(['root', 'elements', 'state']);

function isSafeSpecPointer(pointer: string): boolean {
	if (!pointer.startsWith('/') || pointer.length < 2) {
		return false;
	}
	const segments = pointer.slice(1).split('/');
	const firstSegment = segments[0];
	if (firstSegment === undefined || !ALLOWED_ROOT_SEGMENTS.has(firstSegment)) {
		return false;
	}
	return segments.every((segment) => {
		const decoded = segment.replace(/~1/gu, '/').replace(/~0/gu, '~');
		return !FORBIDDEN_POINTER_SEGMENTS.has(decoded);
	});
}

const jsonPointerSchema = z
	.string()
	.min(2)
	.refine(isSafeSpecPointer, 'JSON pointer must target /root, /elements, or /state safely');

const jsonPatchLineSchema = z.discriminatedUnion('op', [
	z.strictObject({
		op: z.literal('add'),
		path: jsonPointerSchema,
		value: z.unknown(),
	}),
	z.strictObject({
		op: z.literal('replace'),
		path: jsonPointerSchema,
		value: z.unknown(),
	}),
	z.strictObject({
		op: z.literal('remove'),
		path: jsonPointerSchema,
	}),
	z.strictObject({
		op: z.literal('move'),
		from: jsonPointerSchema,
		path: jsonPointerSchema,
	}),
	z.strictObject({
		op: z.literal('copy'),
		from: jsonPointerSchema,
		path: jsonPointerSchema,
	}),
	z.strictObject({
		op: z.literal('test'),
		path: jsonPointerSchema,
		value: z.unknown(),
	}),
]);

export type StrictJsonPatchLine = z.infer<typeof jsonPatchLineSchema>;

export type ParsedJsonPatchLine =
	| { readonly kind: 'empty' }
	| { readonly kind: 'patch'; readonly patch: StrictJsonPatchLine; readonly rawLine: string }
	| { readonly kind: 'error'; readonly error: ComposerStreamError };

export function parseStrictJsonPatchLine(rawLine: string): ParsedJsonPatchLine {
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
	const validated = jsonPatchLineSchema.safeParse(parsed);
	if (!validated.success) {
		return {
			kind: 'error',
			error: {
				code: 'invalid-patch',
				message: 'Received an invalid RFC 6902 patch frame from the composer stream.',
				retryable: true,
				issues: validated.error.issues.map((issue) => issue.message),
			},
		};
	}
	return { kind: 'patch', patch: validated.data, rawLine: trimmed };
}

export type StreamPushResult =
	| { readonly ok: true; readonly appliedCount: number; readonly spec: Spec }
	| { readonly ok: false; readonly error: ComposerStreamError };

export interface ValidatedJsonlStreamCompiler {
	readonly pushChunk: (chunk: string) => StreamPushResult;
	readonly finish: (
		validateSpec: (candidate: unknown) => ComposerSpecValidationResult,
	) =>
		| { readonly kind: 'complete'; readonly spec: Spec; readonly patchCount: number }
		| { readonly kind: 'error'; readonly error: ComposerStreamError };
	readonly getPatchCount: () => number;
	readonly getResult: () => Spec;
}

export function createValidatedJsonlStreamCompiler(
	initialSpec?: Spec,
): ValidatedJsonlStreamCompiler {
	const compiler = createSpecStreamCompiler<Spec>(
		initialSpec === undefined ? { root: '', elements: {} } : structuredClone(initialSpec),
	);
	let lineBuffer = '';
	let totalPatches = 0;

	const applyLine = (rawLine: string): ComposerStreamError | null => {
		const parsed = parseStrictJsonPatchLine(rawLine);
		if (parsed.kind === 'empty') {
			return null;
		}
		if (parsed.kind === 'error') {
			return parsed.error;
		}
		try {
			const before = compiler.getPatches().length;
			compiler.push(`${parsed.rawLine}\n`);
			const after = compiler.getPatches().length;
			if (after <= before) {
				return {
					code: 'invalid-patch',
					message: 'Composer stream patch could not be applied.',
					retryable: true,
				};
			}
			totalPatches += 1;
			return null;
		} catch (error) {
			return {
				code: 'invalid-patch',
				message:
					error instanceof Error ? error.message : 'Failed to apply composer stream JSON patch.',
				retryable: true,
			};
		}
	};

	return {
		pushChunk: (chunk: string): StreamPushResult => {
			lineBuffer += chunk;
			const lines = lineBuffer.split(/\r?\n/u);
			lineBuffer = lines.pop() ?? '';
			const startPatches = totalPatches;
			for (const line of lines) {
				const error = applyLine(line);
				if (error !== null) {
					return { ok: false, error };
				}
			}
			return {
				ok: true,
				appliedCount: totalPatches - startPatches,
				spec: compiler.getResult(),
			};
		},
		finish: (validateSpec) => {
			if (lineBuffer.trim().length > 0) {
				const trailingError = applyLine(lineBuffer);
				lineBuffer = '';
				if (trailingError !== null) {
					return { kind: 'error', error: trailingError };
				}
			}
			if (totalPatches === 0) {
				return {
					kind: 'error',
					error: {
						code: 'empty-stream',
						message: 'Composer stream ended without producing any UI patches.',
						retryable: true,
					},
				};
			}
			const validation = validateSpec(compiler.getResult());
			if (validation.kind === 'rejected') {
				return {
					kind: 'error',
					error: {
						code: 'validation-rejected',
						message: 'The streamed view did not match the Switchboard catalog.',
						retryable: true,
						issues: validation.issues,
					},
				};
			}
			return { kind: 'complete', spec: validation.spec, patchCount: totalPatches };
		},
		getPatchCount: () => totalPatches,
		getResult: () => compiler.getResult(),
	};
}

export type ComposerStreamSource = ReadableStream<Uint8Array> | AsyncIterable<string | Uint8Array>;

export interface ConsumeComposerJsonlStreamOptions {
	readonly stream: ComposerStreamSource;
	readonly validateSpec: (candidate: unknown) => ComposerSpecValidationResult;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
	readonly timer?: ComposerTimerAdapter;
	readonly onProgress?: (spec: Spec) => void;
}

export type ConsumeComposerJsonlStreamResult =
	| { readonly kind: 'complete'; readonly spec: Spec; readonly patchCount: number }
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

function buildTimeoutResult(timeoutMs: number): ConsumeComposerJsonlStreamResult {
	return {
		kind: 'error',
		error: {
			code: 'timeout',
			message: `Composer stream timed out after ${String(timeoutMs)}ms.`,
			retryable: true,
		},
	};
}

export async function consumeComposerJsonlStream(
	options: ConsumeComposerJsonlStreamOptions,
): Promise<ConsumeComposerJsonlStreamResult> {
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

	const compiler = createValidatedJsonlStreamCompiler();
	const decoder = new TextDecoder();

	const consumeChunks = async (): Promise<ConsumeComposerJsonlStreamResult | null> => {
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
		if (pushed.appliedCount > 0 && !aborted && !timedOut && !isSignalAborted()) {
			const candidateValidation = options.validateSpec(pushed.spec);
			if (candidateValidation.kind === 'valid') {
				options.onProgress?.(candidateValidation.spec);
			}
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
		}

		return compiler.finish(options.validateSpec);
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

export function defaultClassifyComposerSpecPhase(spec: Spec): 'ready' | 'clarified' {
	const hasClarify = Object.values(spec.elements).some(
		(element) => element.type === 'ClarifyChoices',
	);
	return hasClarify ? 'clarified' : 'ready';
}
