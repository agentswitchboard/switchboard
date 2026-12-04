import {
	createSwitchboardViewStreamAssembler,
	EditableProposalSectionSchema,
	SwitchboardSectionSchema,
	SwitchboardStreamRootFrameSchema,
	validateSwitchboardComposedView,
	type EditableProposalSection,
	type SwitchboardComposedView,
	type SwitchboardSection,
	type SwitchboardStreamFrame,
	type SwitchboardStreamRootFrame,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import { z } from 'zod';

z.config({ jitless: true });

export type UpstreamErrorCode =
	| 'upstream-http-error'
	| 'upstream-empty'
	| 'prose-rejected'
	| 'invalid-json'
	| 'view-rejected';

export interface UpstreamComposeFailure {
	readonly ok: false;
	readonly status: number;
	readonly code: UpstreamErrorCode;
	readonly message: string;
	readonly issues?: readonly string[];
}

export type EmitterPushResult =
	| { readonly ok: true; readonly lines: readonly string[] }
	| UpstreamComposeFailure;

export type EmitterFinishResult =
	| {
			readonly ok: true;
			readonly lines: readonly string[];
			readonly view: SwitchboardComposedView;
	  }
	| UpstreamComposeFailure;

export interface StreamingComposedViewEmitter {
	readonly pushDelta: (delta: string) => EmitterPushResult;
	readonly finish: () => EmitterFinishResult;
	readonly hasEmittedFrames: () => boolean;
}

type RootPhase =
	| 'before-root'
	| 'expect-key-or-end'
	| 'reading-key'
	| 'expect-colon'
	| 'expect-value'
	| 'reading-value'
	| 'expect-comma-or-end'
	| 'in-sections-array'
	| 'reading-section-item'
	| 'after-root';

function isWhitespace(ch: string): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function makeFailure(
	code: UpstreamErrorCode,
	message: string,
	issues?: readonly string[],
): UpstreamComposeFailure {
	return {
		ok: false,
		status: 502,
		code,
		message,
		...(issues === undefined ? {} : { issues }),
	};
}

/**
 * Incremental constrained-JSON scanner that parses a single streaming `SwitchboardComposedView`
 * JSON object and emits validated typed NDJSON frames (`root` -> `section`... -> `escalate`? -> `done`)
 * progressively as soon as header fields and individual section objects complete.
 */
export function createStreamingComposedViewEmitter(): StreamingComposedViewEmitter {
	const assembler = createSwitchboardViewStreamAssembler();

	let fullBuffer = '';
	let scanOffset = 0;
	let phase: RootPhase = 'before-root';

	// String scanning state for keys and values
	let inString = false;
	let escapeNext = false;
	let tokenStart = -1;
	let currentKey = '';
	let valueDepth = 0;

	// Collected top-level fields and deferred sections (supports any JSON key order)
	const topLevelFields = new Map<string, unknown>();
	const queuedSections: SwitchboardSection[] = [];
	let queuedEscalate: EditableProposalSection | null = null;
	let rootEmitted = false;
	let emittedCount = 0;

	const emitFrame = (
		frame: SwitchboardStreamFrame,
		outLines: string[],
	): UpstreamComposeFailure | null => {
		const applied = assembler.applyFrame(frame);
		if (!applied.ok) {
			return makeFailure('view-rejected', applied.error.message, applied.error.issues);
		}
		outLines.push(JSON.stringify(frame));
		emittedCount += 1;
		return null;
	};

	const tryFlushReadyFrames = (outLines: string[]): UpstreamComposeFailure | null => {
		if (!rootEmitted) {
			const mode = topLevelFields.get('mode');
			const title = topLevelFields.get('title');
			const subtitle = topLevelFields.get('subtitle');
			if (mode === undefined || title === undefined || subtitle === undefined) {
				return null;
			}
			const isDrawer = mode === 'detail-drawer';
			if (isDrawer && !topLevelFields.has('size')) {
				return null;
			}
			const rootCandidate = {
				type: 'root' as const,
				mode,
				title,
				subtitle,
				size: isDrawer ? topLevelFields.get('size') : null,
			};
			const parsedRoot = SwitchboardStreamRootFrameSchema.safeParse(rootCandidate);
			if (!parsedRoot.success) {
				return makeFailure(
					'view-rejected',
					'Root header fields failed Switchboard view schema validation.',
					parsedRoot.error.issues.map((issue) => issue.message),
				);
			}
			const rootFrame: SwitchboardStreamRootFrame = parsedRoot.data;
			const rootErr = emitFrame(rootFrame, outLines);
			if (rootErr !== null) {
				return rootErr;
			}
			rootEmitted = true;
		}

		while (queuedSections.length > 0) {
			const nextSection = queuedSections.shift();
			if (nextSection !== undefined) {
				const err = emitFrame({ type: 'section', section: nextSection }, outLines);
				if (err !== null) {
					return err;
				}
			}
		}

		if (queuedEscalate !== null) {
			const proposal = queuedEscalate;
			queuedEscalate = null;
			const err = emitFrame({ type: 'escalate', proposal }, outLines);
			if (err !== null) {
				return err;
			}
		}

		return null;
	};

	const handleCompletedSectionJson = (
		rawSlice: string,
		outLines: string[],
	): UpstreamComposeFailure | null => {
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawSlice);
		} catch {
			return makeFailure('invalid-json', 'Streamed section object is not valid JSON.');
		}
		const validated = SwitchboardSectionSchema.safeParse(parsed);
		if (!validated.success) {
			return makeFailure(
				'view-rejected',
				'Streamed section failed Switchboard catalog validation.',
				validated.error.issues.map((issue) => issue.message),
			);
		}
		queuedSections.push(validated.data);
		return tryFlushReadyFrames(outLines);
	};

	const handleCompletedTopLevelValue = (
		key: string,
		rawSlice: string,
		outLines: string[],
	): UpstreamComposeFailure | null => {
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawSlice);
		} catch {
			return makeFailure('invalid-json', `Top-level field "${key}" is not valid JSON.`);
		}
		topLevelFields.set(key, parsed);

		if (key === 'clarify' || key === 'proposal') {
			const validated = SwitchboardSectionSchema.safeParse(parsed);
			if (!validated.success) {
				return makeFailure(
					'view-rejected',
					`Top-level "${key}" section failed Switchboard catalog validation.`,
					validated.error.issues.map((issue) => issue.message),
				);
			}
			queuedSections.push(validated.data);
		} else if (key === 'escalateProposal' && parsed !== null) {
			const validated = EditableProposalSectionSchema.safeParse(parsed);
			if (!validated.success) {
				return makeFailure(
					'view-rejected',
					'Top-level "escalateProposal" failed Switchboard proposal validation.',
					validated.error.issues.map((issue) => issue.message),
				);
			}
			queuedEscalate = validated.data;
		}

		return tryFlushReadyFrames(outLines);
	};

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
						return makeFailure(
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
						return makeFailure('invalid-json', 'Expected a JSON object key in upstream output.');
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
								return makeFailure('invalid-json', 'Object key must decode to a string.');
							}
							currentKey = parsedKey;
						} catch {
							return makeFailure('invalid-json', 'Malformed JSON string key in upstream output.');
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
						return makeFailure('invalid-json', 'Expected ":" after JSON object key.');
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
					if (currentKey === 'sections' && ch === '[') {
						phase = 'in-sections-array';
						scanOffset += 1;
						continue;
					}
					tokenStart = scanOffset;
					valueDepth = 0;
					inString = false;
					escapeNext = false;
					phase = 'reading-value';
					// Re-process current character under reading-value without incrementing scanOffset.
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
								const err = handleCompletedTopLevelValue(currentKey, slice, outLines);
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
						scanOffset += 1;
						continue;
					}
					if (ch === '}' || ch === ']') {
						if (valueDepth > 0) {
							valueDepth -= 1;
							scanOffset += 1;
							if (valueDepth === 0) {
								const slice = fullBuffer.slice(tokenStart, scanOffset);
								const err = handleCompletedTopLevelValue(currentKey, slice, outLines);
								if (err !== null) return err;
								phase = 'expect-comma-or-end';
							}
							continue;
						}
						// Primitive value terminated by root '}'
						if (ch === '}') {
							const slice = fullBuffer.slice(tokenStart, scanOffset).trim();
							const err = handleCompletedTopLevelValue(currentKey, slice, outLines);
							if (err !== null) return err;
							phase = 'after-root';
							scanOffset += 1;
							continue;
						}
						return makeFailure('invalid-json', 'Unexpected closing bracket in upstream JSON.');
					}
					if (valueDepth === 0 && (ch === ',' || isWhitespace(ch))) {
						const slice = fullBuffer.slice(tokenStart, scanOffset).trim();
						const err = handleCompletedTopLevelValue(currentKey, slice, outLines);
						if (err !== null) return err;
						if (ch === ',') {
							phase = 'expect-key-or-end';
						} else {
							phase = 'expect-comma-or-end';
						}
						scanOffset += 1;
						continue;
					}
					scanOffset += 1;
					continue;
				}

				case 'in-sections-array': {
					if (isWhitespace(ch) || ch === ',') {
						scanOffset += 1;
						continue;
					}
					if (ch === ']') {
						phase = 'expect-comma-or-end';
						scanOffset += 1;
						continue;
					}
					if (ch !== '{') {
						return makeFailure('view-rejected', 'Every entry in "sections" must be a JSON object.');
					}
					tokenStart = scanOffset;
					valueDepth = 1;
					inString = false;
					escapeNext = false;
					phase = 'reading-section-item';
					scanOffset += 1;
					continue;
				}

				case 'reading-section-item': {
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
						scanOffset += 1;
						continue;
					}
					if (ch === '}' || ch === ']') {
						valueDepth -= 1;
						scanOffset += 1;
						if (valueDepth === 0) {
							const slice = fullBuffer.slice(tokenStart, scanOffset);
							const err = handleCompletedSectionJson(slice, outLines);
							if (err !== null) return err;
							phase = 'in-sections-array';
						}
						continue;
					}
					scanOffset += 1;
					continue;
				}

				case 'expect-comma-or-end': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					if (ch === ',') {
						phase = 'expect-key-or-end';
						scanOffset += 1;
						continue;
					}
					if (ch === '}') {
						phase = 'after-root';
						scanOffset += 1;
						continue;
					}
					return makeFailure('invalid-json', 'Expected "," or "}" in upstream JSON object.');
				}

				case 'after-root': {
					if (isWhitespace(ch)) {
						scanOffset += 1;
						continue;
					}
					return makeFailure(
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
			fullBuffer += delta;
			const outLines: string[] = [];
			const err = advanceScanner(outLines);
			if (err !== null) {
				return err;
			}
			return { ok: true, lines: outLines };
		},

		finish: (): EmitterFinishResult => {
			const trimmed = fullBuffer.trim();
			if (trimmed.length === 0) {
				return makeFailure('upstream-empty', 'Upstream LLM returned an empty response.');
			}
			if (!trimmed.startsWith('{')) {
				return makeFailure(
					'prose-rejected',
					'Upstream LLM output must be a single JSON object with zero prose.',
				);
			}
			let parsedFull: unknown;
			try {
				parsedFull = JSON.parse(trimmed);
			} catch {
				return makeFailure(
					'invalid-json',
					'Upstream LLM response ended with malformed or truncated JSON.',
				);
			}
			const validated = validateSwitchboardComposedView(parsedFull);
			if (validated.kind === 'rejected') {
				return makeFailure(
					'view-rejected',
					'Upstream LLM response failed Switchboard composed view validation.',
					validated.issues,
				);
			}

			const outLines: string[] = [];
			const flushErr = tryFlushReadyFrames(outLines);
			if (flushErr !== null) {
				return flushErr;
			}
			if (!rootEmitted) {
				return makeFailure(
					'view-rejected',
					'Stream ended without emitting a valid Switchboard root header.',
				);
			}
			const doneErr = emitFrame({ type: 'done' }, outLines);
			if (doneErr !== null) {
				return doneErr;
			}
			const assembledValidation = validateSwitchboardComposedView(assembler.buildFinalCandidate());
			if (assembledValidation.kind === 'rejected') {
				return makeFailure(
					'view-rejected',
					'Assembled stream frames did not match the validated Switchboard view.',
					assembledValidation.issues,
				);
			}
			return { ok: true, lines: outLines, view: assembledValidation.view };
		},

		hasEmittedFrames: (): boolean => emittedCount > 0,
	};
}
