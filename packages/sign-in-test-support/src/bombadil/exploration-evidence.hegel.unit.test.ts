import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, test } from 'vitest';

import {
	explorationSurfaceNames,
	judgeExplorationRun,
	surfaceExplorationContracts,
	type BombadilStepError,
	type ExplorationRunObservation,
	type ExplorationVerdict,
	type SurfaceExplorationContract,
} from '#sign-in-test-support/bombadil/exploration-evidence';
import { createReachTracker } from '#sign-in-test-support/fuzz/reach-assertions';

/**
 * The reading rules of interface-exploration ("Reading a green run", "The known-wrong run"),
 * stated as defects a clean run can carry. A green run passes only with none; a run whose only
 * violation is its witness is unknown unless the target misbehaved too. A known-wrong run passes
 * only with none. Each draw is a clean run plus a drawn set of defects. A clean run's trace may
 * also end on Bombadil's time-limit record, which is how a `--time-limit` run ends, not a defect.
 */
const sharedDefects = [
	'noStatesSampled',
	'pageLeftLoopback',
	'reachLogFinding',
	'traceEndedWithStepError',
] as const;
const greenDefects = [
	...sharedDefects,
	'nonZeroExit',
	'endedOtherThanTimeLimit',
	'propertyViolated',
	'witnessStepMissing',
	'witnessOnlyViolation',
] as const;
const knownWrongDefects = [
	...sharedDefects,
	'exitNotTwo',
	'endedWithoutViolationLine',
	'expectedPropertyNotViolated',
	'witnessAfterViolation',
	'witnessStepMissing',
	'otherPropertyViolated',
] as const;
type GreenDefect = (typeof greenDefects)[number];
type KnownWrongDefect = (typeof knownWrongDefects)[number];

const settings = { testCases: 1000, derandomize: true, database: hegel.Database.disabled };

/** Every step error other than the time limit: each one means the walk broke, not that it ran out. */
const defectiveStepErrors = [
	{ kind: 'stalled' },
	{ kind: 'interrupted' },
	{ kind: 'failed', message: 'chrome crashed' },
	{ kind: 'unknown' },
] as const satisfies readonly BombadilStepError[];

/** How a clean run's trace may end: on a state, or on the time limit landing mid-action. */
const benignTerminalErrors = [
	null,
	{ kind: 'time_limit' },
] as const satisfies readonly (BombadilStepError | null)[];

/** The step errors one draw may end its trace with, depending on whether it carries the defect. */
interface DrawnTerminalErrors {
	readonly defective: BombadilStepError;
	readonly benign: BombadilStepError | null;
}

function drawTerminalErrors(trial: hegel.TestCase): DrawnTerminalErrors {
	return {
		defective: trial.draw(generators.sampledFrom(defectiveStepErrors)),
		benign: trial.draw(generators.sampledFrom(benignTerminalErrors)),
	};
}

/**
 * Every outcome, every defect both among others and alone, every defective step error, and a
 * passing run whose trace ended on the time-limit record, that a campaign must generate.
 */
const greenReachOutcomes = [
	'green:pass',
	'green:fail',
	'green:unknown',
	'green:pass:time-limit-terminal',
	...greenDefects.flatMap((defect) => [`green:defect:${defect}`, `green:alone:${defect}`]),
	...defectiveStepErrors.map((stepError) => `green:step-error:${stepError.kind}`),
];
const knownWrongReachOutcomes = [
	'known-wrong:pass',
	'known-wrong:fail',
	'known-wrong:pass:time-limit-terminal',
	...knownWrongDefects.flatMap((defect) => [
		`known-wrong:defect:${defect}`,
		`known-wrong:alone:${defect}`,
	]),
	...defectiveStepErrors.map((stepError) => `known-wrong:step-error:${stepError.kind}`),
];

function contractsWithFault(): readonly SurfaceExplorationContract[] {
	return explorationSurfaceNames
		.map((surface): SurfaceExplorationContract => surfaceExplorationContracts[surface])
		.filter((contract) => contract.fault !== null);
}

