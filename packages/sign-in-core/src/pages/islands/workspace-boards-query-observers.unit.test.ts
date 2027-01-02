// @vitest-environment jsdom
import * as boardsUi from '@agent-collaboration/switchboard-auth-ui/boards';
import { defaultScheduler, notifyManager } from '@tanstack/react-query';
import { act, createElement, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	firstOperationId as workspaceId,
	organizationId,
	scriptedCentral,
	type SentCall,
	type ScriptedReply,
} from './organization-admin-test-harness';
import {
	createPersonLinkStore,
	PersonLinkStoreProvider,
	type PersonLinkStore,
} from './person-link-store';
import { createBoardQueries } from './workspace-boards-query-helpers';
import { WorkspaceBoardsTab } from './workspace-boards-tab';
import { until } from './workspace-members-test-harness';

const threadId = '019a3dce-2000-7000-8000-0000000000b1';
const postId = '019a3dce-2000-7000-8000-0000000000b2';
const otherId = '019a3dce-2000-7000-8000-0000000000b3';
const workspaces = [{ workspaceId, name: 'Research' }];
let root: Root;
let store: PersonLinkStore;
let panelSpy: ReturnType<typeof vi.spyOn<typeof boardsUi, 'BoardsInboxPanel'>>;

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	notifyManager.setScheduler(queueMicrotask);
	root = createRoot(document.body.appendChild(document.createElement('div')));
	panelSpy = vi.spyOn(boardsUi, 'BoardsInboxPanel');
});
afterEach(async () => {
	await act(async () => root.unmount());
	store.close();
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	notifyManager.setScheduler(defaultScheduler);
});

function panel(): boardsUi.BoardsInboxPanelProps {
	const props = panelSpy.mock.calls.at(-1)?.[0];
	if (!props) throw new Error('Missing Boards panel');
	return props;
}

function answer({ call, body }: SentCall, title = 'Original'): ScriptedReply {
	const post = {
		workspaceId,
		threadId,
		postId,
		authorActorId: otherId,
		authorIdentity: { kind: 'person', personId: otherId },
		body: title + ' body',
		createdAtMs: 10,
	};
	if (call === 'listWorkspaceThreads')
		return {
			kind: 'answer',
			body: {
				threads:
					body['workspaceId'] === workspaceId
						? [
								{
									workspaceId,
									threadId,
									title,
									state: 'active',
									postCount: 1,
									lastActivityAtMs: 10,
									lastPostAtMs: 10,
									lastPostPreview: null,
									seatedActors: [],
								},
							]
						: [],
				next: null,
			},
		};
	if (call === 'fetchPersonInbox')
		return {
			kind: 'answer',
			body: { items: body['workspaceId'] === otherId ? [] : [{ ...post, read: true }], next: null },
		};
	if (call === 'listThreadPosts')
		return {
			kind: 'answer',
			body: { posts: [{ ...post, addressees: [] }], actors: [], nextCursor: null },
		};
	throw new Error('Unexpected call ' + call);
}

async function mount(
	reply: (request: SentCall) => ScriptedReply,
	initial = workspaces,
): Promise<{
	readonly central: ReturnType<typeof scriptedCentral>;
	readonly render: (choices?: typeof workspaces) => Promise<void>;
	readonly prefix: readonly (string | number)[];
}> {
	const central = scriptedCentral({ reply });
	store = createPersonLinkStore({ organizationId, ports: central.ports });
	const prefix = ['central', store.getSnapshot().sessionGeneration, organizationId];
	async function render(choices = workspaces): Promise<void> {
		await act(async () =>
			root.render(
				createElement(
					PersonLinkStoreProvider,
					{ value: store },
					createElement(WorkspaceBoardsTab, {
						organizationId,
						ports: central.ports,
						workspaces: choices,
					}),
				),
			),
		);
	}
	await render(initial);
	await until('initial inbox', () => panel().inbox.kind === 'loaded');
	return { central, render, prefix };
}

