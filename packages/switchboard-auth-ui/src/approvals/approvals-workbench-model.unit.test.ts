import { expect, it } from 'vitest';

import type { ApprovalRequestRecord } from './approval-schema';
import {
	buildApprovalWorkbenchItems,
	composerApprovalSummaryItems,
	emptyApprovalsQueueFilters,
	approvalCountLabel,
	approvalMachineOptions,
	countApprovalTypes,
	matchesApprovalWorkbenchFilters,
	remainingApprovalMinutes,
} from './approvals-workbench-model';
import { personalPortalRecord, sharedPortalRecord } from './portal-approval-test-fixtures';
import type { SessionActionApprovalCardRecord } from './session-action-approval-schema';
import { toolRequest } from './tool-request-test-fixtures';

const approval = {
	kind: 'providerApproval',
	requestId: 'provider-id',
	expiresLabel: 'Expires in 2h',
	status: 'waiting',
	offer: {
		title: 'Review build',
		subject: 'Run tests',
		options: [{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } }],
	},
} satisfies ApprovalRequestRecord;
const admission = {
	kind: 'sessionAction',
	requestId: 'admit',
	workspaceId: 'team-id',
	workspace: 'team-id',
	machineLabel: 'Lab Mac',
	status: 'waiting',
	subject: {
		kind: 'sessionAdmission',
		agentSessionId: 'local-session-12345678',
		harness: 'cursor',
	},
	expiresLabel: 'Expires in 8m',
	decidedAt: null,
	consumedAt: null,
} satisfies SessionActionApprovalCardRecord;

it.each([
	['Deadline passed', 0],
	['Expires in 22s', 0],
	['8m', 8],
	['2h', 120],
	['Expires in 2d', 2880],
	['Expires in over 90 days', 131040],
	['>90d', 131040],
	['Ended', null],
	['', null],
] as const)('reads deadline %s', (label, minutes) => {
	expect(remainingApprovalMinutes(label)).toBe(minutes);
});

it('pins the deep link, then orders waiting requests by precise deadline with label fallback and unknowns last', () => {
	const items = buildApprovalWorkbenchItems({
		requests: [
			{ ...approval, status: 'expired', requestId: 'expired' },
			approval,
			{ ...approval, requestId: 'later', expiresLabel: '2m' },
			{ ...approval, requestId: 'focused', status: 'decided' },
		],
		sessionActions: [admission],
		pendingLogins: [{ machineLabel: 'Laptop', userCode: 'A-B' }],
		focusedRequestId: 'focused',
		nowMs: 1000,
		deadlineMsByRequestId: new Map([
			['provider-id', 480999],
			['later', 481001],
		]),
	});
	expect(items.map((item) => [item.requestId, item.urgent])).toEqual([
		['focused', false],
		['provider-id', true],
		['admit', true],
		['later', false],
		['A-B', false],
		['expired', false],
	]);
	expect(items[4]).toMatchObject({
		kind: 'machineLogin',
		status: 'waiting',
		requester: 'Machine login',
		harness: 'CLI',
		machineLabel: 'Laptop',
	});
});

it('filters session actions and both provider kinds by one machine ID and searches by ID or label', (): void => {
	const machineId = '019a3dce-2000-7000-8000-0000000000a1';
	const provenance = {
		machineId,
		workspaceId: 'team-id',
		workspace: 'Engineering',
		originKind: 'machine_session',
	} as const;
	const items = buildApprovalWorkbenchItems({
		machineLabels: new Map([[machineId, 'Build host A']]),
		sessionActions: [{ ...admission, machineId, machineLabel: machineId }],
		requests: [
			{ ...approval, ...provenance },
			{
				...provenance,
				kind: 'providerQuestion',
				requestId: 'question',
				expiresLabel: '5m',
				status: 'waiting',
				offer: { prompt: 'Ready?', fields: [] },
			},
			{ ...approval, requestId: 'unattributed' },
		],
	});

	{
		const matches = items.filter((item) =>
			matchesApprovalWorkbenchFilters(item, {
				...emptyApprovalsQueueFilters,
				machine: machineId,
			}),
		);
		expect(matches.map((item) => item.kind)).toEqual([
			'providerQuestion',
			'sessionAction',
			'providerApproval',
		]);
		expect(new Map(matches.map((item) => [item.machineId, item.machineLabel]))).toEqual(
			new Map([[machineId, 'Build host A']]),
		);
	}
});

