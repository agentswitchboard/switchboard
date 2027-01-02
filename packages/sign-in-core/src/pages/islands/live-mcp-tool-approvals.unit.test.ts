// @vitest-environment jsdom
import * as React from 'react';
import { expect, it, vi } from 'vitest';

import {
	endedPortalApproval,
	personalPortalApproval,
	portalMachineId,
	portalPersonId,
	portalWorkspaceId,
	sharedPortalApproval,
} from '#sign-in-core/person-link/mcp-tool-approval-test-fixtures';
import type { McpToolApproval } from '#sign-in-core/person-link/mcp-tool-approval-wire';

import {
	AgentLocationProvider,
	publicAgentLocation,
	useCurrentAgentLocation,
	type PublishedAgentLocation,
} from './agent-surface/use-agent-location';
import {
	approvalId as providerApprovalId,
	card,
	cardButton,
	cardStatus,
	chooseFilter,
	click,
	pageButton,
	providerApprovalView,
	renderLiveApprovals,
	shownStatus,
	standInCentral,
	statusWords,
	useLiveApprovalsRoot,
	type ScriptedReply,
	type StandInCentral,
} from './live-approvals-test-harness';

useLiveApprovalsRoot();

const shared = sharedPortalApproval;
const personal = personalPortalApproval;
const secret = 'sk-live-portal-sentinel-7f3a';
const rawArguments = `{"to":"ops@acme.example","token":"${secret}","note":"\u202eok","cc":[],"id":9007199254740993}`;

const answer = (body: unknown): ScriptedReply => ({ kind: 'answer', body });
const refused = (kind: string): ScriptedReply => answer({ result: 'refused', reason: { kind } });
const page = (approvals: readonly McpToolApproval[], next: string | null = null): ScriptedReply =>
	answer({ result: 'approvals', approvals, next });
const wholeArguments = (text = rawArguments): ScriptedReply =>
	answer({
		result: 'toolArguments',
		arguments: {
			kind: 'part',
			text,
			fromByte: 0,
			nextByte: null,
			totalBytes: new TextEncoder().encode(text).byteLength,
		},
	});

type PortalOperation =
	| 'listMcpToolApprovals'
	| 'readMcpToolApproval'
	| 'readMcpToolArguments'
	| 'decideMcpToolApproval';
type PortalScript = {
	readonly [Operation in PortalOperation]?: (
		body: Readonly<Record<string, unknown>>,
	) => ScriptedReply;
};

/** Central with these waiting approvals and these whole arguments, except where a test scripts it. */
function portalCentral(
	waiting: readonly McpToolApproval[],
	script: PortalScript = {},
	others: Omit<Parameters<typeof standInCentral>[0], 'views' | 'portal'> = {},
): StandInCentral {
	return standInCentral({
		views: [],
		...others,
		portal: (body) => {
			switch (body['operation']) {
				case 'listMcpToolApprovals':
					return script.listMcpToolApprovals?.(body) ?? page(waiting);
				case 'readMcpToolApproval':
					return script.readMcpToolApproval?.(body) ?? refused('notFound');
				case 'readMcpToolArguments':
					return script.readMcpToolArguments?.(body) ?? wholeArguments();
				case 'decideMcpToolApproval':
					return script.decideMcpToolApproval?.(body) ?? refused('notPermitted');
				default:
					return undefined;
			}
		},
	});
}

function sentTo(central: StandInCentral, operation: PortalOperation): readonly unknown[] {
	return central.portalCalls
		.filter(({ body }) => body['operation'] === operation)
		.map(({ body }) => body);
}
const filtersAsked = (central: StandInCentral): readonly unknown[] =>
	central.portalCalls.flatMap(({ body }) => ('filter' in body ? [body['filter']] : []));

async function render(
	central: StandInCentral,
	props: Omit<Parameters<typeof renderLiveApprovals>[0], 'ports'> = {},
): Promise<void> {
	await renderLiveApprovals({ ports: central.ports, pendingLogins: [], ...props });
	await settle();
}
async function settle(): Promise<void> {
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
}
const typePills = (): readonly (string | null)[] =>
	Array.from(document.querySelectorAll('[data-approval-type]'), (pill) => pill.textContent);

it('asks Central for the history only once the person asks for decided approvals', async () => {
	const decided = endedPortalApproval(personal, 'declined');
	const central = portalCentral([shared], {
		listMcpToolApprovals: ({ filter }) => page(filter === 'all' ? [shared, decided] : [shared]),
	});
	await render(central);
	expect(cardStatus(shared.approvalId)).toBe('waiting');
	await click(pageButton('Refresh'));
	expect(filtersAsked(central)).toEqual(['waiting', 'waiting']);

	await chooseFilter('Status', 'Decided');
	await settle();
	expect(filtersAsked(central)).toEqual(['waiting', 'waiting', 'all']);
	expect(cardStatus(decided.approvalId)).toBe('declined');
	expect(card(shared.approvalId)).toBeNull();
});

