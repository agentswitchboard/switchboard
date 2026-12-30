import {
	createComposeDraftStore,
	type ComposeDraftStore,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import { workbenchLayoutStorageKey } from '@agent-collaboration/switchboard-ui/shell';
import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { z } from 'zod';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';
import {
	scriptedBoardCentral,
	type SentBoardFrame,
} from '#sign-in-core/pages/islands/board-central-test-harness';
import {
	LiveSwitchboardShell,
	SignedInAppShell,
	signedInPersonLink,
} from '#sign-in-core/pages/islands/live-switchboard-shell';
import {
	OrganizationWorkspacesTabs,
	readWorkspacesSubTab,
	type WorkspacesExtraTab,
	type WorkspacesSubTab,
} from '#sign-in-core/pages/islands/organization-workspaces-tabs';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import { renderOrganizationAdminIsland } from './organization-admin-island';
import { signedInAppStateSchema } from './sign-in-island-state';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

const organizationId = organizationIdSchema.parse('019a3dce-8000-7000-8000-000000000001');
const workspaceId = '019a3dce-8000-7000-8000-000000000002';
const threadId = '019a3dce-8000-7000-8000-000000000003';
const actorId = '019a3dce-8000-7000-8000-000000000004';
const machineId = '019a3dce-8000-7000-8000-000000000005';
const postId = '019a3dce-8000-7000-8000-000000000006';
const organization = { organizationId, organizationName: 'Acme Corp', role: 'owner' };
const personId = '019a3dce-8000-7000-8000-000000000008';
const navigation = signedInNavigationStateSchema.parse({
	personId,
	page: '/organization-admin',
	destinations: ['/approvals', '/me', '/people'],
	activeOrganization: organization,
	choices: [organization],
	showOrganizationAdmin: true,
	accountEmail: 'owner@example.invalid',
});
const builder = {
	actorId,
	identity: { kind: 'agentSession', session: { machineId, sessionId: 'claude-session-builder' } },
	displayName: 'builder-agent',
	machineId,
	sessionId: 'claude-session-builder',
	sessionLiveness: 'active',
} as const;

const postedPostId = '019a3dce-8000-7000-8000-000000000007';

/** Another listed thread in the same workspace, so a phone page is taller than the screen. */
function fillerThread(index: number): Record<string, unknown> {
	return {
		workspaceId,
		threadId: `019a3dce-8000-7000-8000-${(0x100 + index).toString(16).padStart(12, '0')}`,
		title: `Filler thread ${String(index + 1)}`,
		state: 'active',
		postCount: 1,
		lastActivityAtMs: 1_795_000_000_000 - index,
		lastPostAtMs: 1_795_000_000_000 - index,
		lastPostPreview: 'Nothing new',
		seatedActors: [],
	};
}

/**
 * Central answering the Board reads, and `posted` for a post; once a post is confirmed, the
 * thread's listing and posts include it. With `firstPostsReadBarrier`, the first posts read is
 * answered as central saw it when asked, but only once the barrier settles.
 */
function boardCentral(
	options: {
		readonly fillerThreadCount?: number;
		readonly firstPostsReadBarrier?: Promise<void>;
	} = {},
): ReturnType<typeof scriptedBoardCentral> {
	let posted = false;
	let postsReadCount = 0;
	const readyPost = {
		workspaceId,
		threadId,
		postId,
		authorActorId: actorId,
		authorIdentity: builder.identity,
		body: 'Ready for **review**',
		addressees: [],
		createdAtMs: 1_796_000_000_000,
	};
	const shippedPost = {
		workspaceId,
		threadId,
		postId: postedPostId,
		authorActorId: personId,
		authorIdentity: { kind: 'person', personId },
		body: 'Shipping it',
		addressees: [],
		createdAtMs: 1_796_000_100_000,
	};
	return scriptedBoardCentral({
		organizationId,
		script: (frame: SentBoardFrame) => {
			switch (frame.request.call) {
				case 'listWorkspaceThreads':
					return {
						threads: [
							{
								workspaceId,
								threadId,
								title: 'Release checklist',
								state: 'active',
								postCount: posted ? 2 : 1,
								lastActivityAtMs: posted ? 1_796_000_100_000 : 1_796_000_000_000,
								lastPostAtMs: posted ? 1_796_000_100_000 : 1_796_000_000_000,
								lastPostPreview: posted ? 'Shipping it' : 'Ready for review',
								seatedActors: [builder],
							},
							...Array.from({ length: options.fillerThreadCount ?? 0 }, (_, index) =>
								fillerThread(index),
							),
						],
						next: null,
					};
				case 'fetchPersonInbox':
					return { items: [], next: null };
				case 'listOrganizationMachines':
					return {
						machines: [
							{
								machineId,
								enrollmentId: '019a3dce-8000-7000-8000-000000000009',
								enrollmentGeneration: 1,
								label: 'Mac Studio',
								state: 'active',
								presence: { kind: 'connected', connectedSinceMillis: 1_795_000_000_000 },
								createdAtMillis: 1_795_000_000_000,
								updatedAtMillis: 1_795_000_000_000,
								allowedWorkspaces: [],
							},
						],
						next: null,
					};
				case 'listThreadPosts': {
					postsReadCount += 1;
					const answer = {
						posts: posted ? [readyPost, shippedPost] : [readyPost],
						actors: [builder],
						nextCursor: null,
					};
					const barrier = options.firstPostsReadBarrier;
					return postsReadCount === 1 && barrier !== undefined
						? barrier.then(() => answer)
						: answer;
				}
				case 'postToThread':
					posted = true;
					return { result: 'posted', postId: postedPostId };
				default:
					throw new Error(`Unexpected call ${frame.request.call}`);
			}
		},
	});
}

function countSent(
	central: ReturnType<typeof scriptedBoardCentral>,
	call: SentBoardFrame['request']['call'],
): number {
	return central.sent.filter((frame) => frame.request.call === call).length;
}

/** Stands in for the existing Manage panel: the page's `#status` and its create control. */
function ManageStandIn(): ReactElement {
	return createElement(
		'div',
		{ 'data-sb-view': 'workspaces' },
		createElement('p', { id: 'status', role: 'status' }, 'Manage ready'),
		createElement('button', { type: 'button' }, 'Manage stand-in control'),
	);
}

const mountedRoots: Root[] = [];

/** Mounts the Workspaces page in the shell; the returned function unmounts it (as a reload would). */
function mountWorkspacesPage(
	central: ReturnType<typeof scriptedBoardCentral>,
	initialTab: WorkspacesSubTab | 'portal',
	options: { readonly extraTabs?: readonly WorkspacesExtraTab<'portal'>[] } = {},
): () => void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(
			createElement(
				LiveSwitchboardShell,
				{
					navigation,
					personLink: central.ports,
					composeDraftStorage: window.localStorage,
					statusElementId: 'shell-status',
				},
				createElement(OrganizationWorkspacesTabs<'portal'>, {
					initialTab,
					manage: createElement(ManageStandIn),
					organizationId,
					viewerPersonId: personId,
					workspaces: [{ workspaceId, name: 'staging' }],
					ports: central.ports,
					...(options.extraTabs === undefined ? {} : { extraTabs: options.extraTabs }),
				}),
			),
		);
	});
	return (): void => {
		mountedRoots.splice(mountedRoots.indexOf(root), 1);
		root.unmount();
		container.remove();
	};
}

