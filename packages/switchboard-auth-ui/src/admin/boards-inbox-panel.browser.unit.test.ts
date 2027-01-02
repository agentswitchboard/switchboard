import { createElement, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
	allBoardsFilter,
	boardMacsFromCentralMachines,
	BoardsInboxPanel,
	type BoardsInboxPanelProps,
	type BoardInboxItemView,
	type BoardLinkedApprovalView,
	type BoardLoadable,
	type BoardNudgeTarget,
	type BoardPostView,
	type BoardReplyTarget,
	type BoardSeatedAgentView,
	type BoardOnlineMacView,
	type BoardsInboxFilter,
	type BoardThreadView,
} from './boards-inbox-panel';
import { SeatedActorChip } from './boards-inbox-parts';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

const studioMac = '019a3dce-5000-7000-8000-0000000000a1';
const laptopMac = '019a3dce-5000-7000-8000-0000000000a2';

const releaseThread: BoardThreadView = {
	workspaceId: 'ws-staging',
	workspaceName: 'staging',
	threadId: 'thread-release',
	title: 'Release checklist with a deliberately long title that has to truncate on phones',
	state: 'active',
	postCount: 2,
	lastPostAtMs: 1_796_000_000_000,
	lastPostPreview: 'Ready for review',
	seatedActors: [
		{
			kind: 'agentSession',
			actorId: 'actor-builder',
			displayName: 'builder-agent',
			machineId: studioMac,
			sessionId: 'claude-session-builder',
			liveness: 'active',
		},
		{ kind: 'person', actorId: 'actor-person', displayName: 'Synthetic Person' },
	],
};
const deployThread: BoardThreadView = {
	...releaseThread,
	threadId: 'thread-deploy',
	title: 'Deploy notes',
	postCount: 1,
	lastPostPreview: null,
	seatedActors: [
		{
			kind: 'agentSession',
			actorId: 'actor-deployer',
			displayName: 'deploy-agent',
			machineId: laptopMac,
			sessionId: 'codex-session-deployer',
			liveness: 'offline',
		},
	],
};
/** A resolved thread: still readable and its agents still nudgeable, but closed to new posts. */
const archivedThread: BoardThreadView = {
	...deployThread,
	threadId: 'thread-archived',
	title: 'Old incident',
	state: 'archived',
};
/** A thread in another workspace, so the list has two groups. */
const opsThread: BoardThreadView = {
	...deployThread,
	workspaceId: 'ws-ops',
	workspaceName: 'production-ops',
	threadId: 'thread-ops',
	title: 'Rotate the ops keys',
};
const unreadItem: BoardInboxItemView = {
	workspaceId: 'ws-staging',
	workspaceName: 'staging',
	threadId: releaseThread.threadId,
	threadTitle: 'Release checklist',
	postId: 'post-1',
	author: {
		kind: 'agentSession',
		label: 'builder-agent',
		machineId: studioMac,
		sessionId: 'claude-session-builder',
		liveness: 'active',
	},
	markdown: 'Ready for **review** <img src=x onerror="window.boardsMarkdownScriptRan = true">',
	createdAtMs: 1_796_000_000_000,
	read: false,
};
const readItem: BoardInboxItemView = {
	...unreadItem,
	postId: 'post-2',
	author: { kind: 'person', label: 'Synthetic Person' },
	markdown: 'Thanks',
	read: true,
};
const posts: readonly BoardPostView[] = [
	{
		postId: 'post-a',
		author: unreadItem.author,
		markdown: '- [x] build\n- [ ] `deploy`',
		createdAtMs: 1_796_000_000_000,
	},
];

declare global {
	interface Window {
		boardsMarkdownScriptRan?: boolean;
	}
}

const mountedRoots: Root[] = [];

function mountInBrowser(element: ReactElement): (next: ReactElement) => void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	const rerender = (next: ReactElement): void => {
		flushSync(() => {
			root.render(next);
		});
	};
	rerender(element);
	return rerender;
}

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

/**
 * The page's side: owns the filter and selection, answers a selected thread's posts, and (when
 * the agent set the filter) clears it with the agent's label on Reset.
 */
function PanelHarness(props: {
	readonly onReplyOnBoard: (target: BoardReplyTarget) => void;
	readonly onNudge: (target: BoardNudgeTarget) => void;
	readonly onlineMacs?: readonly BoardOnlineMacView[];
	readonly threads?: readonly BoardThreadView[];
	readonly inbox?: readonly BoardInboxItemView[];
	readonly initialFilter?: BoardsInboxFilter;
	readonly agentFilterLabel?: string;
	readonly linkedApprovals?: readonly BoardLinkedApprovalView[];
	readonly threadPosts?: readonly BoardPostView[];
	readonly viewerPersonId?: string;
	readonly viewerDisplayName?: string;
}): ReactElement {
	const [filter, setFilter] = useState<BoardsInboxFilter>(props.initialFilter ?? allBoardsFilter);
	const [agentFilterLabel, setAgentFilterLabel] = useState<string | null>(
		props.agentFilterLabel ?? null,
	);
	const [selected, setSelected] = useState<string | null>(null);
	const threadPosts: BoardLoadable<readonly BoardPostView[]> | null =
		selected === null ? null : { kind: 'loaded', value: props.threadPosts ?? posts };
	const threads = props.threads ?? [releaseThread, deployThread];
	return createElement(BoardsInboxPanel, {
		onlineMacs:
			props.onlineMacs ??
			boardMacsFromCentralMachines(threads, [
				{
					machineId: studioMac,
					label: 'Machine …000000a1',
					state: 'active',
					presence: { kind: 'connected', connectedSinceMillis: 1 },
				},
				{
					machineId: laptopMac,
					label: 'Machine …000000a2',
					state: 'active',
					presence: { kind: 'offline', lastSeenAtMillis: null },
				},
			]),
		workspaces: [{ id: 'ws-staging', name: 'staging' }],
		inbox: { kind: 'loaded', value: props.inbox ?? [unreadItem, readItem] },
		threads: { kind: 'loaded', value: threads },
		filter,
		onFilterChange: setFilter,
		selectedThreadId: selected,
		onSelectThread: setSelected,
		threadPosts,
		onReplyOnBoard: props.onReplyOnBoard,
		onNudge: props.onNudge,
		agentFilterLabel,
		onResetAgentFilter: (): void => {
			setAgentFilterLabel(null);
			setFilter(allBoardsFilter);
		},
		...(props.linkedApprovals === undefined ? {} : { linkedApprovals: props.linkedApprovals }),
		...(props.viewerPersonId === undefined ? {} : { viewerPersonId: props.viewerPersonId }),
		...(props.viewerDisplayName === undefined
			? {}
			: { viewerDisplayName: props.viewerDisplayName }),
	});
}

