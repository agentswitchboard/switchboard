/**
 * Pure evidence rules for the Bombadil UI explorations (verify-auth "Bombadil UI exploration").
 * Each surface names its sourced properties, its witness and its known-wrong fault here; the
 * runner and the driver read a run's exit status, Bombadil's ending line, the trace states and
 * the loopback reach log, and this module turns them into one verdict. Nothing here starts a
 * process, a server or a browser.
 */
import { z } from 'zod';

export const explorationViewportProfiles = ['desktop', 'phone'] as const;
export type ExplorationViewportProfile = (typeof explorationViewportProfiles)[number];
export const explorationViewports = {
	desktop: { width: 1280, height: 800 },
	phone: { width: 390, height: 844 },
} as const;
const layoutProperties = [
	'noHorizontalOverflow',
	'appViewportZoomLocked',
	'phoneInputsReadable',
	'noFixedInsideMain',
] as const;

export const explorationSurfaceNames = ['sign-in', 'approvals', 'admin'] as const;
export type ExplorationSurfaceName = (typeof explorationSurfaceNames)[number];

/** A fixture-only wrong behavior the surface's named property must catch. */
export interface KnownWrongFault {
	/** The `?fault=` value the fixture page reads. */
	readonly name: string;
	/** The property a run against the fault must violate. */
	readonly expectedProperty: string;
	/** Witness step that must be seen at or before the violating state. */
	readonly precedingWitnessStep: string;
}

export interface SurfaceExplorationContract {
	readonly surface: ExplorationSurfaceName;
	/** Spec file name inside `packages/sign-in-test-support/src/bombadil/`. */
	readonly specFileName: string;
	/** Exported `always` properties, each sourced in the verify-auth journey reference. */
	readonly properties: readonly string[];
	/** Exported `eventually(...).within(...)` property that fails unless the walk did the work. */
	readonly witnessProperty: string;
	/** Steps of the spec's `witnessProgress` cell; each must be true in some sampled state. */
	readonly witnessSteps: readonly string[];
	readonly fault: KnownWrongFault | null;
}

export const surfaceExplorationContracts = {
	'sign-in': {
		surface: 'sign-in',
		specFileName: 'sign-in.bombadil.ts',
		properties: [
			...layoutProperties,
			'originStaysOnLoopback',
			'signInLandmarkRendered',
			'noUncaughtExceptions',
			'noConsoleErrors',
		],
		witnessProperty: 'signInInteractionWitnessed',
		witnessSteps: ['passkeyAttempted', 'keyboardFocusMoved'],
		fault: null,
	},
	approvals: {
		surface: 'approvals',
		specFileName: 'approvals-surface.bombadil.ts',
		properties: [
			...layoutProperties,
			'tabCountConservation',
			'terminalCardsLocked',
			'filterChipMatchesCards',
			'noErrors',
		],
		witnessProperty: 'tabFilterDecisionWitnessed',
		witnessSteps: ['statusTabSwitched', 'workspaceFilterApplied', 'decisionRecorded'],
		fault: {
			name: 'wrong-count',
			expectedProperty: 'tabCountConservation',
			precedingWitnessStep: 'decisionRecorded',
		},
	},
	admin: {
		surface: 'admin',
		specFileName: 'admin-surfaces.bombadil.ts',
		properties: [
			...layoutProperties,
			'navigationConsistency',
			'dialogBackdropConsistency',
			'countConsistency',
			'noErrors',
		],
		witnessProperty: 'adminNavigationWitnessed',
		witnessSteps: [
			'visitedPeople',
			'visitedSecurity',
			'machineRevokeConfirmOpened',
			'dialogOrSheetOpened',
		],
		fault: {
			name: 'stale-count',
			expectedProperty: 'countConsistency',
			precedingWitnessStep: 'dialogOrSheetOpened',
		},
	},
} as const satisfies Readonly<Record<ExplorationSurfaceName, SurfaceExplorationContract>>;

/**
 * How Bombadil said its run ended, read from its own output. Bombadil 0.8.1 prints
 * "Test finished after time limit!" when a run reaches `--time-limit`, and
 * "Test finished, finding N violation(s)!" when `--exit-on-violation` ends it.
 */