it('keeps unattributed offers out of machine and workspace filters, without guessing a harness from copy', () => {
	const [bot, item, machine] = buildApprovalWorkbenchItems({
		requests: [
			{ ...approval, offer: { ...approval.offer, description: 'Claude Code' } },
			{
				kind: 'providerQuestion',
				requestId: 'q',
				status: 'waiting',
				expiresLabel: '9m',
				offer: { prompt: 'Ready?', fields: [] },
				originKind: 'switchboard_bot',
				workspaceId: 'team-id',
				workspace: 'Engineering',
				machineId: null,
			},
			{
				...approval,
				requestId: 'machine-request',
				workspaceId: 'team-id',
				workspace: 'Engineering',
				originKind: 'machine_session',
				machineId: 'runner',
			},
		],
	});
	expect(item).toMatchObject({
		requester: null,
		machineId: null,
		machineLabel: null,
		workspaces: [],
		harness: null,
	});
	expect(machine).toMatchObject({
		requester: 'Machine session',
		machineId: 'runner',
		harness: null,
	});
	expect(bot).toMatchObject({
		requester: 'Switchboard bot',
		harness: 'Switchboard',
		question: 'Ready?',
	});
	if (!item) throw new Error('Missing provider approval');
	expect(item.searchText).toContain('run tests');
	expect(item.searchText).not.toContain('undefined');
	expect(
		matchesApprovalWorkbenchFilters(item, { ...emptyApprovalsQueueFilters, machine: 'runner' }),
	).toBe(false);
	expect(
		matchesApprovalWorkbenchFilters(item, { ...emptyApprovalsQueueFilters, workspace: 'team-id' }),
	).toBe(false);
});

it('matches the same workspace across name hydration and combines all three filters', () => {
	for (const workspace of ['team-id', 'Engineering']) {
		const [item] = buildApprovalWorkbenchItems({ sessionActions: [{ ...admission, workspace }] });
		if (!item) throw new Error('Missing admission');
		expect(item).toMatchObject({ requester: '…12345678', harness: 'Cursor' });
		const filters = {
			type: 'sessions',
			workspace: 'team-id',
			machine: 'Lab Mac',
		} as const;
		expect(matchesApprovalWorkbenchFilters(item, filters)).toBe(true);
		for (const other of [{ type: 'agent' }, { workspace: 'other' }, { machine: 'other' }] as const)
			expect(matchesApprovalWorkbenchFilters(item, { ...filters, ...other })).toBe(false);
		for (const query of [
			workspace,
			'cursor',
			'lab mac',
			'admit',
			'…12345678',
			'chat session',
			'team-id',
		])
			expect(item.searchText).toContain(query.toLowerCase());
	}
});

