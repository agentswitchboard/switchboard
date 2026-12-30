// @vitest-environment jsdom
import { onlineManager } from '@tanstack/react-query';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, expectTypeOf, it, vi } from 'vitest';

import {
	endedPortalApproval,
	personalPortalApproval,
	sharedPortalApproval,
} from '#sign-in-core/person-link/mcp-tool-approval-test-fixtures';
import {
	decideMcpToolApproval,
	listMcpToolApprovals,
} from '#sign-in-core/person-link/mcp-tool-approvals-client';
import type {
	PersonLinkCallAnswer,
	LinkCallRefusal,
} from '#sign-in-core/person-link/person-link-calls';
import {
	readSessionApproval,
	decideSessionApproval,
	listMyMachineSessionApprovals,
} from '#sign-in-core/person-link/session-approvals-client';
import {
	admissionApproval,
	approvedAdmission,
	createSessionApproval,
} from '#sign-in-core/person-link/session-approvals-test-fixtures';

import { OrganizationAdmin } from './organization-admin';
import type { OrganizationAdminCallOutcome } from './organization-admin-calls';
import {
	organizationId,
	firstOperationId,
	scriptedCentral,
	secondFactorRequired,
	workspaceEntry,
	overviewDefaultReply,
	creates,
	submitCreate,
} from './organization-admin-test-harness';
import {
	organizationMachinesQueryOptions,
	setMachineWorkspaceAllowanceMutationOptions,
	createSignedInQueryClient,
	centralQueryKey,
	signInQueryKey,
	organizationAdminOverviewQueryOptions,
	createWorkspaceMutationOptions,
	boardsDirectoryQueryOptions,
	retainedWriteKey,
	signInQueryOptions,
	PersonLinkQueryFailure,
	type PersonLinkQueryError,
} from './person-link-query-factories';
import { createPersonLinkStore, PersonLinkStoreProvider } from './person-link-store';

const create = {
	call: 'createOrganizationWorkspace',
	body: { name: 'Test', description: '', operationId: firstOperationId },
} as const;
const defaults = {
	retry: false,
	networkMode: 'always',
	refetchOnWindowFocus: false,
	refetchOnReconnect: false,
};
afterEach(() => {
	onlineManager.setOnline(true);
	vi.unstubAllGlobals();
	document.body.replaceChildren();
});

it('reuses Central reads within fifteen seconds while re-reading route admission immediately', async () => {
	const client = createSignedInQueryClient();
	const readCentral = vi.fn(
		async () => ({ kind: 'answered', answer: { workspaces: [], next: null } }) as const,
	);
	const readAdmission = vi.fn(async () => 'admitted');
	const central = boardsDirectoryQueryOptions(
		{ organizationId, sessionGeneration: 1 },
		{},
		readCentral,
	);
	const admission = signInQueryOptions(signInQueryKey(1, 'route-context', {}), readAdmission);
	try {
		await client.fetchQuery(central);
		await client.fetchQuery(central);
		await client.fetchQuery(admission);
		await client.fetchQuery(admission);
		expect(readCentral).toHaveBeenCalledTimes(1);
		expect(readAdmission).toHaveBeenCalledTimes(2);
		expect(central).toMatchObject({ staleTime: 15_000, gcTime: 300_000 });
		expect(admission.staleTime).toBe(0);
	} finally {
		client.clear();
	}
});

