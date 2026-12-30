// @vitest-environment jsdom
import * as boardsUi from '@agent-collaboration/switchboard-auth-ui/boards';
import { notifyManager, defaultScheduler } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { scriptedBoardCentral, type BoardCentralScript } from './board-central-test-harness';
import * as composeNudge from './live-compose-nudge';
import { organizationId, firstOperationId } from './organization-admin-test-harness';
import { WorkspaceBoardsTab } from './workspace-boards-tab';
import { until } from './workspace-members-test-harness';

const workspaceId = firstOperationId;
const threadA = '019a3dce-2000-7000-8000-0000000000a1';
const threadB = '019a3dce-2000-7000-8000-0000000000a2';
const cursorA = '019a3dce-2000-7000-8000-0000000000b1';
const cursorB = '019a3dce-2000-7000-8000-0000000000b2';
const workspaces = [{ workspaceId, name: 'Research' }];

function summary(threadId: string, activity = 10): object {
	return {
		workspaceId,
		threadId,
		title: threadId === threadA ? 'Thread A' : 'Thread B',
		state: 'active',
		postCount: 1,
		lastActivityAtMs: activity,
		lastPostAtMs: activity,
		lastPostPreview: null,
		seatedActors: [],
	};
}

function post(threadId: string, index: number): object {
	return {
		workspaceId,
		threadId,
		postId: `019a3dce-2000-7000-8000-${(0x500 + index).toString(16).padStart(12, '0')}`,
		authorActorId: cursorA,
		authorIdentity: { kind: 'person', personId: cursorB },
		body: `${threadId === threadA ? 'A' : 'B'} post ${String(index)}`,
		createdAtMs: index,
		addressees: [],
	};
}

let root: Root;
let panelSpy: ReturnType<typeof vi.spyOn<typeof boardsUi, 'BoardsInboxPanel'>>;
beforeEach(() => {
	notifyManager.setScheduler(queueMicrotask);
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	root = createRoot(document.body.appendChild(document.createElement('div')));
	panelSpy = vi.spyOn(boardsUi, 'BoardsInboxPanel');
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.replaceChildren();
	vi.restoreAllMocks();
	notifyManager.setScheduler(defaultScheduler);
	vi.unstubAllGlobals();
});

function panel(): boardsUi.BoardsInboxPanelProps {
	const props = panelSpy.mock.calls.at(-1)?.[0];
	if (!props) throw new Error('Boards panel not rendered');
	return props;
}

async function mount(
	script: BoardCentralScript,
	workspaceChoices: Parameters<typeof WorkspaceBoardsTab>[0]['workspaces'] = workspaces,
): Promise<ReturnType<typeof scriptedBoardCentral>> {
	const central = scriptedBoardCentral({ organizationId, script });
	await act(async () =>
		root.render(
			createElement(WorkspaceBoardsTab, {
				organizationId,
				workspaces: workspaceChoices,
				ports: central.ports,
			}),
		),
	);
	await until('initial Boards reads', () => panel().inbox.kind === 'loaded');
	return central;
}