it('shows an overdue request from the history as expired, readable and closed to approval', async () => {
	const overdue: McpToolApproval = { ...shared, expiresAt: '2026-11-23T11:59:59Z' };
	const central = portalCentral([], {
		listMcpToolApprovals: ({ filter }) => page(filter === 'all' ? [overdue] : []),
	});
	const waitingCounts: number[] = [];
	await render(central, { waitingCounts });
	await chooseFilter('Status', 'All');
	await settle();
	expect(cardStatus(overdue.approvalId)).toBe('expired');
	expect(card(overdue.approvalId)?.textContent).toContain('Expired · no decision');
	expect(card(overdue.approvalId)?.textContent).toContain('ops@acme.example');
	expect(cardButton(overdue.approvalId, 'Approve once')).toBeUndefined();
	expect(cardButton(overdue.approvalId, 'Decline')).toBeUndefined();
	expect(waitingCounts.at(-1)).toBe(0);
});

it('lets a waiting request expire on the page when its hour passes', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	try {
		let now = Date.parse('2026-11-23T12:00:00Z');
		const central = portalCentral([shared]);
		await render(central, { now: () => now });
		expect(cardStatus(shared.approvalId)).toBe('waiting');
		now = Date.parse(shared.expiresAt);
		await React.act(async () => {
			vi.advanceTimersByTime(120_000);
		});
		expect(cardStatus(shared.approvalId)).toBe('expired');
	} finally {
		vi.useRealTimers();
	}
});

it('names callers by what the page holds, and otherwise by the end of their ID', async () => {
	const own: McpToolApproval = {
		...shared,
		approvalId: '019a3dce-2000-7000-8000-00000000e300',
		caller: { kind: 'personOauth', personId: portalPersonId },
	};
	const other: McpToolApproval = {
		...own,
		approvalId: '019a3dce-2000-7000-8000-00000000e400',
		caller: { kind: 'personOauth', personId: '019a3dce-2000-7000-8000-00000000beef' },
	};
	const distant: McpToolApproval = {
		...shared,
		approvalId: '019a3dce-2000-7000-8000-00000000e500',
		caller: {
			kind: 'machineSession',
			centralSessionId: '019a3dce-2000-7000-8000-0000000077aa',
			machineId: '019a3dce-2000-7000-8000-0000000088bb',
			routerRunId: null,
		},
	};
	const central = portalCentral(
		[shared, personal, own, other, distant],
		{},
		{
			listMachines: () =>
				answer({
					machines: [
						{
							enrollmentId: '019a3dce-2000-7000-8000-00000000e0e0',
							machineId: portalMachineId,
							enrollmentGeneration: 1,
							label: 'Studio Mac',
							state: 'active',
							createdAtMillis: 1,
							updatedAtMillis: 1,
							presence: { kind: 'offline', lastSeenAtMillis: null },
							allowedWorkspaces: [],
						},
					],
					next: null,
				}),
			listWorkspaces: () => answer({ workspaces: [], next: null }),
		},
	);
	await render(central, { viewer: { personId: portalPersonId, displayName: 'sam' } });
	const callerOf = ({ approvalId }: McpToolApproval): string | undefined =>
		card(approvalId)
			?.querySelector('[data-portal-step="caller"] .portal-step-text')
			?.textContent?.trim();
	expect(callerOf(personal)).toBe('Workspace botBot …b077');
	expect(callerOf(own)).toBe('sam');
	expect(callerOf(other)).toBe('Person …beef');
	expect(callerOf(distant)).toBe('Agent …77aaMachine …88bb');
	expect(central.calls.map(({ call }) => call)).toEqual([
		'listPersonApprovals',
		'listOrganizationMachines',
	]);
	expect(callerOf(shared)).toBe('Agent …94c1Studio Mac');
});

it('approves with folded arguments, and shows the exact text on one tap', async () => {
	const central = portalCentral([shared], {
		decideMcpToolApproval: () =>
			answer({ result: 'approval', approval: endedPortalApproval(shared, 'approved') }),
	});
	const waitingCounts: number[] = [];
	await render(central, { waitingCounts });
	const summary = card(shared.approvalId)?.querySelector('[data-sb-portal-arguments-summary]');
	expect(summary?.textContent).toContain('to: "ops@acme.example"');
	expect(summary?.textContent).toContain('+2 more');
	expect(cardButton(shared.approvalId, 'Approve once')?.disabled).toBe(false);
	await click(cardButton(shared.approvalId, 'Show JSON'));
	expect(
		card(shared.approvalId)?.querySelector('[data-sb-portal-arguments-json]')?.textContent,
	).toBe(rawArguments.replace('\u202e', '<U+202E>'));
	expect(waitingCounts.at(-1)).toBe(1);

	await click(cardButton(shared.approvalId, 'Approve once'));
	expect(sentTo(central, 'decideMcpToolApproval')).toEqual([
		{
			operation: 'decideMcpToolApproval',
			approvalId: shared.approvalId,
			decision: 'approve',
			operationId: expect.stringMatching(/^019a3dce-2000-7000-8000-/u),
		},
	]);
	expect(cardStatus(shared.approvalId)).toBe('approved');
	expect(waitingCounts.at(-1)).toBe(0);
});

