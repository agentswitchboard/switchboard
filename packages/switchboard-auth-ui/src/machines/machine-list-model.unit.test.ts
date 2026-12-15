import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import {
	countMachinesByState,
	describeMachinePresence,
	evaluateMachineRevokeEligibility,
	evaluateWorkspaceAllowanceEligibility,
	filterAndSortMachines,
	idleMachinesOperation,
	isMachinesOperationBusy,
	matchesMachineFilter,
	resolveMachineWorkspaceAllowances,
	sortMachines,
	type MachinesAuthority,
	type MachinesOperationState,
} from './machine-list-model';
import {
	machineWorkspaceAllowanceSchema,
	type MachineAllowanceState,
	type MachinePresence,
	type MachineState,
	type MachineWorkspaceAllowance,
	type OrganizationMachineSummary,
} from './machine-list-schema';

const machine: OrganizationMachineSummary = {
	machineId: 'machine-12345678',
	enrollmentId: 'enrollment-87654321',
	label: 'Office laptop',
	state: 'active',
	enrollmentGeneration: 1,
	presence: { kind: 'unknown' },
	createdAtMillis: 0,
	updatedAtMillis: 1,
	allowedWorkspaces: [
		{ workspaceId: 'ws-north', workspaceName: 'Engineering', state: 'active', updatedAtMillis: 1 },
	],
};
const states: MachineState[] = ['active', 'revoked'];
const presences: MachinePresence[] = [
	{ kind: 'connected', connectedSinceMillis: 1 },
	{ kind: 'offline', lastSeenAtMillis: null },
	{ kind: 'unknown' },
];
const authorities: MachinesAuthority[] = [
	{ kind: 'can_manage' },
	{ kind: 'read_only', reason: 'Observer' },
	{ kind: 'step_up_required', reason: 'Verify' },
];
const operations: MachinesOperationState[] = [
	idleMachinesOperation,
	{ kind: 'succeeded', summary: 'Updated' },
	{ kind: 'failed', message: 'Failed' },
	{ kind: 'revoking', enrollmentId: 'other' },
	{ kind: 'updating_allowance', enrollmentId: 'other', workspaceId: 'ws', nextState: 'active' },
];

function checkProperty(check: (tc: hegel.TestCase) => void): void {
	let checked = 0;
	hegel.test(
		(tc: hegel.TestCase): void => {
			check(tc);
			checked += 1;
		},
		{ derandomize: true, testCases: 200, database: hegel.Database.disabled },
	);
	expect(checked).toBe(200);
}

function drawMachines(tc: hegel.TestCase): OrganizationMachineSummary[] {
	const length = tc.draw(generators.integers({ minValue: 0, maxValue: 15 }));
	return Array.from({ length }, (_, index: number): OrganizationMachineSummary => ({
		...machine,
		enrollmentId: `id-${length - index}`,
		label: tc.draw(generators.booleans())
			? tc.draw(generators.sampledFrom(['Desk', 'desk', 'Studio']))
			: `L${tc.draw(generators.text())}`,
		state: tc.draw(generators.sampledFrom(states)),
		presence: tc.draw(generators.sampledFrom(presences)),
	}));
}

it('orders by state, presence, folded and exact label, then enrollment without changing the input', (): void => {
	const rank = { connected: 0, offline: 1, unknown: 2 };
	const observed = new Set<string>();
	checkProperty((tc: hegel.TestCase): void => {
		const input = Object.freeze(drawMachines(tc));
		const snapshot = structuredClone(input);
		const sorted = sortMachines(input);
		expect(input).toStrictEqual(snapshot);
		expect(sorted).toHaveLength(input.length);
		expect(sorted.map((item) => item.enrollmentId).toSorted()).toEqual(
			input.map((item) => item.enrollmentId).toSorted(),
		);
		expect(sortMachines(input.toReversed())).toEqual(sorted);
		for (const [index, current] of sorted.entries()) {
			const previous = sorted[index - 1];
			if (previous) {
				const comparisons = [
					states.indexOf(previous.state) - states.indexOf(current.state),
					rank[previous.presence.kind] - rank[current.presence.kind],
					previous.label.toLowerCase().localeCompare(current.label.toLowerCase()),
					previous.label.localeCompare(current.label),
					previous.enrollmentId < current.enrollmentId ? -1 : 1,
				];
				expect(comparisons.find((value) => value !== 0)).toBeLessThan(0);
			}
			observed.add(current.state + current.presence.kind);
		}
	});
	expect(observed.size).toBe(6);
});

