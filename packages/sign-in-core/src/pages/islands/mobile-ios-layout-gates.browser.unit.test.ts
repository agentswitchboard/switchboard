import '@agent-collaboration/switchboard-ui/topology.css';
import { PeoplePanel, WorkspaceMembersSheet } from '@agent-collaboration/switchboard-auth-ui/admin';
import {
	allBoardsFilter,
	BoardsInboxPanel,
	type BoardAuthorView,
} from '@agent-collaboration/switchboard-auth-ui/boards';
import {
	AuthErrorView,
	SignInCardView,
	StepUpConfirmationView,
} from '@agent-collaboration/switchboard-auth-ui/ceremony';
import { MachinesPanel } from '@agent-collaboration/switchboard-auth-ui/machines';
import {
	CeremonyFrame,
	FilterBar,
	Input,
	OtpInput,
	Textarea,
	toast,
	ToastRegion,
} from '@agent-collaboration/switchboard-ui';
import {
	createComposeDraft,
	FloatingNudgeComposer,
	setComposeDraftUiState,
} from '@agent-collaboration/switchboard-ui/markdown';
import { SwitchboardShell } from '@agent-collaboration/switchboard-ui/shell';
import { SwitchboardGraphCanvas } from '@agent-collaboration/switchboard-ui/topology';
import { createElement, Fragment, useMemo, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';
import { AgentSurfaceAskInput } from '#sign-in-core/pages/islands/agent-surface/agent-surface-panels';
import { scriptedBoardCentral } from '#sign-in-core/pages/islands/board-central-test-harness';
import {
	allowDeclineApprovalView,
	organizationId,
	standInCentral,
} from '#sign-in-core/pages/islands/live-approvals-test-harness';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import { OrganizationWorkspacesTabs } from '#sign-in-core/pages/islands/organization-workspaces-tabs';
import { SignedInApprovals } from '#sign-in-core/pages/islands/signed-in-approvals';
import type { WireApprovalRequestView } from '#sign-in-core/person-link/person-link-calls';

import { installAppZoomGuard } from './app-zoom-guard';

const phones = [
	{ width: 390, height: 844 },
	{ width: 360, height: 800 },
];
const controlsViewports = [
	...phones.map((viewport) => ({ ...viewport, phone: true })),
	{ width: 1440, height: 900, phone: false },
];
const shellProps = {
	organizationName: 'Research',
	account: { name: 'Ada Example', email: 'ada@example.invalid', roleLabel: 'Owner' },
	onSignOut: vi.fn(),
};
let root: Root | undefined;

function mount(element: ReactElement): void {
	const container = document.createElement('div');
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
	flushSync((): void => mounted.render(element));
}

afterEach(async (): Promise<void> => {
	root?.unmount();
	root = undefined;
	toast.clear();
	document.body.replaceChildren();
	window.scrollTo(0, 0);
	await page.viewport(1280, 800);
});

function requiredElement(selector: string): HTMLElement {
	const found = document.querySelector(selector);
	if (!(found instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
	return found;
}

function expectPageFits(): void {
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
}

function checkTextEntry(selector: string, phone: boolean): void {
	const field = requiredElement(selector);
	expect(field.matches(':disabled'), selector).toBe(false);
	expect(field.getBoundingClientRect().width, selector).toBeGreaterThan(0);
	const size = Number.parseFloat(getComputedStyle(field).fontSize);
	if (phone) expect(size, selector).toBeGreaterThanOrEqual(12);
	expect(size, selector).toBeLessThan(16);
}

it('blocks page gestures while leaving the map in charge of touch input', async (): Promise<void> => {
	await page.viewport(393, 852);
	installAppZoomGuard(document);
	installAppZoomGuard(document);
	mount(createElement(SwitchboardGraphCanvas, { nodes: [], edges: [] }));
	const pane = requiredElement('[data-sb-topology-canvas] .react-flow__pane');
	expect(getComputedStyle(document.body).touchAction).toBe('manipulation');
	expect(getComputedStyle(pane).touchAction).toBe('none');
	for (const target of [document.body, pane]) {
		const gesture = new Event('gesturestart', { bubbles: true, cancelable: true });
		target.dispatchEvent(gesture);
		expect(gesture.defaultPrevented).toBe(true);
	}
});

function composer(state: 'open' | 'minimized'): ReactElement {
	const draft = createComposeDraft(
		{
			kind: 'boardThread',
			workspaceId: 'research',
			workspaceLabel: 'Research',
			threadId: 'release',
			threadLabel: 'Release',
		},
		'Draft reply',
	);
	return createElement(FloatingNudgeComposer, {
		draft: setComposeDraftUiState(draft, state),
		onDraftChange: vi.fn(),
		onDiscard: vi.fn(),
		onSend: vi.fn(),
		createOperationId: (): string => '019a3dce-2000-7000-8000-000000000123',
	});
}

it.each(controlsViewports)(
	'sizes editable controls and keeps email segments intact in the three-column Members table at $width px',
	async ({ width, height, phone }): Promise<void> => {
		await page.viewport(width, height);
		const emailForm = { email: '', invalid: false, onEmailChange: vi.fn(), onSubmit: vi.fn() };
		mount(
			createElement(
				Fragment,
				null,
				createElement(Input, { id: 'entry' }),
				createElement(Textarea, { id: 'notes' }),
				createElement(OtpInput, { id: 'code', value: '', onChange: vi.fn() }),
				createElement(AgentSurfaceAskInput, {
					value: '',
					phase: 'ready',
					hasDraft: false,
					matches: [],
					selectedMatchIndex: null,
					onValueChange: vi.fn(),
					onSelectMatchIndex: vi.fn(),
					onChooseMatch: vi.fn(),
					onSubmitAsk: vi.fn(),
					onStop: vi.fn(),
				}),
				createElement(MachinesPanel, {
					authority: { kind: 'can_manage' },
					view: {
						kind: 'ready',
						machines: [
							{
								machineId: 'machine',
								enrollmentId: 'enrollment',
								enrollmentGeneration: 1,
								label: 'Laptop',
								state: 'active',
								presence: { kind: 'unknown' },
								allowedWorkspaces: [],
								createdAtMillis: 1,
								updatedAtMillis: 1,
							},
						],
					},
				}),
				createElement(PeoplePanel, {
					members: [
						{ id: 'bob', name: 'Bob Patel', email: 'bob@example.invalid', roleLabel: 'Member' },
						{
							id: 'member-001',
							name: 'Fixture Owner',
							email: 'browser-member-001@example.invalid',
							roleLabel: 'Owner',
						},
					],
					lookup: { ...emailForm, pending: false, resultMessage: '' },
					invite: { ...emailForm, sending: false, status: null },
					onLookupEmail: vi.fn(),
				}),
			),
		);
		for (const selector of [
			'#entry',
			'#notes',
			'#code',
			'[data-agent-ask-row] > input',
			'#membership-email',
			'#invite-email',
		]) {
			checkTextEntry(selector, phone);
		}
		if (phone)
			expect(
				requiredElement('[data-agent-ask-row] > input').getBoundingClientRect().height,
			).toBeGreaterThanOrEqual(36);
		const members = page.getByRole('table', { name: 'Members' });
		expect(
			Array.from(members.element().querySelectorAll('thead th')).map((cell) =>
				cell.textContent?.trim(),
			),
		).toEqual(['Name', 'Email', 'Role']);
		const table = members.element();
		expect(table.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
		if (phone) {
			const send = requiredElement('[data-agent-ask-row] button');
			const rect = send.getBoundingClientRect();
			const targetWidth = Number.parseFloat(getComputedStyle(send, '::after').minWidth);
			expect(targetWidth).toBeGreaterThanOrEqual(44);
			expect(rect.left + rect.width / 2 + targetWidth / 2).toBeLessThanOrEqual(window.innerWidth);
		}
		const rows = table.querySelectorAll('tbody tr');
		expect(
			Array.from(rows, (row) =>
				Array.from(row.querySelectorAll('td'), (cell) => cell.textContent?.trim()),
			),
		).toEqual([
			['Bob Patel', 'bob@example.invalid', 'Member'],
			['Fixture Owner', 'browser-member-001@example.invalid', 'Owner'],
		]);
		await Promise.all(
			['bob@example.invalid', 'browser-member-001@example.invalid'].map(
				async (address: string): Promise<void> => {
					const email = members.getByRole('button', { name: `Look up ${address}`, exact: true });
					expect(email.elements()).toHaveLength(1);
					await expect.element(email).toBeVisible();
					const button = email.element();
					expect(button.closest('td')?.cellIndex).toBe(1);
					expect(button.textContent).toBe(address);
					expect(getComputedStyle(button).wordBreak).not.toBe('break-all');
					const textNodes = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
					const range = document.createRange();
					while (textNodes.nextNode()) {
						const textNode = textNodes.currentNode;
						if (textNode instanceof Text && textNode.length > 0) {
							range.selectNodeContents(textNode);
							expect(range.getClientRects().length, textNode.data).toBe(1);
						}
					}
				},
			),
		);
		expectPageFits();
	},
);

it.each(controlsViewports)(
	'sizes the native role selector in the members sheet at $width px',
	async ({ width, height, phone }): Promise<void> => {
		await page.viewport(width, height);
		mount(
			createElement(WorkspaceMembersSheet, {
				open: true,
				onOpenChange: vi.fn(),
				workspaceId: 'research',
				workspaceName: 'Research',
				members: [
					{
						membershipId: 'member',
						personId: 'ada',
						displayName: 'Ada',
						email: null,
						role: 'workspace_operator',
						isSelf: false,
						isLastWorkspaceManager: false,
					},
				],
				canManageMembers: true,
				viewerIsLastWorkspaceManager: false,
				hasMore: false,
				onLoadMore: vi.fn(),
				onRemoveMember: vi.fn(),
				onChangeMemberRole: vi.fn(),
			}),
		);
		await expect.element(page.getByRole('combobox', { name: 'Role for Ada' })).toBeVisible();
		checkTextEntry('select[aria-label="Role for Ada"]', phone);
		expectPageFits();
	},
);

it.each(controlsViewports)(
	'preserves composer padding and sizes the loaded Markdown editor at $width px',
	async ({ width, height, phone }): Promise<void> => {
		await page.viewport(width, height);
		mount(composer('open'));
		await expect.element(page.getByRole('textbox', { name: 'Board reply' })).toBeVisible();
		checkTextEntry('[data-sb-compose-state="open"] [contenteditable="true"]', phone);
		const sheet = requiredElement('[data-sb-compose-state="open"]');
		const style = getComputedStyle(sheet);
		for (const side of ['padding-top', 'padding-right', 'padding-bottom', 'padding-left']) {
			expect(Number.parseFloat(style.getPropertyValue(side)), side).toBeGreaterThanOrEqual(10.5);
		}
		if (phone) expect(sheet.getBoundingClientRect().height).toBeLessThanOrEqual(height * 0.75);
		expectPageFits();
	},
);

it('anchors the minimized composer in landscape after the phone tabs disappear', async (): Promise<void> => {
	await page.viewport(667, 375);
	mount(createElement(SwitchboardShell, shellProps, composer('minimized')));
	const pill = requiredElement('[data-sb-compose-state="minimized"]');
	const bounds = pill.getBoundingClientRect();
	expect(getComputedStyle(pill).bottom).toBe('14px');
	expect(bounds.bottom).toBeLessThanOrEqual(375);
	expect(bounds.bottom).toBeGreaterThanOrEqual(375 - 20);
	expectPageFits();
});

it('reserves space for both sticky headers on phone board posts', async (): Promise<void> => {
	await page.viewport(390, 844);
	const author: BoardAuthorView = { kind: 'person', label: 'Ada' };
	const reader = createElement(BoardsInboxPanel, {
		workspaces: [{ id: 'research', name: 'Research' }],
		threads: {
			kind: 'loaded',
			value: [
				{
					workspaceId: 'research',
					workspaceName: 'Research',
					threadId: 'release',
					title: 'Release plan',
					state: 'active',
					postCount: 2,
					lastPostAtMs: 2000,
					lastPostPreview: 'Ready',
					seatedActors: [],
				},
			],
		},
		inbox: { kind: 'loaded', value: [] },
		filter: allBoardsFilter,
		onFilterChange: vi.fn(),
		onSelectThread: vi.fn(),
		selectedThreadId: 'release',
		threadPosts: {
			kind: 'loaded',
			value: [
				{ postId: 'brief', author, markdown: 'Check the build.', createdAtMs: 1000 },
				{ postId: 'reply', author, markdown: 'Ready', createdAtMs: 2000 },
			],
		},
	});
	mount(
		createElement(
			SwitchboardShell,
			{ ...shellProps, fullBleed: true, activeRoute: 'workspaces' },
			reader,
		),
	);
	const posts = document.querySelectorAll('[data-board-post]');
	expect(posts).toHaveLength(2);
	for (const post of posts) {
		expect(Number.parseFloat(getComputedStyle(post).scrollMarginTop)).toBeGreaterThanOrEqual(140);
	}
	expectPageFits();
});

it.each(controlsViewports)(
	'keeps ceremony gutters independent of the body insets at $width px',
	async ({ width, height, phone }): Promise<void> => {
		await page.viewport(width, height);
		const responsiveFrame = { children: 'Responsive' };
		const phoneFrame = { isPhone: true, children: 'Phone' };
		mount(
			createElement(
				Fragment,
				null,
				createElement(CeremonyFrame, responsiveFrame),
				createElement(CeremonyFrame, phoneFrame),
			),
		);
		const gutters = [...document.querySelectorAll('.sb-ceremony-surface')].map(
			(frame): string[] => {
				const style = getComputedStyle(frame);
				return [style.paddingLeft, style.paddingRight];
			},
		);
		const responsive = phone ? '14px' : '21px';
		expect(gutters).toEqual([
			[responsive, responsive],
			['21px', '21px'],
		]);
		expectPageFits();
	},
);

it.each([
	{ surface: 'card', desktopPadding: '21px' },
	{ surface: 'recessed', desktopPadding: '17.5px' },
] as const)(
	'fits the six app code slots inside Confirm app on the $surface surface at 360px and preserves desktop padding',
	async ({ surface, desktopPadding }): Promise<void> => {
		await page.viewport(360, 800);
		mount(
			createElement(StepUpConfirmationView, {
				surface,
				activeMethod: 'app',
				onConfirmAppCode: vi.fn(),
				onConfirmRecoveryCode: vi.fn(),
			}),
		);
		const card = requiredElement('#step-up');
		await Promise.all(card.getAnimations({ subtree: true }).map((animation) => animation.finished));
		const cardRect = card.getBoundingClientRect();
		const cardStyle = getComputedStyle(card);
		const otp = requiredElement('#step-up-app [data-slot="otp-input"]');
		const otpBox = otp.getBoundingClientRect();
		const confirmButtonBox = page
			.getByRole('button', { name: 'Confirm app', exact: true })
			.element()
			.getBoundingClientRect();
		expect(otp.querySelectorAll('[data-slot="otp-slot"]')).toHaveLength(6);
		expect(otpBox.width).toBeGreaterThan(0);
		expect(otpBox.left).toBeGreaterThanOrEqual(confirmButtonBox.left);
		expect(otpBox.right).toBeLessThanOrEqual(confirmButtonBox.right);
		expect(otpBox.left).toBeGreaterThanOrEqual(
			cardRect.left + Number.parseFloat(cardStyle.borderLeftWidth),
		);
		expect(otpBox.right).toBeLessThanOrEqual(
			cardRect.right - Number.parseFloat(cardStyle.borderRightWidth),
		);
		expectPageFits();

		await page.viewport(1440, 900);
		expect(cardStyle.paddingLeft).toBe(desktopPadding);
		expect(cardStyle.paddingRight).toBe(desktopPadding);
	},
);

it('keeps the CLI retry command on one line inside the error card at 360px', async (): Promise<void> => {
	await page.viewport(360, 800);
	const command = 'codex-router central login';
	mount(
		createElement(AuthErrorView, {
			heading: 'Sign-in link expired',
			description: 'This link is no longer valid.',
			steps: ['Start again from the sign-in page in this browser.'],
			commandLineRetryCommand: command,
		}),
	);
	await document.fonts.ready;
	const content = requiredElement('[data-sb-view="auth-error"]');
	const kbd = requiredElement('[data-sb-view="auth-error"] kbd');
	const text = document.createRange();
	text.selectNodeContents(kbd);
	expect(kbd.textContent).toBe(command);
	expect(kbd.getClientRects()).toHaveLength(1);
	expect(text.getClientRects()).toHaveLength(1);
	expect(kbd.getBoundingClientRect().right).toBeLessThanOrEqual(
		content.getBoundingClientRect().right,
	);
	expectPageFits();
});

it('aligns flexible Turnstile with the passkey button at 360px and preserves desktop card padding', async (): Promise<void> => {
	await page.viewport(360, 800);
	mount(
		createElement(SignInCardView, {
			onPasskeySignIn: vi.fn(),
			onGitHubSignIn: vi.fn(),
			onGoogleSignIn: vi.fn(),
			turnstileSlot: createElement(
				'div',
				{ id: 'sign-in-captcha', className: 'w-full' },
				createElement('div', { style: { minWidth: '300px', width: '100%', height: '65px' } }),
			),
		}),
	);

	const card = requiredElement('[data-slot="card"]');
	const cardRect = card.getBoundingClientRect();
	const cardStyle = getComputedStyle(card);
	const content = requiredElement('[data-sb-view="sign-in-card"]').getBoundingClientRect();
	const widget = requiredElement('#sign-in-captcha > div').getBoundingClientRect();
	const passkey = page
		.getByRole('button', { name: 'Continue with Passkey', exact: true })
		.element()
		.getBoundingClientRect();
	expect(content.width).toBeGreaterThanOrEqual(300);
	expect(widget.left).toBeGreaterThanOrEqual(
		cardRect.left + Number.parseFloat(cardStyle.borderLeftWidth),
	);
	expect(widget.right).toBeLessThanOrEqual(
		cardRect.right - Number.parseFloat(cardStyle.borderRightWidth),
	);
	expect(Math.abs(widget.left - passkey.left)).toBeLessThanOrEqual(1);
	expect(Math.abs(widget.width - passkey.width)).toBeLessThanOrEqual(1);
	expectPageFits();

	await page.viewport(1440, 900);
	const desktopStyle = getComputedStyle(card);
	expect(desktopStyle.paddingLeft).toBe('31.5px');
	expect(desktopStyle.paddingRight).toBe('31.5px');
});

it.each([
	{ width: 390, mode: 'responsive', offset: '52px' },
	{ width: 1440, mode: 'phone', offset: '52px' },
	{ width: 390, mode: 'desktop', offset: '0px' },
	{ width: 1440, mode: 'responsive', offset: '0px' },
])(
	'places the sticky filter in a $mode shell at $width px',
	async ({ width, mode, offset }): Promise<void> => {
		await page.viewport(width, 844);
		mount(
			createElement(
				SwitchboardShell,
				{ ...shellProps, ...(mode === 'responsive' ? {} : { isPhone: mode === 'phone' }) },
				createElement(FilterBar, { primary: 'Filter' }),
				createElement(
					'ol',
					null,
					Array.from({ length: 100 }, (_, index) =>
						createElement('li', { key: index }, String(index)),
					),
				),
			),
		);
		const bar = requiredElement('[data-slot="filter-bar"]');
		expect(getComputedStyle(bar).top).toBe(offset);
		if (offset === '52px') {
			const header = requiredElement('[data-sb-top-bar="phone"]');
			expect(getComputedStyle(header).position).toBe('sticky');
			expect(getComputedStyle(header).top).toBe('0px');
			expect(header.getBoundingClientRect().height).toBeGreaterThanOrEqual(52);
			window.scrollTo(0, 300);
			await expect.poll((): number => window.scrollY).toBe(300);
			expect(header.getBoundingClientRect().top).toBe(0);
			expect(bar.getBoundingClientRect().top).toBe(52);
			expectPageFits();
		}
	},
);

it('applies phone offsets and input sizing inside a phone frame on a wide screen', async (): Promise<void> => {
	await page.viewport(1440, 900);
	mount(
		createElement(
			'div',
			{ 'data-sb-phone': 'true' },
			createElement(FilterBar, { primary: 'Filter' }),
			createElement(Input, { id: 'frame-entry' }),
		),
	);
	expect(getComputedStyle(requiredElement('[data-slot="filter-bar"]')).top).toBe('52px');
	checkTextEntry('#frame-entry', true);
});

function requestId(index: number): string {
	return `019a3dce-2000-7000-8000-${index.toString(16).padStart(12, '0')}`;
}

function queueItem(index: number): WireApprovalRequestView {
	const view = allowDeclineApprovalView(requestId(index), { kind: 'waiting', status: 'pending' });
	if (view.kind !== 'providerApproval') throw new Error('Expected a provider approval');
	return {
		...view,
		offer: {
			...view.offer,
			title: `Review change ${String(index)}`,
			// A tall single card keeps the browser from clamping the old queue offset to zero itself.
			description:
				index === 16 ? 'Check the pending changes before continuing. '.repeat(100) : null,
		},
	};
}

async function mountApprovals(): Promise<void> {
	const central = standInCentral({
		views: Array.from({ length: 32 }, (_, index) => queueItem(index)),
		sessionApproval: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
	});
	const organization = { organizationId, organizationName: 'Research', role: 'owner' };
	const navigation = signedInNavigationStateSchema.parse({
		page: '/approvals',
		destinations: ['/approvals', '/me', '/people'],
		activeOrganization: organization,
		choices: [organization],
		showOrganizationAdmin: true,
		accountEmail: 'ada@example.invalid',
	});
	mount(createElement(SignedInApprovals, { navigation, personLink: central.ports }));
	await expect.poll((): number => document.querySelectorAll('[data-approval-row]').length).toBe(32);
	await expect.element(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
}

function checkPhoneTarget(control: Element): DOMRect {
	const rect = control.getBoundingClientRect();
	const centerX = rect.left + rect.width / 2;
	const centerY = rect.top + rect.height / 2;
	const horizontal = Math.max(22, rect.width / 2) - 1;
	for (const direction of [-1, 1]) {
		expect(
			control.contains(document.elementFromPoint(centerX + direction * horizontal, centerY)),
			control.outerHTML,
		).toBe(true);
		expect(
			control.contains(document.elementFromPoint(centerX, centerY + direction * 21)),
			control.outerHTML,
		).toBe(true);
	}
	return rect;
}

it.each([360, 393])(
	'keeps the approvals header and filters independently tappable at %i px',
	async (width): Promise<void> => {
		await page.viewport(width, 800);
		await mountApprovals();
		const refresh = page.getByRole('button', { name: 'Refresh', exact: true }).element();
		expect(refresh.closest('[data-sb-top-bar="phone"]')).not.toBeNull();
		expect(page.getByRole('button', { name: 'Refresh', exact: true }).elements()).toHaveLength(1);
		const refreshBox = checkPhoneTarget(refresh);
		expect(refreshBox.width).toBe(32);
		expect(refreshBox.height).toBe(32);
		expect(document.querySelector('[data-sb-top-bar="phone"] [data-sb-agent-trigger]')).toBeNull();
		const fab = requiredElement('[data-sb-phone-agent-fab]').getBoundingClientRect();
		expect(fab.bottom).toBeLessThan(
			requiredElement('[data-sb-phone-tab-bar]').getBoundingClientRect().top,
		);
		// 32px chips over 28px pills, 14px apart, so their 44px tap areas meet and never overlap.
		const bar = requiredElement('[data-approvals-filter-bar]');
		const [filters, types] = bar.children;
		if (!filters || !types) throw new Error('Missing filter rows');
		expect(types.getBoundingClientRect().top - filters.getBoundingClientRect().bottom).toBe(14);
		const controls = bar.querySelectorAll('button');
		expect(controls).toHaveLength(8);
		for (const control of controls) checkPhoneTarget(control);
		for (const row of [filters, types]) expect(row.scrollWidth).toBe(row.clientWidth);
		// Five pills with these counts fit one line from 390px. At 360px, depending on host sans
		// metrics (macOS SF Pro vs Linux DejaVu/Liberation Sans), they fit on one line (74px) or wrap
		// cleanly to two independently tappable lines (119.5px); `checkPhoneTarget` above already
		// verifies 44×44 tap separation for all 8 controls.
		expect(width === 360 ? [74, 119.5] : [74]).toContain(bar.getBoundingClientRect().height);
		expectPageFits();
	},
);

function WorkspacesPage(props: { readonly ports: PersonLinkCallPorts }): ReactElement {
	const [viewSlot, setViewSlot] = useState<HTMLDivElement | null>(null);
	return createElement(
		SwitchboardShell,
		{
			...shellProps,
			activeRoute: 'workspaces',
			fullBleed: true,
			phoneTopbarViewSlot: useMemo(() => createElement('div', { ref: setViewSlot }), []),
		},
		createElement(OrganizationWorkspacesTabs, {
			organizationId,
			initialTab: 'boards',
			topbarSlot: null,
			phoneTopbarSlot: viewSlot,
			manage: createElement('p', null, 'Manage panel'),
			workspaces: [],
			ports: props.ports,
		}),
	);
}

it.each([360, 393])(
	'puts the Workspaces switch in the phone top bar alone at %i px',
	async (width): Promise<void> => {
		await page.viewport(width, 800);
		const central = scriptedBoardCentral({
			organizationId,
			script: () => ({ items: [], next: null }),
		});
		mount(createElement(WorkspacesPage, { ports: central.ports }));
		await expect.element(page.getByRole('tab', { name: /Inbox 0/u })).toBeVisible();
		const views = page.getByRole('tablist', { name: 'Workspaces view' });
		expect(document.querySelectorAll('[aria-label="Workspaces view"]')).toHaveLength(1);
		expect(views.element().closest('[data-sb-top-bar="phone"]')).not.toBeNull();
		const tabs = views.element().querySelectorAll('[role="tab"]');
		expect(Array.from(tabs, (tab) => tab.textContent)).toEqual(['Boards', 'Manage']);
		for (const tab of [
			...tabs,
			...requiredElement('[aria-label="Board view"]').querySelectorAll('[role="tab"]'),
		])
			checkPhoneTarget(tab);
		expectPageFits();
		await userEvent.click(views.getByRole('tab', { name: 'Manage' }));
		await expect.element(page.getByText('Manage panel')).toBeVisible();
	},
);

function checkPhoneFlow(): void {
	const main = requiredElement('main');
	const fixed = [...main.querySelectorAll('*')].filter(
		(node): boolean => getComputedStyle(node).position === 'fixed',
	);
	expect(fixed).toHaveLength(0);
	expect(getComputedStyle(main).overflowY).toBe('visible');
	expectPageFits();
}

async function openQueueItem(index: number): Promise<number> {
	const row = requiredElement(`[data-approval-row="${requestId(index)}"]`);
	row.scrollIntoView({ block: 'center' });
	await expect.poll((): number => window.scrollY).toBeGreaterThan(200);
	const saved = window.scrollY;
	await userEvent.click(page.elementLocator(row));
	await expect.element(page.getByRole('button', { name: 'Back to Queue' })).toBeVisible();
	return saved;
}

function checkReaderHeader(): DOMRect {
	const header = requiredElement('[data-approvals-reader-header]');
	const bounds = header.getBoundingClientRect();
	const back = requiredElement('[aria-label="Back to Queue"]').getBoundingClientRect();
	const toggle = requiredElement('[data-wb-inspector-toggle]').getBoundingClientRect();
	expect(Math.abs(toggle.top - back.top)).toBeLessThanOrEqual(2);
	expect(bounds.height).toBeLessThanOrEqual(52);
	expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
	expect(getComputedStyle(requiredElement('[data-approvals-stack]')).overflowY).toBe('visible');
	checkPhoneFlow();
	return bounds;
}

it.each(phones)(
	'jumps below both sticky bars and restores the scrolled queue at $width px',
	async ({ width, height }): Promise<void> => {
		await page.viewport(width, height);
		await mountApprovals();
		checkPhoneFlow();
		const saved = await openQueueItem(12);
		const card = requiredElement(`[data-approvals-card-item="${requestId(12)}"]`);
		expect(Number.parseFloat(getComputedStyle(card).scrollMarginTop)).toBeGreaterThanOrEqual(100);
		await expect.poll((): number => Math.round(card.getBoundingClientRect().top)).toBe(108);
		const header = checkReaderHeader();
		expect(header.top).toBe(52);
		expect(card.getBoundingClientRect().top).toBeGreaterThanOrEqual(header.bottom);
		await userEvent.click(page.getByRole('tab', { name: 'Single card' }));
		await expect
			.poll((): number => document.querySelectorAll('[data-approvals-card-item]').length)
			.toBe(1);
		const back = page.getByRole('button', { name: 'Back to Queue' });
		await userEvent.click(back);
		await expect.poll((): number => Math.abs(window.scrollY - saved)).toBeLessThanOrEqual(1);

		const longOffset = await openQueueItem(16);
		await expect.poll((): number => window.scrollY).toBe(0);
		expect(document.documentElement.scrollHeight).toBeGreaterThan(height + 200);
		checkReaderHeader();
		await userEvent.click(back);
		await expect.poll((): number => Math.abs(window.scrollY - longOffset)).toBeLessThanOrEqual(1);

		const shortOffset = await openQueueItem(10);
		await expect.poll((): number => window.scrollY).toBe(0);
		expect(document.querySelectorAll('[data-approvals-card-item]')).toHaveLength(1);
		const reader = requiredElement('[data-wb-pane="reader"]');
		const main = requiredElement('main');
		const tabs = requiredElement('[data-sb-phone-tab-bar]').getBoundingClientRect();
		const clearance = Number.parseFloat(getComputedStyle(main).paddingBottom);
		expect(reader.getBoundingClientRect().bottom + clearance).toBeCloseTo(height, 0);
		expect(reader.getBoundingClientRect().bottom).toBeLessThanOrEqual(tabs.top);
		expect(getComputedStyle(main).backgroundColor).toBe(getComputedStyle(reader).backgroundColor);
		await userEvent.click(back);
		await expect.poll((): number => Math.abs(window.scrollY - shortOffset)).toBeLessThanOrEqual(1);
		checkPhoneFlow();
	},
);

it.each(phones)(
	'centres the minimized composer and notifications above the tabs at $width px',
	async ({ width, height }): Promise<void> => {
		await page.viewport(width, height);
		toast.info('Changes saved', { durationMs: 0 });
		mount(
			createElement(
				SwitchboardShell,
				shellProps,
				composer('minimized'),
				createElement(ToastRegion),
			),
		);
		const tabs = requiredElement('[data-sb-phone-tab-bar]').getBoundingClientRect();
		expect(tabs.bottom).toBe(height);
		expect(tabs.height).toBeGreaterThan(0);
		for (const selector of ['[data-sb-compose-state="minimized"]', '[data-slot="toast-region"]']) {
			const overlay = requiredElement(selector).getBoundingClientRect();
			expect(overlay.height).toBeGreaterThan(0);
			expect(overlay.bottom).toBeLessThanOrEqual(tabs.top);
			expect(overlay.left).toBeGreaterThan(0);
			expect(Math.abs(overlay.left - (width - overlay.right))).toBeLessThanOrEqual(1);
		}
		expectPageFits();
	},
);

it.each([
	{ width: 360, height: 800 },
	{ width: 390, height: 844 },
	{ width: 440, height: 956 },
])(
	'keeps granted Release Operations on one unclipped line beside Withdraw access inside SwitchboardShell at $width px in list and map views',
	async ({ width, height }): Promise<void> => {
		await page.viewport(width, height);
		const machine = {
			machineId: '019a3dce-2000-7000-8000-0000000000b1',
			enrollmentId: '019a3dce-2000-7000-8000-0000000000e1',
			enrollmentGeneration: 2,
			label: 'Studio Mac',
			state: 'active',
			presence: { kind: 'connected', connectedSinceMillis: 1 },
			allowedWorkspaces: [
				{
					workspaceId: 'ws-release-ops',
					workspaceName: 'Release Operations',
					state: 'active',
					updatedAtMillis: 2,
				},
				{
					workspaceId: 'ws-sb',
					workspaceName: 'Switchboard',
					state: 'withdrawn',
					updatedAtMillis: 1,
				},
			],
			createdAtMillis: 1,
			updatedAtMillis: 2,
		} as const;
		const second = {
			...machine,
			machineId: '019a3dce-2000-7000-8000-0000000000b2',
			enrollmentId: '019a3dce-2000-7000-8000-0000000000e2',
			label: 'Laptop',
			allowedWorkspaces: [],
		} as const;
		for (const viewMode of ['list', 'map'] as const) {
			root?.unmount();
			document.body.replaceChildren();
			mount(
				createElement(
					SwitchboardShell,
					{ ...shellProps, activeRoute: 'machines', pendingApprovalCount: 8 },
					createElement(MachinesPanel, {
						authority: { kind: 'can_manage' },
						viewMode,
						selectedEnrollmentId: machine.enrollmentId,
						renderTopologyMap: (): ReactElement => createElement('div', null, 'Topology'),
						view: { kind: 'ready', machines: [machine, second], knownWorkspaces: [] },
						onToggleWorkspaceAllowance: vi.fn(),
						onRevoke: vi.fn(),
						onCopyId: vi.fn(),
					}),
				),
			);
			await document.fonts.ready;
			const rowEl = requiredElement(`[data-machine-row="${machine.enrollmentId}"]`);
			if (viewMode === 'list') {
				const secondRowEl = requiredElement(`[data-machine-row="${second.enrollmentId}"]`);
				expect(Number.parseFloat(getComputedStyle(rowEl).borderTopWidth)).toBeGreaterThan(0);
				expect(Number.parseFloat(getComputedStyle(secondRowEl).borderTopWidth)).toBeGreaterThan(0);
				expect(Number.parseFloat(getComputedStyle(rowEl).borderTopLeftRadius)).toBeGreaterThan(0);
			} else {
				const outerCard = rowEl.closest('[data-slot="card"]');
				if (!outerCard) throw new Error('Missing outer Card around map Selected machine');
				expect(Number.parseFloat(getComputedStyle(outerCard).borderTopWidth)).toBeGreaterThan(0);
				expect(Number.parseFloat(getComputedStyle(rowEl).borderTopWidth)).toBe(0);
			}
			const wsRow = rowEl.querySelector<HTMLElement>(
				'[data-machine-workspace-row="ws-release-ops"]',
			);
			if (!wsRow) throw new Error('Missing Release Operations row');
			const wsLabel = Array.from(wsRow.querySelectorAll<HTMLElement>('span')).find(
				(span) => span.textContent === 'Release Operations',
			);
			if (!wsLabel) throw new Error('Missing Release Operations label');
			const range = document.createRange();
			range.selectNodeContents(wsLabel);
			const withdrawButton = wsRow.querySelector('button');
			if (!withdrawButton) throw new Error('Missing Withdraw access button');
			expect(range.getClientRects(), `${viewMode} at ${String(width)}px`).toHaveLength(1);
			expect(
				wsLabel.scrollWidth,
				`${viewMode} label clipped at ${String(width)}px`,
			).toBeLessThanOrEqual(wsLabel.clientWidth);
			const statusText = Array.from(wsRow.querySelectorAll('span')).find(
				(span) => span.textContent === 'Granted',
			);
			if (!statusText) throw new Error('Missing Granted status label');
			const statusDot = statusText.previousElementSibling;
			if (!statusDot) throw new Error('Missing Granted status dot');
			expect(statusDot.classList).toContain('bg-positive');
			expect(wsLabel.getBoundingClientRect().bottom).toBeLessThanOrEqual(
				statusText.getBoundingClientRect().top + 1,
			);
			expect(withdrawButton.textContent).toContain('Withdraw access');
			expect(wsLabel.getBoundingClientRect().right).toBeLessThanOrEqual(
				withdrawButton.getBoundingClientRect().left,
			);
			expectPageFits();
		}
	},
);