it.each([
	[
		'load',
		(): ScriptedReply => ({ kind: 'held', release: new Promise<ScriptedReply>(() => undefined) }),
		'Loading full arguments…',
	],
	['have failed', (): ScriptedReply => refused('notFound'), 'could not be loaded'],
	[
		'have expired',
		(): ScriptedReply => answer({ result: 'toolArguments', arguments: { kind: 'expired' } }),
		'Arguments expired and are no longer available.',
	],
])('keeps approval shut and Decline open while the arguments %s', async (_state, read, words) => {
	const central = portalCentral([shared], {
		readMcpToolArguments: read,
		decideMcpToolApproval: () =>
			answer({ result: 'approval', approval: endedPortalApproval(shared, 'declined') }),
	});
	await render(central);
	expect(card(shared.approvalId)?.textContent).toContain(words);
	expect(cardButton(shared.approvalId, 'Approve once')?.disabled).toBe(true);
	expect(cardButton(shared.approvalId, 'Decline')?.disabled).toBe(false);
	await click(cardButton(shared.approvalId, 'Decline'));
	expect(sentTo(central, 'decideMcpToolApproval')).toMatchObject([{ decision: 'decline' }]);
	expect(cardStatus(shared.approvalId)).toBe('declined');
});

it('sends Decline ahead of the parts that are still to come', async () => {
	const secondPart = Promise.withResolvers<ScriptedReply>();
	const part = (fromByte: number, nextByte: number | null): ScriptedReply =>
		answer({
			result: 'toolArguments',
			arguments: { kind: 'part', text: '1234', fromByte, nextByte, totalBytes: 12 },
		});
	const central = portalCentral([shared], {
		readMcpToolArguments: ({ fromByte }) =>
			fromByte === 0
				? part(0, 4)
				: fromByte === 4
					? { kind: 'held', release: secondPart.promise }
					: part(8, null),
		decideMcpToolApproval: () =>
			answer({ result: 'approval', approval: endedPortalApproval(shared, 'declined') }),
	});
	await render(central);
	expect(card(shared.approvalId)?.textContent).toContain('Loading full arguments…');
	await click(cardButton(shared.approvalId, 'Decline'));
	expect(sentTo(central, 'decideMcpToolApproval')).toHaveLength(1);
	await React.act(async () => secondPart.resolve(part(4, 8)));
	await settle();
	expect(cardStatus(shared.approvalId)).toBe('declined');
	expect(
		central.portalCalls.map(({ body }) => body['fromByte'] ?? body['operation']).slice(1),
	).toEqual([0, 4, 'decideMcpToolApproval', 8]);
});

it('shows nothing of a broken read, and the whole text after Retry', async () => {
	let broken = true;
	const central = portalCentral([shared], {
		readMcpToolArguments: ({ fromByte }) => {
			if (!broken) return wholeArguments();
			return fromByte === 0
				? answer({
						result: 'toolArguments',
						arguments: {
							kind: 'part',
							text: rawArguments.slice(0, 20),
							fromByte: 0,
							nextByte: 20,
							totalBytes: 200,
						},
					})
				: refused('notPermitted');
		},
	});
	await render(central);
	expect(card(shared.approvalId)?.textContent).toContain(
		'Approval is disabled until arguments finish loading.',
	);
	expect(card(shared.approvalId)?.textContent).not.toContain('ops@');
	broken = false;
	await click(cardButton(shared.approvalId, 'Retry'));
	expect(card(shared.approvalId)?.textContent).toContain('ops@acme.example');
	expect(cardButton(shared.approvalId, 'Approve once')?.disabled).toBe(false);
});

it('repeats an unanswered decision under its first ID', async () => {
	let answers = false;
	const central = portalCentral([shared], {
		decideMcpToolApproval: () =>
			answers
				? answer({ result: 'approval', approval: endedPortalApproval(shared, 'approved') })
				: { kind: 'refuse', reason: { kind: 'centralFault' } },
	});
	await render(central);
	await click(cardButton(shared.approvalId, 'Approve once'));
	expect(statusWords()).toBe(
		'Switchboard did not answer. Your portal decision is safe to send again.',
	);
	expect(cardStatus(shared.approvalId)).toBe('waiting');
	answers = true;
	await click(cardButton(shared.approvalId, 'Approve once'));
	const [first, second] = sentTo(central, 'decideMcpToolApproval');
	expect(second).toEqual(first);
	expect(cardStatus(shared.approvalId)).toBe('approved');
	expect(statusWords()).toBe('');
});