it('G2: switches threads during an in-flight posts page, resetting its cursor and ignoring the stale page', async () => {
	const barrier = Promise.withResolvers<void>();
	const threadBBarrier = Promise.withResolvers<void>();
	const threadBRequested = Promise.withResolvers<void>();
	const central = await mount(({ request }) => {
		const body = request.envelope.body;
		if (request.call === 'listWorkspaceThreads')
			return { threads: [summary(threadA), summary(threadB)], next: null };
		if (request.call === 'fetchPersonInbox') return { items: [], next: null };
		if (request.call !== 'listThreadPosts') throw new Error('Unexpected call');
		const selected = body['threadId'] === threadA ? threadA : threadB;
		if (body['cursor'] !== null) {
			const answer = { posts: [post(selected, 2)], actors: [], nextCursor: null };
			return selected === threadA ? barrier.promise.then(() => answer) : answer;
		}
		const firstPage = {
			posts: [post(selected, 1)],
			actors: [],
			nextCursor: selected === threadA ? cursorA : cursorB,
		};
		if (selected === threadB) {
			threadBRequested.resolve();
			return threadBBarrier.promise.then(() => firstPage);
		}
		return firstPage;
	});
	await act(async () => panel().onSelectThread(threadA));
	await until('A first page', () => panel().threadPostsPagination?.hasMore === true);
	await act(async () => {
		panel().threadPostsPagination?.onLoadMore();
		panel().threadPostsPagination?.onLoadMore();
	});
	await until('A continuation sent', () =>
		central.sent.some(({ request }) => request.envelope.body['cursor'] === cursorA),
	);
	await act(async () => panel().onSelectThread(threadB));
	expect(panel().threadPostsPagination).toBeUndefined();
	await act(async () => {
		barrier.resolve();
		await threadBRequested.promise;
	});
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
	expect(panel().threadPosts).toEqual({ kind: 'loading' });
	expect(panel().threadPostsPagination).toBeUndefined();
	await act(async () => threadBBarrier.resolve());
	await until(
		'B first page',
		() => panel().threadPosts?.kind === 'loaded' && panel().threadPostsPagination?.hasMore === true,
	);
	expect(panel().threadPosts).toMatchObject({ kind: 'loaded', value: [{ markdown: 'B post 1' }] });
	expect(panel().threadPostsPagination?.loadingMore).toBe(false);
	await act(async () => panel().threadPostsPagination?.onLoadMore());
	await until('B complete', () => panel().threadPostsPagination === undefined);
	expect(panel().threadPosts).toMatchObject({
		kind: 'loaded',
		value: [{ markdown: 'B post 1' }, { markdown: 'B post 2' }],
	});
	expect(
		central.sent
			.filter(({ request }) => request.call === 'listThreadPosts')
			.map(({ request }) => [request.envelope.body['threadId'], request.envelope.body['cursor']]),
	).toEqual([
		[threadA, null],
		[threadA, cursorA],
		[threadB, null],
		[threadB, cursorB],
	]);
});

it('G4: confirmation crosses post 100 -> 101 without losing loaded thread pages or their continuation', async () => {
	let confirmed = false;
	const openComposer = vi.fn<composeNudge.ComposeNudgeControls['openComposer']>();
	const controls = vi
		.spyOn(composeNudge, 'useComposeNudge')
		.mockReturnValue({ openComposer, lastConfirmedBoardPost: null, setBottomSlot: vi.fn() });
	const firstCursor = { lastActivityAtMs: 10, threadId: threadA };
	const laterCursor = { lastActivityAtMs: 5, threadId: threadB };
	const central = await mount(({ request }) => {
		const body = request.envelope.body;
		if (request.call === 'fetchPersonInbox') return { items: [], next: null };
		if (request.call === 'listWorkspaceThreads') {
			if (body['after'] === null) return { threads: [summary(threadA)], next: firstCursor };
			if (JSON.stringify(body['after']) === JSON.stringify(firstCursor))
				return { threads: [summary(threadB, 5)], next: laterCursor };
			return { threads: [], next: null };
		}
		if (request.call === 'listThreadPosts')
			return body['cursor'] === null
				? {
						posts: Array.from({ length: 100 }, (_, index) => post(threadA, index + 1)),
						actors: [],
						nextCursor: confirmed ? cursorA : null,
					}
				: { posts: [post(threadA, 101)], actors: [], nextCursor: null };
		throw new Error('Unexpected call');
	});
	await act(async () => panel().threadsPagination?.onLoadMore());
	await until(
		'second thread page',
		() => panel().threads.kind === 'loaded' && panel().threads.value.length === 2,
	);
	await act(async () => panel().onSelectThread(threadA));
	await until(
		'full initial tail',
		() => panel().threadPosts?.kind === 'loaded' && panel().threadPosts.value.length === 100,
	);
	confirmed = true;
	controls.mockReturnValue({
		openComposer,
		lastConfirmedBoardPost: { workspaceId, threadId: threadA, operationId: cursorB },
		setBottomSlot: vi.fn(),
	});
	await act(async () =>
		root.render(
			createElement(WorkspaceBoardsTab, { organizationId, workspaces, ports: central.ports }),
		),
	);
	await until(
		'confirmed post rendered',
		() => panel().threadPosts?.kind === 'loaded' && panel().threadPosts.value.length === 101,
	);
	expect(document.body.textContent).toContain('A post 101');
	expect(panel().threads).toMatchObject({
		kind: 'loaded',
		value: [{ threadId: threadA }, { threadId: threadB }],
	});
	await act(async () => panel().threadsPagination?.onLoadMore());
	await until('remaining thread cursor exhausted', () => panel().threadsPagination === undefined);
	expect(
		central.sent
			.filter(({ request }) => request.call === 'listWorkspaceThreads')
			.map(({ request }) => request.envelope.body['after']),
	).toEqual([null, firstCursor, null, laterCursor]);
	expect(
		central.sent
			.filter(({ request }) => request.call === 'listThreadPosts')
			.map(({ request }) => request.envelope.body['cursor']),
	).toEqual([null, null, cursorA]);
});

