import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	consumeComposerNdjsonStream,
	createValidatedNdjsonStreamCompiler,
	parseStrictNdjsonFrame,
	type ComposerTimerAdapter,
	type ComposerViewValidationResult,
	type FrameApplyResult,
	type NdjsonStreamAssembler,
} from './stream-compiler';

z.config({ jitless: true });

const hegelSettings = {
	testCases: 200,
	seed: 20261203,
	derandomize: true,
	database: hegel.Database.disabled,
};

const testSectionSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('notice'),
		title: z.string().min(1),
		detail: z.string().min(1),
	}),
	z.strictObject({
		kind: z.literal('keyValue'),
		label: z.string().min(1),
		value: z.string().min(1),
	}),
]);

const testViewSchema = z.strictObject({
	mode: z.enum(['show', 'detail-drawer']),
	title: z.string().min(1),
	sections: z.array(testSectionSchema).min(1),
});

type TestView = z.infer<typeof testViewSchema>;
type TestSection = z.infer<typeof testSectionSchema>;

const testFrameSchema = z.discriminatedUnion('type', [
	z.strictObject({
		type: z.literal('root'),
		mode: z.enum(['show', 'detail-drawer']),
		title: z.string().min(1),
	}),
	z.strictObject({
		type: z.literal('section'),
		section: testSectionSchema,
	}),
	z.strictObject({
		type: z.literal('done'),
	}),
]);

type TestFrame = z.infer<typeof testFrameSchema>;

function createTestAssembler(): NdjsonStreamAssembler<TestView, TestFrame> {
	let root: Extract<TestFrame, { readonly type: 'root' }> | null = null;
	const sections: TestSection[] = [];
	let done = false;

	return {
		applyFrame: (frame): FrameApplyResult<TestView> => {
			if (done) {
				return {
					ok: false,
					error: {
						code: 'invalid-frame',
						message: 'Received frame after terminal done frame.',
						retryable: true,
					},
				};
			}
			switch (frame.type) {
				case 'root': {
					if (root !== null) {
						return {
							ok: false,
							error: {
								code: 'invalid-frame',
								message: 'Duplicate root frame.',
								retryable: true,
							},
						};
					}
					root = frame;
					return { ok: true, partialView: null };
				}
				case 'section': {
					if (root === null) {
						return {
							ok: false,
							error: {
								code: 'invalid-frame',
								message: 'Section frame arrived before root frame.',
								retryable: true,
							},
						};
					}
					sections.push(frame.section);
					return {
						ok: true,
						partialView: {
							mode: root.mode,
							title: root.title,
							sections: [...sections],
						},
					};
				}
				case 'done': {
					if (root === null) {
						return {
							ok: false,
							error: {
								code: 'invalid-frame',
								message: 'Done frame arrived before root frame.',
								retryable: true,
							},
						};
					}
					done = true;
					return { ok: true, partialView: null, complete: true };
				}
				default: {
					const exhaustive: never = frame;
					return {
						ok: false,
						error: {
							code: 'invalid-frame',
							message: `Unexpected frame: ${String(exhaustive)}`,
							retryable: true,
						},
					};
				}
			}
		},
		buildFinalCandidate: (): unknown =>
			root === null
				? null
				: {
						mode: root.mode,
						title: root.title,
						sections: [...sections],
					},
		isDone: (): boolean => done,
	};
}

function strictTestViewValidator(candidate: unknown): ComposerViewValidationResult<TestView> {
	const parsed = testViewSchema.safeParse(candidate);
	if (!parsed.success) {
		return {
			kind: 'rejected',
			issues: parsed.error.issues.map((issue) => issue.message),
		};
	}
	return { kind: 'valid', view: parsed.data };
}

function makeFakeTimer(): {
	readonly adapter: ComposerTimerAdapter;
	readonly fireAll: () => void;
	readonly activeCount: () => number;
} {
	const callbacks = new Set<() => void>();
	return {
		adapter: {
			scheduleTimeout: (callback) => {
				callbacks.add(callback);
				return (): void => {
					callbacks.delete(callback);
				};
			},
		},
		fireAll: (): void => {
			const pending = Array.from(callbacks);
			callbacks.clear();
			for (const callback of pending) {
				callback();
			}
		},
		activeCount: (): number => callbacks.size,
	};
}