it('renders a restricted audit and the accessible directory on the shared ordered link', async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const entry = workspaceEntry(firstOperationId, 'Accessible');
	const central = scriptedCentral({
		reply: ({ call }) => ({
			kind: 'answer',
			body:
				call === 'readOrganizationChangeRecords'
					? { result: 'refused', reason: { kind: 'notPermitted' } }
					: { workspaces: [entry], next: null },
		}),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const options = organizationAdminOverviewQueryOptions({
		store,
		link: store.link,
		confirmSecondFactor: async () => false,
		nextId: central.ports.nextId,
	});
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		await act(async () => {
			root.render(
				createElement(
					PersonLinkStoreProvider,
					{ value: store },
					createElement(OrganizationAdmin, {
						organizationId,
						organizationName: 'Test',
						operationId: firstOperationId,
						showPeopleLink: false,
						ports: central.ports,
					}),
				),
			);
		});
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(store.queryClient.getQueryData(options.queryKey)).toMatchObject({
			kind: 'loaded',
			auditAccess: 'restricted',
			records: [],
			workspaceEntries: [entry],
			workspaces: [{ name: 'Accessible' }],
		});
		expect(
			store.queryClient.getQueryData(
				centralQueryKey(
					store.getSnapshot().sessionGeneration,
					organizationId,
					'readOrganizationChangeRecords',
					{ after: null, limit: 100 },
				),
			),
		).toBeUndefined();
		expect(document.querySelector('#workspaces')?.textContent).toContain('Accessible');
		expect(document.body.textContent).toContain(
			'Organization change records require audit access.',
		);
		expect(central.linksOpened()).toBe(1);
		expect(central.sent.map((item) => item.call)).toEqual([
			'readOrganizationChangeRecords',
			'listOrganizationWorkspaces',
		]);
	} finally {
		await act(async () => root.unmount());
		store.close();
	}
});

