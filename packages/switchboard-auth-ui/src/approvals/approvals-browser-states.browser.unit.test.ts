import { SwitchboardShell } from '@agent-collaboration/switchboard-ui/shell';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { ProviderApprovalCard } from './approval-cards';
import type { ApprovalRequestRecord, M2DecideCallRequest } from './approval-schema';
import {
	ApprovalsHomeView,
	MachineLoginApprovalCard,
	PendingMachineLoginsCard,
} from './device-approval-cards';
import { M2ApprovalsInboxView, type M2ApprovalsInboxViewProps } from './m2-approvals-inbox-view';
import { ProviderQuestionCard } from './provider-question-card';
import { SessionActionApprovalCard } from './session-action-approval-card';
import type { SessionActionApprovalCardRecord } from './session-action-approval-schema';
import { SessionJoinApprovalCard, SessionJoinUnavailableCard } from './session-join-approval-card';
import type { SessionJoinApprovalRecord } from './session-join-approval-schema';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
const LAYOUT_VIEWPORTS = [
	{ label: 'phone', viewport: PHONE_VIEWPORT },
	{ label: 'desktop', viewport: DESKTOP_VIEWPORT },
] as const;
/** Phones scroll the window; from 640px the shell's main view scrolls under its 52px top bar. */
const SCROLLING_VIEWPORTS = [
	{ label: 'phone', viewport: PHONE_VIEWPORT, scroller: 'window', pinnedTop: 52 },
	{ label: 'desktop', viewport: DESKTOP_VIEWPORT, scroller: 'main', pinnedTop: 52 },
] as const;
const COLLAPSE_DELAY_MS = 120;

interface MountedComponent {
	readonly container: HTMLElement;
	readonly rerender: (next: ReactElement) => void;
}

const mountedRoots: Root[] = [];

/** Mounts outside React's act() environment so real browser events drive every update. */
function mountInBrowser(element: ReactElement): MountedComponent {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
	return {
		container,
		rerender: (next): void => {
			flushSync(() => {
				root.render(next);
			});
		},
	};
}

/** The signed-in page frame the approvals route renders inside, in its responsive (live) mode. */
function inShell(children: ReactNode): ReactElement {
	return createElement(
		SwitchboardShell,
		{
			organizationName: 'Example Org',
			activeRoute: 'approvals',
			account: { name: 'Ada Example', email: 'ada@example.test', roleLabel: 'Owner' },
			onSelectRoute: vi.fn(),
			onSignOut: vi.fn(),
		},
		children,
	);
}

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	window.scrollTo({ top: 0 });
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

function readHorizontalPageOverflow(): number {
	return document.documentElement.scrollWidth - window.innerWidth;
}

function rectanglesOverlap(first: DOMRect, second: DOMRect): boolean {
	return (
		first.left < second.right &&
		second.left < first.right &&
		first.top < second.bottom &&
		second.top < first.bottom
	);
}

function requireElement(element: Element | null, description: string): HTMLElement {
	if (!(element instanceof HTMLElement)) {
		throw new Error(`Expected ${description} to be rendered`);
	}
	return element;
}

function requireCard(container: HTMLElement, requestId: string): HTMLElement {
	return requireElement(
		container.querySelector(`[data-sb-approval-card="${requestId}"]`),
		`approval card ${requestId}`,
	);
}

function visibleActionButtons(card: HTMLElement): readonly HTMLElement[] {
	return [...card.querySelectorAll('[data-slot="confirm-action-button"]')].filter(
		(button): button is HTMLElement =>
			button instanceof HTMLElement && button.getBoundingClientRect().width > 0,
	);
}

const LONG_WORKSPACE = `workspace-${'platform-infrastructure-'.repeat(6)}east`;
const LONG_COMMAND = `pnpm --filter @agent-collaboration/sign-in-core exec node scripts/${'deeply/nested/'.repeat(10)}migrate.ts --apply`;
const LONG_TITLE =
	'Run the staging database migration that rewrites every organization membership index and backfills workspace audit history';

type ProviderApprovalRecord = Extract<ApprovalRequestRecord, { kind: 'providerApproval' }>;

/** The machine-session provenance stays fixed; tests vary only these fields. */
type ProviderApprovalOverrides = Partial<
	Pick<ProviderApprovalRecord, 'requestId' | 'status' | 'offer' | 'chosenOptionId'>
> & { readonly workspace?: string; readonly workspaceId?: string };

