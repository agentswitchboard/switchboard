// @vitest-environment jsdom
import { createElement, Profiler, useMemo, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, expect, it, vi, onTestFinished } from 'vitest';

import { dispatchAgentViewAction } from './agent-surface/agent-surface-view-actions';
import {
	AgentLocationProvider,
	usePublishedAgentLocation,
} from './agent-surface/use-agent-location';
import { createPagePublication, usePagePublication } from './island-subscriptions';
import * as composeNudge from './live-compose-nudge';
import {
	LiveSwitchboardShell,
	SignedInAppShell,
	signedInPersonLink,
} from './live-switchboard-shell';
import { renderOrganizationAdminIsland } from './organization-admin-island';
import {
	scriptedCentral,
	workspaceEntry,
	organizationId,
	firstOperationId,
	overviewDefaultReply,
	type ScriptedCentral,
	type ScriptedReply,
} from './organization-admin-test-harness';
import { signedInAppStateSchema, type SignedInAppState } from './sign-in-island-state';
import { WorkspaceBoardsTab } from './workspace-boards-tab';

// The lazy Manage module captures the ports once. Keep their identities across
// mounts and replace only the scripted responses for each scenario.
const openLink = vi.spyOn(signedInPersonLink, 'openPersonLink');
const nextId = vi.spyOn(signedInPersonLink, 'nextId');
afterAll(() => {
	vi.restoreAllMocks();
});
let mounted: Root | undefined;
afterEach(() => {
	mounted?.unmount();
	mounted = undefined;
	document.body.replaceChildren();
	window.history.replaceState(null, '', '/');
	openLink.mockReset();
	nextId.mockReset();
	vi.unstubAllGlobals();
});

function workspaceState(): SignedInAppState {
	const activeOrganization = { organizationId, organizationName: 'Example', role: 'member' };
	return signedInAppStateSchema.parse({
		kind: 'signed-in-app',
		centralWebSocketOrigin: null,
		navigation: {
			page: '/organization-admin',
			activeOrganization,
			choices: [activeOrganization],
			destinations: ['/me', '/approvals'],
			showOrganizationAdmin: false,
		},
		initialRouteContext: {
			kind: 'organization-admin',
			viewerPersonId: 'viewer',
			operationId: firstOperationId,
		},
	});
}

function openWorkspaces(central: ScriptedCentral, search = ''): void {
	window.history.replaceState(null, '', '/organization-admin' + search);
	openLink.mockImplementation(central.ports.openPersonLink);
	nextId.mockImplementation(central.ports.nextId);
	vi.stubGlobal('fetch', vi.fn());
	mounted = createRoot(document.body.appendChild(document.createElement('div')));
	mounted.render(renderOrganizationAdminIsland(workspaceState()));
}

it('publishes updates without an empty snapshot and ignores a late release after a page handoff', () => {
	const publication = createPagePublication<string>();
	const observed: (string | null)[] = [];
	const unsubscribe = publication.subscribe(() => observed.push(publication.getSnapshot()));
	function Page({ value }: { readonly value: string | null }): null {
		usePagePublication(publication, value);
		return null;
	}
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	mounted = root;
	function show(key: string, value: string | null): void {
		flushSync(() => root.render(createElement(Page, { key, value })));
	}
	show('boards', 'Inbox');
	show('boards', 'Threads');
	// The replacement commits the same value before the previous page's passive cleanup.
	show('manage', 'Threads');
	expect(publication.getSnapshot()).toBe('Threads');
	show('manage', 'Workspaces');
	show('manage', null);
	expect(observed).toEqual(['Inbox', 'Threads', 'Workspaces', null]);
	unsubscribe();
});

function ReplyButton(): ReactElement {
	const compose = composeNudge.useComposeNudge();
	return createElement(
		'button',
		{
			id: 'reply',
			onClick: () =>
				compose?.openComposer({
					target: {
						kind: 'boardThread',
						workspaceId: firstOperationId,
						workspaceLabel: 'Research',
						threadId: firstOperationId,
						threadLabel: 'Release',
					},
					markdown: 'hello',
				}),
		},
		'Reply',
	);
}