it('shows how an approval ended when a decision comes too late', async () => {
	let ended = false;
	const central = portalCentral([], {
		listMcpToolApprovals: () => page(ended ? [] : [shared]),
		decideMcpToolApproval: () => {
			ended = true;
			return refused('alreadyTerminal');
		},
		readMcpToolApproval: () =>
			answer({ result: 'approval', approval: endedPortalApproval(shared, 'withdrawn') }),
	});
	const waitingCounts: number[] = [];
	await render(central, { waitingCounts });
	await click(cardButton(shared.approvalId, 'Approve once'));
	await settle();
	expect(statusWords()).toBe('This portal approval has already ended.');
	expect(cardStatus(shared.approvalId)).toBe('withdrawn');
	expect(cardButton(shared.approvalId, 'Approve once')).toBeUndefined();
	expect(waitingCounts.at(-1)).toBe(0);
});

it.each([
	[personal, 'notPermitted', 'Only the personal account owner can decide this portal approval.'],
	[shared, 'notPermitted', 'You do not have permission to decide this portal approval.'],
	[shared, 'notFound', 'This portal approval is no longer available to you.'],
	[shared, 'operationConflict', 'That decision conflicts with an earlier one. Choose again.'],
])('explains a refusal for %o: %s', async (approval, reason, words) => {
	const central = portalCentral([approval], { decideMcpToolApproval: () => refused(reason) });
	await render(central);
	await click(cardButton(approval.approvalId, 'Decline'));
	await settle();
	expect(statusWords()).toBe(words);
	// The next decision is a new one.
	await click(cardButton(approval.approvalId, 'Decline'));
	const ids = sentTo(central, 'decideMcpToolApproval').map((body) =>
		typeof body === 'object' && body !== null && 'operationId' in body ? body.operationId : null,
	);
	expect(ids).toHaveLength(2);
	expect(ids[1]).not.toBe(ids[0]);
});

it('keeps a decided approval closed when an older list arrives after the decision', async () => {
	const late = Promise.withResolvers<ScriptedReply>();
	let lists = 0;
	const central = portalCentral([], {
		listMcpToolApprovals: () => {
			lists += 1;
			return lists === 1 ? page([shared]) : { kind: 'held', release: late.promise };
		},
		decideMcpToolApproval: () =>
			answer({ result: 'approval', approval: endedPortalApproval(shared, 'approved') }),
	});
	await render(central);
	await click(cardButton(shared.approvalId, 'Approve once'));
	await click(pageButton('Refresh'));
	await React.act(async () => late.resolve(page([shared])));
	await settle();
	expect(lists).toBe(2);
	expect(cardStatus(shared.approvalId)).not.toBe('waiting');
	expect(shownStatus()).toBe('Waiting 0');
});

it('opens a linked Portal approval that the other approval kinds do not know', async () => {
	const central = portalCentral([], {
		readMcpToolApproval: () => answer({ result: 'approval', approval: shared }),
	});
	await render(central, { focusedApprovalId: shared.approvalId });
	expect(document.querySelector('[data-sb-focused-approval="live"]')).not.toBeNull();
	expect(cardStatus(shared.approvalId)).toBe('waiting');
	expect(sentTo(central, 'readMcpToolApproval')).toEqual([
		{ operation: 'readMcpToolApproval', approvalId: shared.approvalId },
	]);
	expect(central.calls[0]?.call).toBe('readPersonApproval');
});

it('gives the same answer for a hidden and a missing linked approval', async () => {
	const shown: string[] = [];
	for (const [reason, focusedApprovalId] of [
		['notFound', shared.approvalId],
		['notPermitted', personal.approvalId],
	] as const) {
		const central = portalCentral([], { readMcpToolApproval: () => refused(reason) });
		await render(central, { focusedApprovalId });
		const panel = document.querySelector('[data-sb-focused-approval]');
		expect(panel?.getAttribute('data-sb-focused-approval'), reason).toBe('not-visible');
		expect(panel?.innerHTML).not.toContain(focusedApprovalId);
		shown.push(panel?.innerHTML ?? '');
	}
	expect(shown[1]).toBe(shown[0]);
});

it('says so when Portal approvals cannot be read, and keeps the others', async () => {
	const central = portalCentral(
		[],
		{ listMcpToolApprovals: () => ({ kind: 'refuse', reason: { kind: 'centralFault' } }) },
		{},
	);
	central.views.set(providerApprovalId, providerApprovalView);
	await render(central);
	expect(statusWords()).toBe('Portal approvals are unavailable right now. Refresh to try again.');
	expect(card(providerApprovalId)).not.toBeNull();
	expect(shownStatus()).toBe('Waiting 1+');
});

it('loads further Portal pages from where Central stopped', async () => {
	const older = { ...personal, approvalId: '019a3dce-2000-7000-8000-00000000e001' };
	const central = portalCentral([], {
		listMcpToolApprovals: ({ cursor }) =>
			// Each list read follows at most ten pages, so the eleventh waits for the person.
			cursor === null
				? page([shared], shared.approvalId)
				: page([], `019a3dce-2000-7000-8000-${pageTail(cursor)}`),
	});
	let left = 10;
	function pageTail(cursor: unknown): string {
		left -= 1;
		return left > 0
			? (Number.parseInt(String(cursor).slice(-4), 16) - 1).toString(16).padStart(12, '0')
			: older.approvalId.slice(-12);
	}
	await render(central);
	expect(sentTo(central, 'listMcpToolApprovals')).toHaveLength(10);
	expect(shownStatus()).toBe('Waiting 1+');
	expect(pageButton('Load more approvals')).toBeDefined();
});

