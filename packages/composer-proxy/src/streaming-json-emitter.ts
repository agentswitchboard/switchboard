import { ALLOWED_PROVIDER_ENVELOPE_KEYS } from '@agent-collaboration/switchboard-auth-ui/catalog';
import { DEFAULT_MAX_JSON_NESTING_DEPTH } from '@agent-collaboration/switchboard-genui';

import {
	createEmitterFrameFlusher,
	makeComposeFailure,
	type EmitterFinishResult,
	type UpstreamComposeFailure,
	type UpstreamErrorCode,
} from './emitter-frame-flusher.js';

export type { EmitterFinishResult, UpstreamComposeFailure, UpstreamErrorCode };

export const MAX_UPSTREAM_JSON_BYTES = 256 * 1024;
export const MAX_QUEUED_EMITTER_FRAMES = 64;

export interface StreamingEmitterBudgets {
	readonly maxJsonBytes?: number;
	readonly maxNestingDepth?: number;
	readonly maxQueuedFrames?: number;
}

export type EmitterPushResult =
	| { readonly ok: true; readonly lines: readonly string[] }
	| UpstreamComposeFailure;

export interface StreamingComposedViewEmitter {
	readonly pushDelta: (delta: string) => EmitterPushResult;
	readonly finish: () => EmitterFinishResult;
	readonly hasEmittedFrames: () => boolean;
}

type RootPhase =
	| 'before-root'
	| 'expect-key-or-end'
	| 'expect-key'
	| 'reading-key'
	| 'expect-colon'
	| 'expect-value'
	| 'reading-value'
	| 'expect-comma-or-end'
	| 'sections-expect-item-or-end'
	| 'sections-expect-item'
	| 'sections-reading-item'
	| 'sections-expect-comma-or-end'
	| 'after-root';

const utf8Encoder = new TextEncoder();

function isWhitespace(ch: string): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/**
 * Incremental constrained-JSON scanner for `SwitchboardProviderEnvelopeSchema` (P1-3, P1-5, P1-6):
 * - Enforces byte, nesting depth, and queued-frame budgets before buffering/parsing.
 * - Rejects unknown keys, duplicate keys (top-level & nested), trailing commas, and malformed
 *   array separators BEFORE publishing affected frames.
 * - Delegates canonical frame ordering (`root` -> `section`* -> `escalate`? -> `done`) and
 *   canonical full-document equality verification to `createEmitterFrameFlusher`.
 */
