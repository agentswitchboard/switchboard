import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { AppShellViews } from './app-shell-views';
import { createInitialPrototypeState, type ViewportMode } from './prototype-state';

const DESKTOP_VIEWPORT = { width: 1440, height: 900 } as const;
const MEDIUM_VIEWPORT = { width: 844, height: 900 } as const;
const PHONE_VIEWPORT = { width: 390, height: 844 } as const;

const mountedRoots: Root[] = [];
const originalUrl = window.location.href;

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	window.history.replaceState(null, '', originalUrl);
	await page.viewport(1280, 800);
});

function ignoreDemoCallback(): void {}

/**
 * The demo's signed-in app in frame-capture mode (`?clean=1`). `explicitViewport` is
 * the URL's `viewport=` (null: the shell follows the window); `startViewport` is what the demo
 * picked on load.
 */
function mountDemoApp(options: {
	readonly route?: 'approvals' | 'workspaces' | 'people';
	readonly explicitViewport: ViewportMode | null;
	readonly startViewport: ViewportMode;
}): void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(
			createElement(AppShellViews, {
				state: {
					...createInitialPrototypeState(),
					appRoute: options.route ?? 'workspaces',
					viewport: options.startViewport,
				},
				clean: true,
				explicitViewport: options.explicitViewport,
				initialWorkspacesTab: 'boards',
				initialAgentLocation: 'pane',
				initialAgentOpen: false,
				approvalsLink: null,
				onOpenApprovals: ignoreDemoCallback,
				sessionStepUpRequestId: null,
				onRouteChange: ignoreDemoCallback,
				onNavigateFlow: ignoreDemoCallback,
				onOpenMobileNav: ignoreDemoCallback,
				onCreateWorkspaceFromProposal: ignoreDemoCallback,
				onOpenCreateWorkspaceSheet: ignoreDemoCallback,
				onUpdateWorkspace: ignoreDemoCallback,
				onOpenMachinesDrawer: ignoreDemoCallback,
				onInspectMachine: ignoreDemoCallback,
				onRequestRevokeMachine: ignoreDemoCallback,
				onRequestRemovePasskey: ignoreDemoCallback,
				onSelectApprovalOption: ignoreDemoCallback,
				onSubmitQuestion: ignoreDemoCallback,
				onDeclineQuestion: ignoreDemoCallback,
				onAbortQuestion: ignoreDemoCallback,
				onDecideSessionAction: ignoreDemoCallback,
				onSettleSessionAction: ignoreDemoCallback,
				onDecideSessionJoin: ignoreDemoCallback,
				onToggleDeviceWorkspace: ignoreDemoCallback,
				onDecideDevice: ignoreDemoCallback,
				onOpenFactorSetup: ignoreDemoCallback,
			}),
		);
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

/** The Boards & Inbox / Manage switch inside one bar (the phone bar or the desktop top bar). */
function workspacesSwitchIn(barSelector: string): {
	readonly boards: ReturnType<typeof page.getByRole>;
	readonly manage: ReturnType<typeof page.getByRole>;
} {
	const group = page
		.elementLocator(requireElement(barSelector))
		.getByRole('group', { name: 'Workspaces view' });
	return {
		boards: group.getByRole('button', { name: 'Boards & Inbox' }),
		manage: group.getByRole('button', { name: 'Manage' }),
	};
}

const PHONE_BAR = '[data-demo-phone-workspaces-bar]';
const DESKTOP_BAR = '[data-sb-top-bar="desktop"]';