it('keeps a cold Board reply visible while loading, and focuses the editor synchronously on reopen', async () => {
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	mounted = root;
	flushSync(() =>
		root.render(
			createElement(
				composeNudge.LiveComposeNudgeHost,
				{
					personId: 'viewer',
					organizationId,
					storage: null,
					sendComposeRequest: null,
					createOperationId: () => firstOperationId,
				},
				createElement(ReplyButton),
			),
		),
	);
	const trigger = document.querySelector<HTMLButtonElement>('#reply');
	if (!trigger) throw new Error('Missing reply button');
	flushSync(() => trigger.click());
	const loading = document.querySelector('[data-sb-compose-loading]');
	expect(loading?.textContent).toContain('Reply on Board');
	expect(loading?.textContent).toContain('Research · Release');
	expect(loading?.querySelector('button[aria-label="Discard draft"]')).not.toBeNull();
	await vi.dynamicImportSettled();
	const first = await vi.waitFor(() => {
		const editor = document.querySelector<HTMLElement>(
			'[data-slot="markdown-composer-editor"] [role="textbox"]',
		);
		if (!editor) throw new Error('Waiting for composer');
		return editor;
	});
	expect(first.textContent).toBe('hello');
	expect(document.activeElement).toBe(first);
	const textNode = first.querySelector('p')?.firstChild;
	if (!textNode) throw new Error('Missing draft text');
	document.getSelection()?.setBaseAndExtent(textNode, 0, textNode, 5);
	document.dispatchEvent(new Event('selectionchange'));
	flushSync(() => document.querySelector<HTMLButtonElement>('button[aria-label="Bold"]')?.click());
	await Promise.resolve();
	expect(
		document.querySelector<HTMLElement>('[data-slot="markdown-composer-editor"] [role="textbox"]'),
	).toBe(first);
	expect(first.querySelector('strong')?.textContent).toBe('hello');
	expect(document.querySelector('button[aria-label="Bold"]')?.getAttribute('aria-pressed')).toBe(
		'true',
	);
	flushSync(() =>
		document.querySelector<HTMLButtonElement>('button[aria-label="Discard draft"]')?.click(),
	);
	expect(
		document.querySelector<HTMLElement>('[data-slot="markdown-composer-editor"] [role="textbox"]'),
	).toBeNull();
	flushSync(() => trigger.click());
	const reopened = document.querySelector<HTMLElement>(
		'[data-slot="markdown-composer-editor"] [role="textbox"]',
	);
	expect(reopened?.textContent).toBe('hello');
	expect(document.activeElement).toBe(reopened);
	expect(document.querySelector('[data-sb-compose-loading]')).toBeNull();
});

it('keeps the toolbar ref and Boards mounted when only the route content changes', async () => {
	const { navigation } = workspaceState();
	const attachments = vi.fn<(node: HTMLDivElement | null) => void>();
	const commits = vi.fn();
	const renders = vi.fn();
	function WorkspaceTestRoute(): ReactElement {
		renders();
		const [tabSlot, setTabSlot] = useState<HTMLDivElement | null>(null);
		const [status, setStatus] = useState('');
		const slot = useMemo(
			() =>
				createElement('div', {
					ref: (node: HTMLDivElement | null): void => {
						attachments(node);
						setTabSlot(node);
					},
				}),
			[],
		);
		return createElement(
			LiveSwitchboardShell,
			{ navigation, topbarRightSlot: slot, fullBleed: true },
			createElement(
				'button',
				{ id: 'update-directory', disabled: !tabSlot, onClick: () => setStatus('Unavailable') },
				status,
			),
			createElement(WorkspaceBoardsTab, {
				organizationId,
				workspaces: null,
				ports: signedInPersonLink,
			}),
		);
	}
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	mounted = root;
	flushSync(() =>
		root.render(
			createElement(
				Profiler,
				{ id: 'frame', onRender: commits },
				createElement(SignedInAppShell, { navigation }, createElement(WorkspaceTestRoute)),
			),
		),
	);
	const update = await vi.waitFor(() => {
		const button = document.querySelector<HTMLButtonElement>('#update-directory');
		if (!button || button.disabled) throw new Error('Toolbar ref has not attached');
		return button;
	});
	const slot = document.querySelector('[data-sb-topbar-right] > div');
	const boards = document.querySelector('[data-sb-view="boards-inbox"]');
	expect(slot).toBeInstanceOf(HTMLDivElement);
	expect(boards).not.toBeNull();
	const before = commits.mock.calls.length;
	flushSync(() => update.click());
	expect(update.textContent).toBe('Unavailable');
	expect(document.querySelector('[data-sb-view="boards-inbox"]')).toBe(boards);
	expect(attachments.mock.calls).toEqual([[slot]]);
	expect(renders.mock.calls.length).toBeLessThan(10);
	expect(commits.mock.calls.length - before).toBe(1);

	flushSync(() =>
		root.render(
			createElement(
				Profiler,
				{ id: 'frame', onRender: commits },
				createElement(SignedInAppShell, { navigation }),
			),
		),
	);
	expect(document.querySelector('[data-sb-topbar-right]')?.childElementCount).toBe(0);
	expect(attachments.mock.calls).toEqual([[slot], [null]]);
});

