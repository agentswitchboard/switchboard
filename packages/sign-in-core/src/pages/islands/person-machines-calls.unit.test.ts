import { it, expect, vi } from 'vitest';

import { personLinkCalls } from '#sign-in-core/person-link/person-link-calls';

import {
	organizationId,
	firstOperationId,
	scriptedCentral,
	secondFactorRequired,
	workspaceEntry,
	type ScriptedReply,
} from './organization-admin-test-harness';
import { createPersonLinkStore } from './person-link-store';
import {
	loadOrganizationMachinesPage,
	loadMachinesKnownWorkspaces,
	setMachineWorkspaceAllowanceWithStepUp,
} from './person-machines-calls';

const machineId = '019a3dce-2000-7000-8000-0000000000aa';
const workspaceId = '019a3dce-2000-7000-8000-0000000000bb';
const machine = {
	machineId,
	enrollmentId: firstOperationId,
	enrollmentGeneration: 1,
	label: '  ',
	state: 'active',
	presence: { kind: 'unknown' },
	allowedWorkspaces: [],
	createdAtMillis: 1,
	updatedAtMillis: 2,
};
it('keeps optional page fields, presence and workspace names strict', () => {
	const { listOrganizationMachines: list, setMachineWorkspaceAllowance: write } = personLinkCalls;
	const request = { operationId: firstOperationId };
	expect(list.body.parse(request)).toEqual(request);
	for (const limit of [0, 101])
		expect(list.body.safeParse({ ...request, limit }).success).toBe(false);
	for (const presence of [
		{ kind: 'unknown' },
		{ kind: 'connected', connectedSinceMillis: 3 },
		{ kind: 'offline', lastSeenAtMillis: null },
	]) {
		const page = { machines: [{ ...machine, presence }], next: null };
		expect(list.answer.parse(page)).toEqual(page);
	}
	for (const bad of [
		{ presence: { kind: 'offline' } },
		{ enrollmentGeneration: 0 },
		{ extra: true },
	]) {
		expect(list.answer.safeParse({ machines: [{ ...machine, ...bad }], next: null }).success).toBe(
			false,
		);
	}
	const allowance = { workspaceId, state: 'active', updatedAtMillis: 1 };
	expect(write.answer.parse({ result: 'applied', allowance })).toEqual({
		result: 'applied',
		allowance,
	});
	for (const workspaceName of [null, ' ', 'é'.repeat(129)])
		expect(
			write.answer.safeParse({ result: 'applied', allowance: { ...allowance, workspaceName } })
				.success,
		).toBe(false);
});

it('loads only the requested page, shortens blank labels and lists active options once', async () => {
	const central = scriptedCentral({
		reply: ({ call }) => ({
			kind: 'answer',
			body:
				call === 'listOrganizationMachines'
					? { machines: [machine], next: machineId }
					: {
							workspaces: [
								workspaceEntry(workspaceId, 'Design'),
								{
									workspace: {
										workspaceId: machineId,
										name: 'Old',
										state: 'archived',
										description: '',
									},
									callerMembership: 'notMember',
								},
							],
							next: machineId,
						},
		}),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const input = { link: store.link, nextId: central.ports.nextId };
	try {
		expect(await loadOrganizationMachinesPage(input)).toEqual({
			kind: 'loaded',
			machines: [{ ...machine, label: '…000000aa' }],
			next: machineId,
		});
		expect(central.sent).toHaveLength(1);
		await loadOrganizationMachinesPage({ ...input, after: machineId });
		expect(await loadMachinesKnownWorkspaces(input)).toEqual([
			{ workspaceId, workspaceName: 'Design' },
		]);
		const base = {
			operationId: expect.stringMatching(/^[a-f0-9-]{36}$/u),
			limit: 50,
			stateFilter: 'all',
		};
		expect(central.sent.map(({ body }) => body)).toEqual([
			base,
			{ ...base, after: machineId },
			{ operationId: expect.stringMatching(/^[a-f0-9-]{36}$/u), limit: 100 },
		]);
	} finally {
		store.close();
	}
});

it.each([
	'notPermitted',
	'centralFault',
	'wrongTarget',
	'unknownCall',
	'sessionProofNotAccepted',
	'authorityLapsed',
])('isolates a %s inventory refusal from the workspace catalog', async (kind) => {
	const central = scriptedCentral({
		reply: () => ({
			kind: 'refuse',
			reason: kind === 'authorityLapsed' ? { kind, cause: 'expired' } : { kind },
		}),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const input = { link: store.link, nextId: central.ports.nextId };
	try {
		expect(await loadOrganizationMachinesPage(input)).toEqual(
			kind === 'notPermitted'
				? { kind: 'not-permitted' }
				: { kind: 'unavailable', message: 'Machines could not be loaded right now. Try again.' },
		);
		expect(await loadMachinesKnownWorkspaces(input)).toEqual([]);
	} finally {
		store.close();
	}
});

it.each(['active', 'withdrawn'] satisfies ('active' | 'withdrawn')[])(
	'confirms %s access once and replays the same operation on the renewed link',
	async (state) => {
		const allowance = { state, workspaceId, workspaceName: 'Design', updatedAtMillis: 4 };
		const central = scriptedCentral({
			reply: (): ScriptedReply => ({
				kind: 'answer',
				body: central.sent.length === 1 ? secondFactorRequired : { result: 'applied', allowance },
			}),
		});
		const confirmSecondFactor = vi.fn(async () => true);
		const store = createPersonLinkStore({ organizationId, ports: central.ports });
		try {
			expect(
				await setMachineWorkspaceAllowanceWithStepUp({
					link: store.link,
					nextId: () => firstOperationId,
					machineId,
					workspaceId,
					state,
					confirmSecondFactor,
				}),
			).toEqual({ kind: 'applied', allowance });
			expect(confirmSecondFactor).toHaveBeenCalledExactlyOnceWith('setMachineWorkspaceAllowance');
			expect(central.sent).toEqual(
				[1, 2].map((link) => ({
					link,
					call: 'setMachineWorkspaceAllowance',
					body: { machineId, workspaceId, state, operationId: firstOperationId },
				})),
			);
		} finally {
			store.close();
		}
	},
);

it.each([
	['notPermitted', 'permission'],
	['secondFactorRequired', 'confirm'],
	['machineNotFound', 'found'],
	['machineRevoked', 'revoked'],
	['workspaceNotFound', 'found'],
	['workspaceNotActive', 'active'],
	['conflict', 'conflict'],
	['allowanceLimitReached', 'limit'],
])('explains %s without reporting success', async (kind, words) => {
	const central = scriptedCentral({
		reply: () => ({
			kind: 'answer',
			body:
				kind === 'secondFactorRequired'
					? secondFactorRequired
					: { result: 'refused', reason: { kind } },
		}),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	try {
		expect(
			await setMachineWorkspaceAllowanceWithStepUp({
				link: store.link,
				nextId: central.ports.nextId,
				machineId,
				workspaceId,
				state: 'active',
				confirmSecondFactor: async () => true,
			}),
		).toMatchObject({ kind: 'failed', message: expect.stringContaining(words) });
		expect(central.sent).toHaveLength(kind === 'secondFactorRequired' ? 2 : 1);
	} finally {
		store.close();
	}
});