it('G8: keeps memoized Boards data, paging props and callbacks stable on an unrelated parent render', async () => {
	const central = await mount(({ request }) =>
		request.call === 'fetchPersonInbox'
			? { items: [], next: cursorA }
			: { threads: [summary(threadA)], next: { lastActivityAtMs: 10, threadId: threadA } },
	);
	const before = panel();
	const callsBefore = central.sent.length;
	await act(async () => {
		flushSync(() =>
			root.render(
				createElement(WorkspaceBoardsTab, { organizationId, workspaces, ports: central.ports }),
			),
		);
	});
	const after = panel();
	for (const name of [
		'workspaces',
		'inbox',
		'threads',
		'threadsPagination',
		'inboxPagination',
		'onSelectThread',
		'onFilterChange',
		'onPaneSplitChange',
	] as const)
		expect(after[name], name).toBe(before[name]);
	expect(central.sent).toHaveLength(callsBefore);
});

it('G4: a failed confirmation refresh preserves loaded threads and reports then clears the workspace failure', async () => {
	let failed = false;
	const openComposer = vi.fn<composeNudge.ComposeNudgeControls['openComposer']>();
	const controls = vi
		.spyOn(composeNudge, 'useComposeNudge')
		.mockReturnValue({ openComposer, lastConfirmedBoardPost: null, setBottomSlot: vi.fn() });
	const central = await mount(({ request }) =>
		request.call === 'fetchPersonInbox'
			? { items: [], next: null }
			: failed
				? 'close'
				: { threads: [summary(threadA)], next: { lastActivityAtMs: 10, threadId: threadA } },
	);
	const before = panel().threads;
	failed = true;
	controls.mockReturnValue({
		openComposer,
		lastConfirmedBoardPost: { workspaceId, threadId: threadA, operationId: cursorA },
		setBottomSlot: vi.fn(),
	});
	await act(async () =>
		root.render(
			createElement(WorkspaceBoardsTab, { organizationId, workspaces, ports: central.ports }),
		),
	);
	expect(panel().threads).toBe(before);
	expect(panel().workspaceFailures).toEqual([
		{ workspaceId, workspaceName: 'Research', message: 'Switchboard did not answer. Try again.' },
	]);
	failed = false;
	controls.mockReturnValue({
		openComposer,
		lastConfirmedBoardPost: { workspaceId, threadId: threadA, operationId: cursorB },
		setBottomSlot: vi.fn(),
	});
	await act(async () =>
		root.render(
			createElement(WorkspaceBoardsTab, { organizationId, workspaces, ports: central.ports }),
		),
	);
	expect(panel().workspaceFailures).toEqual([]);
	expect(panel().threadsPagination?.hasMore).toBe(true);
});

