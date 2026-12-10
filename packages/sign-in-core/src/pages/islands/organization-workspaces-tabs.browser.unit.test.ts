import {
	createComposeDraftStore,
	type ComposeDraftStore,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { z } from 'zod';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';
import {
	scriptedBoardCentral,
	type SentBoardFrame,
} from '#sign-in-core/pages/islands/board-central-test-harness';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/live-switchboard-shell';
import {
	OrganizationWorkspacesTabs,
	readWorkspacesSubTab,
	type WorkspacesSubTab,
} from '#sign-in-core/pages/islands/organization-workspaces-tabs';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

const organizationId = organizationIdSchema.parse('019a3dce-8000-7000-8000-000000000001');
const workspaceId = '019a3dce-8000-7000-8000-000000000002';
const threadId = '019a3dce-8000-7000-8000-000000000003';
const actorId = '019a3dce-8000-7000-8000-000000000004';
const machineId = '019a3dce-8000-7000-8000-000000000005';
const postId = '019a3dce-8000-7000-8000-000000000006';
const organization = { organizationId, organizationName: 'Acme Corp', role: 'owner' };
const navigation = signedInNavigationStateSchema.parse({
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

/** Central answering the Board reads, and `posted` for a post. */
function boardCentral(): ReturnType<typeof scriptedBoardCentral> {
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
								postCount: 1,
								lastPostAtMs: 1_796_000_000_000,
								lastPostPreview: 'Ready for review',
								seatedActors: [builder],
							},
						],
						next: null,
					};
				case 'fetchPersonInbox':
					return { items: [], next: null };
				case 'listThreadPosts':
					return {
						posts: [
							{
								workspaceId,
								threadId,
								postId,
								authorActorId: actorId,
								authorIdentity: builder.identity,
								body: 'Ready for **review**',
								addressees: [],
								createdAtMs: 1_796_000_000_000,
							},
						],
						actors: [builder],
						nextCursor: null,
					};
				case 'postToThread':
					return { result: 'posted', postId };
				default:
					throw new Error(`Unexpected call ${frame.request.call}`);
			}
		},
	});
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

function mountWorkspacesPage(
	central: ReturnType<typeof scriptedBoardCentral>,
	initialTab: WorkspacesSubTab,
): void {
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
				createElement(OrganizationWorkspacesTabs, {
					initialTab,
					manage: createElement(ManageStandIn),
					organizationId,
					workspaces: [{ workspaceId, name: 'staging' }],
					ports: central.ports,
				}),
			),
		);
	});
}

function draftStore(): ComposeDraftStore {
	return createComposeDraftStore({ storage: window.localStorage, organizationId });
}

beforeEach(() => {
	draftStore().clear();
});

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	draftStore().clear();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

describe('Workspaces Boards & Inbox | Manage in real Chromium', () => {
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
		expect(central.sent.map((frame) => frame.request.call)).toEqual([
			'listWorkspaceThreads',
			'fetchPersonInbox',
		]);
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
		expect(central.sent.map((frame) => frame.request.call)).toEqual([
			'listWorkspaceThreads',
			'fetchPersonInbox',
		]);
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
		'titles the page Workspaces once with the sub-tabs right-aligned beside it ($label)',
		async ({ viewport }) => {
			await page.viewport(viewport.width, viewport.height);
			mountWorkspacesPage(boardCentral(), 'boards');

			const heading = page.getByRole('heading', { level: 1, name: 'Workspaces' });
			await expect.element(heading).toBeVisible();
			await expect.element(page.getByRole('button', { name: /^Release checklist/u })).toBeVisible();
			expect(document.querySelectorAll('h1')).toHaveLength(1);
			const headingBox = heading.element().getBoundingClientRect();
			const tabsBox = page.getByRole('tablist', { name: 'Workspaces view' }).element();
			const tabsRect = tabsBox.getBoundingClientRect();
			const rowRect = tabsBox.parentElement?.getBoundingClientRect();
			// Right-aligned: the tab list ends at its header row's right edge, right of the title.
			expect(rowRect).toBeDefined();
			expect(Math.abs((rowRect?.right ?? 0) - tabsRect.right)).toBeLessThanOrEqual(1);
			expect(tabsRect.left).toBeGreaterThanOrEqual(headingBox.right);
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

	it('keeps the selected thread and a nudge draft across switching to Manage and back', async () => {
		const central = boardCentral();
		mountWorkspacesPage(central, 'boards');
		await userEvent.click(page.getByRole('button', { name: /^Release checklist/u }));
		await userEvent.click(page.getByRole('button', { name: 'Nudge builder-agent' }));
		await userEvent.click(page.getByRole('textbox', { name: 'Nudge message' }));
		await userEvent.keyboard('Rebase please');
		await expect.poll(() => draftStore().load()?.markdown).toBe('Rebase please');

		await userEvent.click(page.getByRole('tab', { name: 'Manage' }));
		await userEvent.click(page.getByRole('tab', { name: 'Boards & Inbox' }));

		await expect
			.element(page.getByRole('list', { name: 'Posts on Release checklist' }))
			.toBeVisible();
		await expect
			.element(page.getByRole('textbox', { name: 'Nudge message' }))
			.toHaveTextContent('Rebase please');
		expect(central.sent.filter((frame) => frame.request.call === 'listThreadPosts')).toHaveLength(
			1,
		);
		expect(central.sent.some((frame) => frame.request.call === 'sendPersonDirectNudge')).toBe(
			false,
		);
	});
});