it('queues the inbox before the first loaded thread commit and updates seated authors without another inbox read', async () => {
	const session = { machineId: otherId, sessionId: 'builder-session' };
	const agentIdentity = { kind: 'agentSession', session };
	const personIdentity = { kind: 'person', personId: postId };
	const mention = { workspaceId, threadId, body: 'Ready for review', createdAtMs: 10, read: false };
	let refreshed = false;

	// Use the browser's Query notification order and hold the inbox reply until
	// the first commit with threads. The test observes sends, not settled data.
	notifyManager.setScheduler(defaultScheduler);
	const inboxReply = Promise.withResolvers<void>();
	const central = scriptedCentral({
		holdReply: ({ call }) => (call === 'fetchPersonInbox' ? inboxReply.promise : undefined),
		reply: ({ call }) => {
			if (call === 'listOrganizationMachines')
				return { kind: 'answer', body: { machines: [], next: null } };
			if (call === 'fetchPersonInbox')
				return {
					kind: 'answer',
					body: {
						items: [
							{ ...mention, postId, authorActorId: otherId, authorIdentity: agentIdentity },
							{
								...mention,
								postId: otherId,
								authorActorId: postId,
								authorIdentity: personIdentity,
							},
						],
						next: null,
					},
				};
			if (call !== 'listWorkspaceThreads') throw new Error('Unexpected read');
			return {
				kind: 'answer',
				body: {
					threads: [
						{
							workspaceId,
							threadId,
							title: 'Release checklist',
							state: 'active',
							postCount: 2,
							lastActivityAtMs: 10,
							lastPostAtMs: 10,
							lastPostPreview: null,
							seatedActors: [
								{
									actorId: otherId,
									identity: agentIdentity,
									...session,
									displayName: refreshed ? 'Reviewer' : 'Builder',
									sessionLiveness: refreshed ? 'active' : 'idle',
								},
								{
									actorId: postId,
									identity: personIdentity,
									machineId: null,
									sessionId: null,
									displayName: 'Robin',
									sessionLiveness: 'offline',
								},
							],
						},
					],
					next: null,
				},
			};
		},
	});
	store = createPersonLinkStore({ organizationId, ports: central.ports });
	let firstLoadedCalls: readonly string[] | undefined;
	const firstLoaded = Promise.withResolvers<void>();
	const inboxLoaded = Promise.withResolvers<void>();
	const freshSeats = Promise.withResolvers<void>();
	function recordCommit(): void {
		const current = panel();
		if (current.threads.kind === 'loaded') {
			firstLoadedCalls ??= central.sent.map(({ call }) => call);
			firstLoaded.resolve();
			if (current.threads.value[0]?.seatedActors[0]?.displayName === 'Reviewer')
				freshSeats.resolve();
		}
		if (current.inbox.kind === 'loaded') inboxLoaded.resolve();
	}
	await act(async () =>
		root.render(
			createElement(
				PersonLinkStoreProvider,
				{ value: store },
				createElement(
					Profiler,
					{ id: 'boards', onRender: recordCommit },
					createElement(WorkspaceBoardsTab, { organizationId, workspaces, ports: central.ports }),
				),
			),
		),
	);
	await act(async () => firstLoaded.promise);
	expect(firstLoadedCalls).toEqual(['listWorkspaceThreads', 'fetchPersonInbox']);
	expect(panel().inbox.kind).toBe('loading');
	await act(async () => {
		inboxReply.resolve();
		await inboxLoaded.promise;
	});
	expect(panel().inbox).toMatchObject({
		value: [
			{ author: { kind: 'agentSession', label: 'Builder', liveness: 'idle' } },
			{ author: { kind: 'person', label: 'Robin' } },
		],
	});

	refreshed = true;
	await act(async () => {
		await store.queryClient.invalidateQueries({
			queryKey: [
				'central',
				store.getSnapshot().sessionGeneration,
				organizationId,
				'listWorkspaceThreads',
			],
		});
		await freshSeats.promise;
	});
	expect(panel().inbox).toMatchObject({
		value: [
			{ author: { kind: 'agentSession', label: 'Reviewer', liveness: 'active' } },
			{ author: { kind: 'person', label: 'Robin' } },
		],
	});
	expect(central.sent.map(({ call }) => call)).toEqual([
		'listWorkspaceThreads',
		'fetchPersonInbox',
		'listOrganizationMachines',
		'listWorkspaceThreads',
	]);
});