describe('Tier 2 Hegel PBT: typed NDJSON stream compiler fail-closed invariants (D3)', () => {
	it('fails closed with zero uncaught exceptions on random malformed NDJSON lines and prose', () => {
		hegel.test((tc) => {
			const malformedLine = tc.draw(
				generators.oneOf(
					generators.text({
						alphabet: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 :.,!?{}[]"',
						minSize: 1,
						maxSize: 80,
					}),
					generators.sampledFrom([
						'Sure! Here is your UI:',
						'{"type":"root","mode":"show"',
						'[]',
						'42',
						'"just a string"',
						'{"op":"add","path":"/root","value":"stack"}',
						'{"type":"root","mode":"show","title":"A","extra":1}',
						'{"type":"section","section":{"kind":"rawHtml","html":"<script>"}}',
						'{"type":"unknown"}',
					] as const),
				),
			);

			const parsed = parseStrictNdjsonFrame(malformedLine, testFrameSchema);
			if (parsed.kind === 'frame') {
				expect(['root', 'section', 'done']).toContain(parsed.frame.type);
				return;
			}
			if (parsed.kind === 'error') {
				expect(parsed.error.retryable).toBe(true);
			}
		}, hegelSettings);
	});

	it('rejects out-of-order frames, unknown sections, trailing prose, truncation, and empty streams across arbitrary chunk splits', () => {
		hegel.test((tc) => {
			const corruptionMode = tc.draw(
				generators.sampledFrom([
					'section-before-root',
					'duplicate-root',
					'frame-after-done',
					'unknown-section',
					'trailing-prose',
					'truncated-no-done',
					'zero-sections',
				] as const),
			);

			const lines: string[] = [];
			switch (corruptionMode) {
				case 'section-before-root':
					lines.push(
						JSON.stringify({
							type: 'section',
							section: { kind: 'notice', title: 'Oops', detail: 'Before root' },
						}),
						JSON.stringify({ type: 'root', mode: 'show', title: 'Late root' }),
						JSON.stringify({ type: 'done' }),
					);
					break;
				case 'duplicate-root':
					lines.push(
						JSON.stringify({ type: 'root', mode: 'show', title: 'First' }),
						JSON.stringify({ type: 'root', mode: 'show', title: 'Second' }),
						JSON.stringify({ type: 'done' }),
					);
					break;
				case 'frame-after-done':
					lines.push(
						JSON.stringify({ type: 'root', mode: 'show', title: 'Ok' }),
						JSON.stringify({
							type: 'section',
							section: { kind: 'notice', title: 'A', detail: 'B' },
						}),
						JSON.stringify({ type: 'done' }),
						JSON.stringify({
							type: 'section',
							section: { kind: 'notice', title: 'Late', detail: 'C' },
						}),
					);
					break;
				case 'unknown-section':
					lines.push(
						JSON.stringify({ type: 'root', mode: 'show', title: 'Bad section' }),
						JSON.stringify({
							type: 'section',
							section: { kind: 'rawHtml', html: '<img src=x>' },
						}),
						JSON.stringify({ type: 'done' }),
					);
					break;
				case 'trailing-prose':
					lines.push(
						JSON.stringify({ type: 'root', mode: 'show', title: 'Approvals' }),
						JSON.stringify({
							type: 'section',
							section: { kind: 'notice', title: 'A', detail: 'B' },
						}),
						'Let me know if you need anything else!',
					);
					break;
				case 'truncated-no-done':
					lines.push(
						JSON.stringify({ type: 'root', mode: 'show', title: 'Truncated' }),
						JSON.stringify({
							type: 'section',
							section: { kind: 'notice', title: 'A', detail: 'B' },
						}),
					);
					break;
				case 'zero-sections':
					lines.push(
						JSON.stringify({ type: 'root', mode: 'show', title: 'Empty' }),
						JSON.stringify({ type: 'done' }),
					);
					break;
			}

			const payload = `${lines.join('\n')}\n`;
			const splitAt = tc.draw(
				generators.integers({ minValue: 1, maxValue: Math.max(1, payload.length - 1) }),
			);
			const compiler = createValidatedNdjsonStreamCompiler({
				frameSchema: testFrameSchema,
				createAssembler: createTestAssembler,
			});
			const first = compiler.pushChunk(payload.slice(0, splitAt));
			if (!first.ok) {
				expect(first.error.retryable).toBe(true);
				return;
			}
			const second = compiler.pushChunk(payload.slice(splitAt));
			if (!second.ok) {
				expect(second.error.retryable).toBe(true);
				return;
			}
			const finished = compiler.finish(strictTestViewValidator);
			expect(finished.kind).toBe('error');
			if (finished.kind === 'error') {
				expect(finished.error.retryable).toBe(true);
			}
		}, hegelSettings);
	});

	it('compiles valid typed NDJSON streams identically regardless of arbitrary chunk boundaries and emits progressive partial views', async () => {
		const validLines = [
			JSON.stringify({ type: 'root', mode: 'detail-drawer', title: 'Workspace staging' }),
			JSON.stringify({
				type: 'section',
				section: { kind: 'keyValue', label: 'Workspace ID', value: 'ws-staging' },
			}),
			JSON.stringify({
				type: 'section',
				section: { kind: 'notice', title: 'All clear', detail: 'Zero pending items.' },
			}),
			JSON.stringify({ type: 'done' }),
		];
		const fullText = `${validLines.join('\n')}\n`;
		const encoder = new TextEncoder();

		async function* chunkedStream(chunkSize: number): AsyncGenerator<Uint8Array> {
			for (let offset = 0; offset < fullText.length; offset += chunkSize) {
				yield encoder.encode(fullText.slice(offset, offset + chunkSize));
			}
		}

		for (const chunkSize of [1, 7, 31, fullText.length]) {
			const timer = makeFakeTimer();
			const progressSectionCounts: number[] = [];
			const result = await consumeComposerNdjsonStream({
				stream: chunkedStream(chunkSize),
				frameSchema: testFrameSchema,
				createAssembler: createTestAssembler,
				validateView: strictTestViewValidator,
				timer: timer.adapter,
				onProgress: (partialView) => {
					progressSectionCounts.push(partialView.sections.length);
				},
			});
			expect(result.kind).toBe('complete');
			if (result.kind === 'complete') {
				expect(result.view.mode).toBe('detail-drawer');
				expect(result.view.sections).toHaveLength(2);
				expect(result.frameCount).toBe(4);
			}
			expect(progressSectionCounts).toEqual([1, 2]);
			expect(timer.activeCount()).toBe(0);
		}

		// Empty stream fails closed with empty-stream error code.
		async function* emptyStream(): AsyncGenerator<string> {
			yield '   \n\n';
		}
		const emptyResult = await consumeComposerNdjsonStream({
			stream: emptyStream(),
			frameSchema: testFrameSchema,
			createAssembler: createTestAssembler,
			validateView: strictTestViewValidator,
		});
		expect(emptyResult.kind).toBe('error');
		if (emptyResult.kind === 'error') {
			expect(emptyResult.error.code).toBe('empty-stream');
		}
	});

	it('cancels immediately on AbortSignal and timeout using an injected clock with zero late emissions', async () => {
		const progressEmissions: TestView[] = [];
		const abortController = new AbortController();
		const releaseGate = {
			release: (): void => {},
		};

		async function* gatedStream(): AsyncGenerator<string> {
			yield `${JSON.stringify({ type: 'root', mode: 'show', title: 'Late' })}\n`;
			await new Promise<void>((resolve) => {
				releaseGate.release = resolve;
			});
			yield `${JSON.stringify({
				type: 'section',
				section: { kind: 'notice', title: 'Late', detail: 'Should never emit' },
			})}\n`;
			yield `${JSON.stringify({ type: 'done' })}\n`;
		}

		const abortTimer = makeFakeTimer();
		const abortPromise = consumeComposerNdjsonStream({
			stream: gatedStream(),
			frameSchema: testFrameSchema,
			createAssembler: createTestAssembler,
			validateView: strictTestViewValidator,
			signal: abortController.signal,
			timer: abortTimer.adapter,
			onProgress: (view) => {
				progressEmissions.push(view);
			},
		});
		abortController.abort();
		releaseGate.release();
		const abortResult = await abortPromise;
		expect(abortResult).toEqual({ kind: 'aborted' });
		expect(progressEmissions).toHaveLength(0);
		expect(abortTimer.activeCount()).toBe(0);

		const timeoutTimer = makeFakeTimer();
		async function* stalledStream(): AsyncGenerator<string> {
			await new Promise<void>(() => {
				// Stalled intentionally until synthetic timeout fires.
			});
			yield '';
		}
		const timeoutPromise = consumeComposerNdjsonStream({
			stream: stalledStream(),
			frameSchema: testFrameSchema,
			createAssembler: createTestAssembler,
			validateView: strictTestViewValidator,
			timeoutMs: 5000,
			timer: timeoutTimer.adapter,
		});
		timeoutTimer.fireAll();
		const timeoutResult = await timeoutPromise;
		expect(timeoutResult.kind).toBe('error');
		if (timeoutResult.kind === 'error') {
			expect(timeoutResult.error.code).toBe('timeout');
			expect(timeoutResult.error.retryable).toBe(true);
		}
		expect(timeoutTimer.activeCount()).toBe(0);
	});

	it('enforces line, stream, frame, depth, and duplicate-key budgets on complete and unterminated payloads (P1-5)', async () => {
		// Unterminated line exceeding maxLineBytes fails BEFORE any newline arrives.
		async function* unterminatedLineStream(): AsyncGenerator<string> {
			yield '{"type":"root","mode":"show","title":"';
			yield 'a'.repeat(120);
		}
		const lineBudgetResult = await consumeComposerNdjsonStream({
			stream: unterminatedLineStream(),
			frameSchema: testFrameSchema,
			createAssembler: createTestAssembler,
			validateView: strictTestViewValidator,
			budgets: { maxLineBytes: 96 },
		});
		expect(lineBudgetResult.kind).toBe('error');
		if (lineBudgetResult.kind === 'error') {
			expect(lineBudgetResult.error.code).toBe('budget-exceeded');
		}

		// Complete line exceeding maxLineBytes fails closed.
		async function* oversizedCompleteLineStream(): AsyncGenerator<string> {
			yield `${JSON.stringify({ type: 'root', mode: 'show', title: 'x'.repeat(120) })}\n`;
			yield `${JSON.stringify({ type: 'done' })}\n`;
		}
		const completeLineBudget = await consumeComposerNdjsonStream({
			stream: oversizedCompleteLineStream(),
			frameSchema: testFrameSchema,
			createAssembler: createTestAssembler,
			validateView: strictTestViewValidator,
			budgets: { maxLineBytes: 96 },
		});
		expect(completeLineBudget.kind).toBe('error');
		if (completeLineBudget.kind === 'error') {
			expect(completeLineBudget.error.code).toBe('budget-exceeded');
		}

		// Unterminated stream exceeding maxStreamBytes fails closed.
		async function* oversizedTotalStream(): AsyncGenerator<string> {
			yield `${JSON.stringify({ type: 'root', mode: 'show', title: 'Ok' })}\n`;
			yield `${JSON.stringify({ type: 'section', section: { kind: 'notice', title: 'A', detail: 'b'.repeat(80) } })}\n`;
			yield 'still-streaming-without-newline'.repeat(4);
		}
		const streamBudgetResult = await consumeComposerNdjsonStream({
			stream: oversizedTotalStream(),
			frameSchema: testFrameSchema,
			createAssembler: createTestAssembler,
			validateView: strictTestViewValidator,
			budgets: { maxStreamBytes: 180 },
		});
		expect(streamBudgetResult.kind).toBe('error');
		if (streamBudgetResult.kind === 'error') {
			expect(streamBudgetResult.error.code).toBe('budget-exceeded');
		}

		// Frame count budget fails closed.
		async function* tooManyFramesStream(): AsyncGenerator<string> {
			yield `${JSON.stringify({ type: 'root', mode: 'show', title: 'Ok' })}\n`;
			yield `${JSON.stringify({ type: 'section', section: { kind: 'notice', title: '1', detail: 'a' } })}\n`;
			yield `${JSON.stringify({ type: 'section', section: { kind: 'notice', title: '2', detail: 'b' } })}\n`;
			yield `${JSON.stringify({ type: 'done' })}\n`;
		}
		const frameBudgetResult = await consumeComposerNdjsonStream({
			stream: tooManyFramesStream(),
			frameSchema: testFrameSchema,
			createAssembler: createTestAssembler,
			validateView: strictTestViewValidator,
			budgets: { maxFrames: 3 },
		});
		expect(frameBudgetResult.kind).toBe('error');
		if (frameBudgetResult.kind === 'error') {
			expect(frameBudgetResult.error.code).toBe('budget-exceeded');
		}

		// Duplicate JSON keys inside a frame line fail closed before JSON.parse.
		const dupLine = parseStrictNdjsonFrame(
			'{"type":"root","mode":"show","title":"First","title":"Spoofed"}',
			testFrameSchema,
		);
		expect(dupLine.kind).toBe('error');
		if (dupLine.kind === 'error') {
			expect(dupLine.error.code).toBe('invalid-frame');
		}

		// Excess JSON nesting depth inside a frame fails closed with budget-exceeded.
		const deepLine = parseStrictNdjsonFrame('{"a":[[[[[[1]]]]]]}', testFrameSchema, {
			maxNestingDepth: 4,
		});
		expect(deepLine.kind).toBe('error');
		if (deepLine.kind === 'error') {
			expect(deepLine.error.code).toBe('budget-exceeded');
		}
	});

	it('preserves multi-byte UTF-8 characters and escaped quotes/newlines across 1-byte chunk boundaries', async () => {
		const validLines = [
			JSON.stringify({
				type: 'root',
				mode: 'show',
				title: '日本語 "quoted"\nline 🚀',
			}),
			JSON.stringify({
				type: 'section',
				section: {
					kind: 'notice',
					title: 'Café \\\\ "test"',
					detail: 'Line1\nLine2 — 🔐',
				},
			}),
			JSON.stringify({ type: 'done' }),
		];
		const bytes = new TextEncoder().encode(`${validLines.join('\n')}\n`);
		async function* singleByteStream(): AsyncGenerator<Uint8Array> {
			for (let offset = 0; offset < bytes.byteLength; offset += 1) {
				yield bytes.slice(offset, offset + 1);
			}
		}

		const result = await consumeComposerNdjsonStream({
			stream: singleByteStream(),
			frameSchema: testFrameSchema,
			createAssembler: createTestAssembler,
			validateView: strictTestViewValidator,
		});
		expect(result.kind).toBe('complete');
		if (result.kind === 'complete') {
			expect(result.view.title).toBe('日本語 "quoted"\nline 🚀');
			expect(result.view.sections[0]).toEqual({
				kind: 'notice',
				title: 'Café \\\\ "test"',
				detail: 'Line1\nLine2 — 🔐',
			});
		}
	});

	it('fails closed on invalid UTF-8 byte sequences instead of silently inserting U+FFFD (R2 P2-2)', async () => {
		const encoder = new TextEncoder();
		async function* invalidUtf8Stream(): AsyncGenerator<Uint8Array> {
			const prefix = encoder.encode('{"type":"root","mode":"show","title":"Bad ');
			const invalid = new Uint8Array([0xff, 0xfe]);
			const suffix = encoder.encode('"}\n{"type":"done"}\n');
			const combined = new Uint8Array(prefix.byteLength + invalid.byteLength + suffix.byteLength);
			combined.set(prefix, 0);
			combined.set(invalid, prefix.byteLength);
			combined.set(suffix, prefix.byteLength + invalid.byteLength);
			yield combined;
		}
		const invalidResult = await consumeComposerNdjsonStream({
			stream: invalidUtf8Stream(),
			frameSchema: testFrameSchema,
			createAssembler: createTestAssembler,
			validateView: strictTestViewValidator,
		});
		expect(invalidResult.kind).toBe('error');
		if (invalidResult.kind === 'error') {
			expect(invalidResult.error.code).toBe('malformed-json');
		}

		// Truncated trailing UTF-8 multibyte sequence at EOF also fails closed.
		async function* truncatedUtf8Stream(): AsyncGenerator<Uint8Array> {
			const prefix = encoder.encode('{"type":"root","mode":"show","title":"Ok"}\n');
			const truncatedLead = new Uint8Array([0xf0, 0x9f]);
			const combined = new Uint8Array(prefix.byteLength + truncatedLead.byteLength);
			combined.set(prefix, 0);
			combined.set(truncatedLead, prefix.byteLength);
			yield combined;
		}
		const truncatedResult = await consumeComposerNdjsonStream({
			stream: truncatedUtf8Stream(),
			frameSchema: testFrameSchema,
			createAssembler: createTestAssembler,
			validateView: strictTestViewValidator,
		});
		expect(truncatedResult.kind).toBe('error');
		if (truncatedResult.kind === 'error') {
			expect(truncatedResult.error.code).toBe('malformed-json');
		}
	});
});
