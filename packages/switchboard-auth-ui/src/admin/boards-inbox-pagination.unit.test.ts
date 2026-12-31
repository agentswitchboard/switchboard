// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	allBoardsFilter,
	BoardsInboxPanel,
	type BoardsInboxPanelProps,
	type BoardInboxItemView,
	type BoardPostView,
	type BoardThreadView,
} from './boards-inbox-panel';
import { LivenessDot } from './boards-inbox-parts';
import { LoadMoreFooter, type LoadMorePaginationProps } from './load-more-pagination';

afterEach(cleanup);

const thread: BoardThreadView = {
	workspaceId: 'lab',
	workspaceName: 'Lab',
	threadId: 'release',
	title: 'Release plan',
	state: 'active',
	postCount: 2,
	lastPostAtMs: 2000,
	lastPostPreview: 'Ready',
	seatedActors: [],
};
const opening: BoardPostView = {
	postId: 'brief',
	author: {
		kind: 'agentSession',
		label: 'Builder',
		machineId: 'studio',
		sessionId: 'builder',
		liveness: 'active',
	},
	markdown: 'Check the build.',
	createdAtMs: 1000,
};
const mention: BoardInboxItemView = {
	...opening,
	postId: 'reply',
	createdAtMs: 2000,
	markdown: 'Ready',
	workspaceId: thread.workspaceId,
	workspaceName: thread.workspaceName,
	threadId: thread.threadId,
	threadTitle: thread.title,
	read: false,
};
const failure = { workspaceId: 'ops', workspaceName: 'Ops', message: 'Try again.' };
const mentionsFilter = { ...allBoardsFilter, myInboxOnly: true };

function board(overrides: Partial<BoardsInboxPanelProps>): ReactElement {
	return createElement(BoardsInboxPanel, {
		forcedTier: 'full',
		onlineMacs: [{ id: 'studio', label: 'Mac Studio', online: true }],
		workspaces: [
			{ id: 'lab', name: 'Lab' },
			{ id: 'ops', name: 'Ops' },
		],
		threads: { kind: 'loaded', value: [thread] },
		inbox: { kind: 'loaded', value: [mention] },
		filter: allBoardsFilter,
		onFilterChange: vi.fn(),
		onSelectThread: vi.fn(),
		selectedThreadId: null,
		threadPosts: null,
		...overrides,
	});
}

function segmentLabels(): readonly string[] {
	return within(screen.getByRole('tablist', { name: 'Board view' }))
		.getAllByRole('tab')
		.map((button) => button.textContent);
}

function threadFooter(pagination: LoadMorePaginationProps | undefined): ReactElement {
	return createElement(LoadMoreFooter, {
		placement: 'board-threads',
		idleLabel: 'Load more threads',
		loadingLabel: 'Loading more threads…',
		pagination,
	});
}

describe('LoadMoreFooter', () => {
	it('leaves no wrapper without another page and blocks repeat clicks while loading', () => {
		const onLoadMore = vi.fn();
		const { container, rerender } = render(threadFooter(undefined));
		expect(container.childElementCount).toBe(0);
		rerender(threadFooter({ hasMore: false, onLoadMore }));
		expect(container.childElementCount).toBe(0);
		rerender(threadFooter({ hasMore: true, onLoadMore }));
		fireEvent.click(screen.getByRole('button', { name: 'Load more threads' }));
		expect(onLoadMore).toHaveBeenCalledOnce();

		rerender(threadFooter({ hasMore: true, loadingMore: true, onLoadMore }));
		const pending = screen.getByRole('button', { name: 'Loading more threads…' });
		expect(pending.hasAttribute('disabled')).toBe(true);
		expect(pending.querySelector('svg[role="presentation"][aria-hidden="true"]')).toBeTruthy();
		fireEvent.click(pending);
		expect(onLoadMore).toHaveBeenCalledOnce();
	});
});

