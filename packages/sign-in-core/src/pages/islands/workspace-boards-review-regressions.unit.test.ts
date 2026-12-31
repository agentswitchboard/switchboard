// @vitest-environment jsdom
import * as boardsUi from '@agent-collaboration/switchboard-auth-ui/boards';
import { defaultScheduler, notifyManager } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import * as composeNudge from './live-compose-nudge';
import {
	organizationId,
	scriptedCentral,
	type ScriptedCentral,
	type SentCall,
	type ScriptedReply,
} from './organization-admin-test-harness';
import {
	createPersonLinkStore,
	PersonLinkStoreProvider,
	type PersonLinkStore,
} from './person-link-store';
import { WorkspaceBoardsTab } from './workspace-boards-tab';
import { until, settle, uuid7 } from './workspace-members-test-harness';

const alpha = { workspaceId: uuid7('a1'), name: 'Research' };
const beta = { workspaceId: uuid7('a2'), name: 'Docs' };
const threadA = uuid7('b1');
const threadB = uuid7('b2');
const cursor = uuid7('c1');
const signIn = { kind: 'failed', message: 'Sign in again to view this board.' };
let root: Root;
let store: PersonLinkStore;
let spy: ReturnType<typeof vi.spyOn<typeof boardsUi, 'BoardsInboxPanel'>>;

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	notifyManager.setScheduler(queueMicrotask);
	root = createRoot(document.body.appendChild(document.createElement('div')));
	spy = vi.spyOn(boardsUi, 'BoardsInboxPanel');
});
afterEach(async () => {
	await act(async () => root.unmount());
	store.close();
	document.body.replaceChildren();
	notifyManager.setScheduler(defaultScheduler);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
function replyBarrier(): { readonly promise: Promise<void>; readonly resolve: () => void } {
	let release: (() => void) | undefined;
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { promise, resolve: () => release?.() };
}

function panel(): boardsUi.BoardsInboxPanelProps {
	const props = spy.mock.calls.at(-1)?.[0];
	if (!props) throw new Error('Boards not rendered');
	return props;
}

function reply({ call, body }: SentCall, title = 'Original'): ScriptedReply {
	const second = body['after'] !== null;
	const workspaceId =
		body['workspaceId'] === beta.workspaceId ? beta.workspaceId : alpha.workspaceId;
	const threadId = workspaceId === beta.workspaceId ? threadB : threadA;
	const post = {
		workspaceId,
		threadId,
		postId: second ? uuid7('d1') : uuid7('d2'),
		body: second ? 'Deeper' : title,
		authorActorId: cursor,
		authorIdentity: { kind: 'person', personId: cursor },
		createdAtMs: 1,
	};
	if (call === 'fetchPersonInbox')
		return {
			kind: 'answer',
			body: { items: [{ ...post, read: false }], next: second ? null : cursor },
		};
	if (call === 'listThreadPosts')
		return {
			kind: 'answer',
			body: {
				posts: [{ ...post, body: 'Protected', addressees: [] }],
				actors: [],
				nextCursor: null,
			},
		};
	if (call !== 'listWorkspaceThreads') throw new Error('Unexpected read');
	const summary = {
		workspaceId,
		threadId: second ? uuid7('b3') : threadId,
		title: second ? 'Deeper' : title,
		state: 'active',
		postCount: 1,
		lastActivityAtMs: second ? 5 : 10,
		lastPostAtMs: 1,
		lastPostPreview: null,
		seatedActors: [],
	};
	return {
		kind: 'answer',
		body: { threads: [summary], next: second ? null : { threadId, lastActivityAtMs: 10 } },
	};
}

function boards(
	central: ScriptedCentral,
	workspaces = [alpha],
): {
	readonly render: () => Promise<void>;
	readonly confirm: (workspace: typeof alpha, operationId: string) => Promise<void>;
	readonly refresh: (call: string) => Promise<void>;
} {
	store = createPersonLinkStore({ organizationId, ports: central.ports });
	const controls = vi.spyOn(composeNudge, 'useComposeNudge');
	const openComposer = vi.fn<composeNudge.ComposeNudgeControls['openComposer']>();
	controls.mockReturnValue({ openComposer, lastConfirmedBoardPost: null, setBottomSlot: vi.fn() });
	const render = async (): Promise<void> => {
		await act(async () =>
			root.render(
				createElement(
					PersonLinkStoreProvider,
					{ value: store },
					createElement(WorkspaceBoardsTab, { organizationId, ports: central.ports, workspaces }),
				),
			),
		);
	};
	return {
		render,
		confirm: async (workspace, operationId) => {
			controls.mockReturnValue({
				openComposer,
				lastConfirmedBoardPost: {
					workspaceId: workspace.workspaceId,
					threadId: workspace === alpha ? threadA : threadB,
					operationId,
				},
				setBottomSlot: vi.fn(),
			});
			await render();
		},
		refresh: async (call) => {
			await act(async () => {
				void store.queryClient.invalidateQueries({
					queryKey: ['central', store.getSnapshot().sessionGeneration, organizationId, call],
				});
			});
		},
	};
}

it('F7 keeps other mentions and names the denied workspace when paging the fallback inbox', async () => {
	const central = scriptedCentral({
		reply: (request) => {
			if (request.call !== 'fetchPersonInbox') return reply(request);
			const workspaceId = request.body['workspaceId'];
			if (workspaceId === null) return { kind: 'refuse', reason: { kind: 'centralFault' } };
			const research = workspaceId === alpha.workspaceId;
			const more = request.body['after'] !== null;
			if (research && more) return { kind: 'refuse', reason: { kind: 'notPermitted' } };
			const item = {
				workspaceId,
				threadId: research ? threadA : threadB,
				postId: uuid7(research ? 'd2' : more ? 'd1' : 'd3'),
				authorActorId: cursor,
				authorIdentity: { kind: 'person', personId: cursor },
				body: research ? 'Research one' : more ? 'Docs two' : 'Docs one',
				createdAtMs: 1,
				read: false,
			};
			return { kind: 'answer', body: { items: [item], next: more ? null : item.postId } };
		},
	});
	await boards(central, [alpha, beta]).render();
	await until('fallback inbox cursors', () => panel().inboxPagination?.hasMore === true);
	expect(panel().inbox).toMatchObject({
		kind: 'loaded',
		value: [{ markdown: 'Docs one' }, { markdown: 'Research one' }],
	});

	await act(async () => panel().inboxPagination?.onLoadMore());
	await until('fallback pagination settled', () => !panel().inboxPagination?.loadingMore);

	expect(panel().inbox).toMatchObject({
		kind: 'loaded',
		value: [{ markdown: 'Docs one' }, { markdown: 'Research one' }, { markdown: 'Docs two' }],
	});
	expect(panel().inboxFailures).toEqual([
		{
			workspaceId: alpha.workspaceId,
			workspaceName: 'Research',
			message: 'You do not have permission to read this board.',
		},
	]);
	expect(
		central.sent
			.filter(({ call }) => call === 'fetchPersonInbox')
			.map(({ body }) => [body['workspaceId'], body['after']]),
	).toEqual([
		[null, null],
		[alpha.workspaceId, null],
		[beta.workspaceId, null],
		[alpha.workspaceId, uuid7('d2')],
		[beta.workspaceId, uuid7('d3')],
	]);
});

it('V2 keeps a pending thread invalidation when loading page two without a refetch', async () => {
	const central = scriptedCentral({ reply });
	await boards(central).render();
	await until('thread cursor', () => panel().threadsPagination?.hasMore === true);
	const queryKey = [
		'central',
		store.getSnapshot().sessionGeneration,
		organizationId,
		'listWorkspaceThreads',
		{ shape: 'boards-pages', workspaceId: alpha.workspaceId },
	];
	const client = store.queryClient;
	const cache = client.getQueryCache();
	expect(cache.find({ queryKey })?.state.isInvalidated).toBe(false);
	await act(async () => client.invalidateQueries({ queryKey, refetchType: 'none' }));
	expect(cache.find({ queryKey })?.state).toMatchObject({
		isInvalidated: true,
		fetchStatus: 'idle',
	});

	await act(async () => panel().threadsPagination?.onLoadMore());
	await until('thread pagination settled', () => !panel().threadsPagination?.loadingMore);

	expect(panel().threads).toMatchObject({
		kind: 'loaded',
		value: [{ title: 'Original' }, { title: 'Deeper' }],
	});
	expect(cache.find({ queryKey })?.state.isInvalidated).toBe(true);
	expect(
		central.sent
			.filter(({ call }) => call === 'listWorkspaceThreads')
			.map(({ body }) => body['after']),
	).toEqual([null, { threadId: threadA, lastActivityAtMs: 10 }]);
});

it.each(['authorityLapsed', 'sessionProofNotAccepted'] as const)(
	'settles persistent %s without reopening the same reads',
	async (kind) => {
		const openThread = kind === 'authorityLapsed';
		if (!openThread) notifyManager.setScheduler(defaultScheduler);
		const reason = openThread ? { kind, cause: 'expired' } : { kind };
		const limit = openThread ? 4 : 2;
		let refused = 0;
		let lapsed = !openThread;
		// Hold the first excess reply so a regression fails at the bound without a runaway loop.
		const excess = replyBarrier();
		const central = scriptedCentral({
			reply: (request) => {
				if (!lapsed) return reply(request);
				refused += 1;
				return { kind: 'refuse', reason };
			},
			holdReply: () => (refused > limit ? excess.promise : undefined),
		});
		const view = boards(central, openThread ? [alpha, beta] : [alpha]);
		let opened = 0;
		await view.render();
		if (openThread) {
			await act(async () => {
				const key = [
					'central',
					store.getSnapshot().sessionGeneration,
					organizationId,
					'fetchPersonInbox',
				];
				await store.queryClient.getQueryCache().find({ queryKey: key, exact: false })?.promise;
			});
			await until(
				'threads and inbox',
				() => panel().threads.kind === 'loaded' && panel().inbox.kind === 'loaded',
			);
			await act(async () => panel().onSelectThread(threadA));
			await until('protected post', () => document.body.textContent.includes('Protected'));
			opened = central.linksOpened();
			lapsed = true;
			await view.refresh('listThreadPosts');
		}
		await until(
			'refusal or excess reads',
			() =>
				refused > limit ||
				(panel().threads.kind === 'failed' &&
					panel().inbox.kind === 'failed' &&
					(!openThread || panel().threadPosts?.kind === 'failed') &&
					store.queryClient.isFetching() === 0),
		);
		await settle();
		expect(refused).toBeGreaterThan(0);
		expect(refused, central.sent.map((request) => request.call).join(',')).toBeLessThanOrEqual(
			limit,
		);
		expect(central.linksOpened() - opened).toBeLessThanOrEqual(limit);
		expect(panel().threads).toMatchObject(signIn);
		expect(panel().inbox).toMatchObject(signIn);
		if (openThread) expect(panel().threadPosts).toMatchObject(signIn);
		expect(document.body.textContent).toContain(signIn.message);
		expect(document.body.textContent).not.toContain('Protected');
	},
);

it.each([
	'confirmation',
	'invalidation',
	'inbox invalidation',
	'threads page first',
	'inbox page first',
])('keeps both pages on overlap: %s', async (mode) => {
	const inbox = mode.startsWith('inbox');
	const call = inbox ? 'fetchPersonInbox' : 'listWorkspaceThreads';
	const pageFirst = mode.endsWith('page first');
	const held = replyBarrier();
	let refreshing = false;
	const central = scriptedCentral({
		reply: (request) => reply(request, refreshing ? 'Updated' : 'Original'),
		holdReply: (request) => (refreshing && request.call === call ? held.promise : undefined),
	});
	const view = boards(central);
	await view.render();
	const pagination = (): boardsUi.LoadMorePaginationProps | undefined =>
		inbox ? panel().inboxPagination : panel().threadsPagination;
	await until('page one', () => pagination()?.hasMore === true);
	const more = async (): Promise<void> => {
		await act(async () => pagination()?.onLoadMore());
	};
	const refresh = (): Promise<void> =>
		mode === 'confirmation' ? view.confirm(alpha, uuid7('e1')) : view.refresh(call);
	refreshing = true;
	await (pageFirst ? more() : refresh());
	const calls = (): readonly SentCall[] => central.sent.filter((request) => request.call === call);
	await until('pending first read', () => calls().length === 2);
	await (pageFirst ? refresh() : more());
	expect(pagination()?.loadingMore).toBe(true);
	await act(async () => held.resolve());
	await until(
		'both reads completed',
		() =>
			calls().length === 3 && !pagination()?.loadingMore && store.queryClient.isFetching() === 0,
	);
	if (inbox)
		expect(panel().inbox).toMatchObject({
			value: [{ markdown: 'Updated' }, { markdown: 'Deeper' }],
		});
	else
		expect(panel().threads).toMatchObject({ value: [{ title: 'Updated' }, { title: 'Deeper' }] });
	expect(pagination()).toBeUndefined();
	expect(panel().workspaceFailures).toEqual([]);
});

it.each(['different', 'same'])('isolates two quick confirmations (%s workspace)', async (mode) => {
	const first = replyBarrier();
	const second = replyBarrier();
	let phase = 'Original';
	const central = scriptedCentral({
		reply: (request) => reply(request, phase),
		holdReply: ({ call }) =>
			call !== 'listWorkspaceThreads'
				? undefined
				: phase === 'First'
					? first.promise
					: phase === 'Second'
						? second.promise
						: undefined,
	});
	const view = boards(central, [alpha, beta]);
	await view.render();
	await until('initial inbox', () => panel().inbox.kind === 'loaded');
	phase = 'First';
	await view.confirm(alpha, uuid7('e1'));
	await until('first refresh pending', () => central.sent.length === 4);
	phase = 'Second';
	await view.confirm(mode === 'same' ? alpha : beta, uuid7('e2'));
	await act(async () => first.resolve());
	await until('second refresh pending', () => central.sent.length === 5);
	expect(panel().workspaceFailures).toEqual([]);
	await act(async () => second.resolve());
	expect(panel().workspaceFailures).toEqual([]);
	const threads = panel().threads;
	if (threads.kind !== 'loaded') throw new Error('Missing threads');
	expect(threads.value.find((thread) => thread.threadId === threadA)?.title).toBe(
		mode === 'same' ? 'Second' : 'First',
	);
	expect(threads.value.find((thread) => thread.threadId === threadB)?.title).toBe(
		mode === 'same' ? 'Original' : 'Second',
	);
});

it.each(['refresh', 'page'])(
	'keeps the refreshed post and its continuation when the %s starts first',
	async (first) => {
		const held = replyBarrier();
		let refreshing = false;
		const central = scriptedCentral({
			reply: (request) => {
				if (request.call !== 'listThreadPosts') return reply(request);
				const deeper = request.body['cursor'] === cursor;
				const post = {
					workspaceId: alpha.workspaceId,
					threadId: threadA,
					postId: deeper ? uuid7('f2') : uuid7('f1'),
					authorActorId: cursor,
					authorIdentity: { kind: 'person', personId: cursor },
					body: deeper ? 'Follow-up' : refreshing ? 'Revised' : 'Initial',
					createdAtMs: deeper ? 2 : 1,
					addressees: [],
				};
				return {
					kind: 'answer',
					body: { posts: [post], actors: [], nextCursor: deeper ? null : cursor },
				};
			},
			holdReply: ({ call }) =>
				refreshing && call === 'listThreadPosts' ? held.promise : undefined,
		});
		const view = boards(central);
		await view.render();
		await until('initial inbox', () => panel().inbox.kind === 'loaded');
		await act(async () => panel().onSelectThread(threadA));
		await until('continuation available', () => panel().threadPostsPagination?.hasMore === true);
		const more = async (): Promise<void> => {
			await act(async () => panel().threadPostsPagination?.onLoadMore());
		};
		const refresh = (): Promise<void> => view.refresh('listThreadPosts');
		refreshing = true;
		await (first === 'refresh' ? refresh() : more());
		await until('held post read', () => central.sent.length === 4);
		await (first === 'refresh' ? more() : refresh());
		expect(panel().threadPostsPagination?.loadingMore).toBe(true);
		await act(async () => held.resolve());
		await until(
			'post reads settled',
			() =>
				central.sent.length === 5 &&
				store.queryClient.isFetching() === 0 &&
				!panel().threadPostsPagination?.loadingMore,
		);
		expect(panel().threadPosts).toMatchObject({
			value: [{ markdown: 'Revised' }, { markdown: 'Follow-up' }],
		});
		expect(panel().threadPostsPagination).toBeUndefined();
	},
);
