import { describe, expect, it, vi } from 'vitest';

import {
	framePacingSampleCount,
	initializePageObservers,
	isWebKitScreenshotConsoleError,
	summarizeFramePacing,
} from '#sign-in-test-support/ui-taste/ui-taste-browser-probes';
import {
	beats,
	evaluateUiTasteJourney,
	evaluateUiTasteReport,
	scrollSchema,
	viewportFor,
	type JourneyObservation,
} from '#sign-in-test-support/ui-taste/ui-taste-contracts';
import { renderStoryboardContactSheetHtml } from '#sign-in-test-support/ui-taste/ui-taste-storyboard-html';

describe('WebKit screenshot stylesheet toggle', () => {
	it('matches only the exact stylesheet refusal at error level', () => {
		const refusal =
			"Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive of the Content Security Policy.";
		expect(isWebKitScreenshotConsoleError('error', refusal)).toBe(true);
		expect(isWebKitScreenshotConsoleError('warning', refusal)).toBe(false);
		expect(
			isWebKitScreenshotConsoleError('error', refusal.replace('style-src', 'script-src')),
		).toBe(false);
		expect(isWebKitScreenshotConsoleError('error', refusal + ' extra')).toBe(false);
		expect(isWebKitScreenshotConsoleError('error', 'probe-fault')).toBe(false);
	});

	it.each(['webkit', 'chromium'] as const)('counts every other CSP event on %s', (engine) => {
		const events = new EventTarget();
		const toggle = { violatedDirective: 'style-src-elem', blockedURI: 'inline', sourceFile: '' };
		const emit = (changes: Partial<typeof toggle> = {}): void => {
			events.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), toggle, changes));
		};
		vi.stubGlobal('window', {});
		vi.stubGlobal('document', events);
		try {
			initializePageObservers(engine);
			const meter = window.switchboardShiftMeter;
			emit();
			expect(meter.cspViolations).toBe(1);
			meter.setExpectWebKitScreenshotStyleToggle(true);
			emit({ violatedDirective: 'script-src' });
			emit({ violatedDirective: 'style-src-attr' });
			emit({ blockedURI: 'data' });
			emit({ sourceFile: 'app.js' });
			expect(meter.cspViolations).toBe(5);
			emit();
			const afterToggle = engine === 'webkit' ? 5 : 6;
			expect(meter.cspViolations).toBe(afterToggle);
			emit();
			expect(meter.cspViolations).toBe(afterToggle + 1);
			meter.setExpectWebKitScreenshotStyleToggle(true);
			meter.setExpectWebKitScreenshotStyleToggle(false);
			emit();
			expect(meter.cspViolations).toBe(afterToggle + 2);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

const control = {
	engine: 'chromium',
	journey: 'people',
	viewportProfile: 'phone-portrait',
	viewport: viewportFor('chromium', 'phone-portrait'),
	horizontalOverflowPx: 1,
	turnstileOverhangPx: null,
	appViewportZoomLocked: true,
	undersizedPhoneInputs: [],
	fixedInsideMainCount: 0,
	checkedEmails: 5,
	midWordEmailBreaks: [],
	stickyHeaderOcclusionPx: 2,
	deadVoidGapPx: 16,
	scrollable: true,
	beforeScrollTop: 0,
	afterScrollTop: 320,
	scrollMechanism: 'wheel',
	scrollChainingTrapped: false,
	scrollChainingNote: null,
	pageLoadCls: 0.25,
	interactionCls: 0.53,
	compactTouchTargets: {
		count: 1,
		flaggedLabels: ['<Open & "close">'],
		sample: [
			{
				label: '<Open & "close">',
				width: 44,
				height: 44,
				visualWidth: 32,
				visualHeight: 32,
				hitTestMisses: 2,
			},
		],
	},
	webFontLoaded: { interLoaded: true, jetbrainsMonoLoaded: false, loadedFamilies: ['inter'] },
	mobileChromeDensity: {
		firstContentTopPx: 211,
		viewportHeightPx: 844,
		chromeRatio: 0.25,
		orphanActionRows: 1,
	},
	copySlopFlags: ['TODO:', '<script>'],
	framePacing: {
		sampleCount: 16,
		p50FrameMs: 16,
		p95FrameMs: 120,
		worstFrameMs: 120,
		droppedFramesOver32Ms: 1,
		effectiveFps: 40,
		cpuThrottleRate: 4,
	},
	consoleErrors: 0,
	pageErrors: 0,
	cspViolations: 0,
	screenshots: beats.map((beat) => ({ beat, file: `people-${beat}.png`, byteLength: 120 })),
} satisfies JourneyObservation;

function frameWindowWithSpikes(spikes: readonly number[]): number[] {
	const regularFrames = Array.from(
		{ length: framePacingSampleCount - spikes.length },
		(): number => 16.7,
	);
	return [...spikes, ...regularFrames];
}

describe('frame pacing', () => {
	for (const spikes of [[166.7], [166.7, 149.9]]) {
		it(`reports spikes of ${spikes.join(' and ')} ms without failing p95`, (): void => {
			const framePacing = summarizeFramePacing(frameWindowWithSpikes(spikes), 4);

			expect(framePacing).toMatchObject({
				sampleCount: 40,
				p50FrameMs: 16.7,
				p95FrameMs: 16.7,
				worstFrameMs: 166.7,
				droppedFramesOver32Ms: spikes.length,
				cpuThrottleRate: 4,
			});
			expect(evaluateUiTasteJourney({ ...control, framePacing })).toMatchObject({
				verdict: 'PASS',
				failures: [],
			});
		});
	}

	it('allows a single frame at the 300 ms limit', (): void => {
		const framePacing = summarizeFramePacing(frameWindowWithSpikes([300]), 4);

		expect(framePacing).toMatchObject({ sampleCount: 40, p95FrameMs: 16.7, worstFrameMs: 300 });
		expect(evaluateUiTasteJourney({ ...control, framePacing })).toMatchObject({
			verdict: 'PASS',
			failures: [],
		});
	});

	it.each([300.01, 300.1, 5000])(
		'fails a single %s ms freeze even when p95 is 16.7 ms',
		(freezeMs: number): void => {
			const framePacing = summarizeFramePacing(frameWindowWithSpikes([freezeMs]), 4);

			expect(framePacing).toMatchObject({
				sampleCount: 40,
				p95FrameMs: 16.7,
				worstFrameMs: freezeMs,
				droppedFramesOver32Ms: 1,
			});
			expect(evaluateUiTasteJourney({ ...control, framePacing })).toMatchObject({
				verdict: 'FAIL',
				failures: ['framePacing'],
			});
		},
	);

	it('fails the journey when three of 40 frames exceed 120 ms', (): void => {
		expect(framePacingSampleCount).toBe(40);
		const framePacing = summarizeFramePacing(frameWindowWithSpikes([140, 140, 140]), 4);

		expect(framePacing.p95FrameMs).toBe(140);
		expect(evaluateUiTasteJourney({ ...control, framePacing })).toMatchObject({
			verdict: 'FAIL',
			failures: ['framePacing'],
		});
	});

	it('fails the journey when the probe returns no samples', (): void => {
		const framePacing = summarizeFramePacing([], 4);

		expect(framePacing.sampleCount).toBe(0);
		expect(evaluateUiTasteJourney({ ...control, framePacing })).toMatchObject({
			verdict: 'FAIL',
			failures: ['framePacing'],
		});
	});

	it('uses all elapsed time for FPS and counts only intervals above 32 ms as dropped', (): void => {
		expect(summarizeFramePacing([48, 10, 32, 10], null)).toEqual({
			sampleCount: 4,
			p50FrameMs: 10,
			p95FrameMs: 48,
			worstFrameMs: 48,
			droppedFramesOver32Ms: 1,
			effectiveFps: 40,
			cpuThrottleRate: null,
		});
	});
});

describe('storyboard verdicts', () => {
	it.each([0, 1])(
		'allows %i px of Turnstile overhang and shows the measurement',
		(turnstileOverhangPx: number): void => {
			const report = evaluateUiTasteReport('node', [
				{ ...control, journey: 'sign-in-landing', turnstileOverhangPx },
			]);
			expect(report.verdict).toBe('PASS');
			expect(renderStoryboardContactSheetHtml(report)).toContain(
				`Turnstile overhang · ${String(turnstileOverhangPx)} px`,
			);
		},
	);

	it('holds inclusive limits and reports design advisories without failing the run', () => {
		const row = evaluateUiTasteJourney(control);
		expect(row).toEqual({ ...control, verdict: 'PASS', failures: [], clsNeedsImprovement: true });
		expect(
			evaluateUiTasteJourney({
				...control,
				framePacing: { ...control.framePacing, p95FrameMs: 120, worstFrameMs: 300 },
			}).verdict,
		).toBe('PASS');
		expect(evaluateUiTasteJourney({ ...control, pageLoadCls: 0.1 }).clsNeedsImprovement).toBe(
			false,
		);
		expect(
			evaluateUiTasteJourney({ ...control, stickyHeaderOcclusionPx: null, deadVoidGapPx: null })
				.verdict,
		).toBe('PASS');
	});

	const violations: [string, JourneyObservation][] = [
		['appViewportZoomLocked', { ...control, appViewportZoomLocked: false }],
		['horizontalOverflowPx', { ...control, horizontalOverflowPx: 2 }],
		['turnstileOverhangPx', { ...control, journey: 'sign-in-landing', turnstileOverhangPx: 2 }],
		['turnstileOverhangPx', { ...control, journey: 'sign-in-landing', turnstileOverhangPx: 12 }],
		[
			'undersizedPhoneInputs',
			{ ...control, undersizedPhoneInputs: [{ tag: 'input', fontSize: 11.99 }] },
		],
		['fixedInsideMainCount', { ...control, fixedInsideMainCount: 1 }],
		[
			'midWordEmailBreaks',
			{
				...control,
				midWordEmailBreaks: [
					{ text: 'bob@example.invalid', segment: 'bob@', wordBreak: 'normal', rectCount: 2 },
				],
			},
		],
		['stickyHeaderOcclusionPx', { ...control, stickyHeaderOcclusionPx: 3 }],
		['deadVoidGapPx', { ...control, deadVoidGapPx: 17 }],
		['scrollChainingTrapped', { ...control, afterScrollTop: 0, scrollChainingTrapped: true }],
		[
			'webFontLoaded',
			{
				...control,
				webFontLoaded: {
					interLoaded: false,
					jetbrainsMonoLoaded: true,
					loadedFamilies: ['jetbrains mono'],
				},
			},
		],
		['pageLoadCls', { ...control, pageLoadCls: 0.25001 }],
		['framePacing', { ...control, framePacing: { ...control.framePacing, sampleCount: 0 } }],
		['framePacing', { ...control, framePacing: { ...control.framePacing, p95FrameMs: 120.01 } }],
		[
			'framePacing',
			{
				...control,
				framePacing: { ...control.framePacing, p95FrameMs: 16.7, worstFrameMs: 300.01 },
			},
		],
		['consoleErrors', { ...control, consoleErrors: 1 }],
		['pageErrors', { ...control, pageErrors: 1 }],
		['cspViolations', { ...control, cspViolations: 1 }],
		['screenshots', { ...control, screenshots: control.screenshots.slice(1) }],
		[
			'screenshots',
			{ ...control, screenshots: control.screenshots.map((shot) => ({ ...shot, byteLength: 0 })) },
		],
		['screenshots', { ...control, screenshots: control.screenshots.toReversed() }],
		[
			'screenshots',
			{
				...control,
				screenshots: control.screenshots.map((shot) => ({ ...shot, file: 'same.png' })),
			},
		],
	];
	it.each(violations)('fails the journey and report on %s', (rule, observation) => {
		expect(evaluateUiTasteJourney(observation)).toMatchObject({
			verdict: 'FAIL',
			failures: [rule],
		});
		expect(evaluateUiTasteReport('node', [control, observation]).verdict).toBe('FAIL');
	});
	it('keeps mobile WebKit gaps visible and refuses a fabricated wheel result', () => {
		const row = evaluateUiTasteJourney({
			...control,
			engine: 'webkit',
			viewport: viewportFor('webkit', 'phone-portrait'),
			pageLoadCls: null,
			interactionCls: null,
			framePacing: { ...control.framePacing, cpuThrottleRate: null },
			scrollMechanism: 'scrollBy',
			scrollChainingTrapped: null,
			scrollChainingNote: 'not-observable-on-mobile-webkit',
		});
		expect(row).toMatchObject({
			verdict: 'PASS',
			pageLoadCls: null,
			interactionCls: null,
			clsNeedsImprovement: false,
			scrollChainingTrapped: null,
		});
		expect(evaluateUiTasteJourney({ ...control, engine: 'webkit' }).failures).toEqual([
			'scrollMechanism',
		]);
		expect(
			scrollSchema.safeParse({
				scrollMechanism: 'scrollBy',
				scrollable: true,
				beforeScrollTop: 0,
				afterScrollTop: 320,
				stickyHeaderOcclusionPx: 0,
				scrollChainingTrapped: false,
				scrollChainingNote: null,
			}).success,
		).toBe(false);
	});
	it('requires observations and private relative image names', () => {
		expect(() => evaluateUiTasteReport('node', [])).toThrow();
		expect(() =>
			evaluateUiTasteJourney({
				...control,
				screenshots: control.screenshots.map((shot) => ({ ...shot, file: '../outside.png' })),
			}),
		).toThrow();
	});
	it('renders every frame with escaped copy, telemetry and the hardware boundary', () => {
		const html = renderStoryboardContactSheetHtml(evaluateUiTasteReport('cloudflare', [control]));
		for (const shot of control.screenshots) expect(html).toContain(`src="${shot.file}"`);
		expect(html).toContain('&lt;Open &amp; &quot;close&quot;&gt;');
		expect(html).toContain('&lt;script&gt;');
		expect(html).not.toContain('<script>');
		expect(html).not.toContain('Turnstile overhang');
		for (const label of [
			'Needs improvement',
			'Interaction CLS',
			'Compact touch targets',
			'Inter loaded',
			'First content · 211 px',
			'Chrome ratio · 0.25',
			'Orphan action rows · 1',
			'32 × 32 px visual',
			'2 misses',
			'Frames &gt;32 ms',
			'FPS',
			'TODO:',
			'Physical iOS Safari',
			'touch scroll traps',
		])
			expect(html).toContain(label);
	});

	it('separates mobile device emulation from the desktop breakpoint in landscape', () => {
		expect(viewportFor('webkit', 'phone-portrait')).toEqual({
			width: 393,
			height: 659,
			isMobile: true,
			hasTouch: true,
			deviceScaleFactor: 3,
		});
		expect(viewportFor('chromium', 'phone-portrait')).toMatchObject({ width: 390, height: 844 });
		for (const engine of ['chromium', 'webkit'] as const) {
			expect(viewportFor(engine, 'phone-narrow')).toMatchObject({ width: 360, height: 800 });
			expect(viewportFor(engine, 'phone-landscape')).toMatchObject({
				width: 844,
				height: 390,
				isMobile: true,
				hasTouch: true,
			});
			expect(viewportFor(engine, 'desktop')).toEqual({
				width: 1440,
				height: 900,
				isMobile: false,
				hasTouch: false,
				deviceScaleFactor: 1,
			});
		}
	});
});