it('narrows to Portal by pill, workspace and machine, and by the agent’s filter', async () => {
	let read: () => PublishedAgentLocation | null = vi.fn();
	const central = portalCentral(
		[shared, personal],
		{},
		{
			listWorkspaces: () => answer({ workspaces: [], next: null }),
		},
	);
	central.views.set(providerApprovalId, providerApprovalView);
	await render(central, {
		captureLocation: (get) => {
			read = get;
		},
	});
	expect(typePills()).toEqual(['All 3', 'Portal 2', 'Agent 1', 'Sessions 0', 'Machines 0']);
	await click(
		document.querySelector<HTMLButtonElement>('[data-approval-type="portal"]') ?? undefined,
	);
	expect(document.querySelectorAll('[data-approval-row]')).toHaveLength(2);
	await chooseFilter('Workspace', `…${portalWorkspaceId.slice(-4)}`);
	await chooseFilter('Machine', 'Machine …ab12');
	expect(document.querySelectorAll('[data-approval-row]')).toHaveLength(1);
	// The pills keep counting their siblings under the other filters.
	expect(typePills()).toEqual(['All 1', 'Portal 1', 'Agent 0', 'Sessions 0', 'Machines 0']);
	await React.act(async () =>
		read()?.onViewAction?.({ kind: 'set-filter', filterId: 'approvals', value: 'agent' }),
	);
	await React.act(async () =>
		read()?.onViewAction?.({ kind: 'set-filter', filterId: 'approvals', value: 'portal' }),
	);
	expect(read()?.listFilter).toEqual({ filterId: 'approvals', label: 'waiting, portal' });
});

it('finds Portal approvals in the browser and tells the assistant’s model none of their arguments', async () => {
	let read: () => PublishedAgentLocation | null = vi.fn();
	const central = portalCentral([shared, personal]);
	await render(central, {
		captureLocation: (get) => {
			read = get;
		},
	});
	expect(document.body.textContent).toContain('ops@acme.example');
	await click(cardButton(shared.approvalId, 'Show JSON'));
	expect(document.body.textContent).toContain(secret);

	const location = read();
	if (location === null) throw new Error('No location published');
	expect(location.selection).toEqual({
		itemKind: 'approval',
		itemId: shared.approvalId,
		title: 'linear_prod / create_issue',
	});
	expect(
		location.visibleItems.flatMap((item) => (item.itemKind === 'approval' ? [item.title] : [])),
	).toEqual(['Portal', 'Portal']);
	expect(
		location.pendingApprovals?.map(({ badgeLabel, kind, title }) => [kind, badgeLabel, title]),
	).toEqual([
		['portal-tool-approval', 'Portal', 'linear_prod / create_issue'],
		['portal-tool-approval', 'Portal', 'gmail_personal / send_draft'],
	]);
	const found = (query: string): readonly string[] =>
		(location.localSearch?.items ?? [])
			.filter((item) => item.searchText.includes(query))
			.map((item) => item.label);
	for (const query of ['linear_prod', 'create_issue', 'agent …94c1'])
		expect(found(query), query).toEqual(['linear_prod / create_issue']);
	expect(found('workspace bot')).toEqual(['gmail_personal / send_draft']);
	expect(found('switchboard tool portal')).toHaveLength(2);

	// Neither what goes to the model nor what is searched here holds the arguments.
	for (const published of [
		publicAgentLocation(location),
		location.pendingApprovals,
		location.localSearch?.items,
	]) {
		expect(JSON.stringify(published)).not.toContain(secret);
		expect(JSON.stringify(published)).not.toContain('ops@acme.example');
	}
});

function PortalLocationCapture(props: {
	readonly onRead: (read: () => PublishedAgentLocation | null) => void;
}): null {
	const read = useCurrentAgentLocation();
	const { onRead } = props;
	React.useImperativeHandle(
		(current: (() => PublishedAgentLocation | null) | null) => {
			if (current) onRead(current);
		},
		() => read,
		[read],
	);
	return null;
}