export type BombadilEnding =
	| { readonly kind: 'time-limit' }
	| { readonly kind: 'violations'; readonly violationCount: number }
	/** A "Test finished" line that names neither reason: not how these runs are set to end. */
	| { readonly kind: 'finished-otherwise'; readonly line: string }
	| { readonly kind: 'stopped' }
	| { readonly kind: 'interrupted' }
	| { readonly kind: 'missing' };

/** Reads the first line that begins "Test finished", "Test stopped" or "Test was interrupted". */
export function classifyBombadilEnding(output: string): BombadilEnding {
	const finished = /^Test finished\b.*$/mu.exec(output);
	if (finished !== null) {
		const line = finished[0];
		if (/^Test finished after time limit\b/u.test(line)) return { kind: 'time-limit' };
		const violations = /^Test finished, finding (\d+) violations?\b/u.exec(line);
		if (violations?.[1] !== undefined) {
			return { kind: 'violations', violationCount: Number(violations[1]) };
		}
		return { kind: 'finished-otherwise', line };
	}
	if (/^Test stopped\b/mu.test(output)) return { kind: 'stopped' };
	if (/^Test was interrupted\b/mu.test(output)) return { kind: 'interrupted' };
	return { kind: 'missing' };
}

const traceSnapshotSchema = z.object({
	name: z.string().nullable(),
	value: z.unknown(),
});

const traceViolationSchema = z.object({ name: z.string() });

/** One line of `bombadil trace --json`, reduced to the fields the verdict reads. */
export const bombadilTraceStateSchema = z.object({
	index: z.number().int().nonnegative(),
	metadata: z.object({
		action: z.unknown().nullable(),
		state: z.object({ url: z.string() }),
		snapshots: z.array(traceSnapshotSchema),
		violations: z.array(traceViolationSchema),
	}),
});
export type BombadilTraceState = z.infer<typeof bombadilTraceStateSchema>;

/**
 * Why Bombadil 0.8.1's last action produced no following state: its internally tagged `StepError`
 * (`kind`, snake_case). `time_limit` is the expected ending of a `--time-limit` run.
 */
export const bombadilStepErrorSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('time_limit') }),
	z.object({ kind: z.literal('stalled') }),
	z.object({ kind: z.literal('interrupted') }),
	z.object({ kind: z.literal('failed'), message: z.string() }),
	z.object({ kind: z.literal('unknown') }),
]);
export type BombadilStepError = z.infer<typeof bombadilStepErrorSchema>;

/** The one trailing `TraceError` line `bombadil trace --json` may print after the last state. */
export const bombadilTraceErrorSchema = z.object({
	action: z.unknown().nullable().optional(),
	action_template_key: z.unknown().nullable().optional(),
	error: bombadilStepErrorSchema,
});

export interface ParsedBombadilTrace {
	readonly states: readonly BombadilTraceState[];
	/** The trailing `TraceError`'s step error, or null when the trace ends on a state. */
	readonly terminalError: BombadilStepError | null;
}

const witnessProgressSchema = z.record(z.string(), z.boolean());

export interface TraceSummary {
	readonly sampledStates: number;
	readonly actionsTaken: number;
	/** First state index at which each witness step was true. */
	readonly witnessStepFirstSeen: Readonly<Record<string, number>>;
	/** First state index at which each property was reported violated. */
	readonly violationFirstSeen: Readonly<Record<string, number>>;
	/** Distinct page URLs whose origin is not the loopback origin under test. */
	readonly offOriginUrls: readonly string[];
	/** The step error the trace ended with, or null when it ended on a state. */
	readonly terminalError: BombadilStepError | null;
}

/**
 * Parses `bombadil trace --json` output. Every line is a state, except that the last line may be
 * Bombadil's `TraceError` record; a malformed line, or a `TraceError` before the last line, is an
 * error, never skipped.
 */
export function parseBombadilTraceJson(text: string): ParsedBombadilTrace {
	const lines = text.split('\n').filter((line) => line.trim().length > 0);
	const states: BombadilTraceState[] = [];
	let terminalError: BombadilStepError | null = null;
	for (const [i, line] of lines.entries()) {
		const raw: unknown = JSON.parse(line);
		if (i < lines.length - 1) {
			states.push(bombadilTraceStateSchema.parse(raw));
			continue;
		}
		const result = bombadilTraceStateSchema.safeParse(raw);
		if (result.success) {
			states.push(result.data);
			continue;
		}
		const errorResult = bombadilTraceErrorSchema.safeParse(raw);
		if (!errorResult.success) throw result.error;
		terminalError = errorResult.data.error;
	}
	return { states, terminalError };
}

