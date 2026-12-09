import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, test } from 'vitest';

import {
	explorationSurfaceNames,
	judgeExplorationRun,
	surfaceExplorationContracts,
	type ExplorationRunObservation,
	type ExplorationVerdict,
	type SurfaceExplorationContract,
} from '#sign-in-test-support/bombadil/exploration-evidence';

/**
 * The reading rules of interface-exploration ("Reading a green run", "The known-wrong run"),
 * stated as defects a clean run can carry. A green run passes only with none; a run whose only
 * violation is its witness is unknown unless the target misbehaved too. A known-wrong run passes
 * only with none. Each draw is a clean run plus a drawn set of defects.
 */
const sharedDefects = ['noStatesSampled', 'pageLeftLoopback', 'reachLogFinding'] as const;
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
/** Labels a run generated, counted outside the Hegel loop and required after it. */
function reachCounter(): {
	readonly reached: (label: string) => void;
	readonly missing: (required: readonly string[]) => readonly string[];
} {
	const counts = new Map<string, number>();
	return {
		reached: (label): void => {
			counts.set(label, (counts.get(label) ?? 0) + 1);
		},
		missing: (required): readonly string[] =>
			required.filter((label) => (counts.get(label) ?? 0) === 0),
	};
}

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
	};
}

function applySharedDefects(
	observation: ExplorationRunObservation,
	defects: ReadonlySet<string>,
	origin: string,
): ExplorationRunObservation {
	return {
		...observation,
		trace: {
			...observation.trace,
			sampledStates: defects.has('noStatesSampled') ? 0 : observation.trace.sampledStates,
			offOriginUrls: defects.has('pageLeftLoopback') ? ['https://challenges.example.invalid/'] : [],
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
	const { reached, missing } = reachCounter();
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
		const observation = applySharedDefects(base, defects, '127.0.0.1:4100');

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
		reached(`green:${expected}`);
		for (const defect of defects) reached(`green:defect:${defect}`);
		if (defects.size === 1) reached(`green:alone:${[...defects].join('')}`);
		expect(verdictKind(verdict), JSON.stringify([...defects])).toBe(expected);
	}, settings);

	// Every outcome, and every defect both alone and among others, was generated.
	expect(
		missing([
			'green:pass',
			'green:fail',
			'green:unknown',
			...greenDefects.flatMap((defect) => [`green:defect:${defect}`, `green:alone:${defect}`]),
		]),
	).toEqual([]);
});

test('Hegel: a known-wrong run passes only when its named property fails after its witness step and nothing else is wrong', () => {
	const { reached, missing } = reachCounter();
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
		const observation = applySharedDefects(base, defects, '127.0.0.1:4100');

		const verdict = judgeExplorationRun(observation);

		const expected = defects.size === 0 ? 'pass' : 'fail';
		reached(`known-wrong:${expected}`);
		for (const defect of defects) reached(`known-wrong:defect:${defect}`);
		if (defects.size === 1) reached(`known-wrong:alone:${[...defects].join('')}`);
		expect(verdictKind(verdict), JSON.stringify([...defects])).toBe(expected);
	}, settings);

	expect(
		missing([
			'known-wrong:pass',
			'known-wrong:fail',
			...knownWrongDefects.flatMap((defect) => [
				`known-wrong:defect:${defect}`,
				`known-wrong:alone:${defect}`,
			]),
		]),
	).toEqual([]);
});