it('hides a focused Portal approval on isolated read failure across Refresh, held Retry, and transport close even when waiting list succeeds, and recovers without list rows', async () => {
	const fixedNow = Date.parse('2026-11-23T12:00:00Z');
	let focusReply: ScriptedReply = answer({ result: 'approval', approval: shared });
	let waitingReply: ScriptedReply = page([shared]);
	const central = portalCentral(
		[],
		{
			readMcpToolApproval: () => focusReply,
			listMcpToolApprovals: () => waitingReply,
		},
		{
			sessionApproval: () => ({
				kind: 'answer',
				body: { result: 'page', approvals: [], next: null },
			}),
		},
	);
	const { createLiveTopics } = await import('./live-topics');
	const { createPersonLinkStore, PersonLinkStoreProvider } = await import('./person-link-store');
	const { LiveApprovalsView } = await import('./live-approvals-view');
	await import('./focused-approval-panel');
	const { organizationId } = await import('./live-approvals-test-harness');
	const { createRoot } = await import('react-dom/client');
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const topics = createLiveTopics({
		queryClient: store.queryClient,
		scope: store.getSnapshot(),
		isActive: store.isActive,
		isVisible: () => true,
	});
	let readLocation: (() => PublishedAgentLocation | null) | undefined;
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	try {
		await React.act(async () =>
			root.render(
				React.createElement(
					PersonLinkStoreProvider,
					{ value: store },
					React.createElement(
						AgentLocationProvider,
						null,
						React.createElement(PortalLocationCapture, {
							onRead: (reader) => {
								readLocation = reader;
							},
						}),
						React.createElement(LiveApprovalsView, {
							organizationId,
							organizationName: 'Research',
							personLink: central.ports,
							pendingLogins: [],
							focusedApprovalId: shared.approvalId,
							now: () => fixedNow,
						}),
					),
				),
			),
		);
		await settle();
		expect(document.querySelector('[data-sb-focused-approval="live"]')).not.toBeNull();
		expect(card(shared.approvalId)).not.toBeNull();
		expect(sentTo(central, 'readMcpToolApproval')).toHaveLength(1);
		expect(shownStatus()).toBe('All 1');
		expect(readLocation?.()?.pendingApprovalsState).toBe('loaded');

		// Negative control (B4): background notice centralFault keeps the focused card visible.
		focusReply = { kind: 'refuse', reason: { kind: 'centralFault' } };
		await React.act(async () => {
			topics.markChanged(['approvals']);
			await vi.dynamicImportSettled();
		});
		expect(sentTo(central, 'readMcpToolApproval')).toHaveLength(2);
		expect(document.querySelector('[data-sb-focused-approval="live"]')).not.toBeNull();
		expect(card(shared.approvalId)).not.toBeNull();
		expect(readLocation?.()?.pendingApprovalsState).toBe('loaded');

		// Case 1a: ONLY readMcpToolApproval fails on explicit Refresh while listMcpToolApprovals still succeeds with [shared].
		// rows.delete(focusedApprovalId) hides the card, suppresses empty queue copy / invented 0 counts, and marks assistant state partial.
		waitingReply = page([shared]);
		focusReply = { kind: 'refuse', reason: { kind: 'centralFault' } };
		await click(pageButton('Refresh'));
		expect(sentTo(central, 'readMcpToolApproval')).toHaveLength(3);
		expect(document.querySelector('[data-sb-focused-approval="unavailable"]')).not.toBeNull();
		expect(card(shared.approvalId)).toBeNull();
		expect(shownStatus()).toBe('All');
		expect(document.body.textContent).not.toContain('No approvals yet.');
		expect(document.body.textContent).not.toContain('Nothing is waiting on you.');
		expect(readLocation?.()?.pendingApprovalsState).toBe('partial');

		await chooseFilter('Status', 'Waiting');
		expect(shownStatus()).toBe('Waiting');
		expect(document.body.textContent).not.toContain('No approvals yet.');
		expect(document.body.textContent).not.toContain('Nothing is waiting on you.');
		expect(readLocation?.()?.pendingApprovalsState).toBe('partial');
		await chooseFilter('Status', 'All');

		// Case 1b: hold Try again open -> direct read increments, card stays null in flight (no stale flicker), then rejects with centralFault.
		const heldFault = Promise.withResolvers<ScriptedReply>();
		focusReply = { kind: 'held', release: heldFault.promise };
		await click(pageButton('Try again'));
		expect(sentTo(central, 'readMcpToolApproval')).toHaveLength(4);
		expect(document.querySelector('[data-sb-focused-approval="unavailable"]')).not.toBeNull();
		expect(card(shared.approvalId)).toBeNull();
		await React.act(async () => {
			heldFault.resolve({ kind: 'refuse', reason: { kind: 'centralFault' } });
			await vi.dynamicImportSettled();
		});
		expect(document.querySelector('[data-sb-focused-approval="unavailable"]')).not.toBeNull();
		expect(card(shared.approvalId)).toBeNull();

		// Case 1c: transport close ({ kind: 'unavailable' }) on Try again while waiting list still succeeds -> stays hidden & unavailable.
		focusReply = { kind: 'close' };
		await click(pageButton('Try again'));
		expect(sentTo(central, 'readMcpToolApproval')).toHaveLength(5);
		expect(document.querySelector('[data-sb-focused-approval="unavailable"]')).not.toBeNull();
		expect(card(shared.approvalId)).toBeNull();

		// Case 1d: recovery on Try again with empty listMcpToolApprovals (proving recovery comes from the direct read, not a list row).
		const readsBeforeRetryRecover = sentTo(central, 'readMcpToolApproval').length;
		waitingReply = page([]);
		focusReply = answer({ result: 'approval', approval: shared });
		await click(pageButton('Try again'));
		expect(sentTo(central, 'readMcpToolApproval').length).toBeGreaterThan(readsBeforeRetryRecover);
		expect(document.querySelector('[data-sb-focused-approval="live"]')).not.toBeNull();
		expect(card(shared.approvalId)).not.toBeNull();
		expect(shownStatus()).toBe('All 1');
		expect(readLocation?.()?.pendingApprovalsState).toBe('loaded');

		// Case 1e: explicit Refresh transport close with waiting list succeeding -> hides card, then recovers via explicit Refresh with empty list.
		const readsBeforeRefreshClose = sentTo(central, 'readMcpToolApproval').length;
		waitingReply = page([shared]);
		focusReply = { kind: 'close' };
		await click(pageButton('Refresh'));
		expect(sentTo(central, 'readMcpToolApproval')).toHaveLength(readsBeforeRefreshClose + 1);
		expect(document.querySelector('[data-sb-focused-approval="unavailable"]')).not.toBeNull();
		expect(card(shared.approvalId)).toBeNull();
		expect(shownStatus()).toBe('All');
		expect(readLocation?.()?.pendingApprovalsState).toBe('partial');
		const readsBeforeRefreshRecover = sentTo(central, 'readMcpToolApproval').length;
		waitingReply = page([]);
		focusReply = answer({ result: 'approval', approval: shared });
		await click(pageButton('Refresh'));
		expect(sentTo(central, 'readMcpToolApproval').length).toBeGreaterThan(
			readsBeforeRefreshRecover,
		);
		expect(document.querySelector('[data-sb-focused-approval="live"]')).not.toBeNull();
		expect(card(shared.approvalId)).not.toBeNull();
		expect(shownStatus()).toBe('All 1');
		expect(readLocation?.()?.pendingApprovalsState).toBe('loaded');
	} finally {
		await React.act(async () => root.unmount());
		topics.close();
		store.close();
		container.remove();
	}
});