it('reuses the shared thread list and inbox across a fresh SPA remount, projecting current workspace names and visibility', async () => {
	const { central, render } = await mount(answer);
	expect(central.sent.map(({ call }) => call)).toEqual([
		'listWorkspaceThreads',
		'fetchPersonInbox',
	]);
	await act(async () => root.render(null));
	expect(central.linksClosed).toEqual([]);
	const before = panelSpy.mock.calls.length;
	await render([{ workspaceId, name: 'Renamed' }]);
	expect(panelSpy.mock.calls[before]?.[0].threads).toMatchObject({
		kind: 'loaded',
		value: [{ title: 'Original' }],
	});
	expect(panelSpy.mock.calls[before]?.[0].inbox).toMatchObject({
		kind: 'loaded',
		value: [{ markdown: 'Original body' }],
	});
	expect(panel().threads).toMatchObject({
		kind: 'loaded',
		value: [{ workspaceName: 'Renamed', title: 'Original' }],
	});
	expect(panel().inbox).toMatchObject({
		kind: 'loaded',
		value: [{ workspaceName: 'Renamed', threadTitle: 'Original' }],
	});
	await render([]);
	expect(panel().threads).toEqual({ kind: 'loaded', value: [] });
	expect(panel().inbox).toEqual({ kind: 'loaded', value: [] });
	expect(central.sent).toHaveLength(2);
});

it('refreshes each mounted observer through its Central prefix and updates the inbox title from live threads', async () => {
	let title = 'Original';
	const { central, prefix } = await mount((request) => answer(request, title));
	await act(async () => panel().onSelectThread(threadId));
	await until('posts', () => panel().threadPosts?.kind === 'loaded');
	title = 'Updated';
	async function invalidate(call: string): Promise<void> {
		await act(async () => store.queryClient.invalidateQueries({ queryKey: [...prefix, call] }));
	}
	await invalidate('listWorkspaceThreads');
	expect(panel().threads).toMatchObject({ value: [{ title }] });
	expect(panel().inbox).toMatchObject({
		value: [{ threadTitle: title, markdown: 'Original body' }],
	});
	await invalidate('fetchPersonInbox');
	expect(panel().inbox).toMatchObject({ value: [{ markdown: 'Updated body' }] });
	await invalidate('listThreadPosts');
	expect(document.querySelector('[data-board-post]')?.textContent).toContain('Updated body');
	expect(central.sent.slice(3).map(({ call }) => call)).toEqual([
		'listWorkspaceThreads',
		'fetchPersonInbox',
		'listThreadPosts',
	]);
});

it.each(['listWorkspaceThreads', 'fetchPersonInbox', 'listThreadPosts'])(
	'evicts protected %s data on refusal and keeps it out of the panel',
	async (call) => {
		let refused = false;
		const { prefix } = await mount((request) =>
			refused && request.call === call
				? { kind: 'refuse', reason: { kind: 'notPermitted' } }
				: answer(request),
		);
		if (call === 'listThreadPosts') await act(async () => panel().onSelectThread(threadId));
		const params = {
			shape: 'boards-pages',
			...(call === 'fetchPersonInbox' ? {} : { workspaceId }),
			...(call === 'listThreadPosts' ? { threadId } : {}),
		};
		const queryKey = [...prefix, call, params];
		expect(store.queryClient.getQueryData(queryKey)).toBeDefined();
		const sibling = [...prefix, call, { ...params, shape: 'other-reader' }];
		store.queryClient.setQueryData(sibling, 'same protected resource');
		refused = true;
		await act(async () => store.queryClient.invalidateQueries({ queryKey }));
		expect(store.queryClient.getQueryData(queryKey)).toBeUndefined();
		expect(store.queryClient.getQueryData(sibling)).toBeUndefined();
		const result =
			call === 'listWorkspaceThreads'
				? panel().threads
				: call === 'fetchPersonInbox'
					? panel().inbox
					: panel().threadPosts;
		expect(result).toMatchObject({
			kind: 'failed',
			message: 'You do not have permission to read this board.',
		});
	},
);