it('keeps the phone Boards view through a failed directory connection without resubscribing', async () => {
	const state = workspaceState();
	const commits = vi.fn();
	vi.stubGlobal('matchMedia', (media: string) => ({
		media,
		matches: false,
		addEventListener: () => {},
		removeEventListener: () => {},
	}));
	// Measure resubscription before a scheduled reconnect can open another link.
	const lifecycle = signedInPersonLink.lifecycle;
	if (!lifecycle) throw new Error('Missing link lifecycle');
	const reconnect = vi.spyOn(lifecycle, 'after').mockImplementation(() => () => undefined);
	onTestFinished(() => {
		reconnect.mockRestore();
	});
	const opening = Promise.withResolvers<{ kind: 'not-opened' }>();
	openLink.mockReturnValue(opening.promise);
	window.history.replaceState(null, '', '/organization-admin');
	mounted = createRoot(document.body.appendChild(document.createElement('div')));
	mounted.render(
		createElement(
			Profiler,
			{ id: 'workspace', onRender: commits },
			createElement(
				SignedInAppShell,
				{ navigation: state.navigation },
				renderOrganizationAdminIsland(state),
			),
		),
	);
	const boards = await vi.waitFor(() => {
		const panel = document.querySelector('[data-sb-view="boards-inbox"]');
		if (!panel) throw new Error('Boards did not mount');
		expect(openLink).toHaveBeenCalledOnce();
		return panel;
	});
	expect(document.querySelector('[data-workspaces-tabs="boards"] [role="tablist"]')).not.toBeNull();
	const slot = document.querySelector('[data-workspaces-switch]');
	expect(slot).not.toBeNull();
	opening.resolve({ kind: 'not-opened' });
	await vi.waitFor(() =>
		expect(document.querySelector('#status')?.textContent).toBe(
			'Workspaces are unavailable. Refresh to try again.',
		),
	);
	expect(document.querySelector('[data-sb-view="boards-inbox"]')).toBe(boards);
	expect(document.querySelector('[data-workspaces-switch]')).toBe(slot);
	expect(openLink).toHaveBeenCalledOnce();
	expect(commits.mock.calls.length).toBeLessThan(10);
});