it('keeps sibling Portal approvals visible with an incomplete count and partial assistant state when the focused Portal approval fails Refresh, then restores exact counts on recovery', async () => {
	const fixedNow = Date.parse('2026-11-23T12:00:00Z');
	let focusReply: ScriptedReply = answer({ result: 'approval', approval: shared });
	const central = portalCentral([], {
		readMcpToolApproval: () => focusReply,
		listMcpToolApprovals: () => page([shared, personal]),
	});
	const { createPersonLinkStore, PersonLinkStoreProvider } = await import('./person-link-store');
	const { LiveApprovalsView } = await import('./live-approvals-view');
	const { organizationId } = await import('./live-approvals-test-harness');
	const { createRoot } = await import('react-dom/client');
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	let readLocation: (() => PublishedAgentLocation | null) | undefined;
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	try {
		await React.act(async () =>
			root.render(
				React.createElement(
					PersonLinkStoreProvider,
					{ value: store },
					React.createElement(
						AgentLocationProvider,
						null,
						React.createElement(PortalLocationCapture, {
							onRead: (reader) => {
								readLocation = reader;
							},
						}),
						React.createElement(LiveApprovalsView, {
							organizationId,
							organizationName: 'Research',
							personLink: central.ports,
							pendingLogins: [],
							focusedApprovalId: shared.approvalId,
							now: () => fixedNow,
						}),
					),
				),
			),
		);
		await settle();
		expect(card(shared.approvalId)).not.toBeNull();
		expect(card(personal.approvalId)).not.toBeNull();
		expect(shownStatus()).toBe('All 2');
		expect(readLocation?.()?.pendingApprovalsState).toBe('loaded');

		// Explicit Refresh fails on focused shared while list still returns [shared, personal].
		focusReply = { kind: 'refuse', reason: { kind: 'centralFault' } };
		await click(pageButton('Refresh'));
		expect(card(shared.approvalId)).toBeNull();
		expect(card(personal.approvalId)).not.toBeNull();
		expect(shownStatus()).toBe('All 1+');
		expect(readLocation?.()?.pendingApprovalsState).toBe('partial');

		// Recovery restores focused card, exact count, and loaded assistant state.
		focusReply = answer({ result: 'approval', approval: shared });
		await click(pageButton('Try again'));
		expect(card(shared.approvalId)).not.toBeNull();
		expect(card(personal.approvalId)).not.toBeNull();
		expect(shownStatus()).toBe('All 2');
		expect(readLocation?.()?.pendingApprovalsState).toBe('loaded');
	} finally {
		await React.act(async () => root.unmount());
		store.close();
		container.remove();
	}
});