function cleanTrace(contract: SurfaceExplorationContract): ExplorationRunObservation['trace'] {
	return {
		sampledStates: 40,
		actionsTaken: 39,
		witnessStepFirstSeen: Object.fromEntries(
			contract.witnessSteps.map((step, index) => [step, index + 1]),
		),
		violationFirstSeen: {},
		offOriginUrls: [],
		terminalError: null,
	};
}

function applySharedDefects(
	observation: ExplorationRunObservation,
	defects: ReadonlySet<string>,
	origin: string,
	terminalErrors: DrawnTerminalErrors,
): ExplorationRunObservation {
	return {
		...observation,
		trace: {
			...observation.trace,
			sampledStates: defects.has('noStatesSampled') ? 0 : observation.trace.sampledStates,
			offOriginUrls: defects.has('pageLeftLoopback') ? ['https://challenges.example.invalid/'] : [],
			terminalError: defects.has('traceEndedWithStepError')
				? terminalErrors.defective
				: terminalErrors.benign,
		},
		reachFindings: defects.has('reachLogFinding')
			? [
					{
						request: { method: 'GET', path: '/missing.js', host: origin, status: 404 },
						reason: 'error-status',
					},
				]
			: [],
	};
}

function withoutStep(
	seen: Readonly<Record<string, number>>,
	step: string,
): Readonly<Record<string, number>> {
	return Object.fromEntries(Object.entries(seen).filter(([name]) => name !== step));
}

function verdictKind(verdict: ExplorationVerdict): ExplorationVerdict['kind'] {
	return verdict.kind;
}

test('Hegel: a green run passes only when no reading rule is broken, and a witness-only violation is unknown', () => {
	const reach = createReachTracker(greenReachOutcomes);
	hegel.test((trial) => {
		const surface = trial.draw(generators.sampledFrom(explorationSurfaceNames));
		const contract: SurfaceExplorationContract = surfaceExplorationContracts[surface];
		const defects = new Set<GreenDefect>(
			trial.draw(
				generators.arrays(generators.sampledFrom(greenDefects), { maxSize: 3, unique: true }),
			),
		);
		const violatedProperty = trial.draw(generators.sampledFrom(contract.properties));
		const missingStep = trial.draw(generators.sampledFrom(contract.witnessSteps));
		const otherEnding = trial.draw(
			generators.sampledFrom([
				{ kind: 'stopped' },
				{ kind: 'interrupted' },
				{ kind: 'missing' },
				{ kind: 'violations', violationCount: 1 },
				{ kind: 'finished-otherwise', line: 'Test finished!' },
			] as const),
		);
		const terminalErrors = drawTerminalErrors(trial);
		const violations: Record<string, number> = {};
		if (defects.has('propertyViolated')) violations[violatedProperty] = 7;
		if (defects.has('witnessOnlyViolation')) violations[contract.witnessProperty] = 30;
		const anyViolation = Object.keys(violations).length > 0;
		const trace = cleanTrace(contract);
		const base: ExplorationRunObservation = {
			contract,
			purpose: { kind: 'green' },
			exitCode: defects.has('nonZeroExit') ? 1 : anyViolation ? 2 : 0,
			ending: defects.has('endedOtherThanTimeLimit')
				? otherEnding
				: anyViolation
					? { kind: 'violations', violationCount: Object.keys(violations).length }
					: { kind: 'time-limit' },
			trace: {
				...trace,
				witnessStepFirstSeen:
					defects.has('witnessStepMissing') || defects.has('witnessOnlyViolation')
						? withoutStep(trace.witnessStepFirstSeen, missingStep)
						: trace.witnessStepFirstSeen,
				violationFirstSeen: violations,
			},
			reachFindings: [],
		};
		const observation = applySharedDefects(base, defects, '127.0.0.1:4100', terminalErrors);

		const verdict = judgeExplorationRun(observation);

		const targetMisbehaved = sharedDefects.some((defect) => defects.has(defect));
		const expected =
			defects.size === 0
				? 'pass'
				: defects.has('witnessOnlyViolation') &&
					  !defects.has('propertyViolated') &&
					  !targetMisbehaved
					? 'unknown'
					: 'fail';
		expect(verdictKind(verdict), JSON.stringify([...defects])).toBe(expected);
		// Reach counts only cases whose verdict was asserted.
		reach.mark(`green:${expected}`);
		for (const defect of defects) reach.mark(`green:defect:${defect}`);
		if (defects.size === 1) reach.mark(`green:alone:${[...defects].join('')}`);
		if (expected === 'pass' && observation.trace.terminalError?.kind === 'time_limit') {
			reach.mark('green:pass:time-limit-terminal');
		}
		if (defects.has('traceEndedWithStepError')) {
			reach.mark(`green:step-error:${terminalErrors.defective.kind}`);
		}
	}, settings);

	reach.assertAllReached('green verdict campaign');
});