describe('Desktop view switches', () => {
	for (const route of ['workspaces', 'approvals'] as const) {
		it.each([844, 1024, 1280, 1360, 1440, 2560])(
			`keeps the ${route} switch between the title and command trigger at %ipx without clipping`,
			async (width: number): Promise<void> => {
				await page.viewport(width, 900);
				mountDemoApp({ route, explicitViewport: null, startViewport: 'desktop' });
				const bar = requireElement(DESKTOP_BAR);
				const title = requireElement(`${DESKTOP_BAR} [data-sb-page-title]`);
				const slot = requireElement('[data-sb-topbar-title-slot]');
				const trigger = requireElement(`${DESKTOP_BAR} [data-sb-agent-trigger]`);
				const label = route === 'workspaces' ? 'Workspaces view' : 'Approvals view';
				await expect
					.element(page.elementLocator(slot).getByRole('group', { name: label }))
					.toBeVisible();
				expect(title.nextElementSibling).toBe(slot);
				expect(title.getBoundingClientRect().right).toBeLessThan(slot.getBoundingClientRect().left);
				const bounds = trigger.getBoundingClientRect();
				const checkedElements = [bar, title, slot];
				if (route === 'workspaces') {
					const signals = requireElement(`${DESKTOP_BAR} [data-sb-topbar-signals]`);
					expect(slot.getBoundingClientRect().right).toBeLessThanOrEqual(
						signals.getBoundingClientRect().left,
					);
					expect(signals.getBoundingClientRect().right).toBeLessThanOrEqual(bounds.left);
					checkedElements.push(signals);
				} else {
					expect(bar.querySelector('[data-sb-topbar-signals]')).toBeNull();
					expect(slot.getBoundingClientRect().right).toBeLessThanOrEqual(bounds.left);
				}
				for (const element of checkedElements) {
					expect(element.scrollWidth, `${label} at ${width}px`).toBeLessThanOrEqual(
						element.clientWidth,
					);
				}
				expect(bar.querySelectorAll('[title]')).toHaveLength(0);
				expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
				if (width <= 1024) {
					expect(bounds.width).toBeCloseTo(Math.max(140, width * 0.22), 0);
					expect(bar.getBoundingClientRect().right - bounds.right).toBeGreaterThanOrEqual(15);
				} else if (width < 1360) {
					expect(bounds.width).toBe(300);
					expect(bar.getBoundingClientRect().right - bounds.right).toBeGreaterThanOrEqual(15);
				} else {
					expect((bounds.left + bounds.right) / 2).toBeCloseTo((width + 56) / 2, 0);
				}
			},
		);
	}

	it.each([844, 1024, 1280])(
		'centres the command trigger on People without a title slot at %ipx',
		async (width: number): Promise<void> => {
			await page.viewport(width, 900);
			mountDemoApp({ route: 'people', explicitViewport: null, startViewport: 'desktop' });
			const bar = requireElement(DESKTOP_BAR);
			expect(bar.querySelector('[data-sb-page-title]')?.textContent).toBe('People');
			expect(bar.querySelector('[data-sb-topbar-title-slot]')).toBeNull();
			const rail = requireElement('[data-sb-rail]').getBoundingClientRect();
			const trigger = requireElement(
				`${DESKTOP_BAR} [data-sb-agent-trigger]`,
			).getBoundingClientRect();
			const leftGap = trigger.left - rail.right;
			const rightGap = bar.getBoundingClientRect().right - trigger.right;
			expect(trigger.width).toBe(420);
			expect(rightGap).toBeGreaterThanOrEqual(15);
			expect(Math.abs(leftGap - rightGap) / 2).toBeLessThanOrEqual(1);
		},
	);
});