it('uses only known full-access details and keeps CLI and external origins distinct', () => {
	const items = buildApprovalWorkbenchItems({
		sessionActions: [
			{
				...admission,
				subject: {
					kind: 'sessionFullAccess',
					requestedBySessionId: null,
					note: 'Release checks',
					target: {
						kind: 'createSession',
						endpointId: 'runner',
						operationId: 'op',
						mode: 'review',
					},
				},
			},
		],
		sessionJoins: [
			{
				requestId: 'join',
				sessionId: 'direct',
				machineLabel: 'Laptop',
				workspaceId: 'id',
				workspaceName: 'team',
				status: 'waiting',
				expiresLabel: '9m',
				harness: 'codex',
			},
		],
		externalRequests: [
			{
				requestId: 'tool',
				originKind: 'mcp_tool_call',
				status: 'decided',
				workspace: 'project',
				renderCard: () => {
					throw new Error('Unexpected render');
				},
			},
		],
	});
	expect(items[0]).toMatchObject({
		requester: 'Machine session',
		harness: null,
		label: 'Full access',
	});
	expect(items[1]).toMatchObject({ requester: 'direct', label: 'CLI session' });
	expect(items[2]).toMatchObject({
		label: 'mcp_tool_call',
		workspaces: [{ id: 'project', name: 'project' }],
	});
	for (const query of ['Release checks', 'review', 'runner'])
		expect(items.filter((item) => item.searchText.includes(query.toLowerCase()))).toEqual([
			items[0],
		]);
});

it('projects only waiting rows from all six sources and keeps every workspace and the device link local', () => {
	const items = buildApprovalWorkbenchItems({
		requests: [
			approval,
			{ ...approval, requestId: 'old', status: 'decided' },
			{
				kind: 'providerQuestion',
				requestId: 'question',
				expiresLabel: '5m',
				status: 'waiting',
				offer: { prompt: 'Ready?', fields: [] },
			},
		],
		sessionActions: [admission],
		sessionJoins: [
			{
				requestId: 'join',
				sessionId: 'direct',
				machineLabel: 'Build host A',
				workspaceId: 'id',
				workspaceName: 'team',
				status: 'waiting',
				expiresLabel: '9m',
				harness: 'codex',
			},
		],
		pendingLogins: [{ machineLabel: 'Build host A', userCode: 'WDJB-MJHT' }],
		externalRequests: [
			{
				requestId: 'tool',
				originKind: 'mcp_tool_call',
				status: 'waiting',
				workspace: 'project',
				renderCard: () => {
					throw new Error('Unexpected render');
				},
			},
		],
	});
	const summaries = composerApprovalSummaryItems(
		items.map((item) =>
			item.requestId === 'admit'
				? { ...item, workspaces: [...item.workspaces, { id: 'second', name: 'Staging' }] }
				: item,
		),
		'/device?from=test#review',
	);
	expect(summaries).toHaveLength(6);
	expect(summaries).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				kind: 'machine-login',
				id: 'WDJB-MJHT',
				title: 'Build host A',
				workspaceIds: [],
				href: '/device?from=test&user_code=WDJB-MJHT#review',
			}),
			expect.objectContaining({
				kind: 'session-action',
				badgeLabel: 'Session admission',
				workspaceIds: ['team-id', 'second'],
				subtitle: 'Cursor · Lab Mac · team-id, Staging',
			}),
			expect.objectContaining({ kind: 'provider-approval', title: 'Review build' }),
			expect.objectContaining({ kind: 'provider-question', title: 'Ready?' }),
			expect.objectContaining({ kind: 'session-join', badgeLabel: 'CLI session' }),
			expect.objectContaining({ kind: 'external', id: 'tool' }),
		]),
	);
});

const everyKind = {
	requests: [
		{
			...approval,
			originKind: 'machine_session',
			workspaceId: 'team-id',
			workspace: 'Engineering',
			machineId: 'mac-1',
		},
		{
			kind: 'providerQuestion',
			requestId: 'question',
			status: 'waiting',
			expiresLabel: '9m',
			offer: { prompt: 'Ready?', fields: [] },
		},
	],
	machineLabels: new Map([['mac-1', 'Sunbook']]),
	sessionActions: [{ ...admission, machineId: 'mac-1', machineLabel: 'mac-1' }],
	sessionJoins: [
		{
			requestId: 'join',
			sessionId: 'direct',
			machineLabel: 'Laptop',
			workspaceId: 'other-id',
			workspaceName: 'Other',
			status: 'waiting',
			expiresLabel: '9m',
			harness: 'codex',
		},
	],
	externalRequests: [
		{
			requestId: 'tool',
			originKind: 'mcp_tool_call',
			status: 'waiting',
			renderCard: () => {
				throw new Error('Unexpected render');
			},
		},
	],
	portalApprovals: [{ ...sharedPortalRecord, machineLabel: 'Sunbook' }],
	pendingLogins: [{ userCode: 'WDJB-MJHT', machineLabel: 'Sunbook' }],
} as const satisfies Parameters<typeof buildApprovalWorkbenchItems>[0];

