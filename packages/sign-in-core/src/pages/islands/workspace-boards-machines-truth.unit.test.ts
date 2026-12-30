// @vitest-environment jsdom
import { defaultScheduler, notifyManager } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import * as location from './agent-surface/use-agent-location';
import * as composeNudge from './live-compose-nudge';
import { organizationId, scriptedCentral } from './organization-admin-test-harness';
import {
	createPersonLinkStore,
	PersonLinkStoreProvider,
	type PersonLinkStore,
} from './person-link-store';
import { WorkspaceBoardsTab } from './workspace-boards-tab';
import { uuid7 } from './workspace-members-test-harness';

const workspaceId = uuid7('a1');
const threadId = uuid7('b1');
const machineId = uuid7('c1');
const cursor = uuid7('d1');
const session = { machineId, sessionId: 'builder-session' };
let root: Root;
let store: PersonLinkStore;
beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	notifyManager.setScheduler(queueMicrotask);
	root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
	await act(async () => root.unmount());
	store.close();
	vi.useRealTimers();
	document.body.replaceChildren();
	notifyManager.setScheduler(defaultScheduler);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

type LinkState = 'connected' | 'offline' | 'denied' | 'unavailable';
async function mountBoard(
	sessionLiveness: 'active' | 'idle',
	state: LinkState,
	directory?: 'cycle' | 'over-cap',
): Promise<{
	readonly card: HTMLButtonElement;
	readonly central: ReturnType<typeof scriptedCentral>;
	readonly latest: () => location.PublishedAgentLocationInput | null | undefined;
	readonly openComposer: composeNudge.ComposeNudgeControls['openComposer'];
	readonly disconnect: () => void;
	readonly refresh: (next: LinkState) => Promise<void>;
}> {
	let current = state;
	let page = 0;
	const central = scriptedCentral({
		reply: ({ call, body }) => {
			if (call === 'fetchPersonInbox') return { kind: 'answer', body: { items: [], next: null } };
			if (call === 'listThreadPosts')
				return { kind: 'answer', body: { posts: [], actors: [], nextCursor: null } };
			if (call === 'listWorkspaceThreads')
				return {
					kind: 'answer',
					body: {
						threads: [
							{
								workspaceId,
								threadId,
								title: 'Release',
								state: 'active',
								postCount: 1,
								lastActivityAtMs: 10,
								lastPostAtMs: 10,
								lastPostPreview: null,
								seatedActors: [
									{
										actorId: uuid7('e1'),
										identity: { kind: 'agentSession', session },
										...session,
										displayName: 'Builder',
										sessionLiveness,
									},
								],
							},
						],
						next: null,
					},
				};
			if (call !== 'listOrganizationMachines') throw new Error('Unexpected call');
			if (current === 'denied') return { kind: 'refuse', reason: { kind: 'notPermitted' } };
			if (current === 'unavailable') return { kind: 'refuse', reason: { kind: 'centralFault' } };
			page += 1;
			if (!directory && body['after'] !== cursor)
				return { kind: 'answer', body: { machines: [], next: cursor } };
			const presence =
				current === 'connected'
					? { kind: 'connected', connectedSinceMillis: 1 }
					: { kind: 'offline', lastSeenAtMillis: 10 };
			return {
				kind: 'answer',
				body: {
					machines: [
						{
							machineId,
							enrollmentId: uuid7('f1'),
							enrollmentGeneration: 1,
							label: 'Desk Mac',
							state: 'active',
							presence,
							createdAtMillis: 1,
							updatedAtMillis: 1,
							allowedWorkspaces: [],
						},
					],
					next:
						directory === 'cycle' && page <= 2
							? cursor
							: directory === 'over-cap' && page <= 20
								? uuid7(page.toString(16))
								: null,
				},
			};
		},
	});
	const openComposer = vi.fn<composeNudge.ComposeNudgeControls['openComposer']>();
	vi.spyOn(composeNudge, 'useComposeNudge').mockReturnValue({
		openComposer,
		lastConfirmedBoardPost: null,
		setBottomSlot: vi.fn(),
	});
	const publication = vi.spyOn(location, 'useAgentLocation');
	store = createPersonLinkStore({ organizationId, ports: central.ports });
	const lookup = Promise.withResolvers<void>();
	const unsubscribe = store.queryClient.getQueryCache().subscribe((event) => {
		if (event.type !== 'updated' || event.query.queryKey[3] !== 'listOrganizationMachines') return;
		if (event.action.type === 'success') lookup.resolve();
		if (event.action.type === 'error') lookup.reject(event.action.error);
	});
	await act(async () =>
		root.render(
			createElement(
				PersonLinkStoreProvider,
				{ value: store },
				createElement(WorkspaceBoardsTab, {
					organizationId,
					ports: central.ports,
					workspaces: [{ workspaceId, name: 'Research' }],
				}),
			),
		),
	);
	try {
		await act(async () => lookup.promise);
	} finally {
		unsubscribe();
	}
	const card = document.querySelector<HTMLButtonElement>('[data-thread-status]');
	if (!card) throw new Error('Missing thread card');
	await act(async () => card.click());
	return {
		card,
		openComposer,
		central,
		latest: () => publication.mock.calls.at(-1)?.[0],
		disconnect: (): void => {
			current = 'offline';
		},
		refresh: async (next: LinkState) => {
			current = next;
			await act(async () =>
				store.queryClient.invalidateQueries({
					queryKey: [
						'central',
						store.getSnapshot().sessionGeneration,
						organizationId,
						'listOrganizationMachines',
					],
				}),
			);
		},
	};
}