function readHorizontalPageOverflow(): number {
	return document.documentElement.scrollWidth - window.innerWidth;
}

function requireElement(selector: string): HTMLElement {
	const element = document.querySelector(selector);
	if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
	return element;
}

function segment(label: 'Inbox' | 'Mentions' | 'All'): ReturnType<typeof page.getByRole> {
	return page.getByRole('tablist', { name: 'Board view' }).getByRole('tab', { name: label });
}

function details(): ReturnType<typeof page.getByRole> {
	return page.getByRole('complementary', { name: 'Details' });
}

function threadCard(threadId: string): HTMLElement {
	return requireElement(`[data-board-thread="${threadId}"] button`);
}

function segmentLabels(): readonly string[] {
	return [...document.querySelectorAll('[data-boards-segment]')].map(
		(button) => button.textContent,
	);
}

describe('BoardsInboxPanel incomplete reads', () => {
	const failure = {
		workspaceId: opsThread.workspaceId,
		workspaceName: opsThread.workspaceName,
		message: 'Switchboard could not load this board. Refresh to try again.',
	};

	function showBoard(overrides: Partial<BoardsInboxPanelProps>): void {
		mountInBrowser(
			createElement(BoardsInboxPanel, {
				workspaces: [releaseThread, opsThread].map(({ workspaceId, workspaceName }) => ({
					id: workspaceId,
					name: workspaceName,
				})),
				threads: { kind: 'loaded', value: [releaseThread] },
				inbox: { kind: 'loaded', value: [unreadItem] },
				selectedThreadId: null,
				threadPosts: null,
				filter: allBoardsFilter,
				onFilterChange: vi.fn(),
				onSelectThread: vi.fn(),
				...overrides,
			}),
		);
	}

	describe.each([DESKTOP_VIEWPORT, PHONE_VIEWPORT])(
		'segment widths at $width × $height',
		({ width, height }) => {
			it.each(['Mentions 1+', 'Mentions —'])(
				'fits every button when %s is active',
				async (label) => {
					await page.viewport(width, height);
					const failed = { kind: 'failed', message: failure.message } as const;
					showBoard({
						filter: { ...allBoardsFilter, myInboxOnly: true },
						...(label === 'Mentions 1+'
							? { inboxFailures: [failure] }
							: { threads: failed, inbox: failed }),
					});

					const active = segment('Mentions');
					await expect.element(active).toHaveAttribute('aria-selected', 'true');
					expect(active.element().textContent).toBe(label);
					await document.fonts.ready;
					const buttons = document.querySelectorAll('button[data-boards-segment]');
					expect(buttons).toHaveLength(3);
					for (const button of buttons) {
						expect(button.clientWidth).toBeGreaterThan(0);
						expect(button.scrollWidth, button.textContent).toBeLessThanOrEqual(button.clientWidth);
					}
				},
			);
		},
	);

	it('marks all counts unknown on total failure and shows the reason once', () => {
		const failed = { kind: 'failed', message: failure.message } as const;
		showBoard({ threads: failed, inbox: failed });
		expect(segmentLabels()).toEqual(['Inbox —', 'Mentions —', 'All —']);
		expect(page.getByRole('alert').element().textContent).toBe(failure.message);
		expect(document.querySelector('[data-boards-partial-failure]')).toBeNull();
	});

	it('keeps the complete thread count while mentions are loading', () => {
		showBoard({ inbox: { kind: 'loading' } });
		expect(segmentLabels()).toEqual(['Inbox 1', 'Mentions —', 'All 1']);
	});

	it.each([DESKTOP_VIEWPORT, PHONE_VIEWPORT])(
		'wraps a long failure above healthy threads at $width px',
		async ({ width, height }) => {
			await page.viewport(width, height);
			const workspaceName = 'LongName'.repeat(30);
			showBoard({ workspaceFailures: [{ ...failure, workspaceName }] });
			expect(segmentLabels()).toEqual(['Inbox 1+', 'Mentions 1', 'All 1+']);
			const banner = requireElement('[data-boards-partial-failure="threads"]');
			expect(banner.textContent).toBe(
				`Couldn’t load threads for ${workspaceName}. ${failure.message}`,
			);
			await expect.element(page.getByRole('alert')).toBeVisible();
			expect(banner.getBoundingClientRect().bottom).toBeLessThanOrEqual(
				threadCard(releaseThread.threadId).getBoundingClientRect().top,
			);
			expect(banner.scrollWidth).toBeLessThanOrEqual(banner.clientWidth);
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		},
	);

	it('distinguishes an empty healthy workspace from a complete empty result', () => {
		showBoard({
			workspaceFailures: [failure],
			threads: { kind: 'loaded', value: [] },
			inbox: { kind: 'loaded', value: [] },
		});
		expect(segmentLabels()).toEqual(['Inbox —', 'Mentions 0', 'All —']);
		expect(page.getByRole('alert').element().textContent).toContain(failure.workspaceName);
		expect(document.body.textContent).toContain('No threads in the other workspaces.');
		expect(document.body.textContent).not.toContain('No threads match.');
	});

	it.each([false, true])(
		'shows only the failure for a failed workspace (mentions %s)',
		(myInboxOnly) => {
			showBoard({
				workspaceFailures: [failure],
				inboxFailures: [failure],
				filter: { ...allBoardsFilter, myInboxOnly, workspaceId: failure.workspaceId },
			});
			expect(segmentLabels()).toEqual(['Inbox —', 'Mentions —', 'All —']);
			expect(page.getByRole('alert').element().textContent).toContain(failure.workspaceName);
			expect(document.body.textContent).not.toMatch(
				/No threads|Nothing names you|other workspaces/u,
			);
		},
	);

	it('clears both warnings and restores exact counts when filtered to a healthy workspace', () => {
		showBoard({
			workspaceFailures: [failure],
			inboxFailures: [failure],
			filter: { ...allBoardsFilter, workspaceId: releaseThread.workspaceId },
		});
		expect(segmentLabels()).toEqual(['Inbox 1', 'Mentions 1', 'All 1']);
		expect(document.querySelector('[role="alert"]')).toBeNull();
	});

	it('keeps healthy mentions below their own warning and leaves Inbox and All exact', () => {
		showBoard({ inboxFailures: [failure], filter: { ...allBoardsFilter, myInboxOnly: true } });
		expect(segmentLabels()).toEqual(['Inbox 1', 'Mentions 1+', 'All 1']);
		const banner = requireElement('[data-boards-partial-failure="mentions"]');
		expect(banner.textContent).toBe(
			`Couldn’t load mentions for production-ops. ${failure.message}`,
		);
		expect(
			banner.nextElementSibling
				?.querySelector('[data-inbox-item]')
				?.getAttribute('data-inbox-item'),
		).toBe(unreadItem.postId);
	});

	it('marks a partial agent-filtered count and explains empty mentions', () => {
		showBoard({
			inboxFailures: [failure],
			inbox: { kind: 'loaded', value: [] },
			filter: { ...allBoardsFilter, myInboxOnly: true },
			agentFilterLabel: 'Needs you',
		});
		expect(requireElement('[data-boards-agent-filter]').textContent).toContain('Needs you · —');
		expect(document.body.textContent).toContain('Nothing names you in the other workspaces.');
		expect(document.body.textContent).not.toContain('Nothing names you here.');
	});
});

