import { z } from 'zod';

export const engines = ['chromium', 'webkit'] as const;
export type Engine = (typeof engines)[number];
export const viewportProfiles = [
	'phone-portrait',
	'phone-narrow',
	'phone-landscape',
	'desktop',
] as const;
export type ViewportProfile = (typeof viewportProfiles)[number];
export const journeyNames = [
	'sign-in-landing',
	'approvals',
	'workspaces',
	'machines',
	'people',
	'security',
] as const;
export type JourneyName = (typeof journeyNames)[number];
export const journeyRoutes = {
	'sign-in-landing': '/sign-in',
	approvals: '/approvals',
	workspaces: '/organization-admin',
	machines: '/machines',
	people: '/people',
	security: '/me',
} as const satisfies Record<JourneyName, string>;
export const beats = ['01-before', '02-mid-transition', '03-settled', '04-return'] as const;
export type Beat = (typeof beats)[number];

const pixels = z.int().positive();
const count = z.int().nonnegative();
const measurement = z.number().nonnegative();
const viewportSchema = z.strictObject({
	width: pixels,
	height: pixels,
	deviceScaleFactor: z.literal([1, 3]),
	isMobile: z.boolean(),
	hasTouch: z.boolean(),
});
export type Viewport = z.infer<typeof viewportSchema>;
export function viewportFor(engine: Engine, profile: ViewportProfile): Viewport {
	const phone = { deviceScaleFactor: 3, isMobile: true, hasTouch: true } as const;
	switch (profile) {
		case 'desktop':
			return { width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false };
		case 'phone-portrait':
			return engine === 'webkit'
				? { ...phone, width: 393, height: 659 }
				: { ...phone, width: 390, height: 844 };
		case 'phone-landscape':
			return { ...phone, width: 844, height: 390 };
		case 'phone-narrow':
			return { ...phone, width: 360, height: 800 };
		default:
			return profile satisfies never;
	}
}

const scrollReadings = {
	scrollable: z.boolean(),
	beforeScrollTop: z.number(),
	afterScrollTop: z.number(),
	stickyHeaderOcclusionPx: count.nullable(),
};
export const scrollSchema = z.discriminatedUnion('scrollMechanism', [
	z.strictObject({
		...scrollReadings,
		scrollMechanism: z.literal('wheel'),
		scrollChainingTrapped: z.boolean(),
		scrollChainingNote: z.null(),
	}),
	z.strictObject({
		...scrollReadings,
		scrollMechanism: z.literal('scrollBy'),
		scrollChainingTrapped: z.null(),
		scrollChainingNote: z.literal('not-observable-on-mobile-webkit'),
	}),
]);
export type ScrollObservation = z.infer<typeof scrollSchema>;
const framePacingSchema = z.strictObject({
	sampleCount: count,
	p50FrameMs: measurement,
	p95FrameMs: measurement,
	worstFrameMs: measurement,
	droppedFramesOver32Ms: count,
	effectiveFps: measurement,
	cpuThrottleRate: z.literal(4).nullable(),
});
export type FramePacing = z.infer<typeof framePacingSchema>;
export const layoutSchema = z.strictObject({
	horizontalOverflowPx: count,
	turnstileOverhangPx: count.nullable(),
	appViewportZoomLocked: z.boolean(),
	undersizedPhoneInputs: z.array(z.strictObject({ tag: z.string(), fontSize: measurement })),
	fixedInsideMainCount: count,
	midWordEmailBreaks: z.array(
		z.strictObject({
			text: z.string(),
			segment: z.string(),
			rectCount: count,
			wordBreak: z.string(),
		}),
	),
	checkedEmails: count,
	deadVoidGapPx: count.nullable(),
	webFontLoaded: z.strictObject({
		interLoaded: z.boolean(),
		jetbrainsMonoLoaded: z.boolean(),
		loadedFamilies: z.array(z.string()),
	}),
	mobileChromeDensity: z
		.strictObject({
			firstContentTopPx: count.nullable(),
			viewportHeightPx: pixels,
			chromeRatio: measurement.nullable(),
			orphanActionRows: count,
		})
		.nullable(),
	compactTouchTargets: z.strictObject({
		flaggedLabels: z.array(z.string()),
		count,
		sample: z
			.array(
				z.strictObject({
					label: z.string(),
					width: measurement,
					height: measurement,
					visualWidth: measurement,
					visualHeight: measurement,
					hitTestMisses: count,
				}),
			)
			.max(12),
	}),
	copySlopFlags: z.array(z.string()),
});
export type LayoutObservation = z.infer<typeof layoutSchema>;
const screenshotSchema = z.strictObject({
	beat: z.enum(beats),
	file: z.string().regex(/^[a-z0-9-]+\.png$/u),
	byteLength: count,
});
export type Screenshot = z.infer<typeof screenshotSchema>;
const observationFields = {
	...layoutSchema.shape,
	journey: z.enum(journeyNames),
	engine: z.enum(engines),
	viewportProfile: z.enum(viewportProfiles),
	viewport: viewportSchema,
	pageLoadCls: measurement.nullable(),
	interactionCls: measurement.nullable(),
	framePacing: framePacingSchema,
	consoleErrors: count,
	pageErrors: count,
	cspViolations: count,
	screenshots: z.array(screenshotSchema),
};
const observationSchema = z.discriminatedUnion('scrollMechanism', [
	scrollSchema.options[0].extend(observationFields),
	scrollSchema.options[1].extend(observationFields),
]);
export type JourneyObservation = z.infer<typeof observationSchema>;
const verdict = z.enum(['PASS', 'FAIL']);
const assessment = { failures: z.array(z.string()), clsNeedsImprovement: z.boolean(), verdict };
export const uiTasteReportSchema = z.strictObject({
	host: z.enum(['cloudflare', 'node']),
	verdict,
	journeys: z
		.array(
			z.discriminatedUnion('scrollMechanism', [
				observationSchema.options[0].extend(assessment),
				observationSchema.options[1].extend(assessment),
			]),
		)
		.min(1),
});
export type UiTasteReport = z.infer<typeof uiTasteReportSchema>;
export type JourneyResult = UiTasteReport['journeys'][number];

