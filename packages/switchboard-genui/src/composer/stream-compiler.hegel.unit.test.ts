import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import type { Spec } from '@json-render/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	consumeComposerJsonlStream,
	createValidatedJsonlStreamCompiler,
	parseStrictJsonPatchLine,
	type ComposerSpecValidationResult,
	type ComposerTimerAdapter,
} from './stream-compiler';

z.config({ jitless: true });

const hegelSettings = {
	testCases: 200,
	seed: 20261203,
	derandomize: true,
	database: hegel.Database.disabled,
};

const testElementSchema = z.object({
	type: z.enum(['SectionStack', 'StatusNotice', 'ClarifyChoices']),
	props: z.record(z.string(), z.unknown()),
	children: z.array(z.string()).exactOptional(),
});

const testSpecSchema = z.object({
	root: z.string().min(1),
	elements: z.record(z.string(), testElementSchema),
});

function strictTestSpecValidator(candidate: unknown): ComposerSpecValidationResult {
	const parsed = testSpecSchema.safeParse(candidate);
	if (!parsed.success) {
		return {
			kind: 'rejected',
			issues: parsed.error.issues.map((issue) => issue.message),
		};
	}
	if (!Object.hasOwn(parsed.data.elements, parsed.data.root)) {
		return { kind: 'rejected', issues: ['spec.root missing from elements'] };
	}
	return { kind: 'valid', spec: parsed.data };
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

describe('Tier 2 Hegel PBT: RFC 6902 JSONL stream compiler fail-closed invariants (R8)', () => {
	it('fails closed with zero uncaught exceptions on random malformed JSONL frames and prose', () => {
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
						'{"op":"add","path":"/root"',
						'[]',
						'42',
						'"just a string"',
						'{"op":"eval","path":"/root","value":"x"}',
						'{"op":"add","path":"/__proto__/polluted","value":true}',
						'{"op":"add","path":"/elements/a/constructor","value":"bad"}',
						'{"op":"add","path":"/unknownRoot","value":1}',
						'{"op":"add","path":"/root","value":"a","extra":1}',
					] as const),
				),
			);

			const parsed = parseStrictJsonPatchLine(malformedLine);
			if (parsed.kind === 'patch') {
				expect(parsed.patch.path.startsWith('/')).toBe(true);
				expect(parsed.patch.path).not.toContain('__proto__');
				expect(parsed.patch.path).not.toContain('constructor');
				expect(parsed.patch.path).not.toContain('prototype');
				return;
			}
			if (parsed.kind === 'error') {
				expect(parsed.error.retryable).toBe(true);
			}
		}, hegelSettings);
	});

	it('rejects mixed valid/invalid streams and unknown component types fail-closed across arbitrary chunk splits', () => {
		hegel.test((tc) => {
			const unknownType = tc.draw(
				generators.sampledFrom([
					'RawHtml',
					'ScriptTag',
					'DangerouslySetInnerHtml',
					'AdminBackdoor',
					'ChatBubble',
				] as const),
			);
			const corruptionMode = tc.draw(
				generators.sampledFrom([
					'unknown-component',
					'trailing-prose',
					'invalid-op',
					'prototype-path',
				] as const),
			);

			const lines: string[] = [
				JSON.stringify({ op: 'add', path: '/root', value: 'stack' }),
				JSON.stringify({
					op: 'add',
					path: '/elements/stack',
					value: {
						type: corruptionMode === 'unknown-component' ? unknownType : 'SectionStack',
						props: { title: 'Approvals' },
						children: [],
					},
				}),
			];
			if (corruptionMode === 'trailing-prose') {
				lines.push('Let me know if you need anything else!');
			} else if (corruptionMode === 'invalid-op') {
				lines.push(JSON.stringify({ op: 'merge', path: '/root', value: 'stack' }));
			} else if (corruptionMode === 'prototype-path') {
				lines.push(JSON.stringify({ op: 'add', path: '/elements/__proto__/injected', value: 'x' }));
			}

			const payload = `${lines.join('\n')}\n`;
			const splitAt = tc.draw(
				generators.integers({ minValue: 1, maxValue: Math.max(1, payload.length - 1) }),
			);
			const compiler = createValidatedJsonlStreamCompiler();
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
			const finished = compiler.finish(strictTestSpecValidator);
			expect(finished.kind).toBe('error');
			if (finished.kind === 'error') {
				expect(finished.error.retryable).toBe(true);
			}
		}, hegelSettings);
	});

	it('compiles valid RFC 6902 JSONL streams identically regardless of arbitrary chunk boundaries', async () => {
		const validLines = [
			JSON.stringify({ op: 'add', path: '/root', value: 'stack' }),
			JSON.stringify({
				op: 'add',
				path: '/elements/stack',
				value: {
					type: 'SectionStack',
					props: { title: 'Pending approvals' },
					children: ['notice'],
				},
			}),
			JSON.stringify({
				op: 'add',
				path: '/elements/notice',
				value: {
					type: 'StatusNotice',
					props: { tone: 'info', title: 'All clear', detail: 'Zero pending items.' },
					children: [],
				},
			}),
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
			const result = await consumeComposerJsonlStream({
				stream: chunkedStream(chunkSize),
				validateSpec: strictTestSpecValidator,
				timer: timer.adapter,
			});
			expect(result.kind).toBe('complete');
			if (result.kind === 'complete') {
				expect(result.spec.root).toBe('stack');
				expect(result.patchCount).toBe(3);
			}
			expect(timer.activeCount()).toBe(0);
		}
	});

	it('cancels immediately on AbortSignal and timeout using an injected clock with zero late emissions', async () => {
		const progressEmissions: Spec[] = [];
		const abortController = new AbortController();
		const releaseGate = {
			release: (): void => {},
		};

		async function* gatedStream(): AsyncGenerator<string> {
			yield `${JSON.stringify({ op: 'add', path: '/root', value: 'stack' })}\n`;
			await new Promise<void>((resolve) => {
				releaseGate.release = resolve;
			});
			yield `${JSON.stringify({
				op: 'add',
				path: '/elements/stack',
				value: { type: 'SectionStack', props: { title: 'Late' }, children: [] },
			})}\n`;
		}

		const abortTimer = makeFakeTimer();
		const abortPromise = consumeComposerJsonlStream({
			stream: gatedStream(),
			validateSpec: strictTestSpecValidator,
			signal: abortController.signal,
			timer: abortTimer.adapter,
			onProgress: (spec) => {
				progressEmissions.push(spec);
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
		const timeoutPromise = consumeComposerJsonlStream({
			stream: stalledStream(),
			validateSpec: strictTestSpecValidator,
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
});