it.each(['notice', 'Refresh'] as const)(
	'immediately hides a loaded focused Portal approval when Central answers notFound on %s even if cached in waiting',
	async (trigger) => {
		let missing = false;
		const central = portalCentral([shared], {
			readMcpToolApproval: () =>
				missing ? refused('notFound') : answer({ result: 'approval', approval: shared }),
			listMcpToolApprovals: () => page([shared]),
		});
		const { createLiveTopics } = await import('./live-topics');
		const { createPersonLinkStore, PersonLinkStoreProvider } = await import('./person-link-store');
		const { LiveApprovalsView } = await import('./live-approvals-view');
		const { organizationId } = await import('./live-approvals-test-harness');
		const { createRoot } = await import('react-dom/client');
		const store = createPersonLinkStore({ organizationId, ports: central.ports });
		const topics = createLiveTopics({
			queryClient: store.queryClient,
			scope: store.getSnapshot(),
			isActive: store.isActive,
			isVisible: () => true,
		});
		const container = document.body.appendChild(document.createElement('div'));
		const root = createRoot(container);
		try {
			await React.act(async () =>
				root.render(
					React.createElement(
						PersonLinkStoreProvider,
						{ value: store },
						React.createElement(LiveApprovalsView, {
							organizationId,
							organizationName: 'Research',
							personLink: central.ports,
							pendingLogins: [],
							focusedApprovalId: shared.approvalId,
							now: () => Date.parse('2026-11-23T12:00:00Z'),
						}),
					),
				),
			);
			await settle();
			expect(document.querySelector('[data-sb-focused-approval="live"]')).not.toBeNull();
			expect(card(shared.approvalId)).not.toBeNull();

			missing = true;
			if (trigger === 'notice') {
				await React.act(async () => {
					topics.markChanged(['approvals']);
					await vi.dynamicImportSettled();
				});
			} else {
				await click(pageButton('Refresh'));
			}
			expect(document.querySelector('[data-sb-focused-approval="not-visible"]')).not.toBeNull();
			expect(card(shared.approvalId)).toBeNull();
		} finally {
			await React.act(async () => root.unmount());
			topics.close();
			store.close();
			container.remove();
		}
	},
);

it('does not flicker a never-succeeded focused Portal approval back to live during a held Try again when the waiting list holds the row', async () => {
	const fixedNow = Date.parse('2026-11-23T12:00:00Z');
	let focusReply: ScriptedReply = { kind: 'refuse', reason: { kind: 'centralFault' } };
	let waitingReply: ScriptedReply = page([shared]);
	const central = portalCentral(
		[],
		{
			readMcpToolApproval: () => focusReply,
			listMcpToolApprovals: () => waitingReply,
		},
		{
			sessionApproval: () => ({
				kind: 'answer',
				body: { result: 'page', approvals: [], next: null },
			}),
		},
	);
	const { createPersonLinkStore, PersonLinkStoreProvider } = await import('./person-link-store');
	const { LiveApprovalsView } = await import('./live-approvals-view');
	const { organizationId } = await import('./live-approvals-test-harness');
	const { createRoot } = await import('react-dom/client');
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	try {
		await React.act(async () =>
			root.render(
				React.createElement(
					PersonLinkStoreProvider,
					{ value: store },
					React.createElement(LiveApprovalsView, {
						organizationId,
						organizationName: 'Research',
						personLink: central.ports,
						pendingLogins: [],
						focusedApprovalId: shared.approvalId,
						now: () => fixedNow,
					}),
				),
			),
		);
		await settle();
		// Initial direct read never succeeded, so waiting list keeps the card visible on initial load.
		expect(sentTo(central, 'readMcpToolApproval')).toHaveLength(1);
		expect(card(shared.approvalId)).not.toBeNull();

		// Explicit Refresh fails -> hides the card and shows unavailable even though waiting list succeeded.
		await click(pageButton('Refresh'));
		expect(sentTo(central, 'readMcpToolApproval')).toHaveLength(2);
		expect(document.querySelector('[data-sb-focused-approval="unavailable"]')).not.toBeNull();
		expect(card(shared.approvalId)).toBeNull();

		// Hold Try again open: query transitions back to pending (no prior data), yet card MUST stay null (no flicker!).
		const heldRetry = Promise.withResolvers<ScriptedReply>();
		focusReply = { kind: 'held', release: heldRetry.promise };
		await click(pageButton('Try again'));
		expect(sentTo(central, 'readMcpToolApproval')).toHaveLength(3);
		expect(document.querySelector('[data-sb-focused-approval="unavailable"]')).not.toBeNull();
		expect(card(shared.approvalId)).toBeNull();

		// Resolve held retry to failure -> stays hidden & unavailable.
		await React.act(async () => {
			heldRetry.resolve({ kind: 'refuse', reason: { kind: 'centralFault' } });
			await vi.dynamicImportSettled();
		});
		expect(document.querySelector('[data-sb-focused-approval="unavailable"]')).not.toBeNull();
		expect(card(shared.approvalId)).toBeNull();

		// Next Try again succeeds with empty waiting list -> card recovers to live.
		waitingReply = page([]);
		focusReply = answer({ result: 'approval', approval: shared });
		await click(pageButton('Try again'));
		expect(sentTo(central, 'readMcpToolApproval')).toHaveLength(4);
		expect(document.querySelector('[data-sb-focused-approval="live"]')).not.toBeNull();
		expect(card(shared.approvalId)).not.toBeNull();
	} finally {
		await React.act(async () => root.unmount());
		store.close();
		container.remove();
	}
});