export function evaluateUiTasteJourney(observation: JourneyObservation): JourneyResult {
	const row = observationSchema.parse(observation);
	const failures: string[] = [];
	if (!row.webFontLoaded.interLoaded) failures.push('webFontLoaded');
	if (row.horizontalOverflowPx > 1) failures.push('horizontalOverflowPx');
	if (row.turnstileOverhangPx !== null && row.turnstileOverhangPx > 1)
		failures.push('turnstileOverhangPx');
	if (!row.appViewportZoomLocked) failures.push('appViewportZoomLocked');
	if (row.undersizedPhoneInputs.length > 0) failures.push('undersizedPhoneInputs');
	if (row.fixedInsideMainCount > 0) failures.push('fixedInsideMainCount');
	if (row.midWordEmailBreaks.length > 0) failures.push('midWordEmailBreaks');
	if (row.stickyHeaderOcclusionPx !== null && row.stickyHeaderOcclusionPx > 2)
		failures.push('stickyHeaderOcclusionPx');
	if (row.deadVoidGapPx !== null && row.deadVoidGapPx > 16) failures.push('deadVoidGapPx');
	if (row.scrollChainingTrapped === true) failures.push('scrollChainingTrapped');
	if ((row.engine === 'webkit' && row.viewport.isMobile) !== (row.scrollMechanism === 'scrollBy'))
		failures.push('scrollMechanism');
	if (row.pageLoadCls !== null && row.pageLoadCls > 0.25) failures.push('pageLoadCls');
	if (
		row.framePacing.sampleCount === 0 ||
		row.framePacing.p95FrameMs > 120 ||
		row.framePacing.worstFrameMs > 300
	)
		failures.push('framePacing');
	if (row.consoleErrors > 0) failures.push('consoleErrors');
	if (row.pageErrors > 0) failures.push('pageErrors');
	if (row.cspViolations > 0) failures.push('cspViolations');
	if (
		row.screenshots.length !== beats.length ||
		beats.some(
			(beat, index) =>
				row.screenshots[index]?.beat !== beat || row.screenshots[index]?.byteLength === 0,
		) ||
		new Set(row.screenshots.map((shot) => shot.file)).size !== beats.length
	)
		failures.push('screenshots');
	return {
		...row,
		clsNeedsImprovement: row.pageLoadCls !== null && row.pageLoadCls > 0.1,
		failures,
		verdict: failures.length === 0 ? 'PASS' : 'FAIL',
	};
}

export function evaluateUiTasteReport(
	host: UiTasteReport['host'],
	observations: readonly JourneyObservation[],
): UiTasteReport {
	const journeys = observations.map(evaluateUiTasteJourney);
	return uiTasteReportSchema.parse({
		host,
		journeys,
		verdict: journeys.every((row) => row.verdict === 'PASS') ? 'PASS' : 'FAIL',
	});
}