export function summarizeBombadilTrace(
	parsed: ParsedBombadilTrace,
	loopbackOrigin: string,
): TraceSummary {
	const witnessStepFirstSeen: Record<string, number> = {};
	const violationFirstSeen: Record<string, number> = {};
	const offOriginUrls = new Set<string>();
	let actionsTaken = 0;
	for (const state of parsed.states) {
		if (state.metadata.action !== null) actionsTaken += 1;
		const url = state.metadata.state.url;
		if (!isOnOrigin(url, loopbackOrigin)) offOriginUrls.add(url);
		for (const snapshot of state.metadata.snapshots) {
			if (snapshot.name !== 'witnessProgress') continue;
			const progress = witnessProgressSchema.safeParse(snapshot.value);
			if (!progress.success) continue;
			for (const [step, reached] of Object.entries(progress.data)) {
				if (reached && witnessStepFirstSeen[step] === undefined) {
					witnessStepFirstSeen[step] = state.index;
				}
			}
		}
		for (const violation of state.metadata.violations) {
			violationFirstSeen[violation.name] ??= state.index;
		}
	}
	return {
		sampledStates: parsed.states.length,
		actionsTaken,
		witnessStepFirstSeen,
		violationFirstSeen,
		offOriginUrls: [...offOriginUrls],
		terminalError: parsed.terminalError,
	};
}

function isOnOrigin(url: string, origin: string): boolean {
	// Chromium's own blank page before the first navigation is not a reach.
	if (url === 'about:blank') return true;
	try {
		return new URL(url).origin === origin;
	} catch {
		return false;
	}
}

/** One HTTP request the loopback server behind the page received. */
export const loopbackRequestRecordSchema = z.strictObject({
	method: z.string(),
	path: z.string(),
	host: z.string().nullable(),
	status: z.number().int(),
});
export type LoopbackRequestRecord = z.infer<typeof loopbackRequestRecordSchema>;

export interface ReachLogFinding {
	readonly request: LoopbackRequestRecord;
	readonly reason: 'foreign-host' | 'error-status';
}

/**
 * Every request must name the loopback host it reached. A fixture surface also answers every
 * request it was built for, so any 4xx/5xx there is a finding; the real sign-in harness keeps its
 * own statuses, so only the host is judged for it.
 */
export function findReachLogProblems(props: {
	readonly requests: readonly LoopbackRequestRecord[];
	readonly loopbackOrigin: string;
	readonly judgeStatuses: boolean;
}): readonly ReachLogFinding[] {
	const expectedHost = new URL(props.loopbackOrigin).host;
	return props.requests.flatMap((request): readonly ReachLogFinding[] => {
		if (request.host !== expectedHost) return [{ request, reason: 'foreign-host' }];
		if (props.judgeStatuses && request.status >= 400) return [{ request, reason: 'error-status' }];
		return [];
	});
}

export type ExplorationRunPurpose =
	| { readonly kind: 'green' }
	| { readonly kind: 'known-wrong'; readonly fault: KnownWrongFault };

export interface ExplorationRunObservation {
	readonly contract: SurfaceExplorationContract;
	readonly purpose: ExplorationRunPurpose;
	readonly exitCode: number | null;
	readonly ending: BombadilEnding;
	readonly trace: TraceSummary;
	readonly reachFindings: readonly ReachLogFinding[];
}

export type ExplorationVerdict =
	| { readonly kind: 'pass'; readonly summary: string }
	| { readonly kind: 'fail'; readonly reasons: readonly string[] }
	/** Only the witness failed: the walk never did the work, so nothing is decided (unknown). */
	| { readonly kind: 'unknown'; readonly reasons: readonly string[] };

function missingWitnessSteps(observation: ExplorationRunObservation): readonly string[] {
	return observation.contract.witnessSteps.filter(
		(step) => observation.trace.witnessStepFirstSeen[step] === undefined,
	);
}