it('puts every approval kind under exactly one type pill', () => {
	const items = buildApprovalWorkbenchItems(everyKind);
	const kindsOf = (type: 'portal' | 'agent' | 'sessions' | 'machines'): string[] =>
		items
			.filter((item) =>
				matchesApprovalWorkbenchFilters(item, { ...emptyApprovalsQueueFilters, type }),
			)
			.map((item) => item.kind)
			.toSorted();
	expect(kindsOf('agent')).toEqual(['external', 'providerApproval', 'providerQuestion']);
	expect(kindsOf('portal')).toEqual(['portalToolApproval']);
	expect(kindsOf('sessions')).toEqual(['sessionAction', 'sessionJoin']);
	expect(kindsOf('machines')).toEqual(['machineLogin']);
	expect(
		countApprovalTypes(items, emptyApprovalsQueueFilters, approvalMachineOptions(items)),
	).toEqual({
		'all-types': 7,
		portal: 1,
		agent: 3,
		sessions: 2,
		machines: 1,
	});
});

it('keeps a machine login with its Mac, and counts pills under the other filters only', () => {
	const items = buildApprovalWorkbenchItems(everyKind);
	const machines = approvalMachineOptions(items);
	// The login knows only the label, so it adds no second `Sunbook`.
	expect(machines).toEqual([
		{ value: 'mac-1', label: 'Sunbook' },
		{ value: 'Laptop', label: 'Laptop' },
	]);
	const filters = { type: 'machines', machine: 'mac-1', workspace: '' } as const;
	expect(
		items
			.filter((item) => matchesApprovalWorkbenchFilters(item, filters, machines))
			.map((item) => item.kind),
	).toEqual(['machineLogin']);
	expect(countApprovalTypes(items, filters, machines)).toEqual({
		'all-types': 4,
		portal: 1,
		agent: 1,
		sessions: 1,
		machines: 1,
	});
});

it('counts a waiting login under the Mac only a decided request identifies', () => {
	const items = buildApprovalWorkbenchItems({
		sessionActions: [
			{ ...admission, status: 'declined', machineId: 'mac-1', machineLabel: 'Sunbook' },
		],
		pendingLogins: [{ userCode: 'WDJB-MJHT', machineLabel: 'Sunbook' }],
	});
	const machines = approvalMachineOptions(items);
	expect(machines).toEqual([{ value: 'mac-1', label: 'Sunbook' }]);
	const waiting = items.filter((item) => item.status === 'waiting');
	expect(waiting.map((item) => item.kind)).toEqual(['machineLogin']);
	expect(
		countApprovalTypes(waiting, { ...emptyApprovalsQueueFilters, machine: 'mac-1' }, machines),
	).toEqual({ 'all-types': 1, portal: 0, agent: 0, sessions: 0, machines: 1 });
});

it('shows a lower bound for an unfinished list, and nothing rather than 0+', () => {
	expect(approvalCountLabel(3, false)).toBe('3');
	expect(approvalCountLabel(0, false)).toBe('0');
	expect(approvalCountLabel(3, true)).toBe('3+');
	expect(approvalCountLabel(0, true)).toBeUndefined();
});