it.each(['select-item', 'open-detail'] as const)(
	'opens the nudge composer for a published live agent on %s',
	async (kind) => {
		const actorId = '019a3dce-2000-7000-8000-0000000000a3';
		const machineId = '019a3dce-2000-7000-8000-0000000000a4';
		const threadId = '019a3dce-2000-7000-8000-0000000000a5';
		const sessionId = 'builder-session';
		const central = scriptedCentral({
			reply: ({ call }) => ({
				kind: 'answer',
				body:
					call === 'listOrganizationMachines'
						? {
								machines: [
									{
										machineId,
										enrollmentId: actorId,
										enrollmentGeneration: 1,
										label: 'Studio',
										state: 'active',
										presence: { kind: 'connected', connectedSinceMillis: 1 },
										allowedWorkspaces: [],
										createdAtMillis: 1,
										updatedAtMillis: 1,
									},
								],
								next: null,
							}
						: call === 'fetchPersonInbox'
							? { items: [], next: null }
							: {
									threads: [
										{
											workspaceId: firstOperationId,
											threadId,
											title: 'Release',
											state: 'active',
											postCount: 1,
											lastActivityAtMs: 10,
											lastPostAtMs: 10,
											lastPostPreview: null,
											seatedActors: [
												{
													actorId,
													machineId,
													sessionId,
													displayName: 'Builder',
													sessionLiveness: 'idle',
													identity: { kind: 'agentSession', session: { machineId, sessionId } },
												},
											],
										},
									],
									next: null,
								},
			}),
		});
		const openComposer = vi.fn<composeNudge.ComposeNudgeControls['openComposer']>();
		const controls = vi
			.spyOn(composeNudge, 'useComposeNudge')
			.mockReturnValue({ openComposer, lastConfirmedBoardPost: null, setBottomSlot: vi.fn() });
		function SelectAgent(): ReactElement {
			const location = usePublishedAgentLocation();
			return createElement('button', {
				id: 'select-agent',
				disabled:
					!location?.knownLiveAgents.some((agent) => agent.actorId === actorId) ||
					!location.connectedMachineIds?.has(machineId) ||
					location.knownMachineLabels?.get(machineId) !== 'Studio',
				onClick: (): void => {
					if (location)
						dispatchAgentViewAction(
							{ kind, itemKind: 'live-agent', itemId: actorId },
							{ location, navigation: workspaceState().navigation, navigate: vi.fn() },
						);
				},
			});
		}
		try {
			mounted = createRoot(document.body.appendChild(document.createElement('div')));
			mounted.render(
				createElement(
					AgentLocationProvider,
					null,
					createElement(WorkspaceBoardsTab, {
						organizationId,
						workspaces: [{ workspaceId: firstOperationId, name: 'Release' }],
						ports: central.ports,
					}),
					createElement(SelectAgent),
				),
			);
			const select = await vi.waitFor(() => {
				const button = document.querySelector<HTMLButtonElement>('#select-agent');
				if (!button || button.disabled) throw new Error('Waiting for published live agent');
				return button;
			});
			select.click();
			expect(openComposer).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					target: expect.objectContaining({
						kind: 'directNudge',
						machineLabel: 'Studio',
						workspaceId: firstOperationId,
						machineId,
						sessionId,
						sourceThreadId: threadId,
					}),
				}),
			);
		} finally {
			controls.mockRestore();
		}
	},
);

function chooseTab(name: string): void {
	const tab = [...document.querySelectorAll('[role="tab"]')].find(
		(node) => node.textContent === name,
	);
	if (!(tab instanceof HTMLElement)) throw new Error('Missing tab ' + name);
	tab.click();
}

it('keeps a single status for a refused Boards read and hands it to Manage on first open', async () => {
	const central = scriptedCentral({
		reply: () => ({ kind: 'refuse', reason: { kind: 'unknownCall' } }),
	});
	openWorkspaces(central);
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sb-view="boards-inbox"]')).not.toBeNull();
		expect(document.querySelector('#status')?.textContent).toBe(
			'Switchboard could not load this information. Refresh to try again.',
		);
	});
	expect(document.querySelectorAll('#status')).toHaveLength(1);
	expect(document.querySelector('[data-sb-view="workspaces"]')).toBeNull();
	expect(central.sent.map((call) => call.call)).toEqual(['listOrganizationWorkspaces']);
	expect(central.linksOpened()).toBe(1);
	expect(fetch).not.toHaveBeenCalled();
	chooseTab('Manage');
	const panel = await vi.waitFor(() => {
		const node = document.querySelector('[data-sb-view="workspaces"]');
		expect(node?.querySelector('#status')?.textContent).toBe(
			'Switchboard could not load this information. Refresh to try again.',
		);
		return node;
	});
	expect(document.querySelectorAll('#status')).toHaveLength(1);
	chooseTab('Boards & Inbox');
	await vi.waitFor(() =>
		expect(document.querySelector('[data-workspaces-tabs="boards"]')).not.toBeNull(),
	);
	expect(document.querySelector('[data-sb-view="workspaces"]')).toBe(panel);
	expect(document.querySelectorAll('#status')).toHaveLength(1);
});

