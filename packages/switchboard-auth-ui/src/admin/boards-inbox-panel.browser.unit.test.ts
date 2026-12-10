import { createElement, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
	allBoardsFilter,
	BoardsInboxPanel,
	type BoardInboxItemView,
	type BoardLoadable,
	type BoardNudgeTarget,
	type BoardPostView,
	type BoardReplyTarget,
	type BoardSeatedAgentView,
	type BoardsInboxFilter,
	type BoardThreadView,
} from './boards-inbox-panel';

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

function mountInBrowser(element: ReactElement): void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
}

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

/** The page's side: owns the filter and selection, and answers a selected thread's posts. */
function PanelHarness(props: {
	readonly onReplyOnBoard: (target: BoardReplyTarget) => void;
	readonly onNudge: (target: BoardNudgeTarget) => void;
	readonly threads?: readonly BoardThreadView[];
}): ReactElement {
	const [filter, setFilter] = useState<BoardsInboxFilter>(allBoardsFilter);
	const [selected, setSelected] = useState<string | null>(null);
	const threadPosts: BoardLoadable<readonly BoardPostView[]> | null =
		selected === null ? null : { kind: 'loaded', value: posts };
	return createElement(BoardsInboxPanel, {
		workspaces: [{ id: 'ws-staging', name: 'staging' }],
		inbox: { kind: 'loaded', value: [unreadItem, readItem] },
		threads: { kind: 'loaded', value: props.threads ?? [releaseThread, deployThread] },
		filter,
		onFilterChange: setFilter,
		selectedThreadId: selected,
		onSelectThread: setSelected,
		threadPosts,
		onReplyOnBoard: props.onReplyOnBoard,
		onNudge: props.onNudge,
	});
}

function readHorizontalPageOverflow(): number {
	return document.documentElement.scrollWidth - window.innerWidth;
}

