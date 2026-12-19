import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import {
	computeRewrapProgress,
	evaluateRetireEligibility,
	evaluateRewrapEligibility,
	evaluateRotateEligibility,
	isKeyLifecycleBusy,
	keyLifecycleSummarySchema,
	sortKeyGenerations,
	type KeyGenerationStatus,
	type KeyGenerationSummary,
	type KeyLifecycleAuthority,
	type KeyLifecycleOperationState,
	type KeyLifecycleSummary,
} from './key-lifecycle-model';

const ready: KeyGenerationSummary = {
	generationId: 'first',
	generationNumber: 1,
	status: 'ready_to_retire',
	custodyLabel: 'Managed root',
	rootKeyRef: 'ring-1',
	wrappedRecords: 0,
	rewrappedRecords: 12,
	createdAtLabel: 'Monday',
	retiredAtLabel: null,
	retirementBlocker: null,
};
const active: KeyGenerationSummary = {
	...ready,
	generationId: 'current',
	generationNumber: 2,
	status: 'active',
};
const summary: KeyLifecycleSummary = {
	scope: { label: 'Research', identifier: null },
	custodySummary: 'Managed',
	lastUpdatedLabel: 'Today',
	activeGenerationId: active.generationId,
	generations: [ready, active],
};
const manager: KeyLifecycleAuthority = { kind: 'can_manage' };
const idle: KeyLifecycleOperationState = { kind: 'idle' };
const busyOperations: KeyLifecycleOperationState[] = [
	{ kind: 'initializing' },
	{ kind: 'rotating' },
	{ kind: 'rewrapping', generationId: 'other' },
	{ kind: 'retiring', generationId: 'other' },
];
const settledOperations: KeyLifecycleOperationState[] = [
	idle,
	{ kind: 'succeeded', summary: 'Updated' },
	{ kind: 'failed', message: 'Interrupted' },
];
const authorities: KeyLifecycleAuthority[] = [
	manager,
	{ kind: 'read_only', reason: 'Observer' },
	{ kind: 'step_up_required', reason: 'Verify' },
];
const statuses: KeyGenerationStatus[] = ['active', 'draining', 'ready_to_retire', 'retired'];

it('accepts public metadata and rejects unknown fields, invalid counts and unrecognized states', (): void => {
	expect(keyLifecycleSummarySchema.parse(summary)).toStrictEqual(summary);
	for (const invalid of [
		{ ...summary, extra: true },
		{ ...summary, scope: { ...summary.scope, extra: true } },
		{ ...summary, activeGenerationId: '' },
		...[
			{ extra: true },
			{ generationNumber: 0 },
			{ generationNumber: 1.5 },
			{ wrappedRecords: -1 },
			{ rewrappedRecords: 0.5 },
			{ generationId: '' },
			{ retirementBlocker: '' },
			{ status: 'pending' },
		].map((change) => ({ ...summary, generations: [{ ...ready, ...change }] })),
	])
		expect(keyLifecycleSummarySchema.safeParse(invalid).success).toBe(false);
});

it('orders a fresh copy newest first and breaks version ties by ascending identifier', (): void => {
	const later = { ...ready, generationId: 'second' };
	const input = Object.freeze([later, active, ready]);
	const sorted = sortKeyGenerations(input);
	expect(sorted).toEqual([active, ready, later]);
	expect(sortKeyGenerations(sorted)).not.toBe(sorted);
});

it.each([
	[0, 0, 100],
	[0, 5, 0],
	[2, 1, 67],
	[5, 0, 100],
])(
	'reports %i completed and %i remaining as %i percent',
	(completed: number, remaining: number, percent: number): void => {
		expect(
			computeRewrapProgress({ rewrappedRecords: completed, wrappedRecords: remaining }),
		).toStrictEqual({
			completedRecords: completed,
			remainingRecords: remaining,
			totalRecords: completed + remaining,
			percent,
		});
	},
);

it('requires an active status and matching pointer for rotation', (): void => {
	for (const activeGenerationId of [null, 'missing', ready.generationId]) {
		expect(
			evaluateRotateEligibility({ ...summary, activeGenerationId }, manager, idle),
		).toStrictEqual({ allowed: false, reason: 'No active key generation is available to rotate.' });
	}
	expect(evaluateRotateEligibility(summary, manager, idle)).toStrictEqual({ allowed: true });
});