describe('AppShellViews Workspaces in real Chromium', () => {
	it('switches Boards & Inbox to Manage and back at 390px, with no sideways overflow', async () => {
		// Arrange: Workspaces on a phone, starting on Boards & Inbox.
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		mountDemoApp({ explicitViewport: 'phone', startViewport: 'phone' });
		const { boards, manage } = workspacesSwitchIn(PHONE_BAR);
		await expect.element(boards).toHaveAttribute('aria-pressed', 'true');
		await expect.element(manage).toBeVisible();
		const boardsSwitchBounds = manage.element().getBoundingClientRect();
		expect(document.querySelector('[data-sb-view="boards-inbox"]')).not.toBeNull();
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		// Act: to Manage.
		await userEvent.click(manage);

		// Assert: Manage shows, the Workbench is gone.
		await expect
			.element(workspacesSwitchIn(PHONE_BAR).manage)
			.toHaveAttribute('aria-pressed', 'true');
		await expect.poll(() => document.querySelector('[data-sb-view="boards-inbox"]')).toBeNull();
		await expect.poll(() => document.querySelector('[data-sb-view="workspaces"]')).not.toBeNull();
		const manageSwitchBounds = workspacesSwitchIn(PHONE_BAR)
			.manage.element()
			.getBoundingClientRect();
		expect(Math.abs(manageSwitchBounds.right - boardsSwitchBounds.right)).toBeLessThanOrEqual(1);
		expect(Math.abs(manageSwitchBounds.top - boardsSwitchBounds.top)).toBeLessThanOrEqual(1);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		// Act: back to Boards & Inbox.
		await userEvent.click(workspacesSwitchIn(PHONE_BAR).boards);

		// Assert: the Workbench is back.
		await expect
			.element(workspacesSwitchIn(PHONE_BAR).boards)
			.toHaveAttribute('aria-pressed', 'true');
		await expect.poll(() => document.querySelector('[data-sb-view="boards-inbox"]')).not.toBeNull();
		expect(document.querySelector('[data-sb-view="workspaces"]')).toBeNull();
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it('keeps the thread being read through a resize to a phone and back (F5)', async () => {
		// Arrange: wide, with the second thread chosen instead of the default one.
		await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
		mountDemoApp({ explicitViewport: null, startViewport: 'desktop' });
		await userEvent.click(
			page.getByRole('button', { name: /^Calm boards split-pane typography pass/u }),
		);
		await expect
			.poll(() => document.querySelector('[data-board-thread-detail="thread-typography"]'))
			.not.toBeNull();

		// Act: narrow to a phone, then widen again.
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		await expect.poll(() => document.querySelector(PHONE_BAR)).not.toBeNull();
		expect(document.querySelector('[data-board-thread-detail="thread-typography"]')).not.toBeNull();
		await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
		await expect.poll(() => document.querySelector(PHONE_BAR)).toBeNull();

		// Assert: the same thread is still being read; the default did not come back.
		expect(document.querySelector('[data-board-thread-detail="thread-typography"]')).not.toBeNull();
		expect(
			document.querySelector('[data-board-thread-detail="thread-central-approvals"]'),
		).toBeNull();
	});

	it('keeps the Workspaces switch in reach on whichever bar shows, narrow to wide and back (F6)', async () => {
		// Arrange: frame-capture mode with no `viewport=`, loaded narrow (so the demo picked phone).
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		mountDemoApp({ explicitViewport: null, startViewport: 'phone' });

		// Narrow: the switch is in the phone bar and works.
		await userEvent.click(workspacesSwitchIn(PHONE_BAR).manage);
		await expect
			.element(workspacesSwitchIn(PHONE_BAR).manage)
			.toHaveAttribute('aria-pressed', 'true');

		// Wider than a phone: the desktop top bar takes over and its switch works.
		await page.viewport(MEDIUM_VIEWPORT.width, MEDIUM_VIEWPORT.height);
		await expect.poll(() => document.querySelector(PHONE_BAR)).toBeNull();
		await expect.element(workspacesSwitchIn(DESKTOP_BAR).boards).toBeVisible();
		await userEvent.click(workspacesSwitchIn(DESKTOP_BAR).boards);
		await expect
			.element(workspacesSwitchIn(DESKTOP_BAR).boards)
			.toHaveAttribute('aria-pressed', 'true');

		// Narrow again: back in the phone bar, still working.
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		await expect.poll(() => document.querySelector(PHONE_BAR)).not.toBeNull();
		await userEvent.click(workspacesSwitchIn(PHONE_BAR).manage);
		await expect
			.element(workspacesSwitchIn(PHONE_BAR).manage)
			.toHaveAttribute('aria-pressed', 'true');
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it('keeps the phone bar while phone chrome is forced (`viewport=phone`), even when widened (F6)', async () => {
		// Arrange
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		mountDemoApp({ explicitViewport: 'phone', startViewport: 'phone' });
		await expect.element(workspacesSwitchIn(PHONE_BAR).boards).toBeVisible();

		// Act: widen past the phone breakpoint.
		await page.viewport(MEDIUM_VIEWPORT.width, MEDIUM_VIEWPORT.height);

		// Assert: the desktop bar stays omitted, so the phone bar keeps the switch, and it works.
		expect(document.querySelector(DESKTOP_BAR)).toBeNull();
		await expect.element(workspacesSwitchIn(PHONE_BAR).manage).toBeVisible();
		await userEvent.click(workspacesSwitchIn(PHONE_BAR).manage);
		await expect
			.element(workspacesSwitchIn(PHONE_BAR).manage)
			.toHaveAttribute('aria-pressed', 'true');
	});
});