it('G7: a late initial inbox answer cannot restore a workspace removed while the read was pending', async () => {
	const barrier = Promise.withResolvers<void>();
	const central = scriptedBoardCentral({
		organizationId,
		script: ({ request }) =>
			request.call === 'fetchPersonInbox'
				? barrier.promise.then(() => ({
						items: [
							{
								workspaceId,
								threadId: threadA,
								postId: cursorA,
								authorActorId: cursorB,
								authorIdentity: { kind: 'person', personId: cursorB },
								body: 'Hidden mention',
								createdAtMs: 1,
								read: false,
							},
						],
						next: null,
					}))
				: { threads: [], next: null },
	});
	await act(async () =>
		root.render(
			createElement(WorkspaceBoardsTab, { organizationId, workspaces, ports: central.ports }),
		),
	);
	await until('inbox pending', () =>
		central.sent.some(({ request }) => request.call === 'fetchPersonInbox'),
	);
	await act(async () =>
		root.render(
			createElement(WorkspaceBoardsTab, { organizationId, workspaces: [], ports: central.ports }),
		),
	);
	await act(async () => barrier.resolve());
	await until('inbox settled', () => panel().inbox.kind === 'loaded');
	expect(panel().inbox).toEqual({ kind: 'loaded', value: [] });
	expect(panel().threads).toEqual({ kind: 'loaded', value: [] });
});

it('loads the next inbox page and advances only the filtered workspace thread cursor', async () => {
	const workspaceBId = '019a3dce-2000-7000-8000-0000000000c3';
	const workspaceACursor = { lastActivityAtMs: 10, threadId: threadA };
	const workspaceBCursor = { lastActivityAtMs: 10, threadId: threadB };
	const mention = (postId: string, body: string): object => ({
		workspaceId,
		threadId: threadA,
		postId,
		authorActorId: cursorB,
		authorIdentity: { kind: 'person', personId: cursorB },
		body,
		createdAtMs: 1,
		read: false,
	});
	const central = await mount(
		({ request }) => {
			const body = request.envelope.body;
			if (request.call === 'fetchPersonInbox')
				return body['after'] === null
					? { items: [mention(cursorA, 'First mention')], next: cursorA }
					: {
							items: [mention(cursorA, 'First mention'), mention(cursorB, 'Second mention')],
							next: null,
						};
			if (request.call !== 'listWorkspaceThreads') throw new Error('Unexpected call');
			if (body['after'] !== null) return { threads: [], next: null };
			return body['workspaceId'] === workspaceId
				? { threads: [summary(threadA)], next: workspaceACursor }
				: { threads: [{ ...summary(threadB), workspaceId: workspaceBId }], next: workspaceBCursor };
		},
		[...workspaces, { workspaceId: workspaceBId, name: 'Release' }],
	);
	await act(async () => panel().inboxPagination?.onLoadMore());
	await until('inbox continuation exhausted', () => panel().inboxPagination === undefined);
	expect(panel().inbox).toMatchObject({
		kind: 'loaded',
		value: [
			{ postId: cursorB, markdown: 'Second mention' },
			{ postId: cursorA, markdown: 'First mention' },
		],
	});
	expect(
		central.sent
			.filter(({ request }) => request.call === 'fetchPersonInbox')
			.map(({ request }) => request.envelope.body['after']),
	).toEqual([null, cursorA]);
	await act(async () => panel().onFilterChange({ ...boardsUi.allBoardsFilter, workspaceId }));
	await act(async () => panel().threadsPagination?.onLoadMore());
	await until('workspace A cursor exhausted', () => panel().threadsPagination === undefined);
	expect(
		central.sent
			.filter(({ request }) => request.call === 'listWorkspaceThreads')
			.map(({ request }) => [request.envelope.body['workspaceId'], request.envelope.body['after']]),
	).toEqual([
		[workspaceId, null],
		[workspaceBId, null],
		[workspaceId, workspaceACursor],
	]);
	await act(async () =>
		panel().onFilterChange({ ...boardsUi.allBoardsFilter, workspaceId: workspaceBId }),
	);
	expect(panel().threadsPagination?.hasMore).toBe(true);
	await act(async () => panel().threadsPagination?.onLoadMore());
	await until('workspace B cursor exhausted', () => panel().threadsPagination === undefined);
	expect(central.sent.at(-1)?.request.envelope.body).toMatchObject({
		workspaceId: workspaceBId,
		after: workspaceBCursor,
	});
});