it('publishes separate partial thread and mention reads through the Boards tab', async () => {
	const docsId = '019a3dce-2000-7000-8000-0000000000a3';
	const central = scriptedCentral({
		reply: ({ call, body }) => {
			if (call === 'listOrganizationWorkspaces')
				return {
					kind: 'answer',
					body: {
						workspaces: [
							workspaceEntry(firstOperationId, 'Staging'),
							workspaceEntry(docsId, 'Docs'),
						],
						next: null,
					},
				};
			if (call === 'listWorkspaceThreads' && body['workspaceId'] === docsId)
				return { kind: 'answer', body: { threads: [], next: null } };
			if (call === 'fetchPersonInbox' && body['workspaceId'] === firstOperationId)
				return { kind: 'answer', body: { items: [], next: null } };
			return { kind: 'refuse', reason: { kind: 'centralFault' } };
		},
	});

	openWorkspaces(central);
	await vi.waitFor(() => {
		expect(document.querySelector('[data-boards-partial-failure="threads"]')?.textContent).toBe(
			'Couldn’t load threads for Staging. Switchboard could not load this board. Refresh to try again.',
		);
		expect(document.body.textContent).toContain('No threads in the other workspaces.');
	});
	document.querySelector<HTMLButtonElement>('[data-boards-segment="@Mentions"]')?.click();
	await vi.waitFor(() => {
		expect(document.querySelector('[data-boards-partial-failure="mentions"]')?.textContent).toBe(
			'Couldn’t load mentions for Docs. Switchboard could not load this board. Refresh to try again.',
		);
		expect(document.body.textContent).toContain('Nothing names you in the other workspaces.');
	});
	expect(central.linksOpened()).toBe(1);
	expect(central.sent.map(({ body }) => body['workspaceId'])).toEqual([
		undefined,
		firstOperationId,
		docsId,
		null,
		firstOperationId,
		docsId,
	]);
});

it('lists every page before Boards reads on the same connection and omits nonmember workspaces', async () => {
	const lastId = '019a3dce-2000-7000-8000-0000000000a3';
	const central = scriptedCentral({
		reply: (sent) => {
			switch (sent.call) {
				case 'listOrganizationWorkspaces':
					return {
						kind: 'answer',
						body:
							sent.body['after'] === null
								? {
										workspaces: [workspaceEntry(firstOperationId, 'Hidden', 'notMember')],
										next: firstOperationId,
									}
								: { workspaces: [workspaceEntry(lastId, 'Visible', 'activeMember')], next: null },
					};
				case 'listWorkspaceThreads':
					return { kind: 'answer', body: { threads: [], next: null } };
				case 'fetchPersonInbox':
					return { kind: 'answer', body: { items: [], next: null } };
				default:
					throw new Error('Unexpected call ' + sent.call);
			}
		},
	});
	openWorkspaces(central);
	await vi.waitFor(() =>
		expect(central.sent.map((call) => call.call)).toEqual([
			'listOrganizationWorkspaces',
			'listOrganizationWorkspaces',
			'listWorkspaceThreads',
			'fetchPersonInbox',
		]),
	);
	expect(central.sent[1]?.body['after']).toBe(firstOperationId);
	expect(central.sent[2]?.body['workspaceId']).toBe(lastId);
	expect(central.linksOpened()).toBe(1);
	expect(central.linksClosed).toEqual([]);
	mounted?.unmount();
	mounted = undefined;
	expect(central.linksClosed).toEqual([1]);
});