describe('BoardsInboxPanel in real Chromium', () => {
	it.each([
		{ label: 'desktop', viewport: DESKTOP_VIEWPORT },
		{ label: 'phone', viewport: PHONE_VIEWPORT },
	])(
		'shows the inbox and threads with Markdown, liveness and no overflow ($label)',
		async ({ viewport }) => {
			await page.viewport(viewport.width, viewport.height);
			mountInBrowser(createElement(PanelHarness, { onReplyOnBoard: vi.fn(), onNudge: vi.fn() }));

			const unread = page.getByRole('list', { name: 'My Inbox' }).getByRole('listitem').first();
			await expect.element(unread.getByText('Unread')).toBeVisible();
			await expect.element(unread.getByText('builder-agent')).toBeVisible();
			await expect.poll(() => unread.element().querySelector('strong')?.textContent).toBe('review');
			expect(unread.element().querySelector('img')).toBeNull();
			expect(window.boardsMarkdownScriptRan).toBeUndefined();
			expect(document.querySelectorAll('[data-unread]')).toHaveLength(1);

			const threads = page.getByRole('list', { name: 'Threads' });
			await expect.element(threads.getByText('Deploy notes')).toBeVisible();
			expect(document.querySelector('[data-seated-agent="actor-deployer"]')?.textContent).toContain(
				'Offline',
			);
			expect(document.querySelector('[data-seated-agent="actor-builder"]')?.textContent).toContain(
				'Active',
			);
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		},
	);

	it('hands the inbox item’s thread to Reply on Board and its agent author to Nudge', async () => {
		const onReplyOnBoard = vi.fn<(target: BoardReplyTarget) => void>();
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		mountInBrowser(createElement(PanelHarness, { onReplyOnBoard, onNudge }));
		const unread = page.getByRole('list', { name: 'My Inbox' }).getByRole('listitem').first();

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
		const personItem = page.getByRole('list', { name: 'My Inbox' }).getByRole('listitem').nth(1);
		expect(personItem.element().querySelector('[aria-label^="Nudge"]')).toBeNull();
	});

	it('expands a thread into its posts with Reply on Board and a Nudge per seated agent', async () => {
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		mountInBrowser(createElement(PanelHarness, { onReplyOnBoard: vi.fn(), onNudge }));

		await userEvent.click(page.getByRole('button', { name: /^Deploy notes/u }));

		const detail = page.getByRole('list', { name: 'Posts on Deploy notes' });
		await expect.element(detail).toBeVisible();
		await expect
			.poll(() => detail.element().querySelectorAll('input[type="checkbox"]').length)
			.toBe(2);
		await userEvent.click(page.getByRole('button', { name: 'Nudge deploy-agent' }));
		expect(onNudge.mock.calls[0]?.[0]).toMatchObject({
			machineId: laptopMac,
			sessionId: 'codex-session-deployer',
			liveness: 'offline',
			sourceThreadId: 'thread-deploy',
		});
	});

	it('offers no Reply on Board on an archived thread but still nudges its agents', async () => {
		const onReplyOnBoard = vi.fn<(target: BoardReplyTarget) => void>();
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		mountInBrowser(
			createElement(PanelHarness, {
				onReplyOnBoard,
				onNudge,
				threads: [releaseThread, archivedThread],
			}),
		);

		await userEvent.click(page.getByRole('button', { name: /^Old incident/u }));

		await expect.element(page.getByRole('list', { name: 'Posts on Old incident' })).toBeVisible();
		const archivedDetail = document.querySelector('[data-board-thread-detail="thread-archived"]');
		expect(archivedDetail).not.toBeNull();
		expect(archivedDetail?.textContent).not.toContain('Reply on Board');
		await userEvent.click(page.getByRole('button', { name: 'Nudge deploy-agent' }));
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

	it('filters threads to a Mac’s seated agents and My Inbox hides the threads', async () => {
		mountInBrowser(createElement(PanelHarness, { onReplyOnBoard: vi.fn(), onNudge: vi.fn() }));
		const threads = page.getByRole('list', { name: 'Threads' });

		await userEvent.click(page.getByRole('button', { name: 'Mac …000000a2' }));

		await expect.element(threads.getByText('Deploy notes')).toBeVisible();
		expect(threads.element().querySelectorAll('[data-board-thread]')).toHaveLength(1);
		await expect
			.element(page.getByRole('button', { name: 'Mac …000000a2' }))
			.toHaveAttribute('aria-pressed', 'true');
		// Neither inbox post is on a thread seating that Mac.
		await expect.element(page.getByText('Nothing names you here.')).toBeVisible();

		await userEvent.click(page.getByRole('button', { name: 'Mac …000000a2' }));
		await userEvent.click(page.getByRole('button', { name: 'My Inbox' }));

		expect(document.querySelector('[aria-label="Threads"]')).toBeNull();
		await expect.element(page.getByRole('list', { name: 'My Inbox' })).toBeVisible();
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

		// Act
		await userEvent.click(row);

		// Assert
		const details = page.getByRole('complementary', { name: 'Details' });
		await expect
			.element(details.getByRole('button', { name: 'Nudge staging-v012-lead' }))
			.toHaveTextContent('Nudge …lead');
		await expect
			.element(details.getByRole('button', { name: 'Nudge staging-v012-verifier' }))
			.toHaveTextContent('Nudge …verifier');
		await userEvent.click(details.getByRole('button', { name: 'Nudge staging-v012-verifier' }));
		expect(onNudge).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				sessionId: 'claude-session-verifier',
				recipientLabel: 'staging-v012-verifier',
				sourceThreadId: 'thread-staging',
			}),
		);
	});

	it('keeps a mixed-Mac thread for the chosen Mac but shows only that Mac’s agents and Nudges', async () => {
		// Arrange: one thread seats builder-agent on the studio Mac and deploy-agent on the laptop.
		const mixedThread: BoardThreadView = {
			...releaseThread,
			threadId: 'thread-mixed',
			title: 'Mixed Macs',
			seatedActors: [...releaseThread.seatedActors, ...deployThread.seatedActors],
		};
		const onNudge = vi.fn<(target: BoardNudgeTarget) => void>();
		mountInBrowser(
			createElement(PanelHarness, { onReplyOnBoard: vi.fn(), onNudge, threads: [mixedThread] }),
		);

		// Act
		await userEvent.click(page.getByRole('button', { name: 'Mac …000000a1' }));
		await userEvent.click(page.getByRole('button', { name: /^Mixed Macs/u }));

		// Assert
		await expect.element(page.getByRole('list', { name: 'Posts on Mixed Macs' })).toBeVisible();
		expect(document.querySelectorAll('[data-board-thread]')).toHaveLength(1);
		expect(document.querySelector('[data-seated-agent="actor-builder"]')).not.toBeNull();
		expect(document.querySelector('[data-seated-agent="actor-deployer"]')).toBeNull();
		expect(document.querySelector('[aria-label="Nudge deploy-agent"]')).toBeNull();
		// The inbox post by builder-agent has its own Nudge; the thread's seated agents sit in the
		// Workbench inspector.
		await userEvent.click(
			page
				.getByRole('complementary', { name: 'Details' })
				.getByRole('button', { name: 'Nudge builder-agent' }),
		);
		expect(onNudge).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				machineId: studioMac,
				sessionId: 'claude-session-builder',
				sourceThreadId: 'thread-mixed',
			}),
		);
	});
});