function draftStore(): ComposeDraftStore {
	return createComposeDraftStore({ personId, storage: window.localStorage, organizationId });
}

function clearStoredWorkbenchLayout(): void {
	window.localStorage.removeItem(workbenchLayoutStorageKey(organizationId));
}

beforeEach(() => {
	draftStore().clear();
	clearStoredWorkbenchLayout();
});

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	draftStore().clear();
	clearStoredWorkbenchLayout();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

describe('Workspaces Boards & Inbox | Manage in real Chromium', () => {
	it('mounts the segmented Workspaces switcher inside topbarTitleSlot beside the page title', async (): Promise<void> => {
		await page.viewport(1440, 900);
		const state = signedInAppStateSchema.parse({
			kind: 'signed-in-app',
			centralWebSocketOrigin: null,
			navigation,
			initialRouteContext: {
				kind: 'organization-admin',
				viewerPersonId: 'viewer',
				operationId: threadId,
			},
		});

		const open = vi
			.spyOn(signedInPersonLink, 'openPersonLink')
			.mockResolvedValue({ kind: 'not-opened' });
		const root = createRoot(document.body.appendChild(document.createElement('div')));
		try {
			root.render(
				createElement(
					SignedInAppShell,
					{ navigation: state.navigation },
					renderOrganizationAdminIsland(state),
				),
			);
			const list = page.getByRole('tablist', { name: 'Workspaces view' });
			await expect.element(list).toBeVisible();
			const element = list.element();
			const bar = element.closest('[data-sb-top-bar="desktop"]');
			const titleSlot = element.closest('[data-sb-topbar-title-slot]');
			const pageTitle = bar?.querySelector('[data-sb-page-title]');
			const indicator = element.querySelector('[data-slot="tabs-indicator"]');
			if (!bar || !titleSlot || !pageTitle || !indicator)
				throw new Error('Missing desktop top bar, title slot, page title, or indicator');
			expect(
				element.matches(
					'[data-sb-topbar-title-slot] [data-workspaces-switch] [data-slot="tabs-list"][data-variant="segmented"][data-layout="fit"]',
				),
			).toBe(true);
			expect(element.closest('[data-sb-topbar-right]')).toBeNull();
			expect(pageTitle.nextElementSibling).toBe(titleSlot);
			expect(indicator.classList.contains('tabs-sliding-indicator')).toBe(true);
			const triggers = list.getByRole('tab').elements();
			expect(triggers.map((trigger) => trigger.textContent)).toEqual(['Boards & Inbox', 'Manage']);
			await expect.element(list.getByRole('tab', { name: 'Signing keys' })).not.toBeInTheDocument();
			const titleRect = pageTitle.getBoundingClientRect();
			const listRect = element.getBoundingClientRect();
			expect(listRect.left).toBeGreaterThanOrEqual(titleRect.right);
			expect(Math.abs(listRect.height - 28)).toBeLessThanOrEqual(1);
			await expect.poll(() => indicator.getBoundingClientRect().width).toBeGreaterThan(0);
		} finally {
			root.unmount();
			open.mockRestore();
		}
	});
	it('opens a URL with no tab on Boards & Inbox, reading the Boards, with Manage mounted behind it', async () => {
		const central = boardCentral();
		mountWorkspacesPage(central, readWorkspacesSubTab(''));

		await expect.element(page.getByRole('button', { name: /^Release checklist/u })).toBeVisible();
		await expect
			.element(page.getByRole('tab', { name: 'Boards & Inbox' }))
			.toHaveAttribute('aria-selected', 'true');
		await expect
			.element(page.getByRole('tab', { name: 'Manage' }))
			.toHaveAttribute('aria-selected', 'false');
		await expect
			.poll(() => central.sent.map((frame) => frame.request.call).toSorted())
			.toEqual(['fetchPersonInbox', 'listOrganizationMachines', 'listWorkspaceThreads']);
		// Manage is mounted (hidden) from the start, so its listing and `#status` load under Boards.
		expect(document.querySelectorAll('#status')).toHaveLength(1);
		expect(document.querySelector('[data-sb-view="workspaces"]')?.checkVisibility()).toBe(false);

		await userEvent.click(page.getByRole('tab', { name: 'Manage' }));

		await expect
			.element(page.getByRole('button', { name: 'Manage stand-in control' }))
			.toBeVisible();
		expect(document.querySelectorAll('#status')).toHaveLength(1);
	});

	it('opens ?tab=manage on Manage with nothing read from the Boards until that tab is chosen', async () => {
		const central = boardCentral();
		mountWorkspacesPage(central, readWorkspacesSubTab('?tab=manage'));

		await expect
			.element(page.getByRole('button', { name: 'Manage stand-in control' }))
			.toBeVisible();
		expect(document.querySelectorAll('#status')).toHaveLength(1);
		expect(central.sent).toEqual([]);

		await userEvent.click(page.getByRole('tab', { name: 'Boards & Inbox' }));

		await expect.element(page.getByRole('button', { name: /^Release checklist/u })).toBeVisible();
		await expect
			.poll(() => central.sent.map((frame) => frame.request.call).toSorted())
			.toEqual(['fetchPersonInbox', 'listOrganizationMachines', 'listWorkspaceThreads']);
		// Manage stays mounted (hidden), so its status and sheets keep their state.
		expect(document.querySelectorAll('#status')).toHaveLength(1);
		const manage = document.querySelector('[data-sb-view="workspaces"]');
		expect(manage).not.toBeNull();
		expect(manage?.checkVisibility()).toBe(false);
	});

	it.each([
		{ label: 'desktop', viewport: DESKTOP_VIEWPORT },
		{ label: 'phone', viewport: PHONE_VIEWPORT },
	])(
		'titles the standalone page once with a segmented view switcher ($label)',
		async ({ viewport }) => {
			await page.viewport(viewport.width, viewport.height);
			mountWorkspacesPage(boardCentral(), 'boards');

			const heading = page.getByRole('heading', { level: 1, name: 'Workspaces' });
			await expect.element(heading).toBeVisible();
			await expect.element(page.getByRole('button', { name: /^Release checklist/u })).toBeVisible();
			expect(document.querySelectorAll('h1')).toHaveLength(1);
			const tabsBox = page.getByRole('tablist', { name: 'Workspaces view' }).element();
			expect(tabsBox.getAttribute('data-variant')).toBe('segmented');
			expect(tabsBox.getAttribute('data-layout')).toBe('fit');
			expect(document.documentElement.scrollWidth - window.innerWidth).toBeLessThanOrEqual(0);
		},
	);

	it.each([
		{ label: 'desktop', viewport: DESKTOP_VIEWPORT },
		{ label: 'phone', viewport: PHONE_VIEWPORT },
	])(
		'replies on a thread through the shell composer with one UUIDv7 postToThread ($label)',
		async ({ viewport }) => {
			await page.viewport(viewport.width, viewport.height);
			const central = boardCentral();
			mountWorkspacesPage(central, 'boards');

			await userEvent.click(page.getByRole('button', { name: /^Release checklist/u }));
			await expect
				.element(page.getByRole('list', { name: 'Posts on Release checklist' }))
				.toBeVisible();
			await userEvent.click(page.getByRole('button', { name: 'Reply on Board' }));
			await expect.element(page.getByRole('region', { name: 'Reply on Board' })).toBeVisible();
			await userEvent.click(page.getByRole('textbox', { name: 'Board reply' }));
			await userEvent.keyboard('Shipping it');
			expect(document.documentElement.scrollWidth - window.innerWidth).toBeLessThanOrEqual(0);

			await userEvent.click(page.getByRole('button', { name: 'Post to Board' }));

			await expect.poll(() => document.querySelector('[data-sb-compose-state]')).toBeNull();
			const posts = central.sent.filter((frame) => frame.request.call === 'postToThread');
			expect(posts).toHaveLength(1);
			const body = posts[0]?.request.envelope.body;
			expect(body).toMatchObject({ workspaceId, threadId, body: 'Shipping it', addressees: [] });
			expect(z.uuidv7().safeParse(body?.['operationId']).success).toBe(true);
			expect(draftStore().load()).toBeNull();
		},
	);

	it('shows a confirmed Board post in the open thread and its listing without a reload', async () => {
		// Arrange
		const central = boardCentral();
		mountWorkspacesPage(central, 'boards');
		await userEvent.click(page.getByRole('button', { name: /^Release checklist/u }));
		const posts = page.getByRole('list', { name: 'Posts on Release checklist' });
		await expect.element(posts).toBeVisible();
		expect(posts.element().querySelectorAll('[data-board-post]')).toHaveLength(1);
		await userEvent.click(page.getByRole('button', { name: 'Reply on Board' }));
		await userEvent.click(page.getByRole('textbox', { name: 'Board reply' }));
		await userEvent.keyboard('Shipping it');

		// Act
		await userEvent.click(page.getByRole('button', { name: 'Post to Board' }));

		// Assert: the open thread re-reads its posts, and the listing its preview.
		await expect
			.poll(() => document.querySelector(`[data-board-post="${postedPostId}"]`)?.textContent)
			.toContain('Shipping it');
		const confirmedPost = document.querySelector(`[data-board-post="${postedPostId}"]`);
		expect(confirmedPost?.textContent).toContain('You');
		expect(confirmedPost?.textContent).not.toContain('Person …');
		expect(
			confirmedPost
				?.querySelector('[data-board-post-surface="card"]')
				?.getAttribute('data-board-post-accent'),
		).toBe('viewer');
		expect(posts.element().querySelectorAll('[data-board-post]')).toHaveLength(2);
		expect(countSent(central, 'postToThread')).toBe(1);
		expect(countSent(central, 'listThreadPosts')).toBe(2);
		await expect.poll(() => countSent(central, 'listWorkspaceThreads')).toBe(2);
		await expect
			.element(page.getByRole('button', { name: /^Release checklist/u }))
			.toHaveTextContent(/Shipping it/u);
	});

	it('keeps a confirmed post shown when the thread’s first posts read answers late', async () => {
		// Arrange: central holds the selection's posts read (answered as it stood: one post).
		let releaseFirstPostsRead = (): void => {};
		const firstPostsReadBarrier = new Promise<void>((resolve) => {
			releaseFirstPostsRead = resolve;
		});
		const central = boardCentral({ firstPostsReadBarrier });
		mountWorkspacesPage(central, 'boards');
		await userEvent.click(page.getByRole('button', { name: /^Release checklist/u }));
		await expect.poll(() => countSent(central, 'listThreadPosts')).toBe(1);
		await expect.poll(() => document.querySelector('[aria-label="Loading posts"]')).not.toBeNull();

		// Act: reply from the thread header while its first read is still unanswered.
		await userEvent.click(page.getByRole('button', { name: 'Reply on Board' }));
		await userEvent.click(page.getByRole('textbox', { name: 'Board reply' }));
		await userEvent.keyboard('Shipping it');
		await userEvent.click(page.getByRole('button', { name: 'Post to Board' }));
		await expect.poll(() => document.querySelector('[data-sb-compose-state]')).toBeNull();
		expect(countSent(central, 'postToThread')).toBe(1);
		// The refresh can finish before the first read, which still holds the older post list.
		await expect.poll(() => countSent(central, 'listThreadPosts')).toBe(2);
		releaseFirstPostsRead();

		// Assert: whatever order the answers land in, the confirmed post stays shown.
		await expect.poll(() => countSent(central, 'listWorkspaceThreads')).toBe(2);
		await expect
			.poll(() => document.querySelector(`[data-board-post="${postedPostId}"]`)?.textContent)
			.toContain('Shipping it');
		expect(countSent(central, 'listThreadPosts')).toBe(2);
		expect(
			page
				.getByRole('list', { name: 'Posts on Release checklist' })
				.element()
				.querySelectorAll('[data-board-post]'),
		).toHaveLength(2);
	});

	it('ends the phone page above the fixed bottom tab bar', async () => {
		await page.viewport(390, 1002);
		mountWorkspacesPage(boardCentral({ fillerThreadCount: 12 }), 'boards');
		const threads = page.getByRole('list', { name: 'Threads' });
		await expect.element(threads.getByText('Filler thread 12')).toBeVisible();
		const tabBar = document.querySelector('[data-sb-phone-tab-bar]');
		expect(tabBar).not.toBeNull();
		// The page really scrolls, so the last thread can reach the bar.
		expect(document.documentElement.scrollHeight).toBeGreaterThan(window.innerHeight);

		window.scrollTo(0, document.documentElement.scrollHeight);

		const lastThread = threads.element().querySelector('[data-board-thread]:last-child');
		expect(lastThread).not.toBeNull();
		await expect
			.poll(() => lastThread?.getBoundingClientRect().bottom ?? Number.POSITIVE_INFINITY)
			.toBeLessThanOrEqual(tabBar?.getBoundingClientRect().top ?? 0);
	});

	it('keeps the selected thread and a nudge draft across switching to Manage and back', async () => {
		const central = boardCentral();
		mountWorkspacesPage(central, 'boards');
		await userEvent.click(page.getByRole('button', { name: /^Release checklist/u }));
		await userEvent.click(
			page
				.getByRole('region', { name: 'Seated agents' })
				.getByRole('button', { name: 'Nudge builder-agent' }),
		);
		await expect
			.poll(() =>
				document
					.querySelector('[data-boards-compose-slot] [data-sb-compose-state="open"]')
					?.getAttribute('data-sb-compose-placement'),
			)
			.toBe('pane-bottom');
		const openComposerSection = document.querySelector('[data-sb-compose-state="open"]');
		expect(openComposerSection).not.toBeNull();
		await userEvent.click(page.getByRole('textbox', { name: 'Nudge message' }));
		await userEvent.keyboard('Rebase please');
		await expect.poll(() => draftStore().load()?.markdown).toBe('Rebase please');

		await userEvent.click(page.getByRole('tab', { name: 'Manage' }));
		await expect
			.poll(() =>
				document
					.querySelector('[data-sb-compose-state="open"]')
					?.getAttribute('data-sb-compose-placement'),
			)
			.toBe('floating');
		expect(document.querySelector('[data-sb-compose-state="open"]')).toBe(openComposerSection);
		await userEvent.click(page.getByRole('tab', { name: 'Boards & Inbox' }));

		await expect
			.element(page.getByRole('list', { name: 'Posts on Release checklist' }))
			.toBeVisible();
		await expect
			.poll(() =>
				document
					.querySelector('[data-boards-compose-slot] [data-sb-compose-state="open"]')
					?.getAttribute('data-sb-compose-placement'),
			)
			.toBe('pane-bottom');
		expect(document.querySelector('[data-sb-compose-state="open"]')).toBe(openComposerSection);
		await expect
			.element(page.getByRole('textbox', { name: 'Nudge message' }))
			.toHaveTextContent('Rebase please');
		expect(central.sent.filter((frame) => frame.request.call === 'listThreadPosts')).toHaveLength(
			1,
		);
		expect(central.sent.some((frame) => frame.request.call === 'sendPersonDirectNudge')).toBe(
			false,
		);

		await userEvent.click(page.getByRole('button', { name: 'Discard draft' }));
		await expect.poll(() => document.querySelector('[data-sb-compose-state]')).toBeNull();
		expect(document.querySelector('[data-boards-compose-slot]')?.childElementCount).toBe(0);
		const listBottom = document
			.querySelector('[data-wb-pane="list"]')
			?.getBoundingClientRect().bottom;
		const readerBottom = document
			.querySelector('[data-wb-pane="reader"]')
			?.getBoundingClientRect().bottom;
		const inspectorBottom = document
			.querySelector('[data-wb-pane="inspector"]')
			?.getBoundingClientRect().bottom;
		if (listBottom === undefined || readerBottom === undefined || inspectorBottom === undefined) {
			throw new Error('Expected desktop workbench panes');
		}
		expect(Math.abs(readerBottom - listBottom)).toBeLessThanOrEqual(0.5);
		expect(Math.abs(readerBottom - inspectorBottom)).toBeLessThanOrEqual(0.5);
	});

	it.each([1100, 1280, 1440])(
		'keeps SeatedAgentRow Copy session ID hit-testable without colliding with Nudge and aligns pane bottoms at %dpx',
		async (width) => {
			await page.viewport(width, 900);
			mountWorkspacesPage(boardCentral(), 'boards');
			await userEvent.click(page.getByRole('button', { name: /^Release checklist/u }));
			const seatedRegion = page.getByRole('region', { name: 'Seated agents' });
			const copyButton = seatedRegion.getByRole('button', { name: 'Copy session ID' });
			const nudgeButton = seatedRegion.getByRole('button', { name: 'Nudge builder-agent' });
			await expect.element(copyButton).toBeVisible();
			await expect.element(nudgeButton).toBeVisible();

			const listBottom = document
				.querySelector('[data-wb-pane="list"]')
				?.getBoundingClientRect().bottom;
			const readerBottom = document
				.querySelector('[data-wb-pane="reader"]')
				?.getBoundingClientRect().bottom;
			const inspectorBottom = document
				.querySelector('[data-wb-pane="inspector"]')
				?.getBoundingClientRect().bottom;
			if (listBottom === undefined || readerBottom === undefined || inspectorBottom === undefined) {
				throw new Error('Expected desktop workbench panes');
			}
			expect(Math.abs(readerBottom - listBottom)).toBeLessThanOrEqual(0.5);
			expect(Math.abs(readerBottom - inspectorBottom)).toBeLessThanOrEqual(0.5);

			const copyRect = copyButton.element().getBoundingClientRect();
			const nudgeRect = nudgeButton.element().getBoundingClientRect();
			const overlaps =
				copyRect.left < nudgeRect.right &&
				copyRect.right > nudgeRect.left &&
				copyRect.top < nudgeRect.bottom &&
				copyRect.bottom > nudgeRect.top;
			expect(overlaps).toBe(false);

			const hit = document.elementFromPoint(
				copyRect.left + copyRect.width / 2,
				copyRect.top + copyRect.height / 2,
			);
			expect(hit?.closest('button')).toBe(copyButton.element());
		},
	);

	it('adds a host tab after Boards & Inbox and Manage in one inline row and switches to it and back', async () => {
		// Arrange
		mountWorkspacesPage(boardCentral(), 'boards', {
			extraTabs: [
				{
					id: 'portal',
					label: 'Portal',
					content: createElement('p', null, 'Portal stand-in content'),
				},
			],
		});
		await expect.element(page.getByRole('button', { name: /^Release checklist/u })).toBeVisible();
		const tabList = page.getByRole('tablist', { name: 'Workspaces view' }).element();
		expect(tabList.getAttribute('data-variant')).toBe('segmented');
		expect(tabList.getAttribute('data-layout')).toBe('inline');
		expect(tabList.classList.contains('inline-grid')).toBe(true);
		expect(tabList.classList.contains('w-fit')).toBe(false);
		const tabTops = ['Boards & Inbox', 'Manage', 'Portal'].map((name) =>
			Math.round(page.getByRole('tab', { name }).element().getBoundingClientRect().top),
		);
		expect(new Set(tabTops).size).toBe(1);

		// Act
		await userEvent.click(page.getByRole('tab', { name: 'Portal' }));

		// Assert
		await expect.element(page.getByText('Portal stand-in content')).toBeVisible();
		await expect
			.element(page.getByRole('tab', { name: 'Portal' }))
			.toHaveAttribute('aria-selected', 'true');
		expect(document.querySelector('[data-sb-view="boards-inbox"]')?.checkVisibility()).toBe(false);

		await userEvent.click(page.getByRole('tab', { name: 'Boards & Inbox' }));

		await expect.element(page.getByRole('button', { name: /^Release checklist/u })).toBeVisible();
		await expect
			.element(page.getByRole('tab', { name: 'Boards & Inbox' }))
			.toHaveAttribute('aria-selected', 'true');
		expect(document.querySelector('[data-sb-view="boards-inbox"]')?.checkVisibility()).toBe(true);
	});

	it('keeps the two built-in tabs in a fitted segmented list when the host adds none', async () => {
		mountWorkspacesPage(boardCentral(), 'boards');

		await expect.element(page.getByRole('tab', { name: 'Manage' })).toBeVisible();
		const tabList = page.getByRole('tablist', { name: 'Workspaces view' });
		expect(tabList.element().getAttribute('data-variant')).toBe('segmented');
		expect(tabList.element().getAttribute('data-layout')).toBe('fit');
		expect(tabList.element().classList.contains('w-fit')).toBe(true);
		expect(tabList.getByRole('tab').elements()).toHaveLength(2);
	});

	it('restores the person’s resized Workbench split for the organization after a remount', async () => {
		// Arrange
		const unmount = mountWorkspacesPage(boardCentral(), 'boards');
		const listHandle = page.getByRole('separator', { name: 'Resize Threads pane' });
		await expect.element(listHandle).toHaveAttribute('aria-valuenow', '20');
		const handleElement = listHandle.element();
		if (!(handleElement instanceof HTMLElement))
			throw new Error('The list handle is not an element');
		handleElement.focus();

		// Act
		await userEvent.keyboard('{ArrowRight}');

		// Assert: saved under the organization's key, then read back by a fresh mount.
		await expect.element(listHandle).toHaveAttribute('aria-valuenow', '22');
		const stored: unknown = JSON.parse(
			window.localStorage.getItem(workbenchLayoutStorageKey(organizationId)) ?? 'null',
		);
		expect(stored).toEqual({ listPct: 22, inspectorPct: 21 });

		unmount();
		mountWorkspacesPage(boardCentral(), 'boards');

		await expect
			.element(page.getByRole('separator', { name: 'Resize Threads pane' }))
			.toHaveAttribute('aria-valuenow', '22');
		expect(
			document.querySelector('[data-sb-workbench-grid]')?.getAttribute('data-wb-list-pct'),
		).toBe('22');
	});
});