function sharedReasons(observation: ExplorationRunObservation): string[] {
	const reasons: string[] = [];
	if (observation.trace.sampledStates === 0) reasons.push('no states were sampled');
	if (observation.trace.offOriginUrls.length > 0) {
		reasons.push(`page left the loopback origin: ${observation.trace.offOriginUrls.join(', ')}`);
	}
	for (const finding of observation.reachFindings) {
		reasons.push(
			`reach log ${finding.reason}: ${finding.request.method} ${finding.request.path} (host ${finding.request.host ?? 'none'}, status ${String(finding.request.status)})`,
		);
	}
	const terminalReason = describeTerminalStepError(observation.trace.terminalError);
	if (terminalReason !== null) reasons.push(terminalReason);
	return reasons;
}

/** A time-limit step error is how a `--time-limit` run ends; every other step error is a defect. */
function describeTerminalStepError(terminalError: BombadilStepError | null): string | null {
	if (terminalError === null) return null;
	switch (terminalError.kind) {
		case 'time_limit':
			return null;
		case 'failed':
			return `trace ended with step error (failed): ${terminalError.message}`;
		case 'stalled':
		case 'interrupted':
		case 'unknown':
			return `trace ended with step error (${terminalError.kind})`;
		default:
			return terminalError satisfies never;
	}
}

/** Applies interface-exploration's reading rules for a green run and a known-wrong run. */
export function judgeExplorationRun(observation: ExplorationRunObservation): ExplorationVerdict {
	const reasons = sharedReasons(observation);
	const violated = Object.keys(observation.trace.violationFirstSeen);
	const { purpose, contract, ending } = observation;
	if (purpose.kind === 'green') {
		const missing = missingWitnessSteps(observation);
		const onlyWitnessFailed =
			violated.length > 0 && violated.every((name) => name === contract.witnessProperty);
		// A witness-only violation means the walk never did the work: unknown, not a defect.
		if (onlyWitnessFailed && reasons.length === 0) {
			return {
				kind: 'unknown',
				reasons: [
					`only the witness ${contract.witnessProperty} was violated; missing steps: ${missing.join(', ') || 'none'}`,
				],
			};
		}
		if (observation.exitCode !== 0) reasons.push(`exit ${String(observation.exitCode)}, not 0`);
		if (ending.kind !== 'time-limit') {
			reasons.push(`ending ${describeEnding(ending)}, not "Test finished after time limit"`);
		}
		for (const name of violated) reasons.push(`property ${name} violated`);
		if (missing.length > 0) reasons.push(`witness steps never seen: ${missing.join(', ')}`);
		return reasons.length === 0
			? {
					kind: 'pass',
					summary: `${String(observation.trace.sampledStates)} states, ${String(observation.trace.actionsTaken)} actions, witness reached, no violation`,
				}
			: { kind: 'fail', reasons };
	}
	const { fault } = purpose;
	if (observation.exitCode !== 2) reasons.push(`exit ${String(observation.exitCode)}, not 2`);
	if (ending.kind !== 'violations' || ending.violationCount < 1) {
		reasons.push(`ending ${describeEnding(ending)}, not "Test finished, finding N violations"`);
	}
	const violatedAt = observation.trace.violationFirstSeen[fault.expectedProperty];
	if (violatedAt === undefined) {
		reasons.push(
			`expected ${fault.expectedProperty} violated; saw ${violated.join(', ') || 'none'}`,
		);
	} else {
		const witnessAt = observation.trace.witnessStepFirstSeen[fault.precedingWitnessStep];
		if (witnessAt === undefined || witnessAt > violatedAt) {
			reasons.push(
				`witness step ${fault.precedingWitnessStep} not seen at or before the violation (state ${String(violatedAt)})`,
			);
		}
	}
	const otherViolations = violated.filter((name) => name !== fault.expectedProperty);
	if (otherViolations.length > 0) {
		reasons.push(`unexpected properties violated: ${otherViolations.join(', ')}`);
	}
	return reasons.length === 0
		? {
				kind: 'pass',
				summary: `${fault.expectedProperty} violated at state ${String(violatedAt)} after ${fault.precedingWitnessStep}`,
			}
		: { kind: 'fail', reasons };
}

function describeEnding(ending: BombadilEnding): string {
	switch (ending.kind) {
		case 'violations':
			return `finished with ${String(ending.violationCount)} violation(s)`;
		case 'finished-otherwise':
			return `"${ending.line}"`;
		case 'time-limit':
		case 'stopped':
		case 'interrupted':
		case 'missing':
			return ending.kind;
		default:
			return ending satisfies never;
	}
}