it('keeps an uncertain operation across real Manage unmounts without replaying it', async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const central = scriptedCentral({
		reply: (sent) =>
			sent.call === create.call ? { kind: 'close', code: 4104 } : overviewDefaultReply(sent),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	async function mount(): Promise<void> {
		await act(async () =>
			root.render(
				createElement(
					PersonLinkStoreProvider,
					{ value: store },
					createElement(OrganizationAdmin, {
						organizationId,
						organizationName: 'Test',
						operationId: central.ports.nextId(),
						showPeopleLink: false,
						ports: central.ports,
					}),
				),
			),
		);
	}
	try {
		await mount();
		await submitCreate('Test');
		await act(async () => root.render(null));
		await mount();
		expect(creates(central)).toHaveLength(1);
		await submitCreate('Test');
		await submitCreate('Different');
		const sent = creates(central);
		expect(sent).toHaveLength(3);
		expect(sent[1]?.body).toEqual(sent[0]?.body);
		expect(sent[2]?.body['operationId']).not.toBe(sent[0]?.body['operationId']);
	} finally {
		await act(async () => root.unmount());
		store.close();
	}
});

it('settles offline mutations without pausing or transmitting a frame on reconnect', async () => {
	const central = scriptedCentral({ reply: overviewDefaultReply });
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const client = store.queryClient;
	client.mount();
	try {
		expect(client.getDefaultOptions()).toMatchObject({ queries: defaults, mutations: defaults });
		onlineManager.setOnline(false);
		expect(await store.call(create, async () => true)).toEqual({ kind: 'unavailable' });
		const mutation = client.getMutationCache().getAll()[0];
		expect(mutation?.options).toMatchObject(defaults);
		expect(mutation?.state).toMatchObject({
			status: 'error',
			isPaused: false,
			error: { detail: { kind: 'unavailable' } },
		});
		onlineManager.setOnline(true);
		await client.resumePausedMutations();
		expect(central.sent).toEqual([]);
		expect(central.linksOpened()).toBe(0);
	} finally {
		client.unmount();
		store.close();
	}
});

it('does not retry a failed read or cache its refusal as data', async () => {
	const central = scriptedCentral({
		reply: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const options = organizationAdminOverviewQueryOptions({
		store,
		link: store.link,
		nextId: central.ports.nextId,
		confirmSecondFactor: async () => false,
	});
	expect(options).toMatchObject(defaults);
	await expect(store.queryClient.fetchQuery(options)).rejects.toMatchObject({
		detail: { kind: 'link-refused', reason: { kind: 'notPermitted' } },
	});
	expect(central.sent).toHaveLength(1);
	expect(store.queryClient.getQueryData(options.queryKey)).toBeUndefined();
	store.close();
});

it('preserves the exact refusal union in mutation errors and the original domain outcome', async () => {
	type Refusal = Extract<
		PersonLinkCallAnswer<'createOrganizationWorkspace'>,
		{ result: 'refused' }
	>['reason'];
	type Failure = PersonLinkQueryError<Refusal>;
	expectTypeOf<
		Extract<Failure, { kind: 'link-refused' }>['reason']
	>().toEqualTypeOf<LinkCallRefusal>();
	expectTypeOf<Extract<Failure, { kind: 'call-refused' }>['reason']>().toEqualTypeOf<Refusal>();
	const reason = { kind: 'conflict' } as const;
	const central = scriptedCentral({
		reply: () => ({ kind: 'answer', body: { result: 'refused', reason } }),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const options = createWorkspaceMutationOptions(store.getSnapshot(), async () => ({
		kind: 'answered',
		answer: { result: 'refused', reason },
	}));
	expectTypeOf<NonNullable<typeof options.onError>>()
		.parameter(0)
		.toEqualTypeOf<PersonLinkQueryFailure<Refusal>>();
	expect(await store.call(create, async () => false)).toEqual({
		kind: 'answered',
		answer: { result: 'refused', reason },
	});
	const error = store.queryClient.getMutationCache().getAll()[0]?.state.error;
	expect(error).toBeInstanceOf(PersonLinkQueryFailure);
	expect(error).toMatchObject({ detail: { kind: 'call-refused', reason } });
	expect(central.sent).toHaveLength(1);
	store.close();
});

it('preserves a Central fault and reuses the write ID only until an explicit retry settles', async () => {
	const central = scriptedCentral({
		reply: () =>
			central.sent.length === 1
				? { kind: 'refuse', reason: { kind: 'centralFault' } }
				: { kind: 'answer', body: { result: 'revoked' } },
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const enrollmentId = central.ports.nextId();
	const revoke = (
		operationId: string,
	): Promise<OrganizationAdminCallOutcome<'revokeOrganizationMachineEnrollment'>> =>
		store.sendOnce({
			call: 'revokeOrganizationMachineEnrollment',
			body: { enrollmentId, operationId },
		});
	try {
		const fault = await revoke(firstOperationId);
		expect(central.sent).toHaveLength(1);
		expect(fault).toEqual({ kind: 'link-refused', reason: { kind: 'centralFault' } });
		expect(await revoke(central.ports.nextId())).toEqual({
			kind: 'answered',
			answer: { result: 'revoked' },
		});
		const freshId = central.ports.nextId();
		await revoke(freshId);
		expect(central.sent.map(({ body }) => body['operationId'])).toEqual([
			firstOperationId,
			firstOperationId,
			freshId,
		]);
		expect(central.linksOpened()).toBe(1);
	} finally {
		store.close();
	}
});

it('keys machine pages by cursor and state and uses the signed-in mutation defaults', () => {
	const scope = { organizationId, sessionGeneration: 7 };
	const read = organizationMachinesQueryOptions(
		scope,
		{ operationId: firstOperationId, after: organizationId, limit: 50, stateFilter: 'all' },
		async () => ({ kind: 'answered', answer: { machines: [], next: null } }),
	);
	expect(read.queryKey).toEqual([
		'central',
		7,
		organizationId,
		'listOrganizationMachines',
		{ after: organizationId, limit: 50, stateFilter: 'all' },
	]);
	expect(read).toMatchObject({ ...defaults, staleTime: 15000 });
	expect(
		setMachineWorkspaceAllowanceMutationOptions(scope, async () => ({
			kind: 'answered',
			answer: { result: 'refused', reason: { kind: 'notPermitted' } },
		})),
	).toMatchObject({
		...defaults,
		mutationKey: ['central', 7, organizationId, 'setMachineWorkspaceAllowance', {}],
	});
});

it('retains uncertain allowance IDs per machine and workspace and revocation IDs per enrollment', async () => {
	const central = scriptedCentral({
		reply: () => ({ kind: 'refuse', reason: { kind: 'centralFault' } }),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const nextId = central.ports.nextId;
	const machineId = nextId(),
		workspaceId = nextId(),
		other = nextId();
	const targets = [
		[machineId, workspaceId],
		[other, workspaceId],
		[machineId, other],
	] satisfies [string, string][];
	try {
		async function sendTargets(): Promise<void> {
			await Promise.all(
				targets.map(([machine, workspace]) =>
					store.sendOnce({
						call: 'setMachineWorkspaceAllowance',
						body: {
							machineId: machine,
							workspaceId: workspace,
							operationId: nextId(),
							state: 'active',
						},
					}),
				),
			);
			await Promise.all(
				[machineId, other].map((enrollmentId) =>
					store.sendOnce({
						call: 'revokeOrganizationMachineEnrollment',
						body: { enrollmentId, operationId: nextId() },
					}),
				),
			);
		}
		await sendTargets();
		await sendTargets();
		const ids = central.sent.map(({ body }) => body['operationId']);
		expect(ids).toHaveLength(10);
		expect(new Set(ids.slice(0, 5)).size).toBe(5);
		expect(ids.slice(5)).toEqual(ids.slice(0, 5));
	} finally {
		store.close();
	}
});

it('keys reads by semantic parameters and session, never by wire IDs', () => {
	const params = { requestId: 'request', operationId: 'operation', correlationId: 'correlation' };
	const key = centralQueryKey(12, organizationId, 'readPersonApproval', params);
	expect(key).toEqual([
		'central',
		12,
		organizationId,
		'readPersonApproval',
		{ requestId: 'request' },
	]);
	expect(signInQueryKey(12, 'context', params)).toEqual([
		'sign-in',
		12,
		'context',
		{ requestId: 'request' },
	]);
	const client = createSignedInQueryClient();
	client.setQueryData(key, 'scoped');
	expect(
		client.getQueryData(centralQueryKey(13, organizationId, 'readPersonApproval', params)),
	).toBeUndefined();
	client.clear();
});

it('invalidates post-related reads without invalidating approvals or another session', async () => {
	const central = scriptedCentral({
		reply: () => ({ kind: 'answer', body: { result: 'posted', postId: firstOperationId } }),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const { sessionGeneration } = store.getSnapshot();
	const calls = [
		'listThreadPosts',
		'listWorkspaceThreads',
		'fetchPersonInbox',
		'listPersonApprovals',
	] as const;
	const keys = calls.map((call) => centralQueryKey(sessionGeneration, organizationId, call, {}));
	const otherSession = centralQueryKey(
		sessionGeneration + 1,
		organizationId,
		'listThreadPosts',
		{},
	);
	for (const key of [...keys, otherSession]) store.queryClient.setQueryData(key, 'cached');
	try {
		expect(
			await store.sendOnce({
				call: 'postToThread',
				body: {
					operationId: firstOperationId,
					workspaceId: organizationId,
					threadId: organizationId,
					body: 'hello',
					addressees: [],
				},
			}),
		).toMatchObject({ kind: 'answered', answer: { result: 'posted' } });
		expect(keys.map((key) => store.queryClient.getQueryState(key)?.isInvalidated)).toEqual([
			true,
			true,
			true,
			false,
		]);
		expect(store.queryClient.getQueryState(otherSession)?.isInvalidated).toBe(false);
	} finally {
		store.close();
	}
});

it.each([
	{
		request: {
			call: 'sendPersonDirectNudge',
			body: {
				operationId: firstOperationId,
				workspaceId: organizationId,
				targetMachineId: organizationId,
				targetSessionId: organizationId,
				body: 'hello',
			},
		},
		answer: { result: 'delivered', messageId: firstOperationId },
		invalidated: ['fetchPersonInbox'],
	},
	{
		request: {
			call: 'grantApprovalLease',
			body: {
				target: { kind: 'workspaceRoot', workspaceId: organizationId },
				durationPreset: '1h',
				operationId: firstOperationId,
			},
		},
		answer: { kind: 'activeLeaseExists', existingLeaseId: firstOperationId },
		invalidated: ['listApprovalLeases', 'listPersonApprovals', 'readPersonApproval'],
	},
	{
		request: {
			call: 'revokeApprovalLease',
			body: { approvalGrantLeaseId: organizationId, operationId: firstOperationId },
		},
		answer: { kind: 'notVisible' },
		invalidated: ['listApprovalLeases', 'listPersonApprovals', 'readPersonApproval'],
	},
	{
		request: {
			call: 'decidePersonApproval',
			body: {
				operationId: firstOperationId,
				requestId: organizationId,
				answer: { kind: 'approval', optionId: 1 },
			},
		},
		answer: { kind: 'tooLate' },
		invalidated: ['listPersonApprovals', 'readPersonApproval'],
	},
	{
		request: {
			call: 'personSessionApproval',
			body: {
				operation: 'withdrawSessionApproval',
				operationId: firstOperationId,
				approvalId: organizationId,
			},
		},
		answer: { result: 'withdrawn', approvalId: organizationId },
		invalidated: ['personSessionApproval'],
	},
	{
		request: {
			call: 'workspaceMembership',
			body: {
				operation: 'leaveWorkspace',
				operationId: firstOperationId,
				workspaceId: organizationId,
			},
		},
		answer: { result: 'left', workspaceId: organizationId, personId: organizationId },
		invalidated: [
			'fetchPersonInbox',
			'listApprovalLeases',
			'listPersonApprovals',
			'readPersonApproval',
			'personSessionApproval',
			'listWorkspaceThreads',
		],
	},
	{
		request: {
			call: 'setMachineWorkspaceAllowance',
			body: {
				operationId: firstOperationId,
				machineId: organizationId,
				workspaceId: organizationId,
				state: 'active',
			},
		},
		answer: {
			result: 'applied',
			allowance: { workspaceId: organizationId, state: 'active', updatedAtMillis: 1 },
		},
		invalidated: [
			'fetchPersonInbox',
			'listApprovalLeases',
			'listPersonApprovals',
			'readPersonApproval',
			'personSessionApproval',
			'listWorkspaceThreads',
		],
	},
] as const)(
	'invalidates the intended cached reads after $request.call',
	async ({ request, answer, invalidated }) => {
		const central = scriptedCentral({ reply: () => ({ kind: 'answer', body: answer }) });
		const store = createPersonLinkStore({ organizationId, ports: central.ports });
		const { sessionGeneration } = store.getSnapshot();
		const calls = [
			'fetchPersonInbox',
			'listApprovalLeases',
			'listPersonApprovals',
			'readPersonApproval',
			'personSessionApproval',
			'listWorkspaceThreads',
		] as const;
		const keys = calls.map((call) => centralQueryKey(sessionGeneration, organizationId, call, {}));
		for (const key of keys) store.queryClient.setQueryData(key, 'cached');
		const invalidate = vi.spyOn(store.queryClient, 'invalidateQueries');
		try {
			expect(await store.sendOnce(request)).toMatchObject({ kind: 'answered', answer });
			const expected = new Set<string>(invalidated);
			expect(keys.map((key) => store.queryClient.getQueryState(key)?.isInvalidated)).toEqual(
				calls.map((call) => expected.has(call)),
			);
			expect(invalidate.mock.calls.every(([filters]) => filters?.refetchType === 'none')).toBe(
				true,
			);
		} finally {
			store.close();
		}
	},
);

it('caches session reads by ID, never caches approvalNotFound and invalidates list and read on decision', async () => {
	let approval: typeof admissionApproval | typeof approvedAdmission = admissionApproval;
	const central = scriptedCentral({
		reply: ({ body }) => {
			if (body['operation'] === 'listMyMachineSessionApprovals')
				return { kind: 'answer', body: { result: 'page', approvals: [approval], next: null } };
			if (body['approvalId'] !== admissionApproval.approvalId)
				return {
					kind: 'answer',
					body: { result: 'refused', reason: { kind: 'approvalNotFound' } },
				};
			if (body['operation'] === 'decideSessionApproval') {
				approval = approvedAdmission;
				return { kind: 'answer', body: { result: 'decided', approval } };
			}
			return { kind: 'answer', body: { result: 'approval', approval } };
		},
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const input = { approvalId: admissionApproval.approvalId };
	const missing = { approvalId: createSessionApproval.approvalId };
	try {
		async function readPendingAndMissing(): Promise<void> {
			expect(await listMyMachineSessionApprovals(store.link)).toMatchObject({
				kind: 'loaded',
				approvals: [admissionApproval],
			});
			expect(await readSessionApproval(store.link, input)).toEqual({
				kind: 'approval',
				approval: admissionApproval,
			});
			expect(await readSessionApproval(store.link, missing)).toEqual({ kind: 'not-found' });
		}
		await readPendingAndMissing();
		await readPendingAndMissing();
		expect(central.sent.map(({ body }) => body['approvalId'])).toEqual([
			undefined,
			input.approvalId,
			missing.approvalId,
			missing.approvalId,
		]);
		expect(
			await decideSessionApproval(
				store.link,
				{ ...input, operationId: firstOperationId, decision: 'approve' },
				async () => false,
			),
		).toEqual({ kind: 'decided', approval: approvedAdmission });
		expect(await readSessionApproval(store.link, input)).toEqual({
			kind: 'approval',
			approval: approvedAdmission,
		});
		expect(await listMyMachineSessionApprovals(store.link)).toMatchObject({
			kind: 'loaded',
			approvals: [approvedAdmission],
		});
		expect(central.sent.slice(4).map(({ body }) => body['operation'])).toEqual([
			'decideSessionApproval',
			'readSessionApproval',
			'listMyMachineSessionApprovals',
		]);
	} finally {
		store.close();
	}
});

it.each([
	{ kind: 'notPermitted' },
	{ kind: 'authorityLapsed', cause: 'expired' },
	{ kind: 'sessionProofNotAccepted' },
] as const)('evicts protected data after a successful read followed by $kind', async (reason) => {
	const central = scriptedCentral({
		reply: () =>
			central.sent.length === 1
				? { kind: 'answer', body: { workspaces: [], next: null } }
				: { kind: 'refuse', reason },
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const { queryClient } = store;
	const { sessionGeneration } = store.getSnapshot();
	const request = {
		call: 'listOrganizationWorkspaces',
		body: { operationId: firstOperationId, limit: 100 },
	} as const;
	const queryKey = centralQueryKey(sessionGeneration, organizationId, request.call, request.body);
	const machines = centralQueryKey(
		sessionGeneration,
		organizationId,
		'listOrganizationMachines',
		{},
	);
	const other = centralQueryKey(sessionGeneration + 1, organizationId, request.call, request.body);
	try {
		queryClient.setQueryData(machines, 'machines');
		queryClient.setQueryData(other, 'other');
		await store.sendOnce(request);
		expect(queryClient.getQueryData(queryKey)).toMatchObject({ kind: 'answered' });
		await queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
		expect(await store.sendOnce(request)).toEqual({ kind: 'link-refused', reason });
		expect(queryClient.getQueryData(queryKey)).toBeUndefined();
		expect(queryClient.getQueryData(machines)).toBe(
			reason.kind === 'notPermitted' ? 'machines' : undefined,
		);
		expect(queryClient.getQueryData(other)).toBe('other');
	} finally {
		store.close();
	}
});

it('evicts a cached session approval when sendOnce returns secondFactorRequired', async () => {
	const request = {
		call: 'personSessionApproval',
		body: { operation: 'readSessionApproval', approvalId: admissionApproval.approvalId },
	} as const;
	const answer = { result: 'approval', approval: admissionApproval } as const;
	const central = scriptedCentral({
		reply: () => ({
			kind: 'answer',
			body: central.sent.length === 1 ? answer : secondFactorRequired,
		}),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const { queryClient } = store;
	const { sessionGeneration } = store.getSnapshot();
	const queryKey = centralQueryKey(sessionGeneration, organizationId, request.call, request.body);
	try {
		await store.sendOnce(request);
		expect(queryClient.getQueryData(queryKey)).toEqual({ kind: 'answered', answer });
		await queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
		expect(queryClient.getQueryData(queryKey)).toEqual({ kind: 'answered', answer });

		expect(await store.sendOnce(request)).toEqual({
			kind: 'answered',
			answer: secondFactorRequired,
		});
		expect(queryClient.getQueryData(queryKey)).toBeUndefined();
		expect(central.sent).toHaveLength(2);
	} finally {
		store.close();
	}
});

it('returns the same refused answer to both readers of one workspace lookup', async () => {
	const answer = { result: 'refused', reason: { kind: 'notPermitted' } } as const;
	const central = scriptedCentral({ reply: () => ({ kind: 'answer', body: answer }) });
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const request = {
		call: 'lookupOrganizationWorkspace',
		body: { workspaceId: firstOperationId },
	} as const;
	try {
		const results = await Promise.all([store.sendOnce(request), store.sendOnce(request)]);
		expect(central.sent).toHaveLength(1);
		expect(results).toEqual([
			{ kind: 'answered', answer },
			{ kind: 'answered', answer },
		]);
	} finally {
		store.close();
	}
});

it('a late page already queued when authority lapses cannot repopulate the namespace', async () => {
	const central = scriptedCentral({
		reply: ({ body }) =>
			body['after']
				? { kind: 'answer', body: { workspaces: [], next: null } }
				: { kind: 'refuse', reason: { kind: 'authorityLapsed', cause: 'revoked' } },
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const queryKey = ['central', store.getSnapshot().sessionGeneration, organizationId];
	try {
		const request = {
			call: 'listOrganizationWorkspaces',
			body: { operationId: firstOperationId, limit: 100 },
		} as const;
		const [first, late] = await Promise.all([
			store.sendOnce(request),
			store.sendOnce({ ...request, body: { ...request.body, after: organizationId } }),
		]);
		expect(first).toMatchObject({ kind: 'link-refused', reason: { kind: 'authorityLapsed' } });
		expect(late.kind).not.toBe('answered');
		expect(
			store.queryClient.getQueriesData({ queryKey }).filter(([, data]) => data !== undefined),
		).toEqual([]);
	} finally {
		store.close();
	}
});

it('caches Portal lists per filter, and one decision ID per approval until Central answers', async () => {
	const sent: Readonly<Record<string, unknown>>[] = [];
	let answers = false;
	const central = scriptedCentral({
		reply: ({ body }) => {
			sent.push(body);
			if (body['operation'] === 'listMcpToolApprovals')
				return {
					kind: 'answer',
					body: { result: 'approvals', approvals: [sharedPortalApproval], next: null },
				};
			return answers
				? {
						kind: 'answer',
						body: {
							result: 'approval',
							approval: endedPortalApproval(sharedPortalApproval, 'approved'),
						},
					}
				: { kind: 'refuse', reason: { kind: 'centralFault' } };
		},
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const { approvalId } = sharedPortalApproval;
	const decide = (
		decision: 'approve' | 'decline',
		target = approvalId,
	): ReturnType<typeof decideMcpToolApproval> =>
		decideMcpToolApproval(store.link, {
			operationId: central.ports.nextId(),
			approvalId: target,
			decision,
		});
	try {
		await listMcpToolApprovals(store.link, { filter: 'waiting' });
		await listMcpToolApprovals(store.link, { filter: 'waiting' });
		await listMcpToolApprovals(store.link, { filter: 'all' });
		expect(sent.map((body) => body['filter'])).toEqual(['waiting', 'all']);

		expect(await decide('approve')).toEqual({ kind: 'unavailable' });
		expect(await decide('approve')).toEqual({ kind: 'unavailable' });
		await decide('approve', personalPortalApproval.approvalId);
		answers = true;
		expect(await decide('approve')).toMatchObject({ kind: 'decided' });
		await decide('approve');
		const ids = sent
			.filter((body) => body['operation'] === 'decideMcpToolApproval')
			.map((body) => body['operationId']);
		expect(ids).toHaveLength(5);
		expect(ids[1]).toBe(ids[0]);
		expect(ids[2]).not.toBe(ids[0]);
		expect(ids[3]).toBe(ids[0]);
		// Central answered, so a further decision is a new one.
		expect(ids[4]).not.toBe(ids[0]);

		// The decision made every cached list stale.
		await listMcpToolApprovals(store.link, { filter: 'waiting' });
		expect(sent.at(-1)).toMatchObject({ operation: 'listMcpToolApprovals', filter: 'waiting' });
	} finally {
		store.close();
	}
});

it('retains an ID for a Portal decision only, and a new one for the opposite decision', async () => {
	const { approvalId } = sharedPortalApproval;
	expect(
		retainedWriteKey({
			call: 'mcpPerson',
			body: {
				operation: 'decideMcpToolApproval',
				operationId: firstOperationId,
				approvalId,
				decision: 'approve',
			},
		}),
	).toBe(`mcpPerson:decideMcpToolApproval:${approvalId}`);
	for (const body of [
		{ operation: 'readMcpToolApproval', approvalId },
		{ operation: 'readMcpToolArguments', approvalId, fromByte: 0 },
		{ operation: 'listMcpToolApprovals', filter: 'waiting', limit: 1 },
		{ operation: 'disconnectAccount', operationId: firstOperationId, accountId: approvalId },
	] as const)
		expect(retainedWriteKey({ call: 'mcpPerson', body })).toBeUndefined();

	const ids: unknown[] = [];
	const central = scriptedCentral({
		reply: ({ body }) => {
			ids.push(body['operationId']);
			return { kind: 'refuse', reason: { kind: 'centralFault' } };
		},
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	try {
		for (const decision of ['approve', 'decline'] as const)
			await decideMcpToolApproval(store.link, {
				operationId: central.ports.nextId(),
				approvalId,
				decision,
			});
		expect(ids[1]).not.toBe(ids[0]);
	} finally {
		store.close();
	}
});

it('isolates retained lease operations by scope, session and duration', () => {
	const target = {
		kind: 'topSession',
		workspaceId: organizationId,
		sessionId: firstOperationId,
	} as const;
	const key = retainedWriteKey({
		call: 'grantApprovalLease',
		body: { operationId: firstOperationId, target, durationPreset: '8h' },
	});
	expect(key).toEqual(
		JSON.stringify(['grantApprovalLease', 'topSession', organizationId, firstOperationId, '8h']),
	);
	expect(
		retainedWriteKey({
			call: 'revokeApprovalLease',
			body: { operationId: firstOperationId, approvalGrantLeaseId: organizationId },
		}),
	).toBe('revokeApprovalLease:' + organizationId);
	expect(
		retainedWriteKey({ call: 'listApprovalLeases', body: { includeEnded: true, limit: 50 } }),
	).toBeUndefined();
});
it('evicts cached lease pages on permission refusal', async () => {
	let permitted = true;
	const central = scriptedCentral({
		reply: () =>
			permitted
				? { kind: 'answer', body: { kind: 'page', items: [], next: null } }
				: { kind: 'refuse', reason: { kind: 'notPermitted' } },
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const body = { includeEnded: true, limit: 50 };
	const key = centralQueryKey(
		store.getSnapshot().sessionGeneration,
		organizationId,
		'listApprovalLeases',
		body,
	);
	try {
		await store.sendOnce({ call: 'listApprovalLeases', body });
		expect(store.queryClient.getQueryData(key)).toMatchObject({ kind: 'answered' });
		permitted = false;
		expect(
			await store.sendOnce({
				call: 'listApprovalLeases',
				body: { ...body, cursor: firstOperationId },
			}),
		).toMatchObject({ kind: 'link-refused' });
		expect(store.queryClient.getQueryData(key)).toBeUndefined();
	} finally {
		store.close();
	}
});

it.each([
	{
		call: 'grantApprovalLease',
		body: {
			target: { kind: 'workspaceRoot', workspaceId: organizationId },
			durationPreset: '24h',
			operationId: firstOperationId,
		},
	},
	{
		call: 'revokeApprovalLease',
		body: { approvalGrantLeaseId: organizationId, operationId: firstOperationId },
	},
] as const)('evicts the lease batch on authority loss during $call', async (request) => {
	const reason = { kind: 'authorityLapsed', cause: 'revoked' } as const;
	const central = scriptedCentral({ reply: () => ({ kind: 'refuse', reason }) });
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const key = centralQueryKey(
		store.getSnapshot().sessionGeneration,
		organizationId,
		'listApprovalLeases',
		{ shape: 'batch', includeEnded: true, limit: 50 },
	);
	try {
		store.queryClient.setQueryData(key, 'previously visible');
		expect(await store.sendOnce(request)).toEqual({ kind: 'link-refused', reason });
		expect(store.queryClient.getQueryData(key)).toBeUndefined();
	} finally {
		store.close();
	}
});