it('polls Central after 15 seconds and updates the same card when the Mac disconnects', async () => {
	vi.useFakeTimers();
	const board = await mountBoard('active', 'connected');
	const machineReads = (): number =>
		board.central.sent.filter(({ call }) => call === 'listOrganizationMachines').length;
	expect(board.card.dataset['threadStatus']).toBe('working');
	expect(document.body.textContent).toContain('Desk Mac · Active');
	expect(document.querySelector('[data-board-mac-status="online"]')).not.toBeNull();

	board.disconnect();
	await act(async () => {
		await vi.advanceTimersByTimeAsync(14_999);
	});
	expect(machineReads()).toBe(2);
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1);
	});

	expect(machineReads()).toBe(4);
	expect(document.querySelector('[data-thread-status]')).toBe(board.card);
	expect(board.card.dataset['threadStatus']).toBe('waiting');
	expect(document.body.textContent).toContain('Desk Mac · Offline');
	expect(document.querySelector('[data-board-mac-status="online"]')).toBeNull();
	expect(document.querySelector('[data-board-mac-status="offline"]')?.textContent).toContain(
		'Last seen',
	);
});

it.each([
	['cycle', 2],
	['over-cap', 20],
] as const)('discards incomplete machine pages on %s after %i reads', async (directory, reads) => {
	const board = await mountBoard('active', 'connected', directory);
	expect(board.central.sent.filter(({ call }) => call === 'listOrganizationMachines')).toHaveLength(
		reads,
	);
	expect(
		store.queryClient
			.getQueriesData({
				queryKey: [
					'central',
					store.getSnapshot().sessionGeneration,
					organizationId,
					'listOrganizationMachines',
				],
			})
			.map(([, data]) => data),
	).toEqual([[]]);
	expect(board.card.dataset['threadStatus']).toBe('waiting');
	expect(document.body.textContent).toContain('Status unknown');
});

it('updates the mounted card, inspector, live agents and Nudge after a page-two Mac disconnects', async () => {
	const board = await mountBoard('active', 'connected');
	expect(
		board.central.sent
			.filter((request) => request.call === 'listOrganizationMachines')
			.map((request) => request.body),
	).toMatchObject([{ limit: 100, stateFilter: 'all' }, { after: cursor }]);
	expect(board.card.dataset['threadStatus']).toBe('working');
	expect(board.latest()?.liveAgents?.[0]).toMatchObject({
		machineLabel: 'Desk Mac',
		liveness: 'active',
	});
	expect(document.body.textContent).toContain('Desk Mac · Active');
	await board.refresh('offline');
	expect(document.querySelector('[data-thread-status]')).toBe(board.card);
	expect(board.card.dataset['threadStatus']).toBe('waiting');
	expect(document.body.textContent).toContain('Desk Mac · Offline');
	expect(document.body.textContent).toContain('Last seen');
	expect(board.latest()?.liveAgents?.[0]).toMatchObject({
		machineLabel: 'Desk Mac',
		liveness: 'offline',
	});
	await act(async () =>
		document
			.querySelector<HTMLButtonElement>('[data-seated-agent] button[aria-label^="Nudge"]')
			?.click(),
	);
	expect(board.openComposer).toHaveBeenCalledWith(
		expect.objectContaining({
			target: expect.objectContaining({ machineLabel: 'Desk Mac' }),
			recipientLiveness: 'offline',
		}),
	);
});
it('keeps a connected agent active when Needs you hides its thread', async () => {
	const board = await mountBoard('active', 'connected');
	expect(board.card.dataset['threadStatus']).toBe('working');
	await act(async () => {
		board.latest()?.onViewAction?.({ kind: 'set-filter', filterId: 'threads', value: 'Needs you' });
	});
	expect(board.latest()?.listFilter?.label).toBe('Needs you');
	expect(document.querySelector('[data-thread-status]')).toBeNull();
	expect(board.latest()?.connectedMachineIds?.has(machineId)).toBe(true);
	expect(board.latest()?.liveAgents?.[0]).toMatchObject({ machineId, liveness: 'active' });
});

it('starts offline even with an active seat', async () => {
	const board = await mountBoard('active', 'offline');
	expect(board.card.dataset['threadStatus']).toBe('waiting');
	expect(document.querySelector('[data-board-mac-status="offline"]')?.textContent).toContain(
		'Last seen',
	);
	expect(document.body.textContent).toContain('Desk Mac · Offline');
});

it('keeps a connected idle seat waiting', async () => {
	const board = await mountBoard('idle', 'connected');
	expect(board.card.dataset['threadStatus']).toBe('waiting');
	expect(board.latest()?.liveAgents?.[0]).toMatchObject({
		machineLabel: 'Desk Mac',
		liveness: 'idle',
	});
	expect(document.body.textContent).toContain('Desk Mac · Idle');
});
it.each(['denied', 'unavailable'] as const)(
	'keeps threads and clears stale online state on %s',
	async (state) => {
		const board = await mountBoard('active', 'connected');
		expect(board.card.dataset['threadStatus']).toBe('working');
		await board.refresh(state);
		expect(document.querySelector('[data-thread-status]')?.getAttribute('data-thread-status')).toBe(
			'waiting',
		);
		expect(document.body.textContent).toContain('Status unknown');
		expect(document.querySelector('[data-board-mac-status="online"]')).toBeNull();
	},
);