function buildProviderApproval(overrides: ProviderApprovalOverrides = {}): ProviderApprovalRecord {
	return {
		kind: 'providerApproval',
		requestId: 'apr-browser-01',
		workspaceId: 'ws-staging',
		workspace: 'staging',
		originKind: 'machine_session',
		machineId: 'mac-studio-01',
		expiresLabel: 'Expires in 45m',
		status: 'waiting',
		offer: {
			title: 'Restart the staging worker',
			subject: 'pnpm --filter worker restart',
			options: [
				{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
				{
					id: 3,
					label: 'Abort turn',
					effect: 'abort',
					lasts: { kind: 'thisTurn', kept: 'nowhere' },
				},
			],
		},
		...overrides,
	};
}

function buildSessionAdmission(
	overrides: Partial<SessionActionApprovalCardRecord> = {},
): SessionActionApprovalCardRecord {
	return {
		kind: 'sessionAction',
		requestId: 'session-admission-01',
		workspace: 'staging',
		workspaceId: 'ws-staging',
		machineLabel: 'Build Mac',
		status: 'waiting',
		subject: { kind: 'sessionAdmission', harness: 'codex', agentSessionId: 'chat-browser-01' },
		expiresLabel: 'Expires in 5m',
		decidedAt: null,
		consumedAt: null,
		...overrides,
	};
}

function buildSessionFullAccess(
	overrides: Partial<SessionActionApprovalCardRecord> = {},
): SessionActionApprovalCardRecord {
	return buildSessionAdmission({
		requestId: 'session-full-access-01',
		workspace: 'review-lab',
		workspaceId: 'ws-review',
		subject: {
			kind: 'sessionFullAccess',
			target: {
				kind: 'createSession',
				endpointId: 'endpoint-browser',
				operationId: 'op-browser-full-access',
				mode: 'fullAccess',
			},
			requestedBySessionId: null,
			note: null,
		},
		...overrides,
	});
}

function buildInboxProps(
	overrides: Partial<M2ApprovalsInboxViewProps> = {},
): M2ApprovalsInboxViewProps {
	return {
		organizationId: 'org-browser',
		organizationName: 'Example Org',
		requests: [],
		nextOperationId: () => 'op-browser',
		onDecide: vi.fn(),
		collapseDelayMs: COLLAPSE_DELAY_MS,
		...overrides,
	};
}

describe('M2ApprovalsInboxView long content in real Chromium', () => {
	it.each(SCROLLING_VIEWPORTS)(
		'keeps long titles, commands and workspaces inside the $label page with the FilterBar pinned',
		async ({ viewport, scroller, pinnedTop }) => {
			await page.viewport(viewport.width, viewport.height);
			const requests: readonly ApprovalRequestRecord[] = Array.from(
				{ length: 6 },
				(_unused, index) =>
					buildProviderApproval({
						requestId: `apr-long-${String(index + 1)}`,
						workspace: index % 2 === 0 ? LONG_WORKSPACE : 'staging',
						workspaceId: index % 2 === 0 ? 'ws-long' : 'ws-staging',
						offer: {
							title: `${LONG_TITLE} (${String(index + 1)})`,
							subject: LONG_COMMAND,
							options: buildProviderApproval().offer.options,
						},
					}),
			);
			const { container } = mountInBrowser(
				inShell(
					createElement(M2ApprovalsInboxView, {
						...buildInboxProps({ requests }),
						sessionActions: {
							requests: [buildSessionFullAccess({ workspace: LONG_WORKSPACE })],
							busyRequestIds: new Set<string>(),
							onDecide: vi.fn(),
						},
					}),
				),
			);

			await expect.element(page.getByRole('tab', { name: 'Waiting (7)' })).toBeVisible();
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
			const cards = [...container.querySelectorAll('[data-sb-approval-card]')].filter(
				(card): card is HTMLElement => card instanceof HTMLElement,
			);
			expect(cards).toHaveLength(7);
			for (const card of cards) {
				const cardBox = card.getBoundingClientRect();
				expect(cardBox.right, card.dataset.sbApprovalCard).toBeLessThanOrEqual(window.innerWidth);
				const actions = visibleActionButtons(card);
				expect(actions.length, card.dataset.sbApprovalCard).toBeGreaterThanOrEqual(2);
				for (const [index, action] of actions.entries()) {
					const actionBox = action.getBoundingClientRect();
					expect(actionBox.right).toBeLessThanOrEqual(cardBox.right);
					expect(actionBox.left).toBeGreaterThanOrEqual(cardBox.left);
					for (const other of actions.slice(index + 1)) {
						expect(
							rectanglesOverlap(actionBox, other.getBoundingClientRect()),
							`${card.dataset.sbApprovalCard}: ${action.textContent ?? ''} overlaps ${other.textContent ?? ''}`,
						).toBe(false);
					}
				}
			}

			const bar = requireElement(container.querySelector('[data-slot="filter-bar"]'), 'filter bar');
			if (scroller === 'window') {
				window.scrollTo({ top: document.documentElement.scrollHeight });
				await expect.poll(() => window.scrollY).toBeGreaterThan(200);
			} else {
				const main = requireElement(document.querySelector('main'), 'main view');
				main.scrollTo({ top: main.scrollHeight });
				await expect.poll(() => main.scrollTop).toBeGreaterThan(200);
			}
			expect(Math.round(bar.getBoundingClientRect().top)).toBe(pinnedTop);
			await expect.element(page.getByRole('tab', { name: 'Waiting (7)' })).toBeVisible();
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		},
	);
});

describe('Option A approval button looks in real Chromium', () => {
	it('paints Decline as a crimson wash refusal, Abort turn as a solid crimson stop and Allow for 10 min as a green outline', async () => {
		const request = buildProviderApproval({
			offer: {
				title: 'Restart the staging worker',
				subject: 'pnpm --filter worker restart',
				options: [
					...buildProviderApproval().offer.options,
					{
						id: 4,
						label: 'Allow for 10 min',
						effect: 'allow',
						lasts: { kind: 'forDuration', durationMinutes: 10, kept: 'agentMemory' },
					},
				],
			},
		});
		const { container } = mountInBrowser(
			inShell(createElement(M2ApprovalsInboxView, buildInboxProps({ requests: [request] }))),
		);
		await expect.element(page.getByRole('button', { name: 'Decline' })).toBeVisible();
		const card = requireCard(container, request.requestId);
		const styleOf = (name: string | RegExp): CSSStyleDeclaration =>
			getComputedStyle(page.elementLocator(card).getByRole('button', { name }).element());
		const transparent = 'rgba(0, 0, 0, 0)';

		const decline = styleOf('Decline');
		const abort = styleOf('Abort turn');
		const timedAllow = styleOf(/^Allow for 10 min/u);
		const allowOnce = styleOf('Allow once');

		// Decline carries a quieter crimson wash; Allow for 10 min stays a transparent green outline.
		expect(decline.backgroundColor).not.toBe(transparent);
		expect(decline.borderTopColor).not.toBe(transparent);
		expect(timedAllow.backgroundColor).toBe(transparent);
		expect(timedAllow.borderTopColor).not.toBe(transparent);
		// Abort turn is a solid crimson surface (#991b1b), visibly fuller than Decline's wash.
		expect(abort.backgroundColor).toBe('rgb(153, 27, 27)');
		expect(decline.backgroundColor).not.toBe(abort.backgroundColor);
		expect(allowOnce.backgroundColor).not.toBe(transparent);
		// Decline and Abort share crisp white text; the green outline shares Allow once's green text.
		expect(decline.color).toBe('rgb(255, 255, 255)');
		expect(abort.color).toBe('rgb(255, 255, 255)');
		expect(timedAllow.color).toBe(allowOnce.color);
		expect(decline.color).not.toBe(allowOnce.color);
		// The stop carries the weight of the primary approval; the refusal wash stays lighter.
		expect(abort.fontWeight).toBe(allowOnce.fontWeight);
		expect(Number(decline.fontWeight)).toBeLessThan(Number(abort.fontWeight));
	});
});

describe('M2ApprovalsInboxView empty, filter and keyboard states in real Chromium', () => {
	it('renders the zero-request empty state as a visible card rather than a collapsed region', async () => {
		const { container } = mountInBrowser(
			inShell(createElement(M2ApprovalsInboxView, buildInboxProps())),
		);

		const heading = page.getByRole('heading', { name: 'No pending approvals' });
		await expect.element(heading).toBeVisible();
		await expect
			.element(page.getByRole('tab', { name: 'Waiting (0)' }))
			.toHaveAttribute('aria-selected', 'true');
		expect(container.querySelectorAll('[data-sb-approval-card]')).toHaveLength(0);
		const emptyCard = requireElement(heading.element().closest('[data-slot="card"]'), 'empty card');
		expect(emptyCard.getBoundingClientRect().height).toBeGreaterThan(40);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it('filters to a workspace with nothing waiting from the keyboard, then restores the list with Clear filters', async () => {
		const requests: readonly ApprovalRequestRecord[] = [
			buildProviderApproval(),
			buildProviderApproval({
				requestId: 'apr-browser-prod',
				workspace: 'production-ops',
				workspaceId: 'ws-prod',
				status: 'expired',
			}),
		];
		const { container } = mountInBrowser(
			inShell(createElement(M2ApprovalsInboxView, buildInboxProps({ requests }))),
		);
		const trigger = page.getByRole('button', { name: 'Filter by workspace', exact: true });

		trigger.element().focus();
		await userEvent.keyboard('{Enter}');
		const picker = page.getByRole('dialog', { name: 'Filter by workspace' });
		// Three options stay below the search threshold, so focus starts on the first option.
		expect(picker.getByRole('searchbox').elements()).toHaveLength(0);
		await expect.element(picker.getByRole('button', { name: 'All workspaces (2)' })).toHaveFocus();
		await userEvent.tab();
		await expect.element(picker.getByRole('button', { name: 'staging (1)' })).toHaveFocus();
		await userEvent.tab();
		await expect.element(picker.getByRole('button', { name: 'production-ops (1)' })).toHaveFocus();
		await userEvent.keyboard('{Enter}');

		await expect.element(picker).not.toBeInTheDocument();
		await expect.element(trigger).toHaveFocus();
		await expect
			.element(page.getByRole('heading', { name: 'No matching approvals' }))
			.toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Clear Workspace filter' }))
			.toBeVisible();
		expect(container.querySelectorAll('[data-sb-approval-card]')).toHaveLength(0);

		page.getByRole('button', { name: 'Clear filters' }).element().focus();
		await userEvent.keyboard('{Enter}');

		await expect
			.element(page.getByRole('tab', { name: 'All (2)' }))
			.toHaveAttribute('aria-selected', 'true');
		await expect.poll(() => container.querySelectorAll('[data-sb-approval-card]').length).toBe(2);
		await expect
			.element(page.getByRole('button', { name: 'Clear Workspace filter' }))
			.not.toBeInTheDocument();
	});

	it('switches status tabs with arrows and Enter and returns focus to the picker when the chip clears', async () => {
		const requests: readonly ApprovalRequestRecord[] = [
			buildProviderApproval(),
			buildProviderApproval({
				requestId: 'apr-browser-decided',
				status: 'decided',
				chosenOptionId: 1,
			}),
		];
		const { container } = mountInBrowser(
			inShell(createElement(M2ApprovalsInboxView, buildInboxProps({ requests }))),
		);
		const waiting = page.getByRole('tab', { name: 'Waiting (1)' });
		const decided = page.getByRole('tab', { name: 'Decided (1)' });

		waiting.element().focus();
		await userEvent.keyboard('{ArrowRight}');
		await expect.element(decided).toHaveFocus();
		await userEvent.keyboard('{Enter}');

		await expect.element(decided).toHaveAttribute('aria-selected', 'true');
		await expect
			.poll(() => requireCard(container, 'apr-browser-decided').dataset.sbApprovalStatus)
			.toBe('decided');
		expect(container.querySelector('[data-sb-approval-card="apr-browser-01"]')).toBeNull();
		const indicator = requireElement(
			container.querySelector('[data-slot="tabs-indicator"]'),
			'tabs indicator',
		);
		await expect
			.poll(() => Math.round(indicator.getBoundingClientRect().left))
			.toBe(Math.round(decided.element().getBoundingClientRect().left));

		page.getByRole('button', { name: 'Filter by workspace', exact: true }).element().focus();
		await userEvent.keyboard('{Enter}');
		await userEvent.keyboard('staging');
		await userEvent.tab();
		await userEvent.keyboard('{Enter}');
		const clearChip = page.getByRole('button', { name: 'Clear Workspace filter' });
		await expect.element(clearChip).toBeVisible();
		clearChip.element().focus();
		await userEvent.keyboard('{Enter}');

		await expect.element(clearChip).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Filter by workspace', exact: true }))
			.toHaveFocus();
	});

	it('disables every action of busy requests and refuses real clicks and keyboard activation', async () => {
		const onDecide = vi.fn<(request: M2DecideCallRequest) => void>();
		const onSessionDecide = vi.fn();
		const providerRequest = buildProviderApproval();
		const sessionRequest = buildSessionAdmission();
		const { container } = mountInBrowser(
			inShell(
				createElement(M2ApprovalsInboxView, {
					...buildInboxProps({
						requests: [providerRequest],
						onDecide,
						busyRequestIds: new Set([providerRequest.requestId]),
					}),
					sessionActions: {
						requests: [sessionRequest],
						busyRequestIds: new Set([sessionRequest.requestId]),
						onDecide: onSessionDecide,
					},
				}),
			),
		);
		const providerCard = requireCard(container, providerRequest.requestId);
		const sessionCard = requireCard(container, sessionRequest.requestId);
		expect(sessionCard.getAttribute('aria-busy')).toBe('true');

		const busyActions = [providerCard, sessionCard].flatMap(visibleActionButtons);
		expect(busyActions.length).toBeGreaterThanOrEqual(5);
		expect(busyActions.filter((action) => !action.matches(':disabled'))).toEqual([]);

		await userEvent.click(page.getByRole('button', { name: 'Allow once' }), { force: true });
		await userEvent.click(page.getByRole('button', { name: 'Approve admission' }), { force: true });
		const allowOnce = page.getByRole('button', { name: 'Allow once' }).element();
		allowOnce.focus();
		expect(document.activeElement).not.toBe(allowOnce);
		await userEvent.keyboard('{Enter}');

		expect(onDecide).not.toHaveBeenCalled();
		expect(onSessionDecide).not.toHaveBeenCalled();
	});

	it('shows the non-disclosing unavailable status without any stuck or busy controls', async () => {
		const { container } = mountInBrowser(
			inShell(createElement(SessionJoinUnavailableCard, { allApprovalsHref: '/approvals' })),
		);

		const status = page
			.getByRole('status')
			.filter({ hasText: 'Request not found or no longer visible' });
		await expect.element(status).toBeVisible();
		const unavailable = requireElement(
			container.querySelector('[data-sb-approval-unavailable]'),
			'unavailable card',
		);
		expect(unavailable.querySelectorAll('button')).toHaveLength(0);
		expect(unavailable.querySelector('[aria-busy="true"]')).toBeNull();
		const link = page.getByRole('link', { name: 'All approvals' });
		await expect.element(link).toHaveAttribute('href', '/approvals');
		link.element().focus();
		await expect.element(link).toHaveFocus();
	});
});

const PENDING_LOGINS = [
	{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' },
	{ userCode: 'QRST-UVWX', machineLabel: `ci-runner-${'east-'.repeat(8)}01` },
] as const;

describe('/approvals machine logins versus /device code entry in real Chromium', () => {
	it.each(LAYOUT_VIEWPORTS)(
		'lists only the pending machine logins under the inbox on the $label /approvals page',
		async ({ viewport }) => {
			await page.viewport(viewport.width, viewport.height);
			const { container } = mountInBrowser(
				inShell(
					createElement(
						'div',
						null,
						createElement(M2ApprovalsInboxView, buildInboxProps()),
						createElement(PendingMachineLoginsCard, { pendingLogins: PENDING_LOGINS }),
					),
				),
			);

			await expect.element(page.getByRole('table', { name: 'Pending logins' })).toBeVisible();
			expect(
				page
					.getByRole('heading', { level: 1 })
					.elements()
					.map((h) => h.textContent),
			).toEqual(['Approvals']);
			expect(page.getByRole('heading', { name: 'No pending approvals' }).elements()).toHaveLength(
				1,
			);
			expect(container.querySelector('input[name="user_code"]')).toBeNull();
			expect(container.textContent).not.toContain('Code shown on your machine');
			const reviewLinks = page.getByRole('link', { name: 'Review' });
			expect(reviewLinks.elements().map((link) => link.getAttribute('href'))).toEqual([
				'/device?user_code=WDJB-MJHT',
				'/device?user_code=QRST-UVWX',
			]);
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		},
	);

	it('keeps /approvals free of the code form in the no-Central fallback and links to /device', async () => {
		const { container } = mountInBrowser(
			inShell(
				createElement(ApprovalsHomeView, {
					organizationName: 'Example Org',
					canApproveMachines: true,
					pendingLogins: [],
					showCodeEntry: false,
				}),
			),
		);

		await expect.element(page.getByRole('heading', { name: 'No pending approvals' })).toBeVisible();
		await expect
			.element(page.getByText('Machine login requests in Example Org.', { exact: true }))
			.toBeVisible();
		expect(container.querySelector('input[name="user_code"]')).toBeNull();
		expect(container.textContent).not.toContain('Code shown on your machine');
		await expect
			.element(page.getByRole('link', { name: 'Enter a code from your machine' }))
			.toHaveAttribute('href', '/device');
	});

	it('still renders the machine code entry form on /device', async () => {
		mountInBrowser(
			inShell(
				createElement(ApprovalsHomeView, {
					organizationName: 'Example Org',
					canApproveMachines: true,
					pendingLogins: PENDING_LOGINS,
					viewMarker: 'device-approval',
				}),
			),
		);

		const codeField = page.getByRole('textbox', { name: 'Code shown on your machine' });
		await expect.element(codeField).toBeVisible();
		await expect.element(codeField).toHaveAttribute('placeholder', 'XXXX-XXXX');
		await expect.element(page.getByRole('button', { name: 'Continue' })).toBeVisible();
		expect(page.getByRole('link', { name: 'Enter a code from your machine' }).elements()).toEqual(
			[],
		);
	});
});

const MINIMUM_PHONE_TARGET_PX = 44;

/** Where the browser lays out the `::after` tap target, which is centred on its button. */
function readPhoneHitbox(button: Element): DOMRect {
	const style = getComputedStyle(button, '::after');
	const width = Number.parseFloat(style.width);
	const height = Number.parseFloat(style.height);
	const box = button.getBoundingClientRect();
	return new DOMRect(
		box.left + (box.width - width) / 2,
		box.top + (box.height - height) / 2,
		width,
		height,
	);
}

/**
 * Scrolls only the window. `scrollIntoView` would also scroll an `overflow: hidden` ancestor, which
 * uncovers a tap target that ancestor clips.
 */
function centreInWindow(button: Element): void {
	const box = button.getBoundingClientRect();
	window.scrollBy({ top: box.top + box.height / 2 - window.innerHeight / 2, behavior: 'instant' });
}

/** The target is at least 44px each way, and all four of its edges really belong to the button. */
function expectReachablePhoneHitbox(button: Element): DOMRect {
	centreInWindow(button);
	const label = button.textContent ?? '';
	const hitbox = readPhoneHitbox(button);
	expect(hitbox.width, `${label} width`).toBeGreaterThanOrEqual(MINIMUM_PHONE_TARGET_PX);
	expect(hitbox.height, `${label} height`).toBeGreaterThanOrEqual(MINIMUM_PHONE_TARGET_PX);
	const centerX = hitbox.left + hitbox.width / 2;
	const centerY = hitbox.top + hitbox.height / 2;
	const edges = {
		top: [centerX, hitbox.top + 0.5],
		bottom: [centerX, hitbox.bottom - 0.5],
		left: [hitbox.left + 1.5, centerY],
		right: [hitbox.right - 1.5, centerY],
	} as const;
	for (const [edge, [x, y]] of Object.entries(edges)) {
		const hit = document.elementFromPoint(x, y);
		expect(hit?.closest('button'), `${label} ${edge} edge`).toBe(button);
	}
	return hitbox;
}

/**
 * Presses inside the tap target but below the painted button. The reach check comes first because
 * the click may scroll a clipping ancestor to find its point.
 */
async function pressBelowPaintedButton(button: Element): Promise<void> {
	const hitbox = expectReachablePhoneHitbox(button);
	const box = button.getBoundingClientRect();
	const overhang = hitbox.bottom - box.bottom;
	expect(overhang).toBeGreaterThan(2);
	await userEvent.click(button, {
		position: { x: box.width / 2, y: box.height + overhang - 2 },
	});
}

describe('/device phone tap targets in real Chromium', () => {
	const workspaces = [
		{ id: 'ws-staging', name: 'staging', description: 'Staging workspace' },
		{ id: 'ws-review', name: 'review-lab', description: 'Review workspace' },
	] as const;
	const machineLogin = (
		surface: 'card' | 'pane',
		handlers: { readonly onApprove: () => void; readonly onDeny: () => void },
	): ReactElement =>
		inShell(
			createElement(MachineLoginApprovalCard, {
				surface,
				userCode: 'WDJB-MJHT',
				machineLabel: 'build-mac',
				organizationName: 'Example Org',
				status: 'waiting',
				workspaces,
				selectedWorkspaceIds: ['ws-staging'],
				onToggleWorkspace: vi.fn(),
				...handlers,
			}),
		);

	it.each(['card', 'pane'] as const)(
		'keeps the Deny and Approve login targets whole and apart on the %s surface',
		async (surface) => {
			await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
			const onApprove = vi.fn();
			const onDeny = vi.fn();
			const { container } = mountInBrowser(machineLogin(surface, { onApprove, onDeny }));
			const deny = page.getByRole('button', { name: 'Deny' }).element();
			const approve = page.getByRole('button', { name: 'Approve login' }).element();

			expectReachablePhoneHitbox(deny);
			expectReachablePhoneHitbox(approve);

			expect(rectanglesOverlap(readPhoneHitbox(deny), readPhoneHitbox(approve))).toBe(false);
			const workspaceList = requireElement(container.querySelector('fieldset'), 'workspace list');
			expect(readPhoneHitbox(approve).top).toBeGreaterThanOrEqual(
				workspaceList.getBoundingClientRect().bottom,
			);
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

			await pressBelowPaintedButton(approve);
			expect(onApprove).toHaveBeenCalledOnce();
			expect(onDeny).not.toHaveBeenCalled();
		},
	);

	it('denies from a press below the painted Deny button', async () => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		const onApprove = vi.fn();
		const onDeny = vi.fn();
		mountInBrowser(machineLogin('card', { onApprove, onDeny }));

		await pressBelowPaintedButton(page.getByRole('button', { name: 'Deny' }).element());

		expect(onDeny).toHaveBeenCalledOnce();
		expect(onApprove).not.toHaveBeenCalled();
	});

	it('keeps the Continue target whole and clear of the code field', async () => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		const onSubmitCode = vi.fn<(userCode: string) => void>();
		mountInBrowser(
			inShell(
				createElement(ApprovalsHomeView, {
					organizationName: 'Example Org',
					canApproveMachines: false,
					pendingLogins: [],
					showManualCodeEntry: true,
					onSubmitCode,
				}),
			),
		);
		const codeField = page.getByRole('textbox', { name: 'Code shown on your machine' });
		await userEvent.fill(codeField, 'WDJB-MJHT');
		const submit = page.getByRole('button', { name: 'Continue' }).element();

		const hitbox = expectReachablePhoneHitbox(submit);

		expect(rectanglesOverlap(hitbox, codeField.element().getBoundingClientRect())).toBe(false);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		await pressBelowPaintedButton(submit);
		expect(onSubmitCode).toHaveBeenCalledExactlyOnceWith('WDJB-MJHT');
	});

	it('adds no tap target and no action row padding on desktop', async () => {
		await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
		mountInBrowser(machineLogin('card', { onApprove: vi.fn(), onDeny: vi.fn() }));
		const approve = page.getByRole('button', { name: 'Approve login' }).element();
		const actionRow = requireElement(
			approve.parentElement?.parentElement ?? null,
			'machine login action row',
		);

		expect(getComputedStyle(approve, '::after').content).toBe('none');
		expect(getComputedStyle(actionRow).paddingBottom).toBe('0px');
	});
});

async function revealTechnicalDetail(
	card: ReturnType<typeof page.elementLocator>,
	value: string,
): Promise<void> {
	const details = card.element().querySelector('details');
	expect(details?.open).toBe(false);
	await expect.element(card.getByText(value)).not.toBeVisible();
	await userEvent.click(card.getByText('Technical details'));
	expect(details?.open).toBe(true);
	await expect.element(card.getByText(value)).toBeVisible();
}

describe('D119 session admission and session_full_access cards in real Chromium', () => {
	it('renders distinct anatomy for session admission and full access requests', async () => {
		const { container } = mountInBrowser(
			inShell(
				createElement(
					'div',
					null,
					createElement(SessionActionApprovalCard, {
						request: buildSessionAdmission(),
						onDecide: vi.fn(),
					}),
					createElement(SessionActionApprovalCard, {
						request: buildSessionFullAccess(),
						onDecide: vi.fn(),
					}),
				),
			),
		);
		const admission = page.elementLocator(requireCard(container, 'session-admission-01'));
		const fullAccess = page.elementLocator(requireCard(container, 'session-full-access-01'));

		await expect.element(admission).toHaveAttribute('data-sb-approval-kind', 'sessionAdmission');
		await expect.element(admission.getByText('Session admission', { exact: true })).toBeVisible();
		await expect
			.element(admission.getByRole('heading', { name: 'Admit local chat session to workspace?' }))
			.toBeVisible();
		await expect
			.element(admission.getByRole('button', { name: 'Approve admission' }))
			.toBeEnabled();
		expect(admission.getByRole('button', { name: 'Approve full access' }).elements()).toHaveLength(
			0,
		);

		await expect.element(fullAccess).toHaveAttribute('data-sb-approval-kind', 'sessionFullAccess');
		await expect.element(fullAccess.getByText('Full access', { exact: true })).toBeVisible();
		await expect
			.element(fullAccess.getByRole('heading', { name: 'Allow full access for new session?' }))
			.toBeVisible();
		await revealTechnicalDetail(admission, 'Session ID');
		await revealTechnicalDetail(fullAccess, 'op-browser-full-access');
		await expect
			.element(fullAccess.getByRole('button', { name: 'Approve full access' }))
			.toBeEnabled();
		expect(fullAccess.getByRole('button', { name: 'Approve admission' }).elements()).toHaveLength(
			0,
		);
	});

	it('locks a full access card after a real-click decision settles and refuses further decisions', async () => {
		const onDecide = vi.fn();
		const waiting = buildSessionFullAccess();
		const render = (request: SessionActionApprovalCardRecord): ReactElement =>
			inShell(
				createElement(SessionActionApprovalCard, {
					request,
					collapseDelayMs: COLLAPSE_DELAY_MS,
					onDecide,
				}),
			);
		const { container, rerender } = mountInBrowser(render(waiting));
		expect(requireCard(container, waiting.requestId).dataset.sbApprovalStatus).toBe('waiting');
		// The page holds only this card; page-level locators stay valid as its content settles.
		const card = page;

		await userEvent.click(card.getByRole('button', { name: 'Approve full access' }));
		expect(onDecide).toHaveBeenCalledExactlyOnceWith(waiting.requestId, 'approve');

		rerender(render({ ...waiting, status: 'approved', decidedAt: '2026-12-09T10:00:00.000Z' }));
		const confirmed = requireElement(
			container.querySelector('[data-confirm-state="confirmed"]'),
			'confirmed approve action',
		);
		await expect.element(confirmed).toHaveTextContent('Approved');
		await expect.element(confirmed).toBeDisabled();
		await userEvent.click(confirmed, { force: true });

		const details = card.getByRole('button', { name: /Details/u });
		await expect.element(details).toHaveAttribute('aria-expanded', 'false');
		await expect.poll(() => container.querySelector('[data-confirm-state]')).toBeNull();
		await expect.element(card.getByText('Approved', { exact: true })).toBeVisible();
		const detailsToggle = details.element();
		detailsToggle.focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(detailsToggle).toHaveAttribute('aria-expanded', 'true');
		await expect.element(detailsToggle).toHaveTextContent(/Hide/u);
		expect(card.getByRole('button', { name: 'Approve full access' }).elements()).toHaveLength(0);
		expect(card.getByRole('button', { name: 'Decline' }).elements()).toHaveLength(0);

		expect(onDecide).toHaveBeenCalledTimes(1);
	});

	it('decides a session join card from the keyboard and shows a locked receipt once terminal', async () => {
		const onApprove = vi.fn();
		const onDecline = vi.fn();
		const waiting: SessionJoinApprovalRecord = {
			requestId: '019a3dce-2000-7000-8000-00000000b001',
			status: 'waiting',
			expiresLabel: 'Expires in 9m',
			harness: 'claude-code',
			sessionId: 'ses-019a3dce-browser-01',
			machineLabel: 'mac-studio-01',
			workspaceName: LONG_WORKSPACE,
			workspaceId: '019a3dce-2000-7000-8000-0000000000w1',
		};
		const render = (request: SessionJoinApprovalRecord): ReactElement =>
			inShell(
				createElement(SessionJoinApprovalCard, {
					request,
					collapseDelayMs: COLLAPSE_DELAY_MS,
					onApprove,
					onDecline,
				}),
			);
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		const { container, rerender } = mountInBrowser(render(waiting));
		expect(requireCard(container, waiting.requestId).dataset.sbApprovalStatus).toBe('waiting');
		// The page holds only this card; page-level locators stay valid as its content settles.
		const card = page;
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		const decline = card.getByRole('button', { name: 'Decline' });
		const approve = card.getByRole('button', { name: 'Approve join' });
		decline.element().focus();
		await userEvent.tab();
		await expect.element(approve).toHaveFocus();
		await userEvent.keyboard('{Enter}');
		expect(onApprove).toHaveBeenCalledExactlyOnceWith(waiting.requestId);

		rerender(render({ ...waiting, status: 'approved' }));
		await expect.element(card.getByText(/Decision receipt · Approved/u)).toBeInTheDocument();
		await expect.element(approve).not.toBeInTheDocument();
		expect(card.getByRole('button', { name: 'Decline' }).elements()).toHaveLength(0);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		expect(onApprove).toHaveBeenCalledTimes(1);
		expect(onDecline).not.toHaveBeenCalled();
	});
});

it.each([PHONE_VIEWPORT, { width: 1440, height: 900 }])(
	'fits the decided workspace badge on all four expanded cards at $width px',
	async ({ width, height }: { width: number; height: number }): Promise<void> => {
		await page.viewport(width, height);
		const workspace = 'Switchboard';
		const workspaceId = 'ws-review';
		const { container } = mountInBrowser(
			createElement(
				'div',
				null,
				createElement(SessionActionApprovalCard, {
					keepDecidedExpanded: true,
					request: buildSessionAdmission({ workspace, workspaceId, status: 'approved' }),
					onDecide: vi.fn(),
				}),
				createElement(SessionJoinApprovalCard, {
					keepDecidedExpanded: true,
					request: {
						workspaceId,
						workspaceName: workspace,
						requestId: 'join',
						harness: 'codex',
						sessionId: 'session',
						machineLabel: 'Build Mac',
						expiresLabel: 'Ended',
						status: 'approved',
					},
					onApprove: vi.fn(),
					onDecline: vi.fn(),
				}),
				createElement(ProviderApprovalCard, {
					keepDecidedExpanded: true,
					request: buildProviderApproval({
						workspace,
						workspaceId,
						status: 'decided',
						chosenOptionId: 1,
					}),
					onSelectOption: vi.fn(),
				}),
				createElement(ProviderQuestionCard, {
					keepDecidedExpanded: true,
					request: {
						kind: 'providerQuestion',
						workspaceId,
						workspace,
						originKind: 'switchboard_bot',
						machineId: null,
						requestId: 'question',
						status: 'decided',
						expiresLabel: 'Ended',
						offer: {
							prompt: 'Continue?',
							fields: [{ kind: 'boolean', fieldId: 1, label: 'Proceed', required: true }],
						},
					},
					onSubmit: vi.fn(),
					onDecline: vi.fn(),
				}),
			),
		);
		const cards = container.querySelectorAll('[data-sb-approval-card]');
		expect(cards).toHaveLength(4);
		for (const card of cards) {
			const label = requireElement(
				card.querySelector(
					'[data-slot="badge"][title="ws-review"] > span, [data-slot="badge"] > span[title="Switchboard"]',
				),
				'workspace badge',
			);
			expect(label.textContent).toBe(workspace);
			expect(label.clientWidth).toBeGreaterThan(0);
			expect
				.soft(label.scrollWidth, card.getAttribute('data-sb-approval-kind') ?? '')
				.toBeLessThanOrEqual(label.clientWidth);
			const header = requireElement(card.firstElementChild, 'decided header');
			expect.soft(getComputedStyle(header).containerType).toBe('inline-size');
		}
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	},
);

it('wraps the entire command on a phone without horizontal scrolling', async (): Promise<void> => {
	await page.viewport(390, 844);
	const request = buildProviderApproval();
	const subject = `deploy --artifact=${'abcdef'.repeat(70)} --verify`;
	const { container } = mountInBrowser(
		createElement(ProviderApprovalCard, {
			request: { ...request, offer: { ...request.offer, subject } },
			onSelectOption: vi.fn(),
		}),
	);
	const command = requireElement(
		container.querySelector('[data-sb-approval-command]'),
		'full command',
	);
	expect(command.textContent).toBe(subject);
	expect(command.scrollWidth).toBeLessThanOrEqual(command.clientWidth);
	const style = getComputedStyle(command);
	expect(
		command.clientHeight -
			Number.parseFloat(style.paddingTop) -
			Number.parseFloat(style.paddingBottom),
	).toBeGreaterThan(Number.parseFloat(style.lineHeight));
	expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
});