it('counts both states exactly, including empty pages', (): void => {
	checkProperty((tc: hegel.TestCase): void => {
		const machines = drawMachines(tc);
		const counts = countMachinesByState(machines);
		expect(counts.all).toBe(machines.length);
		expect(counts.active + counts.revoked).toBe(counts.all);
		expect(counts.revoked).toBe(machines.filter((item) => item.state === 'revoked').length);
	});
});

it.each([
	{
		action: 'revoke',
		evaluate: evaluateMachineRevokeEligibility,
		reason: 'This machine is already revoked.',
	},
	{
		action: 'change workspace access',
		evaluate: evaluateWorkspaceAllowanceEligibility,
		reason: 'Revoked machines cannot change workspace access.',
	},
])(
	'allows a manager to $action only on an active machine with no pending action',
	({ evaluate, reason }): void => {
		const outcomes = new Set<boolean>();
		checkProperty((tc: hegel.TestCase): void => {
			const state = tc.draw(generators.sampledFrom(states));
			const authority = tc.draw(generators.sampledFrom(authorities));
			const operation = tc.draw(generators.sampledFrom(operations));
			const allowed =
				state === 'active' &&
				authority.kind === 'can_manage' &&
				['idle', 'succeeded', 'failed'].includes(operation.kind);
			const decision = evaluate(
				{ ...machine, state, enrollmentId: `machine-${tc.draw(generators.text())}` },
				authority,
				operation,
			);
			expect(decision.allowed).toBe(allowed);
			outcomes.add(decision.allowed);
		});
		expect(outcomes).toEqual(new Set([true, false]));
		for (const state of states)
			for (const authority of authorities)
				for (const operation of operations) {
					const busy = operation.kind === 'revoking' || operation.kind === 'updating_allowance';
					expect(isMachinesOperationBusy(operation)).toBe(busy);
					const denial =
						authority.kind !== 'can_manage'
							? authority.reason
							: busy
								? 'Wait for the current machine action to finish.'
								: state === 'revoked'
									? reason
									: null;
					expect(evaluate({ ...machine, state }, authority, operation)).toStrictEqual(
						denial === null ? { allowed: true } : { allowed: false, reason: denial },
					);
				}
	},
);

it('intersects a case-insensitive substring search with the selected state', (): void => {
	checkProperty((tc: hegel.TestCase): void => {
		const state = tc.draw(generators.sampledFrom(states));
		const label = `Label ${tc.draw(generators.text())}`;
		const candidate = { ...machine, state, label };
		const query = tc.draw(
			generators.sampledFrom([
				'   \t',
				'  lABEL ',
				'12345678',
				'87654321',
				'gineEr',
				'NORTH',
				tc.draw(generators.text()),
			]),
		);
		const needle = query.trim().toLowerCase();
		const matches = [
			label,
			'machine-12345678',
			'enrollment-87654321',
			'ws-north',
			'Engineering',
		].some((field) => field.toLowerCase().includes(needle));
		expect(matchesMachineFilter(candidate, { state: 'all', query: ' \t ' })).toBe(true);
		expect(matchesMachineFilter(candidate, { state: 'all', query })).toBe(matches);
		for (const filter of states) {
			expect(matchesMachineFilter(candidate, { state: filter, query })).toBe(
				state === filter && matches,
			);
			expect(matchesMachineFilter(candidate, { state: filter, query: '' })).toBe(state === filter);
		}
	});
	const second = { ...machine, enrollmentId: 'b', label: 'Cabin' };
	const revoked = {
		...machine,
		enrollmentId: 'c',
		state: 'revoked',
	} satisfies OrganizationMachineSummary;
	expect(
		filterAndSortMachines([machine, revoked, second], { state: 'active', query: '87654321' }),
	).toEqual([machine]);
	for (const query of ['12345678', 'gineEr', 'NORTH']) {
		expect(filterAndSortMachines([machine, revoked, second], { state: 'active', query })).toEqual([
			second,
			machine,
		]);
	}
	expect(filterAndSortMachines([machine], { state: 'all', query: 'unrelated' })).toEqual([]);
});