it('blocks retirement for each independent barrier and gives the first applicable reason', (): void => {
	const activeReason = 'Active generation cannot be retired. Rotate to a new generation first.';
	const blocked: KeyGenerationSummary = { ...ready, retirementBlocker: 'Retention hold' };
	const cases: readonly [KeyGenerationSummary, string | null, string][] = [
		[active, null, activeReason],
		[ready, 'first', activeReason],
		[{ ...ready, status: 'retired' }, null, 'Already retired.'],
		[
			{ ...blocked, wrappedRecords: 1 },
			null,
			'1 record still uses this generation. Run on-demand re-wrap first.',
		],
		[
			{ ...ready, wrappedRecords: 2 },
			null,
			'2 records still use this generation. Run on-demand re-wrap first.',
		],
		[
			{ ...ready, status: 'draining' },
			null,
			'0 records still use this generation. Run on-demand re-wrap first.',
		],
		[blocked, null, 'Retention hold'],
	];
	for (const [generation, activeId, reason] of cases)
		expect(evaluateRetireEligibility(generation, activeId, manager, idle)).toStrictEqual({
			allowed: false,
			reason,
		});
	expect(evaluateRetireEligibility(ready, null, manager, idle)).toStrictEqual({ allowed: true });
});

it('explains why only draining older generations with remaining records can be re-wrapped', (): void => {
	const draining: KeyGenerationSummary = { ...ready, status: 'draining', wrappedRecords: 1 };
	const cases: readonly [KeyGenerationSummary, string | null, string][] = [
		[draining, 'first', 'Active generation does not need re-wrapping.'],
		[active, null, 'Active generation does not need re-wrapping.'],
		[{ ...ready, status: 'retired' }, null, 'Retired generation has no wrapped records.'],
		[{ ...draining, wrappedRecords: 0 }, null, 'No records remain on this generation.'],
		[{ ...ready, wrappedRecords: 1 }, null, 'Only draining generations can run a re-wrap sweep.'],
	];
	for (const [generation, activeId, reason] of cases)
		expect(evaluateRewrapEligibility(generation, activeId, manager, idle)).toStrictEqual({
			allowed: false,
			reason,
		});
	expect(evaluateRewrapEligibility(draining, null, manager, idle)).toStrictEqual({ allowed: true });
});

it('locks every action during each in-flight operation, with authority taking priority', (): void => {
	const draining: KeyGenerationSummary = { ...ready, status: 'draining', wrappedRecords: 1 };
	for (const operation of [...busyOperations, ...settledOperations]) {
		const busy = busyOperations.includes(operation);
		expect(isKeyLifecycleBusy(operation)).toBe(busy);
		for (const authority of authorities) {
			const expected =
				authority.kind !== 'can_manage'
					? { allowed: false, reason: authority.reason }
					: busy
						? { allowed: false, reason: 'Wait for the current key operation to finish.' }
						: { allowed: true };
			expect(evaluateRetireEligibility(ready, null, authority, operation)).toStrictEqual(expected);
			expect(evaluateRewrapEligibility(draining, null, authority, operation)).toStrictEqual(
				expected,
			);
			expect(evaluateRotateEligibility(summary, authority, operation)).toStrictEqual(expected);
		}
	}
});