it('recovers the aggregate centralFault via both workspace reads on each inbox invalidation', async () => {
	const { central, prefix } = await mount(
		(request) =>
			request.call === 'fetchPersonInbox' && request.body['workspaceId'] === null
				? { kind: 'refuse', reason: { kind: 'centralFault' } }
				: answer(request),
		[...workspaces, { workspaceId: otherId, name: 'Docs' }],
	);
	await act(async () =>
		store.queryClient.invalidateQueries({ queryKey: [...prefix, 'fetchPersonInbox'] }),
	);
	expect(
		central.sent
			.filter(({ call }) => call === 'fetchPersonInbox')
			.map(({ body }) => body['workspaceId']),
	).toEqual([null, workspaceId, otherId, null, workspaceId, otherId]);
	expect(panel().inbox).toMatchObject({ kind: 'loaded', value: [{ markdown: 'Original body' }] });
});

it('evicts the oldest of 51 cached threads without evicting another session', async () => {
	const { prefix } = await mount(answer);
	const client = store.queryClient;
	const key = (index: number): readonly unknown[] => [
		...prefix,
		'listThreadPosts',
		{ shape: 'boards-pages', workspaceId, threadId: String(index) },
	];
	const other = [
		'central',
		-1,
		organizationId,
		'listThreadPosts',
		{ shape: 'boards-pages', workspaceId, threadId },
	];
	const empty = { posts: [], nextCursor: null, lastFetchedCursor: null };
	client.setQueryData(other, empty, { updatedAt: 1 });
	for (let index = 0; index < 50; index += 1)
		client.setQueryData(key(index), empty, { updatedAt: index + 2 });
	await act(async () => panel().onSelectThread(threadId));
	await until('new thread', () => panel().threadPosts?.kind === 'loaded');
	expect(client.getQueryData(key(0))).toBeUndefined();
	expect(client.getQueryData(key(1))).toEqual(empty);
	expect(client.getQueryData(other)).toEqual(empty);
	expect(
		client
			.getQueriesData({ queryKey: [...prefix, 'listThreadPosts'] })
			.filter(([, value]) => value !== undefined),
	).toHaveLength(50);
});

it.each(['listWorkspaceThreads', 'fetchPersonInbox', 'listThreadPosts'])(
	'a refused %s continuation clears protected pages without a new page-one request',
	async (call) => {
		const { central, prefix } = await mount((request) => {
			if (request.call !== call) return answer(request);
			const { body } = request;
			if (body['after'] || body['cursor'])
				return { kind: 'refuse', reason: { kind: 'notPermitted' } };
			const initial = answer(request);
			if (initial.kind !== 'answer' || typeof initial.body !== 'object')
				throw new Error('Missing page');
			const continuation =
				call === 'listThreadPosts'
					? { nextCursor: otherId }
					: { next: call === 'fetchPersonInbox' ? otherId : { lastActivityAtMs: 10, threadId } };
			return { kind: 'answer', body: { ...initial.body, ...continuation } };
		});
		if (call === 'listThreadPosts') await act(async () => panel().onSelectThread(threadId));
		const more =
			call === 'listWorkspaceThreads'
				? panel().threadsPagination
				: call === 'fetchPersonInbox'
					? panel().inboxPagination
					: panel().threadPostsPagination;
		expect(more?.hasMore).toBe(true);
		await act(async () => more?.onLoadMore());
		expect(central.sent.filter((request) => request.call === call)).toHaveLength(2);
		expect(
			store.queryClient
				.getQueriesData({ queryKey: [...prefix, call] })
				.filter(([, value]) => value !== undefined),
		).toEqual([]);
		const visible =
			call === 'listWorkspaceThreads'
				? panel().threads
				: call === 'fetchPersonInbox'
					? panel().inbox
					: panel().threadPosts;
		expect(visible?.kind).toBe('failed');
	},
);

