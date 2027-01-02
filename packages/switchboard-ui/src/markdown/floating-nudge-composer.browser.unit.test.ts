import { createElement, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { z } from 'zod';

import { SwitchboardShell } from '../shell/switchboard-shell';
import {
	createComposeDraft,
	createComposeDraftStore,
	type ComposeDraft,
	type ComposeDraftStore,
	type ComposeSendRequest,
	type DirectNudgeComposeTarget,
} from './compose-draft-store';
import {
	FloatingNudgeComposer,
	type ComposeSendStatus,
	type ComposeThreadOption,
	type FloatingNudgeComposerPlacement,
	type NudgeRecipientLiveness,
} from './floating-nudge-composer';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
const ORGANIZATION_ID = 'org-compose-browser-test';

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

function unmountAll(): void {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
}

function createBrowserDraftStore(): ComposeDraftStore {
	return createComposeDraftStore({
		personId: 'person-a',
		storage: window.localStorage,
		organizationId: ORGANIZATION_ID,
	});
}

beforeEach(() => {
	createBrowserDraftStore().clear();
});

afterEach(async () => {
	unmountAll();
	createBrowserDraftStore().clear();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

function readHorizontalPageOverflow(): number {
	return document.documentElement.scrollWidth - window.innerWidth;
}

/** Deterministic UUIDv7s: one fixed millisecond, version 7, the RFC 9562 variant and a counter. */
function createSequentialUuidV7s(): () => string {
	let next = 0;
	return (): string => {
		next += 1;
		return `01936f00-0000-7000-8000-${next.toString(16).padStart(12, '0')}`;
	};
}

const FIRST_OPERATION_ID = '01936f00-0000-7000-8000-000000000001';
const SECOND_OPERATION_ID = '01936f00-0000-7000-8000-000000000002';

/** Switchboard IDs are UUIDv7 only (S12); central's person-link decoders refuse anything else. */
function expectEverySentOperationIdIsUuidV7(
	onSend: ReturnType<typeof vi.fn<(request: ComposeSendRequest) => void>>,
): void {
	const sentOperationIds = onSend.mock.calls.map(([request]) => request.operationId);
	expect(sentOperationIds.length).toBeGreaterThan(0);
	for (const operationId of sentOperationIds) {
		expect(z.uuidv7().safeParse(operationId).success, operationId).toBe(true);
	}
}

async function pressSubmitShortcuts(): Promise<void> {
	await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
	await userEvent.keyboard('{Control>}{Enter}{/Control}');
}

const nudgeTarget: DirectNudgeComposeTarget = {
	kind: 'directNudge',
	workspaceId: 'ws-staging',
	workspaceLabel: 'staging',
	machineId: 'machine-7f3a',
	machineLabel: 'build-mac',
	sessionId: 'session-41c2',
	recipientLabel: 'reviewer-agent',
	sourceThreadId: 'thread-9',
	sourceThreadLabel: 'Release checklist',
};

const boardThreads: readonly ComposeThreadOption[] = [
	{ threadId: 'thread-2', threadLabel: 'Deploy notes' },
	{ threadId: 'thread-9', threadLabel: 'Release checklist' },
];

interface NudgeHarnessProps {
	readonly initialDraft: ComposeDraft;
	readonly store: ComposeDraftStore;
	readonly onSend: (request: ComposeSendRequest) => void;
	readonly recipientLiveness?: NudgeRecipientLiveness;
	readonly availableThreads?: readonly ComposeThreadOption[];
	readonly sendStatus?: ComposeSendStatus;
	readonly placement?: FloatingNudgeComposerPlacement;
	readonly createOperationId: () => string;
}

/** The caller DEL-BN-3 wires: owns the draft, persists every change, clears it on discard. */
function NudgeComposerHarness({
	initialDraft,
	store,
	...composerProps
}: NudgeHarnessProps): ReactElement | null {
	const [draft, setDraft] = useState<ComposeDraft | null>(initialDraft);
	if (draft === null) return null;
	return createElement(FloatingNudgeComposer, {
		...composerProps,
		draft,
		onDraftChange: (next: ComposeDraft): void => {
			store.save(next);
			setDraft(next);
		},
		onDiscard: (): void => {
			store.clear();
			setDraft(null);
		},
	});
}

function nudgeEditor(): ReturnType<typeof page.getByRole> {
	return page.getByRole('textbox', { name: 'Nudge message' });
}

describe('FloatingNudgeComposer draft lifecycle in a real browser', () => {
	it.each([
		{ label: 'desktop', viewport: DESKTOP_VIEWPORT },
		{ label: 'phone', viewport: PHONE_VIEWPORT },
	])(
		'minimizes to a pill and restores the exact draft and session target after a reload ($label)',
		async ({ viewport }) => {
			await page.viewport(viewport.width, viewport.height);
			const store = createBrowserDraftStore();
			const onSend = vi.fn<(request: ComposeSendRequest) => void>();
			const createOperationId = createSequentialUuidV7s();
			mountInBrowser(
				createElement(NudgeComposerHarness, {
					initialDraft: createComposeDraft(nudgeTarget),
					store,
					onSend,
					recipientLiveness: 'active',
					createOperationId,
				}),
			);

			const panel = page.getByRole('region', { name: 'Nudge · reviewer-agent' });
			await expect.element(panel).toBeVisible();
			await expect.element(panel.getByText('build-mac · staging')).toBeVisible();
			const activeBadge = panel.getByText('Active');
			await expect.element(activeBadge).toBeVisible();
			expect(activeBadge.element().getAttribute('data-sb-chip-family')).toBe('status');
			await expect.element(panel.getByText('⌘/Ctrl + Enter to send')).not.toBeInTheDocument();
			const sendButton = panel.getByRole('button', { name: 'Send nudge' });
			expect(sendButton.element().querySelector('[data-slot="shortcut-hint"]')).not.toBeNull();
			expect(sendButton.element().getAttribute('aria-keyshortcuts')).toBe(
				'Meta+Enter Control+Enter',
			);
			await userEvent.click(nudgeEditor());
			await userEvent.keyboard('Please rebase onto `main`');
			await expect.poll(() => store.load()?.markdown).toBe('Please rebase onto `main`');
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
			const panelBox = panel.element().getBoundingClientRect();
			expect(panelBox.left).toBeGreaterThanOrEqual(0);
			expect(panelBox.right).toBeLessThanOrEqual(window.innerWidth);

			await userEvent.click(page.getByRole('button', { name: 'Minimize composer' }));

			const pill = page.getByRole('button', { name: /^Expand composer: Nudge · reviewer-agent/u });
			await expect.element(pill).toBeVisible();
			const draftBadge = pill.getByText('Draft');
			await expect.element(draftBadge).toBeVisible();
			expect(draftBadge.element().getAttribute('data-sb-chip-family')).toBeNull();
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
			const pillBox = pill.element().getBoundingClientRect();
			expect(pillBox.right).toBeLessThanOrEqual(window.innerWidth);
			expect(pillBox.bottom).toBeLessThanOrEqual(window.innerHeight);
			expect(store.load()).toStrictEqual({
				target: nudgeTarget,
				markdown: 'Please rebase onto `main`',
				uiState: 'minimized',
				pendingWrite: null,
			});

			// A reload: everything unmounts and the composer comes back from browser storage alone.
			unmountAll();
			const restored = createBrowserDraftStore().load();
			expect(restored).not.toBeNull();
			mountInBrowser(
				createElement(NudgeComposerHarness, {
					initialDraft: restored ?? createComposeDraft(nudgeTarget),
					store,
					onSend,
					recipientLiveness: 'active',
					createOperationId,
				}),
			);
			await userEvent.click(page.getByRole('button', { name: /^Expand composer/u }));

			await expect.element(nudgeEditor()).toHaveTextContent('Please rebase onto main');
			expect(nudgeEditor().element().querySelector('code')?.textContent).toBe('main');
			await userEvent.click(page.getByRole('button', { name: 'Send nudge' }));
			expect(onSend).toHaveBeenCalledOnce();
			expectEverySentOperationIdIsUuidV7(onSend);
			expect(onSend.mock.calls[0]?.[0]).toMatchObject({
				operationId: FIRST_OPERATION_ID,
				target: {
					kind: 'directNudge',
					workspaceId: 'ws-staging',
					machineId: 'machine-7f3a',
					sessionId: 'session-41c2',
				},
				markdown: 'Please rebase onto `main`',
			});
		},
	);

	it('keeps the draft through a refusal and replays the same operation ID on retry', async () => {
		const store = createBrowserDraftStore();
		const onSend = vi.fn<(request: ComposeSendRequest) => void>();
		const createOperationId = createSequentialUuidV7s();
		const harness = (sendStatus: ComposeSendStatus): ReactElement =>
			createElement(NudgeComposerHarness, {
				initialDraft: createComposeDraft(nudgeTarget),
				store,
				onSend,
				recipientLiveness: 'idle',
				sendStatus,
				createOperationId,
			});
		const { rerender } = mountInBrowser(harness({ kind: 'idle' }));
		await userEvent.click(nudgeEditor());
		await userEvent.keyboard('Ship it');

		await userEvent.click(page.getByRole('button', { name: 'Send nudge' }));
		expect(onSend.mock.lastCall?.[0].operationId).toBe(FIRST_OPERATION_ID);
		expect(store.load()?.pendingWrite?.operationId).toBe(FIRST_OPERATION_ID);

		rerender(harness({ kind: 'sending', operationId: FIRST_OPERATION_ID }));
		const sendingButton = page.getByRole('button', { name: /Send nudge/u });
		await expect.element(sendingButton).toBeDisabled();
		expect(sendingButton.element().getAttribute('aria-keyshortcuts')).toBeNull();

		rerender(
			harness({
				kind: 'failed',
				operationId: FIRST_OPERATION_ID,
				failure: 'refused',
				message: 'The session refused the nudge.',
			}),
		);
		const failure = page.getByRole('alert').filter({ hasText: 'Not delivered' });
		await expect.element(failure).toBeVisible();
		// Repeating a refused request is refused again, so the note promises only the kept draft.
		expect(failure.element().querySelector('[data-slot="alert-description"]')?.textContent).toBe(
			'The session refused the nudge. Your draft is kept.',
		);
		await expect.element(failure).not.toHaveTextContent('sending again repeats the same request');
		await expect.element(nudgeEditor()).toHaveTextContent('Ship it');

		await userEvent.click(page.getByRole('button', { name: 'Send nudge' }));
		expect(onSend.mock.calls.map(([request]) => request.operationId)).toEqual([
			FIRST_OPERATION_ID,
			FIRST_OPERATION_ID,
		]);
		expect(store.load()?.pendingWrite?.operationId).toBe(FIRST_OPERATION_ID);

		// An edit makes it a new message: the old failure no longer applies and the next ID is new.
		await userEvent.click(nudgeEditor());
		await userEvent.keyboard('{End} now');
		await expect.element(failure).not.toBeInTheDocument();
		await userEvent.click(page.getByRole('button', { name: 'Send nudge' }));
		expect(onSend.mock.lastCall?.[0]).toMatchObject({
			operationId: SECOND_OPERATION_ID,
			markdown: 'Ship it now',
		});
		expectEverySentOperationIdIsUuidV7(onSend);
	});

	it.each([
		{ failure: 'uncertain', title: 'Delivery not confirmed', message: 'No answer came back.' },
		{ failure: 'network', title: 'Could not reach Switchboard', message: 'The link is down.' },
	] as const)(
		'says a repeat is the same request after a $failure failure, and repeats it',
		async ({ failure, title, message }) => {
			const store = createBrowserDraftStore();
			const onSend = vi.fn<(request: ComposeSendRequest) => void>();
			const createOperationId = createSequentialUuidV7s();
			const harness = (sendStatus: ComposeSendStatus): ReactElement =>
				createElement(NudgeComposerHarness, {
					initialDraft: createComposeDraft(nudgeTarget, 'Ship it'),
					store,
					onSend,
					recipientLiveness: 'idle',
					sendStatus,
					createOperationId,
				});
			const { rerender } = mountInBrowser(harness({ kind: 'idle' }));
			await userEvent.click(page.getByRole('button', { name: 'Send nudge' }));

			rerender(harness({ kind: 'failed', operationId: FIRST_OPERATION_ID, failure, message }));

			const alert = page.getByRole('alert').filter({ hasText: title });
			await expect.element(alert).toBeVisible();
			expect(alert.element().querySelector('[data-slot="alert-description"]')?.textContent).toBe(
				`${message} Your draft is kept; sending again repeats the same request.`,
			);
			await expect.element(nudgeEditor()).toHaveTextContent('Ship it');
			await userEvent.click(page.getByRole('button', { name: 'Send nudge' }));
			expect(onSend.mock.calls.map(([request]) => request.operationId)).toEqual([
				FIRST_OPERATION_ID,
				FIRST_OPERATION_ID,
			]);
		},
	);

	it('discards the draft from the pill and clears browser storage', async () => {
		const store = createBrowserDraftStore();
		store.save({ ...createComposeDraft(nudgeTarget, 'old text'), uiState: 'minimized' });
		const { container } = mountInBrowser(
			createElement(NudgeComposerHarness, {
				initialDraft: store.load() ?? createComposeDraft(nudgeTarget),
				store,
				onSend: vi.fn(),
				createOperationId: createSequentialUuidV7s(),
			}),
		);

		await userEvent.click(page.getByRole('button', { name: 'Discard draft' }));

		expect(container.querySelector('[data-sb-compose-state]')).toBeNull();
		expect(store.load()).toBeNull();
	});
});

describe('FloatingNudgeComposer offline agent guard in a real browser', () => {
	it('blocks the nudge and moves the same text to the source thread without posting it', async () => {
		const store = createBrowserDraftStore();
		const onSend = vi.fn<(request: ComposeSendRequest) => void>();
		mountInBrowser(
			createElement(NudgeComposerHarness, {
				initialDraft: createComposeDraft(nudgeTarget, 'Blocked on **review**'),
				store,
				onSend,
				recipientLiveness: 'offline',
				availableThreads: boardThreads,
				createOperationId: createSequentialUuidV7s(),
			}),
		);

		const guard = page.getByRole('alert').filter({ hasText: 'reviewer-agent is offline' });
		await expect.element(guard).toBeVisible();
		await expect.element(page.getByText('Offline', { exact: true })).toBeVisible();
		const offlineSendButton = page.getByRole('button', { name: 'Send nudge' });
		await expect.element(offlineSendButton).toBeDisabled();
		expect(offlineSendButton.element().getAttribute('aria-keyshortcuts')).toBeNull();
		await expect.element(page.getByText('⌘/Ctrl + Enter to send')).not.toBeInTheDocument();
		// The keyboard shortcut is held to the same guard as the disabled button.
		await userEvent.click(nudgeEditor());
		await pressSubmitShortcuts();
		expect(onSend).not.toHaveBeenCalled();
		// No draft change at all was persisted, so no pending write was started either.
		expect(store.load()).toBeNull();

		await userEvent.click(guard.getByRole('button', { name: 'Switch to board post' }));

		const boardPanel = page.getByRole('region', { name: 'Reply on Board' });
		await expect.element(boardPanel).toBeVisible();
		await expect.element(boardPanel.getByText('staging · Release checklist')).toBeVisible();
		await expect.element(guard).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('textbox', { name: 'Board reply' }))
			.toHaveTextContent('Blocked on review');
		await expect.element(page.getByRole('button', { name: 'Post to Board' })).toBeEnabled();
		expect(onSend).not.toHaveBeenCalled();
		expect(store.load()).toMatchObject({
			target: { kind: 'boardThread', workspaceId: 'ws-staging', threadId: 'thread-9' },
			markdown: 'Blocked on **review**',
		});
	});

	it('requires a thread choice when the nudge had no source thread, then posts there', async () => {
		const store = createBrowserDraftStore();
		const onSend = vi.fn<(request: ComposeSendRequest) => void>();
		mountInBrowser(
			createElement(NudgeComposerHarness, {
				initialDraft: createComposeDraft(
					{ ...nudgeTarget, sourceThreadId: null, sourceThreadLabel: null },
					'Needs a human',
				),
				store,
				onSend,
				recipientLiveness: 'offline',
				availableThreads: boardThreads,
				createOperationId: createSequentialUuidV7s(),
			}),
		);

		await userEvent.click(page.getByRole('button', { name: 'Switch to board post' }));

		await expect.element(page.getByText('staging · Select a thread')).toBeVisible();
		const post = page.getByRole('button', { name: 'Post to Board' });
		await expect.element(post).toBeDisabled();
		await userEvent.click(page.getByRole('textbox', { name: 'Board reply' }));
		await pressSubmitShortcuts();
		expect(onSend).not.toHaveBeenCalled();

		await userEvent.click(page.getByRole('button', { name: 'Choose a board thread' }));
		await userEvent.click(
			page.getByRole('dialog', { name: 'Choose a board thread' }).getByRole('button', {
				name: 'Deploy notes',
			}),
		);

		await expect.element(page.getByText('staging · Deploy notes')).toBeVisible();
		await expect.element(post).toBeEnabled();
		expect(onSend).not.toHaveBeenCalled();
		await userEvent.click(post);
		expect(onSend).toHaveBeenCalledExactlyOnceWith({
			operationId: FIRST_OPERATION_ID,
			target: { kind: 'boardThread', workspaceId: 'ws-staging', threadId: 'thread-2' },
			markdown: 'Needs a human',
		});
		expectEverySentOperationIdIsUuidV7(onSend);
	});
});

describe('FloatingNudgeComposer inside the phone shell', () => {
	it('hides the tab bar while the editor has focus and parks the minimized pill above it', async () => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		const store = createBrowserDraftStore();
		mountInBrowser(
			createElement(
				SwitchboardShell,
				{
					organizationName: 'Example Org',
					activeRoute: 'workspaces',
					account: { name: 'Ada Example', email: 'ada@example.test', roleLabel: 'Owner' },
					onSelectRoute: vi.fn(),
					onSignOut: vi.fn(),
				},
				createElement('p', null, 'Board content'),
				createElement(NudgeComposerHarness, {
					initialDraft: createComposeDraft(nudgeTarget),
					store,
					onSend: vi.fn(),
					recipientLiveness: 'active',
					createOperationId: createSequentialUuidV7s(),
				}),
			),
		);
		const tabBar = document.querySelector('[data-sb-phone-tab-bar]');
		if (!(tabBar instanceof HTMLElement)) throw new Error('Expected the phone tab bar');
		await expect.element(nudgeEditor()).toBeVisible();

		await userEvent.click(nudgeEditor());
		await expect.poll(() => tabBar.getAttribute('data-keyboard-hidden')).toBe('true');
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		await userEvent.keyboard('On it');

		await userEvent.click(page.getByRole('button', { name: 'Minimize composer' }));

		await expect.poll(() => tabBar.hasAttribute('data-keyboard-hidden')).toBe(false);
		const pill = page.getByRole('button', { name: /^Expand composer/u });
		await expect.element(pill).toBeVisible();
		const pillBox = pill.element().getBoundingClientRect();
		const tabBarBox = tabBar.getBoundingClientRect();
		expect(pillBox.bottom).toBeLessThanOrEqual(tabBarBox.top);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});
});

describe('FloatingNudgeComposer pane-bottom desktop island in a real browser', () => {
	it('docks in-flow with 180px editor, plain thread header, and Button shortcut hint', async () => {
		await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
		const store = createBrowserDraftStore();
		const onSend = vi.fn<(request: ComposeSendRequest) => void>();
		const boardDraft = createComposeDraft(
			{
				kind: 'boardThread',
				workspaceId: 'ws-staging',
				workspaceLabel: 'staging',
				threadId: 'thread-9',
				threadLabel: 'Release checklist for Boards craft rollout',
			},
			'Ready to ship',
		);

		mountInBrowser(
			createElement(NudgeComposerHarness, {
				initialDraft: boardDraft,
				store,
				onSend,
				availableThreads: boardThreads,
				placement: 'pane-bottom',
				createOperationId: createSequentialUuidV7s(),
			}),
		);

		const panel = page.getByRole('region', { name: 'Reply on Board' });
		await expect.element(panel).toBeVisible();
		expect(panel.element().getAttribute('data-sb-compose-placement')).toBe('pane-bottom');
		expect(getComputedStyle(panel.element()).position).not.toBe('fixed');
		await expect
			.element(panel.getByText('Release checklist for Boards craft rollout'))
			.toBeVisible();
		expect(panel.element().querySelector('[aria-label="Choose a board thread"]')).toBeNull();
		await expect.element(panel.getByText('⌘/Ctrl + Enter to send')).not.toBeInTheDocument();

		const postButton = panel.getByRole('button', { name: 'Post to Board' });
		expect(postButton.element().querySelector('[data-slot="shortcut-hint"]')).not.toBeNull();
		expect(postButton.element().getAttribute('aria-keyshortcuts')).toBe('Meta+Enter Control+Enter');

		await expect
			.poll(
				() =>
					panel
						.element()
						.querySelector('[data-slot="markdown-composer-editor"]')
						?.getBoundingClientRect().height ?? 0,
			)
			.toBeGreaterThanOrEqual(179);

		await userEvent.click(page.getByRole('button', { name: 'Minimize composer' }));
		const minimized = document.querySelector('[data-sb-compose-state="minimized"]');
		expect(minimized?.getAttribute('data-sb-compose-placement')).toBe('pane-bottom');
		expect(minimized instanceof HTMLElement ? getComputedStyle(minimized).position : '').not.toBe(
			'fixed',
		);
	});

	it('renders a left-aligned thread picker in the header when no thread is chosen yet', async () => {
		await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
		const store = createBrowserDraftStore();
		const onSend = vi.fn<(request: ComposeSendRequest) => void>();
		const unchosenDraft = createComposeDraft(
			{
				kind: 'boardThread',
				workspaceId: 'ws-staging',
				workspaceLabel: 'staging',
				threadId: null,
				threadLabel: null,
			},
			'Needs thread selection',
		);

		mountInBrowser(
			createElement(NudgeComposerHarness, {
				initialDraft: unchosenDraft,
				store,
				onSend,
				availableThreads: boardThreads,
				placement: 'pane-bottom',
				createOperationId: createSequentialUuidV7s(),
			}),
		);

		const pickerTrigger = page.getByRole('button', { name: 'Choose a board thread' });
		await expect.element(pickerTrigger).toBeVisible();
		await userEvent.click(pickerTrigger);
		const pickerDialog = page.getByRole('dialog', { name: 'Choose a board thread' });
		await expect.element(pickerDialog).toBeVisible();
		const triggerRect = pickerTrigger.element().getBoundingClientRect();
		const dialogRect = pickerDialog.element().getBoundingClientRect();
		expect(Math.abs(dialogRect.left - triggerRect.left)).toBeLessThanOrEqual(2);
		await userEvent.click(pickerDialog.getByRole('button', { name: 'Deploy notes' }));

		await expect.element(page.getByText('Deploy notes')).toBeVisible();
		expect(document.querySelector('[aria-label="Choose a board thread"]')).toBeNull();
	});

	it('renders the docked direct-nudge presence chip as a StatusBadge', async () => {
		await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
		const store = createBrowserDraftStore();
		mountInBrowser(
			createElement(NudgeComposerHarness, {
				initialDraft: createComposeDraft(nudgeTarget, 'Checking in'),
				store,
				onSend: vi.fn(),
				recipientLiveness: 'active',
				placement: 'pane-bottom',
				createOperationId: createSequentialUuidV7s(),
			}),
		);

		const panel = page.getByRole('region', { name: 'Nudge · reviewer-agent' });
		await expect.element(panel).toBeVisible();
		const presenceBadge = panel.getByText('Active', { exact: true });
		await expect.element(presenceBadge).toBeVisible();
		expect(presenceBadge.element().getAttribute('data-sb-chip-family')).toBe('status');
		expect(presenceBadge.element().classList).toContain('text-positive');
	});
});
