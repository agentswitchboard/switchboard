import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { AppShellViews } from './app-shell-views';
import { createInitialPrototypeState } from './prototype-state';

const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
const PHONE_VIEWPORT = { width: 390, height: 844 } as const;

const mountedRoots: Root[] = [];

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

/** The demo's signed-in app on Workspaces, answering the real viewport (frame-capture mode). */
function mountWorkspacesApp(): void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	const noop = (): void => {};
	flushSync(() => {
		root.render(
			createElement(AppShellViews, {
				state: { ...createInitialPrototypeState(), appRoute: 'workspaces', viewport: 'phone' },
				clean: true,
				initialWorkspacesTab: 'boards',
				initialAgentLocation: 'pane',
				initialAgentOpen: false,
				onRouteChange: noop,
				onNavigateFlow: noop,
				onOpenMobileNav: noop,
				onViewChange: noop,
				onCreateWorkspaceFromProposal: noop,
				onOpenCreateWorkspaceSheet: noop,
				onUpdateWorkspace: noop,
				onOpenMachinesDrawer: noop,
				onInspectMachine: noop,
				onRequestRevokeMachine: noop,
				onRequestRemovePasskey: noop,
				onSelectApprovalOption: noop,
				onSubmitQuestion: noop,
				onDeclineQuestion: noop,
				onAbortQuestion: noop,
				onDecideSessionAction: noop,
				onSettleSessionAction: noop,
				onDecideSessionJoin: noop,
				onToggleDeviceWorkspace: noop,
				onDecideDevice: noop,
				onOpenFactorSetup: noop,
			}),
		);
	});
}

function readHorizontalPageOverflow(): number {
	return document.documentElement.scrollWidth - window.innerWidth;
}

describe('AppShellViews Workspaces on a phone in real Chromium', () => {
	it('switches Boards & Inbox to Manage and back at 390px, with no sideways overflow', async () => {
		// Arrange: Workspaces on a phone, starting on Boards & Inbox.
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		mountWorkspacesApp();
		const workspacesView = page.getByRole('group', { name: 'Workspaces view' });
		const boardsSwitch = workspacesView.getByRole('button', { name: 'Boards & Inbox' });
		const manageSwitch = workspacesView.getByRole('button', { name: 'Manage' });
		await expect.element(boardsSwitch).toHaveAttribute('aria-pressed', 'true');
		await expect.element(manageSwitch).toBeVisible();
		expect(document.querySelector('[data-sb-view="boards-inbox"]')).not.toBeNull();
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		// Act: to Manage.
		await userEvent.click(manageSwitch);

		// Assert: Manage shows, the Workbench is gone.
		await expect.element(manageSwitch).toHaveAttribute('aria-pressed', 'true');
		await expect.poll(() => document.querySelector('[data-sb-view="boards-inbox"]')).toBeNull();
		await expect.poll(() => document.querySelector('[data-sb-view="workspaces"]')).not.toBeNull();
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		// Act: back to Boards & Inbox.
		await userEvent.click(boardsSwitch);

		// Assert: the Workbench is back.
		await expect.element(boardsSwitch).toHaveAttribute('aria-pressed', 'true');
		await expect.poll(() => document.querySelector('[data-sb-view="boards-inbox"]')).not.toBeNull();
		expect(document.querySelector('[data-sb-view="workspaces"]')).toBeNull();
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});
});