it('invalidates only the first page and preserves a loaded second page and its remaining cursor', async () => {
	const first = { lastActivityAtMs: 10, threadId };
	const second = { lastActivityAtMs: 5, threadId: otherId };
	let title = 'Original';
	const { central, prefix } = await mount((request) => {
		if (request.call !== 'listWorkspaceThreads') return answer(request);
		const after = request.body['after'];
		if (
			after !== null &&
			typeof after === 'object' &&
			'threadId' in after &&
			after.threadId === otherId
		)
			return { kind: 'answer', body: { threads: [], next: null } };
		const current = after === null ? first : second;
		return {
			kind: 'answer',
			body: {
				threads: [
					{
						workspaceId,
						...current,
						title: after === null ? title : 'Second',
						state: 'active',
						postCount: 1,
						lastPostAtMs: current.lastActivityAtMs,
						lastPostPreview: null,
						seatedActors: [],
					},
				],
				next: current,
			},
		};
	});
	await act(async () => panel().threadsPagination?.onLoadMore());
	expect(panel().threads).toMatchObject({ value: [{ title: 'Original' }, { title: 'Second' }] });
	title = 'Refreshed';
	await act(async () =>
		store.queryClient.invalidateQueries({ queryKey: [...prefix, 'listWorkspaceThreads'] }),
	);
	expect(panel().threads).toMatchObject({ value: [{ title: 'Refreshed' }, { title: 'Second' }] });
	await act(async () => panel().threadsPagination?.onLoadMore());
	expect(
		central.sent
			.filter(({ call }) => call === 'listWorkspaceThreads')
			.map(({ body }) => body['after']),
	).toEqual([null, first, null, second]);
	expect(panel().threadsPagination).toBeUndefined();
});

it('refreshes inbox page one without losing the deeper mention or its continuation', async () => {
	const mention = {
		workspaceId,
		threadId,
		authorActorId: otherId,
		authorIdentity: { kind: 'person', personId: otherId },
		createdAtMs: 10,
		read: false,
	};
	let title = 'Opening';
	const { central, prefix } = await mount((request) => {
		if (request.call !== 'fetchPersonInbox') return answer(request);
		const after = request.body['after'];
		if (after === postId) return { kind: 'answer', body: { items: [], next: null } };
		const first = after === null;
		const item = {
			...mention,
			postId: first ? otherId : postId,
			body: first ? title : 'Deeper mention',
		};
		return { kind: 'answer', body: { items: [item], next: first ? otherId : postId } };
	});
	await act(async () => panel().inboxPagination?.onLoadMore());
	expect(panel().inbox).toMatchObject({
		value: [{ markdown: 'Opening' }, { markdown: 'Deeper mention' }],
	});

	title = 'Updated';
	await act(async () =>
		store.queryClient.invalidateQueries({ queryKey: [...prefix, 'fetchPersonInbox'] }),
	);
	expect(panel().inbox).toMatchObject({
		value: [{ markdown: 'Updated' }, { markdown: 'Deeper mention' }],
	});
	expect(panel().inboxPagination?.hasMore).toBe(true);
	await act(async () => panel().inboxPagination?.onLoadMore());
	expect(
		central.sent.filter(({ call }) => call === 'fetchPersonInbox').map(({ body }) => body['after']),
	).toEqual([null, otherId, null, postId]);
	expect(panel().inboxPagination).toBeUndefined();
});

it('reuses fresh Boards data and renders the cache before refreshing at 15 seconds', async () => {
	const start = 2_000_000_000_000;
	const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
	let title = 'Cached';
	const { central, render } = await mount((request) => answer(request, title));
	const reads = ['listWorkspaceThreads', 'fetchPersonInbox'];
	await act(async () => root.render(null));
	clock.mockReturnValue(start + 14_999);
	await render();
	expect(central.sent.map(({ call }) => call)).toEqual(reads);

	await act(async () => root.render(null));
	title = 'Fresh';
	clock.mockReturnValue(start + 15_000);
	const before = panelSpy.mock.calls.length;
	await render();
	const first = panelSpy.mock.calls[before]?.[0];
	expect(first?.threads).toMatchObject({ kind: 'loaded', value: [{ title: 'Cached' }] });
	expect(first?.inbox).toMatchObject({ kind: 'loaded', value: [{ markdown: 'Cached body' }] });
	expect(central.sent.map(({ call }) => call)).toEqual([...reads, ...reads]);
	expect(panel().threads).toMatchObject({ value: [{ title: 'Fresh' }] });
	expect(panel().inbox).toMatchObject({ value: [{ markdown: 'Fresh body' }] });
});