it.each(['?tab=manage', '?createWorkspace=Example'])(
	'loads Manage directly for %s without a second directory reader',
	async (search) => {
		const central = scriptedCentral({ reply: overviewDefaultReply });
		openWorkspaces(central, search);
		await vi.waitFor(() => {
			expect(document.querySelector('[data-sb-view="workspaces"]')).not.toBeNull();
			expect(central.sent[0]?.call).toBe('readOrganizationChangeRecords');
			expect(
				central.sent.filter((sent) => sent.call === 'listOrganizationWorkspaces'),
			).toHaveLength(1);
		});
		expect(document.querySelectorAll('#status')).toHaveLength(1);
	},
);

it.each([false, true])('G6: opens real posts for an unloaded mention (read=%s)', async (read) => {
	const threadId = '019a3dce-2000-7000-8000-0000000000e1';
	const postId = '019a3dce-2000-7000-8000-0000000000e2';
	const actorId = '019a3dce-2000-7000-8000-0000000000e3';
	const identity = { kind: 'person', personId: actorId };
	const central = scriptedCentral({
		reply: ({ call }): ScriptedReply => {
			switch (call) {
				case 'listOrganizationWorkspaces':
					return {
						kind: 'answer',
						body: {
							workspaces: [workspaceEntry(firstOperationId, 'Research', 'activeMember')],
							next: null,
						},
					};
				case 'listWorkspaceThreads':
					return { kind: 'answer', body: { threads: [], next: null } };
				case 'fetchPersonInbox':
					return {
						kind: 'answer',
						body: {
							items: [
								{
									workspaceId: firstOperationId,
									threadId,
									postId,
									authorActorId: actorId,
									authorIdentity: identity,
									body: 'Please review this',
									createdAtMs: 10,
									read,
								},
							],
							next: null,
						},
					};
				case 'listThreadPosts':
					return {
						kind: 'answer',
						body: {
							posts: [
								{
									workspaceId: firstOperationId,
									threadId,
									postId,
									authorActorId: actorId,
									authorIdentity: identity,
									body: 'Real thread content',
									addressees: [],
									createdAtMs: 10,
								},
							],
							actors: [],
							nextCursor: null,
						},
					};
				default:
					throw new Error('Unexpected call ' + call);
			}
		},
	});
	const openComposer = vi.fn<composeNudge.ComposeNudgeControls['openComposer']>();
	const controls = vi
		.spyOn(composeNudge, 'useComposeNudge')
		.mockReturnValue({ openComposer, lastConfirmedBoardPost: null, setBottomSlot: vi.fn() });
	function MentionSelection(): ReactElement {
		const location = usePublishedAgentLocation();
		return createElement('button', {
			id: 'select-mention',
			onClick: (): void => location?.onSelectBoardThread?.(threadId),
		});
	}
	try {
		mounted = createRoot(document.body.appendChild(document.createElement('div')));
		mounted.render(
			createElement(
				AgentLocationProvider,
				null,
				createElement(WorkspaceBoardsTab, {
					organizationId,
					workspaces: [{ workspaceId: firstOperationId, name: 'Research' }],
					ports: central.ports,
				}),
				createElement(MentionSelection),
			),
		);
		await vi.waitFor(() =>
			expect(central.sent.some((sent) => sent.call === 'fetchPersonInbox')).toBe(true),
		);
		if (read) {
			expect(document.querySelector(`[data-board-thread="${threadId}"]`)).toBeNull();
			document.querySelector<HTMLButtonElement>('[data-boards-segment="@Mentions"]')?.click();
			const reply = await vi.waitFor(() => {
				const button = document.querySelector<HTMLButtonElement>(
					`[data-inbox-item="${postId}"] button`,
				);
				if (!button) throw new Error('Mention reply not shown');
				return button;
			});
			reply.click();
			expect(openComposer).toHaveBeenCalledWith(
				expect.objectContaining({
					target: expect.objectContaining({ workspaceId: firstOperationId, threadId }),
				}),
			);
			document.querySelector<HTMLButtonElement>('#select-mention')?.click();
		} else {
			const button = await vi.waitFor(() => {
				const row = document.querySelector<HTMLButtonElement>(
					`[data-board-thread="${threadId}"] button`,
				);
				if (!row) throw new Error('Unread thread fallback not shown');
				return row;
			});
			button.click();
		}
		await vi.waitFor(() =>
			expect(document.querySelector(`[data-board-post="${postId}"]`)?.textContent).toContain(
				'Real thread content',
			),
		);
		expect(
			central.sent
				.filter((sent) => sent.call === 'listThreadPosts')
				.map((sent) => sent.body['threadId']),
		).toEqual([threadId]);
	} finally {
		controls.mockRestore();
	}
});