test('Hegel: a known-wrong run passes only when its named property fails after its witness step and nothing else is wrong', () => {
	const reach = createReachTracker(knownWrongReachOutcomes);
	hegel.test((trial) => {
		const contract = trial.draw(generators.sampledFrom(contractsWithFault()));
		const { fault } = contract;
		if (fault === null) throw new Error('contractsWithFault returned a contract without a fault');
		const defects = new Set<KnownWrongDefect>(
			trial.draw(
				generators.arrays(generators.sampledFrom(knownWrongDefects), { maxSize: 3, unique: true }),
			),
		);
		const otherProperty = trial.draw(
			generators.sampledFrom([
				...contract.properties.filter((name) => name !== fault.expectedProperty),
				contract.witnessProperty,
			]),
		);
		const wrongExit = trial.draw(generators.sampledFrom([0, 1, null]));
		const wrongEnding = trial.draw(
			generators.sampledFrom([
				{ kind: 'time-limit' },
				{ kind: 'stopped' },
				{ kind: 'interrupted' },
				{ kind: 'missing' },
				{ kind: 'violations', violationCount: 0 },
				{ kind: 'finished-otherwise', line: 'Test finished!' },
			] as const),
		);
		const terminalErrors = drawTerminalErrors(trial);
		const violationAt = 12;
		const violations: Record<string, number> = {};
		if (!defects.has('expectedPropertyNotViolated'))
			violations[fault.expectedProperty] = violationAt;
		if (defects.has('otherPropertyViolated')) violations[otherProperty] = violationAt;
		const trace = cleanTrace(contract);
		const witnessSeen: Record<string, number> = { ...trace.witnessStepFirstSeen };
		witnessSeen[fault.precedingWitnessStep] = defects.has('witnessAfterViolation')
			? violationAt + 1
			: violationAt;
		const base: ExplorationRunObservation = {
			contract,
			purpose: { kind: 'known-wrong', fault },
			exitCode: defects.has('exitNotTwo') ? wrongExit : 2,
			ending: defects.has('endedWithoutViolationLine')
				? wrongEnding
				: { kind: 'violations', violationCount: Math.max(1, Object.keys(violations).length) },
			trace: {
				...trace,
				witnessStepFirstSeen: defects.has('witnessStepMissing')
					? withoutStep(witnessSeen, fault.precedingWitnessStep)
					: witnessSeen,
				violationFirstSeen: violations,
			},
			reachFindings: [],
		};
		const observation = applySharedDefects(base, defects, '127.0.0.1:4100', terminalErrors);

		const verdict = judgeExplorationRun(observation);

		const expected = defects.size === 0 ? 'pass' : 'fail';
		expect(verdictKind(verdict), JSON.stringify([...defects])).toBe(expected);
		// Reach counts only cases whose verdict was asserted.
		reach.mark(`known-wrong:${expected}`);
		for (const defect of defects) reach.mark(`known-wrong:defect:${defect}`);
		if (defects.size === 1) reach.mark(`known-wrong:alone:${[...defects].join('')}`);
		if (expected === 'pass' && observation.trace.terminalError?.kind === 'time_limit') {
			reach.mark('known-wrong:pass:time-limit-terminal');
		}
		if (defects.has('traceEndedWithStepError')) {
			reach.mark(`known-wrong:step-error:${terminalErrors.defective.kind}`);
		}
	}, settings);

	reach.assertAllReached('known-wrong verdict campaign');
});