export function createStreamingComposedViewEmitter(
	budgets: StreamingEmitterBudgets = {},
): StreamingComposedViewEmitter {
	const maxJsonBytes = budgets.maxJsonBytes ?? MAX_UPSTREAM_JSON_BYTES;
	const maxNestingDepth = budgets.maxNestingDepth ?? DEFAULT_MAX_JSON_NESTING_DEPTH;
	const maxQueuedFrames = budgets.maxQueuedFrames ?? MAX_QUEUED_EMITTER_FRAMES;
	const flusher = createEmitterFrameFlusher({ maxNestingDepth, maxQueuedFrames });

	let fullBuffer = '';
	let totalBytes = 0;
	let scanOffset = 0;
	let phase: RootPhase = 'before-root';

	let inString = false;
	let escapeNext = false;
	let tokenStart = -1;
	let currentKey = '';
	let valueDepth = 0;

	const advanceScanner = (outLines: string[]): UpstreamComposeFailure | null => {
		while (scanOffset < fullBuffer.length) {
			const ch = fullBuffer[scanOffset] ?? '';

			switch (phase) {
				case 'before-root': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					if (ch !== '{') {
						return makeComposeFailure(
							'prose-rejected',
							'Upstream LLM output must be a single JSON object with zero prose.',
						);
					}
					phase = 'expect-key-or-end';
					scanOffset += 1;
					continue;
				}

				case 'expect-key-or-end': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					if (ch === '}') {
						phase = 'after-root';
						scanOffset += 1;
						continue;
					}
					if (ch !== '"') {
						return makeComposeFailure(
							'invalid-json',
							'Expected a JSON object key in upstream output.',
						);
					}
					tokenStart = scanOffset;
					escapeNext = false;
					phase = 'reading-key';
					scanOffset += 1;
					continue;
				}

				case 'expect-key': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					if (ch !== '"') {
						return makeComposeFailure(
							'invalid-json',
							'Expected a JSON object key after "," in upstream output.',
						);
					}
					tokenStart = scanOffset;
					escapeNext = false;
					phase = 'reading-key';
					scanOffset += 1;
					continue;
				}

				case 'reading-key': {
					if (escapeNext) {
						escapeNext = false;
						scanOffset += 1;
						continue;
					}
					if (ch === '\\') {
						escapeNext = true;
						scanOffset += 1;
						continue;
					}
					if (ch === '"') {
						const rawKey = fullBuffer.slice(tokenStart, scanOffset + 1);
						try {
							const parsedKey: unknown = JSON.parse(rawKey);
							if (typeof parsedKey !== 'string') {
								return makeComposeFailure('invalid-json', 'Object key must decode to a string.');
							}
							if (!ALLOWED_PROVIDER_ENVELOPE_KEYS.has(parsedKey)) {
								return makeComposeFailure(
									'view-rejected',
									`Unknown top-level key "${parsedKey}" in upstream response.`,
								);
							}
							if (
								flusher.hasTopLevelField(parsedKey) ||
								(parsedKey === 'sections' && flusher.hasSectionsSeen())
							) {
								return makeComposeFailure(
									'view-rejected',
									`Duplicate top-level key "${parsedKey}" in upstream response.`,
								);
							}
							currentKey = parsedKey;
						} catch {
							return makeComposeFailure(
								'invalid-json',
								'Malformed JSON string key in upstream output.',
							);
						}
						phase = 'expect-colon';
					}
					scanOffset += 1;
					continue;
				}

				case 'expect-colon': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					if (ch !== ':') {
						return makeComposeFailure('invalid-json', 'Expected ":" after JSON object key.');
					}
					phase = 'expect-value';
					scanOffset += 1;
					continue;
				}

				case 'expect-value': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					if (currentKey === 'sections') {
						if (ch !== '[') {
							return makeComposeFailure(
								'view-rejected',
								'Top-level "sections" must be a JSON array.',
							);
						}
						flusher.markSectionsStarted();
						phase = 'sections-expect-item-or-end';
						scanOffset += 1;
						continue;
					}
					tokenStart = scanOffset;
					valueDepth = 0;
					inString = false;
					escapeNext = false;
					phase = 'reading-value';
					continue;
				}

				case 'reading-value': {
					if (inString) {
						if (escapeNext) {
							escapeNext = false;
						} else if (ch === '\\') {
							escapeNext = true;
						} else if (ch === '"') {
							inString = false;
							if (valueDepth === 0) {
								const slice = fullBuffer.slice(tokenStart, scanOffset + 1);
								const err = flusher.handleCompletedTopLevelValue(currentKey, slice, outLines);
								if (err !== null) return err;
								phase = 'expect-comma-or-end';
							}
						}
						scanOffset += 1;
						continue;
					}

					if (ch === '"') {
						inString = true;
						escapeNext = false;
						scanOffset += 1;
						continue;
					}
					if (ch === '{' || ch === '[') {
						valueDepth += 1;
						if (valueDepth + 1 > maxNestingDepth) {
							return makeComposeFailure(
								'budget-exceeded',
								`Upstream JSON exceeded maximum nesting depth of ${String(maxNestingDepth)}.`,
							);
						}
						scanOffset += 1;
						continue;
					}
					if (ch === '}' || ch === ']') {
						if (valueDepth > 0) {
							valueDepth -= 1;
							scanOffset += 1;
							if (valueDepth === 0) {
								const slice = fullBuffer.slice(tokenStart, scanOffset);
								const err = flusher.handleCompletedTopLevelValue(currentKey, slice, outLines);
								if (err !== null) return err;
								phase = 'expect-comma-or-end';
							}
							continue;
						}
						if (ch === '}') {
							const slice = fullBuffer.slice(tokenStart, scanOffset).trim();
							const err = flusher.handleCompletedTopLevelValue(currentKey, slice, outLines);
							if (err !== null) return err;
							phase = 'after-root';
							scanOffset += 1;
							continue;
						}
						return makeComposeFailure(
							'invalid-json',
							'Unexpected closing bracket in upstream JSON.',
						);
					}
					if (valueDepth === 0 && (ch === ',' || isWhitespace(ch))) {
						const slice = fullBuffer.slice(tokenStart, scanOffset).trim();
						const err = flusher.handleCompletedTopLevelValue(currentKey, slice, outLines);
						if (err !== null) return err;
						phase = ch === ',' ? 'expect-key' : 'expect-comma-or-end';
						scanOffset += 1;
						continue;
					}
					scanOffset += 1;
					continue;
				}

				case 'sections-expect-item-or-end': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					if (ch === ']') {
						const flushErr = flusher.markSectionsFinished(outLines);
						if (flushErr !== null) return flushErr;
						phase = 'expect-comma-or-end';
						scanOffset += 1;
						continue;
					}
					if (ch !== '{') {
						return makeComposeFailure(
							'view-rejected',
							'Every entry in "sections" must be a JSON object.',
						);
					}
					tokenStart = scanOffset;
					valueDepth = 1;
					inString = false;
					escapeNext = false;
					phase = 'sections-reading-item';
					scanOffset += 1;
					continue;
				}

				case 'sections-expect-item': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					if (ch !== '{') {
						return makeComposeFailure(
							'invalid-json',
							'Expected a section object after "," in "sections" array.',
						);
					}
					tokenStart = scanOffset;
					valueDepth = 1;
					inString = false;
					escapeNext = false;
					phase = 'sections-reading-item';
					scanOffset += 1;
					continue;
				}

				case 'sections-reading-item': {
					if (inString) {
						if (escapeNext) {
							escapeNext = false;
						} else if (ch === '\\') {
							escapeNext = true;
						} else if (ch === '"') {
							inString = false;
						}
						scanOffset += 1;
						continue;
					}
					if (ch === '"') {
						inString = true;
						escapeNext = false;
						scanOffset += 1;
						continue;
					}
					if (ch === '{' || ch === '[') {
						valueDepth += 1;
						if (valueDepth + 2 > maxNestingDepth) {
							return makeComposeFailure(
								'budget-exceeded',
								`Upstream JSON exceeded maximum nesting depth of ${String(maxNestingDepth)}.`,
							);
						}
						scanOffset += 1;
						continue;
					}
					if (ch === '}' || ch === ']') {
						valueDepth -= 1;
						scanOffset += 1;
						if (valueDepth === 0) {
							const slice = fullBuffer.slice(tokenStart, scanOffset);
							const err = flusher.handleCompletedSectionJson(slice, outLines);
							if (err !== null) return err;
							phase = 'sections-expect-comma-or-end';
						}
						continue;
					}
					scanOffset += 1;
					continue;
				}

				case 'sections-expect-comma-or-end': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					if (ch === ',') {
						phase = 'sections-expect-item';
						scanOffset += 1;
						continue;
					}
					if (ch === ']') {
						const flushErr = flusher.markSectionsFinished(outLines);
						if (flushErr !== null) return flushErr;
						phase = 'expect-comma-or-end';
						scanOffset += 1;
						continue;
					}
					return makeComposeFailure(
						'invalid-json',
						'Expected "," or "]" after section object in "sections" array.',
					);
				}

				case 'expect-comma-or-end': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					if (ch === ',') {
						phase = 'expect-key';
						scanOffset += 1;
						continue;
					}
					if (ch === '}') {
						phase = 'after-root';
						scanOffset += 1;
						continue;
					}
					return makeComposeFailure('invalid-json', 'Expected "," or "}" in upstream JSON object.');
				}

				case 'after-root': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					return makeComposeFailure(
						'prose-rejected',
						'Upstream LLM emitted trailing non-JSON content after the view object.',
					);
				}
			}
		}
		return null;
	};

	return {
		pushDelta: (delta: string): EmitterPushResult => {
			if (delta.length === 0) {
				return { ok: true, lines: [] };
			}
			totalBytes += utf8Encoder.encode(delta).byteLength;
			if (totalBytes > maxJsonBytes) {
				return makeComposeFailure(
					'budget-exceeded',
					`Upstream LLM JSON output exceeded ${String(maxJsonBytes)} byte budget.`,
				);
			}
			fullBuffer += delta;
			const outLines: string[] = [];
			const err = advanceScanner(outLines);
			if (err !== null) return err;
			return { ok: true, lines: outLines };
		},

		finish: (): EmitterFinishResult => flusher.finalizeDocument(fullBuffer.trim()),
		hasEmittedFrames: (): boolean => flusher.hasEmittedFrames(),
	};
}