it('resolves exactly the workspace union and lets withdrawal win conflicts at the newest timestamp', (): void => {
	const allowanceStates: MachineAllowanceState[] = ['active', 'withdrawn'];
	let ties = 0;
	checkProperty((tc: hegel.TestCase): void => {
		const drawId = (): string =>
			tc.draw(generators.sampledFrom(['a', 'b', 'c', `w-${tc.draw(generators.text())}`]));
		const size = (): number => tc.draw(generators.integers({ minValue: 0, maxValue: 12 }));
		const allowedWorkspaces = Array.from({ length: size() }, (): MachineWorkspaceAllowance => ({
			workspaceId: drawId(),
			state: tc.draw(generators.sampledFrom(allowanceStates)),
			updatedAtMillis: tc.draw(generators.integers({ minValue: 0, maxValue: 3 })),
		}));
		const known = Array.from({ length: size() }, () => ({
			workspaceId: drawId(),
			workspaceName: `Name ${tc.draw(generators.text())}`,
		}));
		const rows = resolveMachineWorkspaceAllowances({ ...machine, allowedWorkspaces }, known);
		const union = new Set([...allowedWorkspaces, ...known].map((item) => item.workspaceId));
		expect(rows).toHaveLength(union.size);
		expect(new Set(rows.map((row) => row.workspaceId))).toEqual(union);
		for (const row of rows) {
			const entries = allowedWorkspaces.filter((item) => item.workspaceId === row.workspaceId);
			const latest =
				entries.length === 0 ? null : Math.max(...entries.map((item) => item.updatedAtMillis));
			const newest = entries.filter((item) => item.updatedAtMillis === latest);
			const active = newest.length > 0 && newest.every((item) => item.state === 'active');
			expect(row.updatedAtMillis).toBe(latest);
			expect(row.state).toBe(active ? 'active' : 'withdrawn');
			if (new Set(newest.map((item) => item.state)).size === 2) ties += 1;
		}
	});
	expect(ties).toBeGreaterThan(0);
});

it('prefers winning names then historical names, first catalog entries and short IDs in order', (): void => {
	const allowedWorkspaces: MachineWorkspaceAllowance[] = machineWorkspaceAllowanceSchema
		.array()
		.parse([
			{ workspaceId: 'a', workspaceName: 'Original', state: 'withdrawn', updatedAtMillis: 1 },
			{ workspaceId: 'a', workspaceName: 'Newest', state: 'active', updatedAtMillis: 2 },
			{ workspaceId: 'b', workspaceName: 'History', state: 'active', updatedAtMillis: 2 },
			{ workspaceId: 'b', state: 'withdrawn', updatedAtMillis: 2 },
			{ workspaceId: 'c', state: 'withdrawn', updatedAtMillis: 0 },
			{ workspaceId: 'workspace-12345678', state: 'active', updatedAtMillis: 3 },
		]);
	const catalog = ['a', 'b', 'c', 'd', 'c', 'd'].map((workspaceId, index) => ({
		workspaceId,
		workspaceName: index < 4 ? 'Catalog' : 'Later',
	}));
	for (const entries of [allowedWorkspaces, allowedWorkspaces.toReversed()]) {
		expect(
			resolveMachineWorkspaceAllowances({ ...machine, allowedWorkspaces: entries }, catalog),
		).toEqual([
			{
				workspaceId: 'workspace-12345678',
				workspaceName: '…12345678',
				state: 'active',
				updatedAtMillis: 3,
			},
			{ workspaceId: 'a', workspaceName: 'Newest', state: 'active', updatedAtMillis: 2 },
			{ workspaceId: 'c', workspaceName: 'Catalog', state: 'withdrawn', updatedAtMillis: 0 },
			{ workspaceId: 'd', workspaceName: 'Catalog', state: 'withdrawn', updatedAtMillis: null },
			{ workspaceId: 'b', workspaceName: 'History', state: 'withdrawn', updatedAtMillis: 2 },
		]);
	}
});

it('distinguishes unknown presence from an offline machine', (): void => {
	expect(presences.map(describeMachinePresence)).toEqual([
		{ label: 'Connected', variant: 'positive', dot: true },
		{ label: 'Offline', variant: 'neutral', dot: true },
		{ label: 'Status unknown', variant: 'neutral', dot: false },
	]);
});
