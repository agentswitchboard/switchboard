import { describe, expect, it } from 'vitest';

import {
	layoutSchema,
	type Beat,
	type FramePacing,
} from '#sign-in-test-support/ui-taste/ui-taste-contracts';
import { measureIsolatedTransition } from '#sign-in-test-support/ui-taste/ui-taste-runner';

it('preserves all flagged labels beyond the twelve examples and rejects visual-only readings', () => {
	const targets = layoutSchema.shape.compactTouchTargets;
	const flaggedLabels = Array.from({ length: 13 }, (_, index) => `Target ${String(index + 1)}`);
	const sample = flaggedLabels.slice(0, 12).map((label) => ({
		label,
		width: 44,
		height: 44,
		visualWidth: 32,
		visualHeight: 32,
		hitTestMisses: 1,
	}));
	const readings = { count: 13, flaggedLabels, sample };
	expect(targets.parse(readings)).toEqual(readings);
	expect(targets.safeParse({ ...readings, sample: [...sample, sample[0]] }).success).toBe(false);
	expect(
		targets.safeParse({ ...readings, sample: [{ label: 'Bare', width: 28, height: 28 }] }).success,
	).toBe(false);
});

type CaptureBeat = (beat: Beat) => Promise<void>;

const framePacing: FramePacing = {
	sampleCount: 16,
	p50FrameMs: 16,
	p95FrameMs: 16,
	worstFrameMs: 16,
	droppedFramesOver32Ms: 0,
	effectiveFps: 62.5,
	cpuThrottleRate: 4,
};

function flushMicrotasks(): Promise<void> {
	let pending = Promise.resolve();
	for (let tick = 0; tick < 10; tick += 1) pending = pending.then((): void => undefined);
	return pending;
}

describe('measureIsolatedTransition', () => {
	it('runs the cold transition during sampling and waits for the shift drain before capture', async (): Promise<void> => {
		const sampling = Promise.withResolvers<FramePacing>();
		const coldReturn = Promise.withResolvers<void>();
		const events: string[] = [];
		let passes = 0;
		const result = measureIsolatedTransition({
			sampleFrames: async (): Promise<FramePacing> => {
				events.push('sampling');
				const frames = await sampling.promise;
				events.push('sampled');
				return frames;
			},
			runTransition: async (capture: CaptureBeat): Promise<void> => {
				passes += 1;
				events.push(`pass ${passes}`);
				await capture('02-mid-transition');
				await capture('03-settled');
				await capture('04-return');
				if (passes === 1) coldReturn.resolve();
			},
			waitForSettledAnimations: async (): Promise<void> => {
				await Promise.resolve();
				events.push('settled');
			},
			capture: (beat: Beat): Promise<void> => {
				events.push(beat);
				return Promise.resolve();
			},
			readShifts: async (): Promise<{ cls: number; cspViolations: number }> => {
				await Promise.resolve();
				events.push('drained');
				return passes === 1 ? { cls: 0.12, cspViolations: 1 } : { cls: 0.4, cspViolations: 3 };
			},
		});

		await coldReturn.promise;
		// Give a premature drain and screenshot pass time to run while sampling is still blocked.
		await flushMicrotasks();
		expect(events).toEqual(['sampling', 'pass 1']);
		sampling.resolve(framePacing);
		await expect(result).resolves.toEqual({ framePacing, interactionCls: 0.12, cspViolations: 3 });
		expect(events).toEqual([
			'sampling',
			'pass 1',
			'sampled',
			'drained',
			'pass 2',
			'02-mid-transition',
			'settled',
			'03-settled',
			'settled',
			'04-return',
			'drained',
		]);
	});

	it('keeps a null interaction CLS and includes CSP violations from the screenshot pass', async (): Promise<void> => {
		const webkitPacing = { ...framePacing, cpuThrottleRate: null };
		let violations = 0;
		const result = await measureIsolatedTransition({
			sampleFrames: (): Promise<FramePacing> => Promise.resolve(webkitPacing),
			runTransition: (capture: CaptureBeat): Promise<void> => capture('04-return'),
			waitForSettledAnimations: (): Promise<void> => Promise.resolve(),
			capture: (): Promise<void> => {
				violations += 1;
				return Promise.resolve();
			},
			readShifts: (): Promise<{ cls: null; cspViolations: number }> =>
				Promise.resolve({ cls: null, cspViolations: violations }),
		});
		expect(result).toEqual({ framePacing: webkitPacing, interactionCls: null, cspViolations: 1 });
	});

	it.each(['sampling', 'pass 1', 'pass 2'])(
		'propagates the original %s error',
		async (stage: string): Promise<void> => {
			const failure = new Error(stage);
			let passes = 0;
			const result = measureIsolatedTransition({
				sampleFrames: (): Promise<FramePacing> =>
					stage === 'sampling' ? Promise.reject(failure) : Promise.resolve(framePacing),
				runTransition: (): Promise<void> => {
					passes += 1;
					return stage === `pass ${passes}` ? Promise.reject(failure) : Promise.resolve();
				},
				waitForSettledAnimations: (): Promise<void> => Promise.resolve(),
				capture: (): Promise<void> => Promise.resolve(),
				readShifts: (): Promise<{ cls: number; cspViolations: number }> =>
					Promise.resolve({ cls: 0, cspViolations: 0 }),
			});
			await expect(result).rejects.toBe(failure);
			expect(passes).toBe(stage === 'pass 2' ? 2 : 1);
		},
	);
});