describe('BoardsInboxPanel in real Chromium', () => {
	it('fits the empty board segments and aligns the settled indicator with All', async () => {
		await page.viewport(1440, 900);
		mountInBrowser(
			createElement(PanelHarness, {
				onReplyOnBoard: vi.fn(),
				onNudge: vi.fn(),
				threads: [],
				inbox: [],
			}),
		);
		await expect.element(segment('Inbox')).toHaveAttribute('aria-selected', 'true');
		await document.fonts.ready;

		const active = segment('All');
		await userEvent.click(active);
		await expect.element(active).toHaveAttribute('aria-selected', 'true');
		await Promise.all(document.getAnimations().map((animation) => animation.finished));

		const bar = page.getByRole('tablist', { name: 'Board view' }).element();
		expect(segmentLabels()).toEqual(['Inbox 0', 'Mentions 0', 'All 0']);
		const counts = [...bar.querySelectorAll('[data-boards-segment-count]')];
		expect(counts).toHaveLength(3);
		for (const count of counts) {
			expect(count.classList).toContain('ml-0.5');
			expect(count.classList).toContain('font-normal');
			expect(count.classList).toContain('text-faint-foreground');
			expect(count.classList).toContain('tabular-nums');
			expect(Number.parseFloat(getComputedStyle(count).marginLeft)).toBeGreaterThan(0);
		}
		const triggers = [...bar.querySelectorAll('[data-boards-segment]')];
		expect(triggers).toHaveLength(3);
		const bounds = triggers.map((trigger) => trigger.getBoundingClientRect());
		const indicator = requireElement(
			'[aria-label="Board view"] [data-slot="tabs-indicator"]',
		).getBoundingClientRect();
		const measurements = JSON.stringify({
			bar: bar.getBoundingClientRect().width,
			triggers: triggers.map(({ textContent, scrollWidth, clientWidth }, index) => ({
				textContent,
				scrollWidth,
				clientWidth,
				rect: bounds[index],
			})),
			indicator,
		});
		for (const [index, trigger] of triggers.entries()) {
			expect(trigger.clientWidth, measurements).toBeGreaterThan(0);
			expect(trigger.scrollWidth, measurements).toBeLessThanOrEqual(trigger.clientWidth);
			const previous = bounds[index - 1];
			if (previous !== undefined) {
				expect(previous.right, measurements).toBeLessThanOrEqual(
					trigger.getBoundingClientRect().left + 0.5,
				);
			}
		}
		const selected = active.element().getBoundingClientRect();
		for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
			expect(Math.abs(indicator[edge] - selected[edge]), measurements).toBeLessThanOrEqual(1.5);
		}
	});

	describe.each([DESKTOP_VIEWPORT, PHONE_VIEWPORT])(
		'pagination at $width × $height',
		({ width, height }) => {
			it.each(['threads', 'mentions', 'posts'] as const)(
				'loads more %s once per request',
				async (subject) => {
					await page.viewport(width, height);
					const loadThreads = vi.fn();
					const loadMentions = vi.fn();
					const loadPosts = vi.fn();
					const renderBoard = (loadingMore: boolean): ReactElement =>
						createElement(BoardsInboxPanel, {
							workspaces: [{ id: releaseThread.workspaceId, name: releaseThread.workspaceName }],
							threads: { kind: 'loaded', value: [releaseThread, deployThread] },
							inbox: { kind: 'loaded', value: [unreadItem, readItem] },
							filter: { ...allBoardsFilter, myInboxOnly: subject === 'mentions' },
							onFilterChange: vi.fn(),
							selectedThreadId: subject === 'posts' ? releaseThread.threadId : null,
							onSelectThread: vi.fn(),
							threadPosts: subject === 'posts' ? { kind: 'loaded', value: posts } : null,
							threadsPagination: {
								hasMore: true,
								loadingMore: loadingMore && subject === 'threads',
								onLoadMore: loadThreads,
							},
							inboxPagination: {
								hasMore: true,
								loadingMore: loadingMore && subject === 'mentions',
								onLoadMore: loadMentions,
							},
							threadPostsPagination: {
								hasMore: true,
								loadingMore: loadingMore && subject === 'posts',
								onLoadMore: loadPosts,
							},
						});
					const rerender = mountInBrowser(renderBoard(false));
					const button = page.getByRole('button', { name: `Load more ${subject}`, exact: true });
					await expect.element(button).toBeVisible();
					if (subject === 'posts') {
						await expect
							.poll(
								() => document.querySelectorAll('[data-board-post] input[type="checkbox"]').length,
							)
							.toBe(2);
					} else if (subject === 'mentions') {
						await expect
							.poll(() => document.querySelector('[data-inbox-item] strong')?.textContent)
							.toBe('review');
					}
					await document.fonts.ready;
					expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
					await userEvent.click(button);
					expect(loadThreads).toHaveBeenCalledTimes(subject === 'threads' ? 1 : 0);
					expect(loadMentions).toHaveBeenCalledTimes(subject === 'mentions' ? 1 : 0);
					expect(loadPosts).toHaveBeenCalledTimes(subject === 'posts' ? 1 : 0);

					rerender(renderBoard(true));
					const pending = page.getByRole('button', {
						name: `Loading more ${subject}…`,
						exact: true,
					});
					await expect.element(pending).toBeVisible();
					await expect.element(pending).toBeDisabled();
					expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
					await userEvent.click(pending, { force: true });
					const callbacks = { threads: loadThreads, mentions: loadMentions, posts: loadPosts };
					expect(callbacks[subject]).toHaveBeenCalledOnce();
				},
			);
		},
	);

	it.each([
		{ label: 'desktop', viewport: DESKTOP_VIEWPORT },
		{ label: 'phone', viewport: PHONE_VIEWPORT },
	])(
		'groups thread cards by workspace with status pills, and lists mentions with safe Markdown ($label)',
		async ({ viewport }) => {
			// Arrange
			await page.viewport(viewport.width, viewport.height);
			mountInBrowser(
				createElement(PanelHarness, {
					onReplyOnBoard: vi.fn(),
					onNudge: vi.fn(),
					threads: [releaseThread, deployThread, opsThread],
				}),
			);

			// Assert: Inbox is chosen, its count matches the rendered active threads.
			await expect.element(segment('Inbox')).toHaveAttribute('aria-selected', 'true');
			await expect.element(segment('Inbox')).toHaveTextContent('Inbox 3');
			await expect.element(segment('Mentions')).toHaveTextContent('Mentions 2');
			await expect.element(segment('All')).toHaveTextContent('All 3');
			const segmentCounts = [...document.querySelectorAll('[data-boards-segment-count]')];
			expect(segmentCounts).toHaveLength(3);
			for (const count of segmentCounts) {
				expect(count.classList).toContain('ml-0.5');
				expect(count.classList).toContain('font-normal');
				expect(count.classList).toContain('text-faint-foreground');
				expect(count.classList).toContain('tabular-nums');
				expect(Number.parseFloat(getComputedStyle(count).marginLeft)).toBeGreaterThan(0);
			}
			for (const trigger of document.querySelectorAll('button[data-boards-segment]')) {
				expect(trigger.scrollWidth, trigger.textContent).toBeLessThanOrEqual(trigger.clientWidth);
			}
			const groups = [...document.querySelectorAll('[data-board-workspace-group]')];
			expect(groups.map((group) => group.getAttribute('data-board-workspace-group'))).toEqual([
				'ws-staging',
				'ws-ops',
			]);
			expect(groups[0]?.textContent).toContain('staging2');
			// One pill per card: waiting on the person, or no live agent.
			expect(threadCard('thread-release').dataset['threadStatus']).toBe('for-you');
			expect(threadCard('thread-release').textContent).toContain('For you');
			expect(threadCard('thread-deploy').dataset['threadStatus']).toBe('waiting');
			expect(threadCard('thread-deploy').textContent).toContain('Waiting');
			expect(document.querySelectorAll('[data-inbox-item]')).toHaveLength(0);
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

			// Act: the Mentions slice lists the posts naming the person instead of the threads.
			await userEvent.click(segment('Mentions'));

			// Assert
			await expect.element(segment('Mentions')).toHaveAttribute('aria-selected', 'true');
			expect(document.querySelector('[data-board-thread]')).toBeNull();
			const unread = page.getByRole('list', { name: 'Mentions' }).getByRole('listitem').first();
			await expect.element(unread.getByText('Unread')).toBeVisible();
			await expect.element(unread.getByText('builder-agent')).toBeVisible();
			await expect.poll(() => unread.element().querySelector('strong')?.textContent).toBe('review');
			expect(unread.element().querySelector('img')).toBeNull();
			expect(window.boardsMarkdownScriptRan).toBeUndefined();
			expect(document.querySelectorAll('[data-unread]')).toHaveLength(1);
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		},
	);

	it('counts all active non-archived threads in Inbox even with zero mentions', async () => {
		mountInBrowser(
			createElement(PanelHarness, {
				onReplyOnBoard: vi.fn(),
				onNudge: vi.fn(),
				threads: [releaseThread, deployThread, archivedThread],
				inbox: [],
			}),
		);

		await expect.element(segment('Inbox')).toHaveAttribute('aria-selected', 'true');
		expect(segmentLabels()).toEqual(['Inbox 2', 'Mentions 0', 'All 3']);
		const renderedThreadIds = [...document.querySelectorAll('[data-board-thread]')].map((item) =>
			item.getAttribute('data-board-thread'),
		);
		expect(renderedThreadIds).toEqual(['thread-release', 'thread-deploy']);
	});

	it('hands a mention’s thread to Reply on Board and its agent author to Nudge', async () => {
		const onReplyOnBoard = vi.fn<(target: BoardReplyTarget) => void>();
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		mountInBrowser(createElement(PanelHarness, { onReplyOnBoard, onNudge }));
		await userEvent.click(segment('Mentions'));
		const unread = page.getByRole('list', { name: 'Mentions' }).getByRole('listitem').first();

		await userEvent.click(unread.getByRole('button', { name: 'Reply on Board' }));
		await userEvent.click(unread.getByRole('button', { name: 'Nudge builder-agent' }));

		expect(onReplyOnBoard).toHaveBeenCalledExactlyOnceWith({
			workspaceId: 'ws-staging',
			workspaceName: 'staging',
			threadId: 'thread-release',
			threadTitle: 'Release checklist',
		});
		expect(onNudge).toHaveBeenCalledExactlyOnceWith({
			workspaceId: 'ws-staging',
			workspaceName: 'staging',
			machineId: studioMac,
			sessionId: 'claude-session-builder',
			recipientLabel: 'builder-agent',
			liveness: 'active',
			sourceThreadId: 'thread-release',
			sourceThreadTitle: 'Release checklist',
		});
		const personItem = page.getByRole('list', { name: 'Mentions' }).getByRole('listitem').nth(1);
		expect(personItem.element().querySelector('[aria-label^="Nudge"]')).toBeNull();
	});

	it('nudges a mention author as offline when no Mac is connected', async () => {
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		mountInBrowser(
			createElement(PanelHarness, { onReplyOnBoard: vi.fn(), onNudge, onlineMacs: [] }),
		);
		await userEvent.click(segment('Mentions'));
		await userEvent.click(
			page
				.getByRole('list', { name: 'Mentions' })
				.getByRole('button', { name: 'Nudge builder-agent' }),
		);
		expect(onNudge).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ machineId: studioMac, liveness: 'offline' }),
		);
	});

	it('selects a thread with a full-curve border and inset ring, and reads it with one-line seated agents and their Nudges', async () => {
		// Arrange
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		mountInBrowser(createElement(PanelHarness, { onReplyOnBoard: vi.fn(), onNudge }));

		// Act
		await userEvent.click(page.getByRole('button', { name: /^Deploy notes/u }));

		// Assert: the selected card uses full-curve border + inset ring with no straight selection bar.
		const selected = threadCard('thread-deploy');
		const unselected = threadCard('thread-release');
		await expect.element(page.elementLocator(selected)).toHaveAttribute('aria-expanded', 'true');
		expect(selected.dataset['selected']).toBe('true');
		expect(selected.querySelector('[data-selection-bar]')).toBeNull();
		expect(unselected.querySelector('[data-selection-bar]')).toBeNull();
		expect(getComputedStyle(selected).borderColor).not.toBe(
			getComputedStyle(unselected).borderColor,
		);
		expect(getComputedStyle(selected).boxShadow).not.toBe(getComputedStyle(unselected).boxShadow);
		const detail = page.getByRole('list', { name: 'Posts on Deploy notes' });
		await expect.element(detail).toBeVisible();
		await expect
			.poll(() => detail.element().querySelectorAll('input[type="checkbox"]').length)
			.toBe(2);
		// One line per seated agent: one dot, its Mac and liveness in words, no second status badge.
		const agentRow = requireElement('[data-seated-agent="actor-deployer"]');
		expect(agentRow.querySelectorAll('[data-liveness-dot]')).toHaveLength(1);
		expect(agentRow.querySelector('[data-slot="badge"]')).toBeNull();
		expect(agentRow.textContent).toContain('Machine …000000a2 · Offline');
		await userEvent.click(details().getByRole('button', { name: 'Nudge deploy-agent' }));
		expect(onNudge.mock.calls[0]?.[0]).toMatchObject({
			machineId: laptopMac,
			sessionId: 'codex-session-deployer',
			liveness: 'offline',
			sourceThreadId: 'thread-deploy',
		});
		expect(document.querySelectorAll('[data-sb-view="boards-inbox"] [title]')).toHaveLength(0);
	});

	it('shows a neutral historical seat chip without a status dot or Mac tooltip', () => {
		mountInBrowser(
			createElement(SeatedActorChip, {
				actor: { kind: 'unknown', actorId: 'past', displayName: 'Past contributor' },
			}),
		);

		const badge = requireElement('[data-slot="badge"]');
		expect(badge.textContent).toBe('Past contributor');
		expect(badge.childElementCount).toBe(0);
		expect(
			badge.matches('[data-seated-agent-chip], [title], [aria-describedby], [data-popup-open]'),
		).toBe(false);
	});

	it('shows an unknown-only roster and historical posts without a Mac, status or Nudge', async () => {
		const historicalThread: BoardThreadView = {
			...releaseThread,
			title: 'Earlier work',
			seatedActors: [{ kind: 'unknown', actorId: 'past', displayName: 'Past contributor' }],
		};
		mountInBrowser(
			createElement(PanelHarness, {
				onReplyOnBoard: vi.fn(),
				onNudge: vi.fn(),
				threads: [historicalThread],
				threadPosts: [
					{
						postId: 'opening',
						author: { kind: 'unknown', label: 'Past contributor' },
						markdown: 'Original',
						createdAtMs: 1000,
					},
					{
						postId: 'reply',
						author: { kind: 'unknown', label: 'Unknown actor' },
						markdown: 'Follow-up',
						createdAtMs: 2000,
					},
				],
			}),
		);

		await userEvent.click(page.getByRole('button', { name: /^Earlier work/u }));

		await expect.element(details().getByText('Past contributor', { exact: true })).toBeVisible();
		const row = requireElement('[data-seated-unknown="past"]');
		expect(row.textContent).toBe('Past contributorUnknown');
		expect(row.querySelector('button, [data-liveness-dot], [title]')).toBeNull();
		expect(
			document.querySelector('[data-seated-agent], [data-board-mac], [aria-label^="Nudge"]'),
		).toBeNull();
		for (const [id, label] of Object.entries({
			opening: 'Past contributor',
			reply: 'Unknown actor',
		})) {
			const post = requireElement(`[data-board-post="${id}"]`);
			const time = requireElement(`[data-board-post="${id}"] time`);
			expect(post.textContent).toContain(label);
			expect(time.textContent?.length).toBeGreaterThan(0);
			expect(post.querySelector('[data-liveness-dot]')).toBeNull();
		}
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it('opens the thread with a brief card and renders grouped timeline replies with border-integrated mention accents', async () => {
		// Arrange: the opening post, then a reply that names the person (it is in their inbox).
		const reply: BoardPostView = {
			postId: unreadItem.postId,
			author: unreadItem.author,
			markdown: 'Should the **ttl** stay at 600?',
			createdAtMs: 1_796_000_100_000,
		};
		const followUp: BoardPostView = {
			postId: 'post-follow-up',
			author: unreadItem.author,
			markdown: 'Also check the cache window.',
			createdAtMs: 1_796_000_160_000,
		};
		mountInBrowser(
			createElement(PanelHarness, {
				onReplyOnBoard: vi.fn(),
				onNudge: vi.fn(),
				threadPosts: [...posts, reply, followUp],
			}),
		);

		// Act
		await userEvent.click(page.getByRole('button', { name: /^Release checklist/u }));

		// Assert
		await expect
			.element(page.getByRole('list', { name: /^Posts on Release checklist/u }))
			.toBeVisible();
		const brief = requireElement('[data-board-post="post-a"]');
		expect(brief.textContent).toContain('builder-agent');
		expect(brief.textContent).toContain('Machine …000000a1');
		expect(getComputedStyle(brief).borderTopLeftRadius).not.toBe('0px');
		expect(document.body.textContent).toContain('2 replies');
		const mention = requireElement(`[data-board-post="${unreadItem.postId}"]`);
		expect(mention.hasAttribute('data-names-person')).toBe(true);
		expect(
			mention
				.querySelector('[data-board-post-surface="card"]')
				?.getAttribute('data-board-post-accent'),
		).toBe('mention');
		expect(mention.textContent).toContain('Mentioned you');
		expect(mention.querySelectorAll('[data-liveness-dot]')).toHaveLength(1);
		expect(mention.querySelector('[data-board-post="post-follow-up"]')?.textContent).toContain(
			'Also check the cache window.',
		);
		await expect.poll(() => mention.querySelector('strong')?.textContent).toBe('ttl');
	});

	it('shows archived threads only under All, with no Reply on Board but still nudging their agents', async () => {
		const onReplyOnBoard = vi.fn<(target: BoardReplyTarget) => void>();
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		mountInBrowser(
			createElement(PanelHarness, {
				onReplyOnBoard,
				onNudge,
				threads: [releaseThread, archivedThread],
			}),
		);
		expect(document.querySelector('[data-board-thread="thread-archived"]')).toBeNull();

		await userEvent.click(segment('All'));
		await expect.element(segment('All')).toHaveAttribute('aria-selected', 'true');
		expect(threadCard('thread-archived').dataset['threadStatus']).toBe('archived');
		await userEvent.click(page.getByRole('button', { name: /^Old incident/u }));

		await expect.element(page.getByRole('list', { name: 'Posts on Old incident' })).toBeVisible();
		const archivedDetail = document.querySelector('[data-board-thread-detail="thread-archived"]');
		expect(archivedDetail).not.toBeNull();
		expect(archivedDetail?.textContent).not.toContain('Reply on Board');
		await userEvent.click(details().getByRole('button', { name: 'Nudge deploy-agent' }));
		expect(onNudge.mock.calls[0]?.[0]).toMatchObject({ sourceThreadId: 'thread-archived' });

		await userEvent.click(page.getByRole('button', { name: /^Release checklist/u }));

		await expect
			.element(page.getByRole('list', { name: /^Posts on Release checklist/u }))
			.toBeVisible();
		const activeReply = [
			...document.querySelectorAll('[data-board-thread-detail="thread-release"] button'),
		].find((button) => button.textContent?.includes('Reply on Board'));
		expect(activeReply).toBeDefined();
		if (activeReply === undefined) return;
		await userEvent.click(activeReply);
		expect(onReplyOnBoard).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ threadId: 'thread-release' }),
		);
	});

	it('shows the agent’s filter in place of the segments, with its count, until Reset (D7)', async () => {
		// Arrange: the agent narrowed the list to the laptop Mac.
		mountInBrowser(
			createElement(PanelHarness, {
				onReplyOnBoard: vi.fn(),
				onNudge: vi.fn(),
				initialFilter: { ...allBoardsFilter, machineId: laptopMac },
				agentFilterLabel: 'On the laptop',
			}),
		);

		// Assert: only the laptop's thread, and the bar names what the agent set.
		const banner = requireElement('[data-boards-agent-filter]');
		expect(banner.textContent).toContain('On the laptop · 1');
		expect(document.querySelectorAll('[data-board-thread]')).toHaveLength(1);
		expect(document.querySelector('[data-board-thread="thread-deploy"]')).not.toBeNull();
		expect(document.querySelector('[data-boards-segment]')).toBeNull();

		// Act
		await userEvent.click(page.getByRole('button', { name: 'set by agent · Reset' }));

		// Assert: the person's segments and every thread are back.
		await expect.element(segment('Inbox')).toHaveAttribute('aria-selected', 'true');
		expect(document.querySelector('[data-boards-agent-filter]')).toBeNull();
		expect(document.querySelectorAll('[data-board-thread]')).toHaveLength(2);
	});

	it('updates a mounted card, post and Nudge from Central presence independently of turn changes', async () => {
		await page.viewport(1280, 800);
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		const panel = (online: boolean, liveness: 'idle' | 'active'): ReactElement =>
			createElement(PanelHarness, {
				onNudge,
				onReplyOnBoard: vi.fn(),
				inbox: [],
				threads: [
					{
						...releaseThread,
						seatedActors: releaseThread.seatedActors.map((actor) =>
							actor.kind === 'agentSession' ? { ...actor, liveness } : actor,
						),
					},
				],
				onlineMacs: [
					{
						id: studioMac,
						label: 'Desk Mac',
						online,
						presence: online ? 'connected' : 'offline',
						lastSeenAtMs: online ? null : 100,
					},
				],
				threadPosts: [
					...posts,
					{
						author: unreadItem.author,
						markdown: 'Ready',
						createdAtMs: 1_796_000_100_000,
						postId: 'reply',
					},
				],
			});
		const rerender = mountInBrowser(panel(true, 'idle'));
		const row = page.getByRole('button', { name: /^Release checklist/u });
		await userEvent.click(row);
		const card = row.element();
		expect(card.getAttribute('data-thread-status')).toBe('waiting');
		expect(requireElement('[data-seated-agent]').textContent).toContain('Desk Mac · Idle');
		rerender(panel(true, 'active'));
		expect(card.getAttribute('data-thread-status')).toBe('working');
		expect(requireElement('[data-board-mac-status="online"]').textContent).toContain('Desk Mac');
		expect(requireElement('[data-seated-agent]').textContent).toContain('Desk Mac · Active');
		rerender(panel(false, 'active'));
		expect(row.element()).toBe(card);
		expect(card.getAttribute('data-thread-status')).toBe('waiting');
		expect(requireElement('[data-board-mac-status="offline"]').textContent).toContain('Last seen');
		expect(requireElement('[data-seated-agent]').textContent).toContain('Desk Mac · Offline');
		expect(requireElement('[data-board-post="reply"]').textContent).toContain('Desk Mac');
		expect(
			requireElement('[data-board-post="reply"] [data-liveness-dot]').dataset['livenessDot'],
		).toBe('offline');
		expect(document.body.textContent).not.toContain('Machine …');
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		await userEvent.click(details().getByRole('button', { name: 'Nudge builder-agent' }));
		expect(onNudge).toHaveBeenCalledWith(expect.objectContaining({ liveness: 'offline' }));
	});

	it('names the enrolled Mac and effective seat status in the chip tooltip', async () => {
		mountInBrowser(
			createElement(SeatedActorChip, {
				actor: {
					kind: 'agentSession',
					actorId: 'builder',
					displayName: 'Builder',
					machineId: studioMac,
					sessionId: 's',
					liveness: 'active',
				},
				machineLabels: new Map([[studioMac, 'Desk Mac']]),
				connectedMachineIds: new Set<string>(),
			}),
		);
		await userEvent.hover(requireElement('[data-seated-agent-chip]'));
		await expect
			.poll(() => document.querySelector('[data-slot="tooltip-content"]')?.textContent ?? null)
			.toBe('Builder on Desk Mac: Offline');
		expect(requireElement('[data-seated-agent-chip]').getAttribute('aria-describedby')).toBe(
			requireElement('[data-slot="tooltip-content"]').id,
		);
	});

	it('lists linked approvals with Review and the Macs the threads run on, online or not', async () => {
		// Arrange
		const onReview = vi.fn();
		mountInBrowser(
			createElement(PanelHarness, {
				onReplyOnBoard: vi.fn(),
				onNudge: vi.fn(),
				linkedApprovals: [
					{
						id: 'approval-ttl',
						question: 'Admit local chat session to workspace?',
						workspace: 'default-test',
						expiresLabel: 'expires in 8m',
						onReview,
					},
				],
			}),
		);

		// Assert: nobody is seated until a thread is chosen; the approval and the Macs show anyway.
		await expect
			.element(details().getByText('Select a thread to see who is seated.'))
			.toBeVisible();
		const approval = requireElement('[data-linked-approval="approval-ttl"]');
		expect(approval.textContent).toContain('default-test · expires in 8m');
		expect(approval.textContent).toContain('Waiting');
		await userEvent.click(details().getByRole('button', { name: 'Review' }));
		expect(onReview).toHaveBeenCalledOnce();
		const macs = [...document.querySelectorAll('[data-board-mac]')].map((mac) => mac.textContent);
		expect(macs).toEqual(['Machine …000000a1online', 'Machine …000000a2offline']);
	});

	it('says no approvals wait when none are linked', async () => {
		mountInBrowser(createElement(PanelHarness, { onReplyOnBoard: vi.fn(), onNudge: vi.fn() }));

		await expect.element(details().getByText('No pending approvals')).toBeVisible();
		expect(document.querySelector('[data-linked-approval]')).toBeNull();
	});

	it('previews a thread as plain text and tells shared-prefix agents apart on their Nudges', async () => {
		// Arrange: two seated agents whose names share a long prefix.
		const lead: BoardSeatedAgentView = {
			kind: 'agentSession',
			actorId: 'actor-lead',
			displayName: 'staging-v012-lead',
			machineId: studioMac,
			sessionId: 'claude-session-lead',
			liveness: 'active',
		};
		const verifier: BoardSeatedAgentView = {
			...lead,
			actorId: 'actor-verifier',
			displayName: 'staging-v012-verifier',
			sessionId: 'claude-session-verifier',
		};
		const stagingThread: BoardThreadView = {
			...releaseThread,
			threadId: 'thread-staging',
			title: 'Staging run',
			lastPostPreview: '## **Ready** for `review` — see [the plan](https://example.invalid/plan)',
			seatedActors: [lead, verifier],
		};
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		mountInBrowser(
			createElement(PanelHarness, { onReplyOnBoard: vi.fn(), onNudge, threads: [stagingThread] }),
		);
		const row = page.getByRole('button', { name: /^Staging run/u });
		await expect.element(row).toBeVisible();
		const rowText = row.element().textContent ?? '';
		expect(rowText).toContain('Ready for review — see the plan');
		expect(rowText).not.toMatch(/[*`#[\]]/u);
		// An active seated agent and nothing for the person: the card says Working.
		expect(row.element().getAttribute('data-thread-status')).toBe('working');

		// Act
		await userEvent.click(row);

		// Assert
		await expect
			.element(details().getByRole('button', { name: 'Nudge staging-v012-lead' }))
			.toHaveTextContent('Nudge …lead');
		await expect
			.element(details().getByRole('button', { name: 'Nudge staging-v012-verifier' }))
			.toHaveTextContent('Nudge …verifier');
		await userEvent.click(details().getByRole('button', { name: 'Nudge staging-v012-verifier' }));
		expect(onNudge).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				sessionId: 'claude-session-verifier',
				recipientLabel: 'staging-v012-verifier',
				sourceThreadId: 'thread-staging',
			}),
		);
	});

	it('keeps a mixed-Mac thread for the chosen Mac but shows only that Mac’s agents and Nudges (D7)', async () => {
		// Arrange: one thread seats builder-agent on the studio Mac and deploy-agent on the laptop,
		// and the page's filter has the studio Mac chosen.
		const mixedThread: BoardThreadView = {
			...releaseThread,
			threadId: 'thread-mixed',
			title: 'Mixed Macs',
			seatedActors: [...releaseThread.seatedActors, ...deployThread.seatedActors],
		};
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		mountInBrowser(
			createElement(PanelHarness, {
				onReplyOnBoard: vi.fn(),
				onNudge,
				threads: [mixedThread],
				initialFilter: { ...allBoardsFilter, machineId: studioMac },
			}),
		);

		// Act
		await userEvent.click(page.getByRole('button', { name: /^Mixed Macs/u }));

		// Assert
		await expect.element(page.getByRole('list', { name: 'Posts on Mixed Macs' })).toBeVisible();
		expect(document.querySelectorAll('[data-board-thread]')).toHaveLength(1);
		expect(document.querySelector('[data-seated-agent="actor-builder"]')).not.toBeNull();
		expect(document.querySelector('[data-seated-agent="actor-deployer"]')).toBeNull();
		expect(document.querySelector('[aria-label="Nudge deploy-agent"]')).toBeNull();
		await userEvent.click(details().getByRole('button', { name: 'Nudge builder-agent' }));
		expect(onNudge).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				machineId: studioMac,
				sessionId: 'claude-session-builder',
				sourceThreadId: 'thread-mixed',
			}),
		);
	});

	it.each([
		{ width: 640, height: 800, expectIconsHidden: true },
		{ width: 768, height: 800, expectIconsHidden: true },
		{ width: 844, height: 390, expectIconsHidden: true },
		{ width: 1100, height: 800, expectIconsHidden: true },
		{ width: 1280, height: 800, expectIconsHidden: true },
		{ width: 1440, height: 900, expectIconsHidden: true },
		{ width: 390, height: 844, expectIconsHidden: false },
	])(
		'keeps Inbox 12, Mentions 12, and All 125 content rectangles disjoint at $width × $height',
		async ({ width, height, expectIconsHidden }) => {
			await page.viewport(width, height);
			const manyThreads: BoardThreadView[] = Array.from({ length: 125 }, (_unused, index) => ({
				...(index < 12 ? releaseThread : archivedThread),
				threadId: `thread-count-${String(index)}`,
				title: `Thread ${String(index)}`,
			}));
			const manyMentions: BoardInboxItemView[] = Array.from({ length: 12 }, (_unused, index) => ({
				...unreadItem,
				postId: `post-count-${String(index)}`,
				threadId: `thread-count-${String(index)}`,
			}));
			mountInBrowser(
				createElement(PanelHarness, {
					onReplyOnBoard: vi.fn(),
					onNudge: vi.fn(),
					threads: manyThreads,
					inbox: manyMentions,
				}),
			);
			await expect.element(segment('Inbox')).toHaveTextContent('Inbox 12');
			await expect.element(segment('Mentions')).toHaveTextContent('Mentions 12');
			await expect.element(segment('All')).toHaveTextContent('All 125');
			await document.fonts.ready;

			const bar = page.getByRole('tablist', { name: 'Board view' }).element();
			const triggers = [...bar.querySelectorAll('button[data-boards-segment]')];
			expect(triggers).toHaveLength(3);
			const visibleContentRects: { readonly label: string; readonly rect: DOMRect }[] = [];
			for (const trigger of triggers) {
				expect(trigger.scrollWidth, trigger.textContent).toBeLessThanOrEqual(trigger.clientWidth);
				const svg = trigger.querySelector('svg');
				expect(svg, trigger.textContent).not.toBeNull();
				if (svg === null) throw new Error(`Missing icon svg in ${trigger.textContent}`);
				const svgStyle = getComputedStyle(svg);
				if (expectIconsHidden) {
					expect(svgStyle.display, trigger.textContent).toBe('none');
				} else {
					expect(svgStyle.display, trigger.textContent).not.toBe('none');
					visibleContentRects.push({
						label: `${trigger.textContent} svg`,
						rect: svg.getBoundingClientRect(),
					});
				}
				const span = trigger.querySelector(':scope > span');
				if (span === null) throw new Error(`Missing label span in ${trigger.textContent}`);
				visibleContentRects.push({
					label: trigger.textContent ?? '',
					rect: span.getBoundingClientRect(),
				});
			}
			for (let index = 1; index < visibleContentRects.length; index += 1) {
				const previous = visibleContentRects[index - 1];
				const current = visibleContentRects[index];
				if (previous === undefined || current === undefined) continue;
				expect(
					current.rect.left - previous.rect.right,
					`${previous.label} -> ${current.label} at ${String(width)}px`,
				).toBeGreaterThanOrEqual(4);
			}
		},
	);

	it('identifies own posts strictly by viewerPersonId and renders CopyableId for unnamed fallback agents', async () => {
		const fallbackSessionId = '019a3dce-2000-7000-8000-000000007777';
		const customPosts: readonly BoardPostView[] = [
			{
				postId: 'post-open',
				author: {
					kind: 'agentSession',
					label: 'Agent …00007777',
					machineId: studioMac,
					sessionId: fallbackSessionId,
					liveness: null,
					isUnnamedFallback: true,
				},
				markdown: 'Automated handoff from an unnamed session.',
				createdAtMs: 1_776_000_000_000,
			},
			{
				postId: 'post-namesake',
				author: { kind: 'person', label: 'Ada Example', personId: 'person-other' },
				markdown: 'Note from another Ada.',
				createdAtMs: 1_776_000_060_000,
			},
			{
				postId: 'post-self',
				author: { kind: 'person', label: 'Ada Example', personId: 'person-viewer' },
				markdown: 'Reply from the signed-in viewer.',
				createdAtMs: 1_776_000_120_000,
			},
		];

		mountInBrowser(
			createElement(PanelHarness, {
				onReplyOnBoard: vi.fn(),
				onNudge: vi.fn(),
				threads: [releaseThread],
				threadPosts: customPosts,
				viewerPersonId: 'person-viewer',
				viewerDisplayName: 'Ada Example',
			}),
		);

		await userEvent.click(page.getByRole('button', { name: /^Release checklist/u }));
		await expect
			.element(page.getByRole('list', { name: 'Posts on Release checklist' }))
			.toBeVisible();

		const openPost = document.querySelector('[data-board-post="post-open"]');
		const fallbackCopyable = openPost?.querySelector('[data-slot="copyable-id"]');
		expect(fallbackCopyable?.textContent).toBe('Session…0007777');
		expect(openPost?.querySelector('[aria-label="Copy session ID"]')).not.toBeNull();
		const fallbackIdTrigger = fallbackCopyable?.querySelector('[tabindex="0"]');
		if (!(fallbackIdTrigger instanceof HTMLElement)) {
			throw new Error('Expected focusable ID span inside CopyableId');
		}
		fallbackIdTrigger.focus();
		await expect
			.poll(() => {
				const describedBy = fallbackIdTrigger.getAttribute('aria-describedby');
				return describedBy ? document.getElementById(describedBy)?.textContent : null;
			})
			.toBe(fallbackSessionId);

		const namesakePost = document.querySelector('[data-board-post="post-namesake"]');
		expect(namesakePost?.textContent).toContain('Ada Example');
		expect(namesakePost?.textContent).not.toContain('You');
		expect(
			namesakePost
				?.querySelector('[data-board-post-surface="card"]')
				?.getAttribute('data-board-post-accent'),
		).toBeNull();

		const selfPost = document.querySelector('[data-board-post="post-self"]');
		expect(selfPost?.textContent).toContain('You');
		expect(
			selfPost
				?.querySelector('[data-board-post-surface="card"]')
				?.getAttribute('data-board-post-accent'),
		).toBe('viewer');
	});

	it('preserves the keyboard focus ring on a selected thread row', async () => {
		await page.viewport(1440, 900);
		mountInBrowser(createElement(PanelHarness, { onReplyOnBoard: vi.fn(), onNudge: vi.fn() }));
		const releaseButton = threadCard(releaseThread.threadId);
		const deployButton = threadCard(deployThread.threadId);
		await userEvent.click(releaseButton);
		expect(releaseButton.getAttribute('data-selected')).toBe('true');
		await userEvent.click(deployButton);
		const unfocusedSelectedShadow = getComputedStyle(deployButton).boxShadow;
		await userEvent.tab({ shift: true });
		await userEvent.keyboard('{Enter}');
		expect(releaseButton.getAttribute('data-selected')).toBe('true');
		expect(releaseButton.matches(':focus-visible')).toBe(true);
		const focusedSelectedShadow = getComputedStyle(releaseButton).boxShadow;
		expect(focusedSelectedShadow).not.toBe(unfocusedSelectedShadow);
		expect(focusedSelectedShadow).toContain('2px');
	});

	it.each([
		{ width: 360, height: 800 },
		{ width: 390, height: 844 },
	])(
		'keeps speaker name and Mac label unclipped with inline Nudge hidden at $width × $height',
		async ({ width, height }) => {
			await page.viewport(width, height);
			mountInBrowser(
				createElement(PanelHarness, {
					onReplyOnBoard: vi.fn(),
					onNudge: vi.fn(),
					onlineMacs: [{ id: studioMac, label: 'Mac Studio', online: true }],
				}),
			);
			await userEvent.click(page.getByRole('button', { name: /^Release checklist/u }));
			await expect
				.element(page.getByRole('list', { name: 'Posts on Release checklist' }))
				.toBeVisible();
			const postEl = requireElement('[data-board-post="post-a"]');
			const speaker = [...postEl.querySelectorAll('span')].find(
				(span) => span.textContent === 'builder-agent',
			);
			const mac = [...postEl.querySelectorAll('span')].find(
				(span) => span.textContent === '· Mac Studio',
			);
			if (!speaker || !mac) throw new Error('Expected speaker and Mac label spans');
			expect(speaker.scrollWidth).toBeLessThanOrEqual(speaker.clientWidth);
			expect(speaker.getBoundingClientRect().width).toBeGreaterThanOrEqual(50);
			expect(mac.scrollWidth).toBeLessThanOrEqual(mac.clientWidth);
			expect(mac.getBoundingClientRect().width).toBeGreaterThanOrEqual(50);
			const inlineNudge = postEl.querySelector('button[aria-label="Nudge builder-agent"]');
			expect(inlineNudge?.getBoundingClientRect().width ?? 0).toBe(0);
		},
	);
});