it('G7: Manage-first pagination cannot narrow the complete Boards or shell directory', async () => {
	const workspaceId = (index: number): string =>
		`019a3dce-2000-7000-8000-${(0x100 + index).toString(16).padStart(12, '0')}`;
	const pageSize = 1;
	const ids = Array.from({ length: 3 }, (_, index) => workspaceId(index));
	const entries = ids.map((id, index) =>
		workspaceEntry(id, `Workspace ${String(index)}`, 'activeMember'),
	);
	const lastThreadId = '019a3dce-2000-7000-8000-0000000000f1';
	const central = scriptedCentral({
		reply: (sent) => {
			switch (sent.call) {
				case 'listOrganizationWorkspaces': {
					const after = sent.body['after'];
					const start = after === null ? 0 : ids.findIndex((id) => id === after) + 1;
					const page = entries.slice(start, start + pageSize);
					return {
						kind: 'answer',
						body: {
							workspaces: page,
							next: start + pageSize < entries.length ? ids[start + pageSize - 1] : null,
						},
					};
				}
				case 'listWorkspaceThreads':
					return {
						kind: 'answer',
						body: {
							threads:
								sent.body['workspaceId'] === workspaceId(2)
									? [
											{
												workspaceId: workspaceId(2),
												threadId: lastThreadId,
												title: 'Beyond Manage page two',
												state: 'active',
												postCount: 0,
												lastActivityAtMs: 10,
												lastPostAtMs: null,
												lastPostPreview: null,
												seatedActors: [],
											},
										]
									: [],
							next: null,
						},
					};
				case 'fetchPersonInbox':
					return { kind: 'answer', body: { items: [], next: null } };
				default:
					return overviewDefaultReply(sent);
			}
		},
	});
	openWorkspaces(central, '?tab=manage');
	await vi.waitFor(
		() => expect(document.querySelectorAll('[data-workspace-row]')).toHaveLength(1),
		{ timeout: 5_000 },
	);
	expect(central.sent.filter((sent) => sent.call === 'listOrganizationWorkspaces')).toHaveLength(1);
	chooseTab('Boards & Inbox');
	await vi.waitFor(
		() => expect(document.querySelector(`[data-board-thread="${lastThreadId}"]`)).not.toBeNull(),
		{ timeout: 5_000 },
	);
	const callsBefore = central.sent.filter((sent) => sent.call === 'listWorkspaceThreads').length;
	chooseTab('Manage');
	const loadMore = [...document.querySelectorAll('button')].find(
		(button) => button.textContent?.trim() === 'Load more workspaces',
	);
	expect(loadMore).toBeDefined();
	loadMore?.click();
	await vi.waitFor(
		() => expect(document.querySelectorAll('[data-workspace-row]')).toHaveLength(2),
		{ timeout: 5_000 },
	);
	chooseTab('Boards & Inbox');
	await vi.waitFor(
		() => expect(document.querySelector('[data-workspaces-tabs="boards"]')).not.toBeNull(),
		{ timeout: 5_000 },
	);
	expect(document.querySelector(`[data-board-thread="${lastThreadId}"]`)?.textContent).toContain(
		'Beyond Manage page two',
	);
	expect(central.sent.filter((sent) => sent.call === 'listWorkspaceThreads')).toHaveLength(
		callsBefore,
	);
	expect(document.querySelector('[data-workspaces-tabs="boards"]')?.textContent).toContain(
		'Beyond Manage page two',
	);
});