it('lists a tool request and an unknown request under Agent, each with a short line', () => {
	const unknown = {
		kind: 'unknownApproval',
		rawKind: 'futureRequest',
		requestId: 'unknown',
		expiresLabel: '5m',
		status: 'waiting',
	} satisfies ApprovalRequestRecord;
	const lines = [
		toolRequest({ title: 'Edit \u202etwo files' }, 'titled'),
		toolRequest({ title: ' \n' }, 'untitled'),
		toolRequest({ title: '', tool: null }, 'nameless'),
		toolRequest({ title: `${'🚀'.repeat(150)}${'x'.repeat(1_000_000)}` }, 'long'),
		unknown,
	];
	const items = buildApprovalWorkbenchItems({ requests: lines });
	const byId = new Map(items.map((item) => [item.requestId, item]));
	expect(lines.map(({ requestId }) => byId.get(requestId)?.label)).toEqual([
		'Tool request',
		'Tool request',
		'Tool request',
		'Tool request',
		'Unsupported request',
	]);
	expect(byId.get('titled')?.question).toBe('Edit <U+202E>two files');
	expect(byId.get('untitled')?.question).toBe('write_to_file');
	expect(byId.get('nameless')?.question).toBe('Untitled tool request');
	expect(byId.get('long')?.question).toBe(`${'🚀'.repeat(150)}${'x'.repeat(49)}…`);
	expect(byId.get('unknown')?.question).toBe('This page is too old to show this request');
	expect(countApprovalTypes(items, emptyApprovalsQueueFilters, [])).toEqual({
		'all-types': 5,
		portal: 0,
		agent: 5,
		sessions: 0,
		machines: 0,
	});
	expect(composerApprovalSummaryItems(items).map(({ id, kind }) => [id, kind])).toEqual([
		['unknown', 'external'],
		['titled', 'provider-approval'],
		['untitled', 'provider-approval'],
		['nameless', 'provider-approval'],
		['long', 'provider-approval'],
	]);
});

it('says in one line who calls what through the Portal, and finds it by that', () => {
	const [personal, shared] = buildApprovalWorkbenchItems({
		portalApprovals: [
			{ ...sharedPortalRecord, toolName: 'create\u202eissue', expiresLabel: 'Expires in 9m' },
			{ ...personalPortalRecord, expiresLabel: 'Expires in 5m' },
		],
	});
	expect(shared).toMatchObject({
		label: 'Portal',
		question: 'linear_prod / create<U+202E>issue',
		requester: 'Agent …94c1',
		sessionId: 'session-94c1',
		machineId: 'mac-1',
		machineLabel: 'Studio Mac',
		workspaces: [{ id: 'workspace-ops', name: 'ops' }],
		urgent: false,
	});
	expect(personal).toMatchObject({ machineId: null, machineLabel: null, urgent: true });
	for (const words of ['gmail_personal', 'send_draft', 'workspace bot', 'switchboard tool portal'])
		expect(personal?.searchText).toContain(words);
	expect(personal === undefined ? [] : composerApprovalSummaryItems([personal])).toEqual([
		{
			id: 'portal-personal',
			kind: 'portal-tool-approval',
			title: 'gmail_personal / send_draft',
			badgeLabel: 'Portal',
			workspaceIds: ['workspace-ops'],
			subtitle: 'Workspace bot · ops',
		},
	]);
});

it('puts the focused Portal approval first, then what waits by its deadline', () => {
	const items = buildApprovalWorkbenchItems({
		requests: [approval],
		portalApprovals: [
			{ ...sharedPortalRecord, requestId: 'ended', status: 'approved' },
			sharedPortalRecord,
			personalPortalRecord,
		],
		nowMs: 0,
		deadlineMsByRequestId: new Map([
			['portal-shared', 60_000],
			['portal-personal', 600_000],
		]),
		focusedRequestId: 'ended',
	});
	expect(items.map(({ requestId }) => requestId)).toEqual([
		'ended',
		'portal-shared',
		'portal-personal',
		'provider-id',
	]);
	expect(items[0]?.outcomeLabel).toBe('Approved');
});