it('permits exactly the eligible actions across generated generation, authority and operation states', (): void => {
	const seenStatuses = new Set<KeyGenerationStatus>();
	const seenAuthorities = new Set<string>();
	const seenOutcomes = new Set<boolean>();
	let checked = 0;
	hegel.test(
		(tc: hegel.TestCase): void => {
			const status = tc.draw(generators.sampledFrom(statuses));
			const authority = tc.draw(generators.sampledFrom(authorities));
			const operation = tc.draw(generators.sampledFrom([...busyOperations, ...settledOperations]));
			const generationId = `generation-${tc.draw(generators.text())}`;
			const positiveCount = tc.draw(
				generators.integers({ minValue: 1, maxValue: Number.MAX_SAFE_INTEGER }),
			);
			const generation: KeyGenerationSummary = {
				...ready,
				generationId,
				status,
				wrappedRecords: tc.draw(generators.booleans()) ? 0 : positiveCount,
				retirementBlocker: tc.draw(generators.booleans()) ? null : 'Paused',
			};
			const activeId = tc.draw(generators.sampledFrom([generationId, null, 'other']));
			const permitted =
				authority.kind === 'can_manage' && ['idle', 'succeeded', 'failed'].includes(operation.kind);
			const current = activeId === generationId;
			const canRetire =
				permitted &&
				!current &&
				status === 'ready_to_retire' &&
				generation.wrappedRecords === 0 &&
				generation.retirementBlocker === null;
			const canRewrap =
				permitted && !current && status === 'draining' && generation.wrappedRecords > 0;
			const canRotate = permitted && current && status === 'active';
			expect(
				evaluateRotateEligibility(
					{ ...summary, generations: [generation], activeGenerationId: activeId },
					authority,
					operation,
				).allowed,
			).toBe(canRotate);
			expect(evaluateRewrapEligibility(generation, activeId, authority, operation).allowed).toBe(
				canRewrap,
			);
			expect(evaluateRetireEligibility(generation, activeId, authority, operation).allowed).toBe(
				canRetire,
			);
			// Isolate each barrier after checking combinations so another denial cannot mask a missing guard.
			const candidate = { ...ready, generationId };
			const retirement = evaluateRetireEligibility(candidate, null, authority, idle);
			expect(retirement.allowed).toBe(authority.kind === 'can_manage');
			const draining: KeyGenerationSummary = {
				...candidate,
				status: 'draining',
				wrappedRecords: positiveCount,
			};
			expect(evaluateRewrapEligibility(draining, activeId, manager, idle).allowed).toBe(!current);
			const rotating = {
				...summary,
				generations: [{ ...active, generationId }],
				activeGenerationId: activeId,
			};
			expect(evaluateRotateEligibility(rotating, manager, idle).allowed).toBe(current);
			expect(evaluateRetireEligibility(candidate, null, manager, operation).allowed).toBe(
				['idle', 'succeeded', 'failed'].includes(operation.kind),
			);
			expect(evaluateRetireEligibility({ ...candidate, status }, null, manager, idle).allowed).toBe(
				status === 'ready_to_retire',
			);
			expect(
				evaluateRetireEligibility(
					{ ...candidate, wrappedRecords: positiveCount },
					null,
					manager,
					idle,
				).allowed,
			).toBe(false);
			expect(evaluateRetireEligibility(candidate, generationId, manager, idle).allowed).toBe(false);
			expect(
				evaluateRetireEligibility(
					{ ...candidate, retirementBlocker: generation.retirementBlocker },
					null,
					manager,
					idle,
				).allowed,
			).toBe(generation.retirementBlocker === null);
			seenStatuses.add(status);
			seenAuthorities.add(authority.kind);
			seenOutcomes.add(retirement.allowed);
			checked += 1;
		},
		{ derandomize: true, testCases: 100, database: hegel.Database.disabled },
	);
	expect(checked).toBeGreaterThanOrEqual(100);
	expect(seenStatuses).toEqual(new Set(statuses));
	expect(seenAuthorities).toEqual(new Set(['can_manage', 'step_up_required', 'read_only']));
	expect(seenOutcomes).toEqual(new Set([true, false]));
});

it('keeps the public lifecycle source and its tests free of private terminology and key entry controls', (): void => {
	// Match families of private identifiers without embedding the full names in the public tree.
	const privateTerms =
		/[Vv]ault|[Oo]rg_encryption_|[Ss]witchboard-cloud|[Rr]ootKeyWrapper|[Pp]latform-root-|\b[kd]ek|[KD]ek|[KD]EK|[Vv]AULT/u;
	for (const prefix of ['k', 'd']) {
		expect(prefix + 'ekUnavailable').toMatch(privateTerms);
		expect('stale' + prefix.toUpperCase() + 'ekWriter').toMatch(privateTerms);
	}
	expect('modeKey').not.toMatch(privateTerms);
	const keyEntry = /<\s*(?:input|textarea)\b/iu;
	for (const tag of ['input', 'textarea', 'Input', 'Textarea']) {
		expect(`<${tag} />`).toMatch(keyEntry);
	}
	const files = readdirSync(import.meta.dirname, { recursive: true, withFileTypes: true }).filter(
		(entry) => entry.isFile(),
	);
	expect(files.map((entry) => entry.name)).toContain('key-lifecycle-panel.tsx');
	for (const entry of files) {
		const source = readFileSync(join(entry.parentPath, entry.name), 'utf8');
		expect(source, entry.name).not.toMatch(privateTerms);
		expect(source, entry.name).not.toMatch(keyEntry);
	}
});