it('pins the Central read policy and freshness of all three Boards observers', () => {
	const central = scriptedCentral({ reply: answer });
	store = createPersonLinkStore({ organizationId, ports: central.ports });
	const queries = createBoardQueries(store, central.ports.nextId);
	const options = {
		retry: false,
		networkMode: 'always',
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		gcTime: 300_000,
		staleTime: 15_000,
	};
	expect(queries.threads({ workspaceId, name: 'Research' })).toMatchObject(options);
	expect(queries.inbox({ workspaces, threads: [], seatedActors: [] })).toMatchObject(options);
	expect(queries.posts({ workspaceId, threadId })).toMatchObject({ ...options, staleTime: 0 });
});

it('handles centralChanged boards and inbox notices live through PersonLinkStore while preserving deeper pages and selection', async () => {
	const firstCursor = { lastActivityAtMs: 20, threadId };
	const secondCursor = { lastActivityAtMs: 10, threadId: otherId };
	let boardVersion = 1;
	let inboxVersion = 1;
	const sockets: { receive: (text: string) => void }[] = [];

	const callFrameSchema = z.object({
		correlationId: z.string(),
		request: z.object({
			call: z.string(),
			envelope: z.object({
				target: z.string(),
				body: z.record(z.string(), z.unknown()),
			}),
		}),
	});
	class LiveBoardSocket extends EventTarget {
		readyState = 1;
		send(text: string): void {
			const parsed: unknown = JSON.parse(text);
			if (z.object({ kind: z.literal('subscribeChanges') }).safeParse(parsed).success) {
				this.receive(
					JSON.stringify({
						kind: 'changesSubscribed',
						topics: ['approvals', 'machines', 'boards', 'inbox', 'workspaces'],
					}),
				);
				return;
			}
			const frame = callFrameSchema.safeParse(parsed);
			if (!frame.success) return;
			const req = frame.data;
			const { call, envelope } = req.request;
			let body: unknown;
			if (call === 'listWorkspaceThreads') {
				const isPage2 = envelope.body['after'] !== null && envelope.body['after'] !== undefined;
				body = {
					threads: [
						{
							workspaceId,
							threadId: isPage2 ? otherId : threadId,
							title: isPage2 ? 'Deeper thread' : `Board v${boardVersion}`,
							state: 'active',
							postCount: boardVersion,
							lastActivityAtMs: isPage2 ? 10 : 20,
							lastPostAtMs: isPage2 ? 10 : 20,
							lastPostPreview: null,
							seatedActors: [],
						},
					],
					next: isPage2 ? null : firstCursor,
				};
			} else if (call === 'listThreadPosts') {
				body = {
					posts: [
						{
							workspaceId,
							threadId,
							postId,
							authorActorId: otherId,
							authorIdentity: { kind: 'person', personId: otherId },
							body: `Post v${boardVersion}`,
							createdAtMs: 20,
							addressees: [],
						},
					],
					actors: [],
					nextCursor: null,
				};
			} else if (call === 'fetchPersonInbox') {
				const isPage2 = envelope.body['after'] !== null && envelope.body['after'] !== undefined;
				body = {
					items: [
						{
							workspaceId,
							threadId,
							postId: isPage2 ? postId : otherId,
							authorActorId: otherId,
							authorIdentity: { kind: 'person', personId: otherId },
							body: isPage2 ? 'Deeper inbox' : `Inbox v${inboxVersion}`,
							createdAtMs: isPage2 ? 5 : 20,
							read: false,
						},
					],
					next: isPage2 ? null : otherId,
				};
			} else {
				throw new Error('Unexpected call ' + call);
			}
			queueMicrotask(() => {
				this.receive(
					JSON.stringify({
						kind: 'centralCallReply',
						correlationId: req.correlationId,
						result: {
							kind: 'answered',
							reply: { call, envelope: { target: envelope.target, body } },
						},
					}),
				);
			});
		}
		close(): void {
			this.readyState = 3;
		}
		receive(text: string): void {
			this.dispatchEvent(new MessageEvent('message', { data: text }));
		}
	}

	let idSeq = 0x500;
	const { openBrowserPersonLink } = await import('./browser-person-link');
	store = createPersonLinkStore({
		organizationId,
		ports: {
			nextId: () => `019a3dce-2000-7000-8000-${(++idSeq).toString(16).padStart(12, '0')}`,
			openPersonLink: (orgId) =>
				openBrowserPersonLink({
					organizationId: orgId,
					ports: {
						fetch: async () =>
							Response.json({
								token: 'live-token',
								url: `ws://127.0.0.1:9/v1/organizations/${orgId}/ws/web`,
							}),
						WebSocket: class extends LiveBoardSocket {
							constructor() {
								super();
								sockets.push(this);
								queueMicrotask(() => this.dispatchEvent(new Event('open')));
							}
						},
					},
				}),
		},
	});

	await act(async () =>
		root.render(
			createElement(
				PersonLinkStoreProvider,
				{ value: store },
				createElement(WorkspaceBoardsTab, {
					organizationId,
					ports: {
						nextId: () => `019a3dce-2000-7000-8000-${(++idSeq).toString(16).padStart(12, '0')}`,
						openPersonLink: async () => ({ kind: 'not-opened' }),
					},
					workspaces,
				}),
			),
		),
	);
	await until(
		'initial boards loaded',
		() => panel().threads.kind === 'loaded' && panel().inbox.kind === 'loaded',
	);
	await act(async () => panel().threadsPagination?.onLoadMore());
	await act(async () => panel().inboxPagination?.onLoadMore());
	await act(async () => panel().onSelectThread(threadId));
	await until('selected thread posts loaded', () => panel().threadPosts?.kind === 'loaded');
	expect(panel().threads).toMatchObject({
		value: [{ title: 'Board v1' }, { title: 'Deeper thread' }],
	});
	expect(panel().inbox).toMatchObject({
		value: [{ markdown: 'Inbox v1' }, { markdown: 'Deeper inbox' }],
	});

	// Control: changing server data without a notice does not update the page.
	boardVersion = 2;
	inboxVersion = 2;
	await act(async () => {
		await Promise.resolve();
	});
	expect(panel().threads).toMatchObject({
		value: [{ title: 'Board v1' }, { title: 'Deeper thread' }],
	});
	expect(panel().inbox).toMatchObject({
		value: [{ markdown: 'Inbox v1' }, { markdown: 'Deeper inbox' }],
	});

	// A `boards` notice updates threads & open thread posts, preserving deeper page & selection, without touching inbox body.
	const liveSocket = sockets[0];
	if (!liveSocket) throw new Error('Missing live socket');
	await act(async () => {
		liveSocket.receive(JSON.stringify({ kind: 'centralChanged', topics: ['boards'] }));
	});
	await until(
		'boards refreshed live',
		() =>
			panel().threads.kind === 'loaded' &&
			panel().threads.value[0]?.title === 'Board v2' &&
			panel().threadPosts?.kind === 'loaded' &&
			panel().threadPosts.value[0]?.markdown === 'Post v2',
	);
	expect(panel().selectedThreadId).toBe(threadId);
	expect(panel().threads).toMatchObject({
		value: [{ title: 'Board v2' }, { title: 'Deeper thread' }],
	});
	expect(panel().inbox).toMatchObject({
		value: [{ markdown: 'Inbox v1' }, { markdown: 'Deeper inbox' }],
	});

	// An `inbox` notice updates inbox while preserving deeper inbox page.
	await act(async () => {
		liveSocket.receive(JSON.stringify({ kind: 'centralChanged', topics: ['inbox'] }));
	});
	await until(
		'inbox refreshed live',
		() => panel().inbox.kind === 'loaded' && panel().inbox.value[0]?.markdown === 'Inbox v2',
	);
	expect(panel().inbox).toMatchObject({
		value: [{ markdown: 'Inbox v2' }, { markdown: 'Deeper inbox' }],
	});
	void secondCursor;
});