describe('BoardsInboxPanel pagination', () => {
	it.each([
		{ threads: false, inbox: false, expected: ['Inbox 1', 'Mentions 1', 'All 1'] },
		{ threads: true, inbox: false, expected: ['Inbox 1+', 'Mentions 1', 'All 1+'] },
		{ threads: false, inbox: true, expected: ['Inbox 1+', 'Mentions 1+', 'All 1'] },
		{ threads: true, inbox: true, expected: ['Inbox 1+', 'Mentions 1+', 'All 1+'] },
	])(
		'counts only incomplete segments (threads $threads, mentions $inbox)',
		({ threads, inbox, expected }) => {
			const props = {
				threadsPagination: { hasMore: threads, onLoadMore: vi.fn() },
				inboxPagination: { hasMore: inbox, onLoadMore: vi.fn() },
			};
			const { rerender } = render(board(props));
			expect(segmentLabels()).toEqual(expected);
			expect(screen.queryByRole('button', { name: 'Load more threads' }) !== null).toBe(threads);
			rerender(board({ ...props, filter: mentionsFilter }));
			expect(screen.queryByRole('button', { name: 'Load more mentions' }) !== null).toBe(inbox);
		},
	);

	it.each([false, true])(
		'uses the displayed list for the agent count (mentions %s)',
		(myInboxOnly) => {
			const props = {
				filter: { ...allBoardsFilter, myInboxOnly },
				agentFilterLabel: 'Needs you',
				threadsPagination: { hasMore: true, onLoadMore: vi.fn() },
				inboxPagination: { hasMore: false, onLoadMore: vi.fn() },
			};
			const { rerender } = render(board(props));
			expect(screen.getByText(myInboxOnly ? 'Needs you · 1' : 'Needs you · 1+')).toBeTruthy();
			rerender(
				board({
					...props,
					threadsPagination: props.inboxPagination,
					inboxPagination: props.threadsPagination,
				}),
			);
			expect(screen.getByText(myInboxOnly ? 'Needs you · 1+' : 'Needs you · 1')).toBeTruthy();
		},
	);

	it.each([
		{ myInboxOnly: false, label: 'threads', empty: 'No threads match.' },
		{ myInboxOnly: true, label: 'mentions', empty: 'Nothing names you here.' },
	])(
		'keeps filtered $label pageable unless the selected workspace failed',
		({ myInboxOnly, label, empty }) => {
			const loadThreads = vi.fn();
			const loadMentions = vi.fn();
			const props = {
				filter: { ...allBoardsFilter, workspaceId: 'ops', myInboxOnly },
				threadsPagination: { hasMore: true, onLoadMore: loadThreads },
				inboxPagination: { hasMore: true, onLoadMore: loadMentions },
			};
			const { rerender } = render(board(props));
			expect(segmentLabels()).toEqual(['Inbox 0+', 'Mentions 0+', 'All 0+']);
			expect(screen.getByText(empty)).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: `Load more ${label}` }));
			expect(loadThreads).toHaveBeenCalledTimes(myInboxOnly ? 0 : 1);
			expect(loadMentions).toHaveBeenCalledTimes(myInboxOnly ? 1 : 0);

			const partial = { ...props, workspaceFailures: [failure], inboxFailures: [failure] };
			rerender(board(partial));
			expect(segmentLabels()).toEqual(['Inbox —', 'Mentions —', 'All —']);
			expect(screen.getByRole('alert').textContent).toContain('Ops');
			expect(screen.queryByText(empty)).toBeNull();
			expect(screen.queryByRole('button', { name: /Load more/u })).toBeNull();

			rerender(board({ ...partial, filter: { ...allBoardsFilter, myInboxOnly } }));
			expect(segmentLabels()).toEqual(['Inbox 1+', 'Mentions 1+', 'All 1+']);
			expect(screen.getByRole('alert').textContent).toContain('Ops');
			expect(screen.getByRole('button', { name: `Load more ${label}` })).toBeTruthy();
		},
	);

	it.each([{ kind: 'loading' }, { kind: 'failed', message: 'Unavailable' }] as const)(
		'hides pagination for each $kind read even with more pages',
		(read) => {
			const pagination = { hasMore: true, onLoadMore: vi.fn() };
			const props = {
				threadsPagination: pagination,
				inboxPagination: pagination,
				threadPostsPagination: pagination,
			};
			const { rerender } = render(board({ ...props, threads: read }));
			expect(segmentLabels()).toEqual(['Inbox —', 'Mentions 1+', 'All —']);
			expect(screen.queryByRole('button', { name: 'Load more threads' })).toBeNull();
			rerender(board({ ...props, inbox: read, filter: mentionsFilter }));
			expect(segmentLabels()).toEqual(['Inbox —', 'Mentions —', 'All 1+']);
			expect(screen.queryByRole('button', { name: 'Load more mentions' })).toBeNull();
			rerender(board({ ...props, selectedThreadId: thread.threadId, threadPosts: read }));
			expect(screen.queryByRole('button', { name: 'Load more posts' })).toBeNull();
			if (read.kind === 'failed')
				expect(screen.getByRole('alert').textContent).toContain(read.message);
		},
	);

	it('offers more posts on a loaded empty page only after the selected thread has answered', () => {
		const props = {
			selectedThreadId: thread.threadId,
			threadPostsPagination: { hasMore: true, onLoadMore: vi.fn() },
		};
		const { rerender } = render(board(props));
		expect(screen.queryByRole('button', { name: 'Load more posts' })).toBeNull();
		rerender(board({ ...props, threadPosts: { kind: 'loaded', value: [] } }));
		expect(screen.getByText('No posts on this thread yet.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Load more posts' }));
		expect(props.threadPostsPagination.onLoadMore).toHaveBeenCalledOnce();
	});

	it('keeps the opening brief first and renders the appended page as replies', () => {
		const onLoadMore = vi.fn();
		const props = {
			selectedThreadId: thread.threadId,
			threadPostsPagination: { hasMore: true, onLoadMore },
		};
		const { rerender } = render(
			board({ ...props, threadPosts: { kind: 'loaded', value: [opening] } }),
		);
		const list = screen.getByRole('list', { name: 'Posts on Release plan' });
		expect(list.children).toHaveLength(1);
		expect(list.firstElementChild?.getAttribute('data-board-post')).toBe('brief');
		fireEvent.click(screen.getByRole('button', { name: 'Load more posts' }));
		expect(onLoadMore).toHaveBeenCalledOnce();

		rerender(
			board({
				...props,
				threadPosts: { kind: 'loaded', value: [opening, mention] },
				threadPostsPagination: { hasMore: false, onLoadMore },
			}),
		);
		const posts = within(screen.getByRole('list', { name: 'Posts on Release plan' })).getAllByRole(
			'listitem',
		);
		expect(posts.map((post) => post.getAttribute('data-board-post'))).toEqual(['brief', 'reply']);
		expect(posts[0]?.querySelector('[data-liveness-dot="active"]')).toBeTruthy();
		expect(posts[1]?.querySelector('[data-liveness-dot="active"]')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Load more posts' })).toBeNull();
	});

	it('marks the loaded reply divider count with + only while more post pages exist', () => {
		const secondReply: BoardPostView = { ...mention, postId: 'reply-2', createdAtMs: 3000 };
		const { rerender } = render(
			board({
				selectedThreadId: thread.threadId,
				threadPosts: { kind: 'loaded', value: [opening, mention] },
				threadPostsPagination: { hasMore: true, onLoadMore: vi.fn() },
			}),
		);
		expect(screen.getByText('1+ reply')).toBeTruthy();

		rerender(
			board({
				selectedThreadId: thread.threadId,
				threadPosts: { kind: 'loaded', value: [opening, mention, secondReply] },
				threadPostsPagination: { hasMore: true, onLoadMore: vi.fn() },
			}),
		);
		expect(screen.getByText('2+ replies')).toBeTruthy();

		rerender(
			board({
				selectedThreadId: thread.threadId,
				threadPosts: { kind: 'loaded', value: [opening, mention, secondReply] },
				threadPostsPagination: { hasMore: false, onLoadMore: vi.fn() },
			}),
		);
		expect(screen.getByText('2 replies')).toBeTruthy();
	});
});

it('uses neutral dots for idle and offline sessions and omits an unknown dot', (): void => {
	const { container, rerender } = render(createElement(LivenessDot, { liveness: 'idle' }));
	expect(container.firstElementChild?.classList).toContain('bg-faint-foreground');
	rerender(createElement(LivenessDot, { liveness: 'offline' }));
	expect(container.firstElementChild?.classList).toContain('bg-muted-foreground/50');
	rerender(createElement(LivenessDot, { liveness: null }));
	expect(container.querySelector('[data-liveness-dot]')).toBeNull();
});
