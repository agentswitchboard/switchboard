import {
	createComposeDraft,
	createComposeDraftStore,
	setComposeDraftUiState,
	type ComposeDraftStore,
	type ComposeSendRequest,
	type DirectNudgeComposeTarget,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import type { NudgeRecipientLiveness } from '@agent-collaboration/switchboard-ui/markdown';
import { QueryClient } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { z } from 'zod';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';
import {
	composeRecipientStorageKey,
	createComposeRecipientStore,
} from '#sign-in-core/pages/islands/compose-recipient-store';
import { useComposeNudge } from '#sign-in-core/pages/islands/live-compose-nudge';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/live-switchboard-shell';
import type { ComposeSendResult } from '#sign-in-core/pages/islands/person-link-compose-sender';

import { createSignedInSession } from './signed-in-session';

const composerChunk = vi.hoisted((): { held: Promise<void> | undefined } => ({ held: undefined }));
vi.mock('@agent-collaboration/switchboard-ui/composer', async (importOriginal) => {
	await composerChunk.held;
	return importOriginal();
});

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

const organization = {
	organizationId: '019f0000-0000-7000-8000-0000000000c1',
	organizationName: 'Acme Corp',
	role: 'owner',
};
const personId = '019f0000-0000-7000-8000-0000000000e1';
const otherPerson = '019f0000-0000-7000-8000-0000000000e2';
const navigation = signedInNavigationStateSchema.parse({
	personId,
	page: '/approvals',
	destinations: ['/approvals', '/me', '/people'],
	activeOrganization: organization,
	choices: [organization],
	showOrganizationAdmin: true,
	accountEmail: 'owner@example.invalid',
});
const otherOrganization = {
	organizationId: '019f0000-0000-7000-8000-0000000000d1',
	organizationName: 'Beta Labs',
	role: 'owner',
};

const nudgeTarget: DirectNudgeComposeTarget = {
	kind: 'directNudge',
	workspaceId: '019f0000-0000-7000-8000-0000000000c2',
	workspaceLabel: 'staging',
	machineId: '019f0000-0000-7000-8000-0000000000c3',
	machineLabel: 'build-mac',
	sessionId: 'claude-session-41c2',
	recipientLabel: 'reviewer-agent',
	sourceThreadId: null,
	sourceThreadLabel: null,
};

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

function unmountAll(): void {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
}

function draftStore(organizationId: string = organization.organizationId): ComposeDraftStore {
	return createComposeDraftStore({ personId, storage: window.localStorage, organizationId });
}

function sequentialUuidV7s(): () => string {
	let next = 0;
	return (): string => {
		next += 1;
		return `01936f00-0000-7000-8000-${next.toString(16).padStart(12, '0')}`;
	};
}

function clearComposeStorage(): void {
	for (const organizationId of [organization.organizationId, otherOrganization.organizationId]) {
		draftStore(organizationId).clear();
		createComposeDraftStore({
			storage: localStorage,
			personId: otherPerson,
			organizationId,
		}).clear();
		localStorage.removeItem(composeRecipientStorageKey(otherPerson, organizationId));
		window.localStorage.removeItem(composeRecipientStorageKey(personId, organizationId));
	}
}

/** A page inside the shell whose Nudge button opens the shell's composer, as Boards & Inbox does. */
function NudgingPage(props: { readonly liveness: NudgeRecipientLiveness }): ReactElement {
	const compose = useComposeNudge();
	return createElement(
		'button',
		{
			type: 'button',
			onClick: (): void => {
				compose?.openComposer({ target: nudgeTarget, recipientLiveness: props.liveness });
			},
		},
		'Nudge reviewer-agent',
	);
}

function mountShell(
	send: (request: ComposeSendRequest) => Promise<ComposeSendResult>,
	createOperationId = sequentialUuidV7s(),
	liveness: NudgeRecipientLiveness = 'active',
): void {
	mountInBrowser(
		createElement(
			LiveSwitchboardShell,
			{
				navigation,
				composeDraftStorage: window.localStorage,
				onSendComposeRequest: send,
				createOperationId,
			},
			createElement(NudgingPage, { liveness }),
		),
	);
}

const createComposeSession = (
	replaceDocument: (href: string) => void,
): ReturnType<typeof createSignedInSession> =>
	createSignedInSession({
		navigation,
		queryClient: new QueryClient(),
		ports: { nextId: sequentialUuidV7s(), openPersonLink: vi.fn() },
		pathname: () => '/approvals',
		replaceDocument,
	});
const seedComposeKeys = (person: string): string[] =>
	[organization, otherOrganization].flatMap(({ organizationId }) => {
		const scope = { storage: localStorage, personId: person, organizationId };
		createComposeDraftStore(scope).save(createComposeDraft(nudgeTarget, 'private'));
		createComposeRecipientStore(scope).save(nudgeTarget, 'offline');
		return [
			`switchboard:compose-draft:v1:${person}:${organizationId}`,
			`switchboard:compose-recipient:v1:${person}:${organizationId}`,
		];
	});

function readHorizontalPageOverflow(): number {
	return document.documentElement.scrollWidth - window.innerWidth;
}

beforeEach(() => {
	clearComposeStorage();
});

afterEach(async () => {
	unmountAll();
	clearComposeStorage();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

// First in this file: the composer loads once, and only its first load shows the loading sheet.
it('hides phone ⌘K beneath the loading sheet of a restored minimized draft (R17)', async () => {
	await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
	const chunk = Promise.withResolvers<void>();
	composerChunk.held = chunk.promise;
	// The full sheet shows even for a minimized draft, so the draft alone cannot hide the button.
	draftStore().save(
		setComposeDraftUiState(createComposeDraft(nudgeTarget, 'Restored'), 'minimized'),
	);
	mountShell(vi.fn());
	const button = document.querySelector<HTMLElement>('[data-sb-phone-agent-fab]');
	if (!button) throw new Error('Missing ⌘K button');
	try {
		const loading = document.querySelector('[data-sb-compose-loading]');
		if (!loading) throw new Error('Missing composer loading sheet');
		await expect.poll(() => getComputedStyle(button).opacity).toBe('0');
		expect(getComputedStyle(button).pointerEvents).toBe('none');
		expect(button.getAttribute('aria-hidden')).toBe('true');
		expect(button.tabIndex).toBe(-1);
		expect(loading.isConnected).toBe(true);
		expect([getComputedStyle(button).zIndex, getComputedStyle(loading).zIndex]).toEqual([
			'30',
			'40',
		]);
	} finally {
		chunk.resolve();
	}
	await expect.poll(() => document.querySelector('[data-sb-compose-loading]')).toBeNull();
	await expect.poll(() => getComputedStyle(button).opacity).toBe('1');
	expect(button.getAttribute('aria-hidden')).toBeNull();
});

describe('LiveSwitchboardShell floating composer in real Chromium', () => {
	it('hides another person’s draft and offline recipient in the same organization', async () => {
		mountShell(vi.fn(), sequentialUuidV7s(), 'offline');
		await userEvent.click(page.getByRole('button', { name: 'Nudge reviewer-agent' }));
		await expect.element(page.getByText('reviewer-agent is offline')).toBeVisible();
		const secondScope = {
			storage: localStorage,
			personId: otherPerson,
			organizationId: organization.organizationId,
		};
		expect(createComposeDraftStore(secondScope).load()).toBeNull();
		expect(createComposeRecipientStore(secondScope).loadFor(nudgeTarget)).toBeUndefined();
		createComposeDraftStore(secondScope).save(createComposeDraft(nudgeTarget, 'Second person'));
		flushSync(() =>
			mountedRoots.at(-1)?.render(
				createElement(LiveSwitchboardShell, {
					navigation: { ...navigation, personId: otherPerson },
					onSendComposeRequest: vi.fn(),
				}),
			),
		);
		await expect
			.element(page.getByRole('textbox', { name: 'Nudge message' }))
			.toHaveTextContent('Second person');
		expect(document.body.textContent).not.toContain('reviewer-agent is offline');
		expect(draftStore().load()?.markdown).toBe('');
	});

	it('retains both stores across a switch and purges only the signing-out person across organizations', async () => {
		const departing = seedComposeKeys(personId);
		const retained = seedComposeKeys(otherPerson);
		const switched = Promise.withResolvers<string>();
		createComposeSession(switched.resolve).switchOrganization();
		expect(await switched.promise).toBe('/approvals');
		for (const key of departing) expect(localStorage.getItem(key)).not.toBeNull();

		const response = new Response(null);
		Object.defineProperty(response, 'type', { value: 'opaqueredirect' });
		const navigate = vi.fn();
		vi.stubGlobal('fetch', async () => response);
		try {
			await createComposeSession(navigate).signOut();
		} finally {
			vi.unstubAllGlobals();
		}
		expect(navigate).toHaveBeenCalledWith('/sign-in');
		for (const key of departing) expect(localStorage.getItem(key)).toBeNull();
		for (const key of retained) expect(localStorage.getItem(key)).not.toBeNull();
	});

	it('mounts no composer while the organization has no draft', async () => {
		mountShell(vi.fn());

		await expect.element(page.getByRole('button', { name: 'Nudge reviewer-agent' })).toBeVisible();
		expect(document.querySelector('[data-sb-compose-state]')).toBeNull();
		expect(draftStore().load()).toBeNull();
	});

	it.each([
		{ label: 'desktop', viewport: DESKTOP_VIEWPORT },
		{ label: 'phone', viewport: PHONE_VIEWPORT },
	])(
		'opens from a page, sends one UUIDv7 request and clears the stored draft once confirmed ($label)',
		async ({ viewport }) => {
			await page.viewport(viewport.width, viewport.height);
			const send = vi.fn(async (_request: ComposeSendRequest): Promise<ComposeSendResult> => ({
				kind: 'confirmed',
			}));
			mountShell(send);

			await userEvent.click(page.getByRole('button', { name: 'Nudge reviewer-agent' }));
			const panel = page.getByRole('region', { name: 'Nudge · reviewer-agent' });
			await expect.element(panel).toBeVisible();
			await userEvent.click(page.getByRole('textbox', { name: 'Nudge message' }));
			await userEvent.keyboard('Please rebase');
			await expect.poll(() => draftStore().load()?.markdown).toBe('Please rebase');
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
			const box = panel.element().getBoundingClientRect();
			expect(box.left).toBeGreaterThanOrEqual(0);
			expect(box.right).toBeLessThanOrEqual(window.innerWidth);

			await userEvent.click(page.getByRole('button', { name: 'Send nudge' }));

			await expect.poll(() => document.querySelector('[data-sb-compose-state]')).toBeNull();
			expect(send).toHaveBeenCalledOnce();
			const request = send.mock.calls[0]?.[0];
			expect(z.uuidv7().safeParse(request?.operationId).success).toBe(true);
			expect(request).toEqual({
				operationId: '01936f00-0000-7000-8000-000000000001',
				target: {
					kind: 'directNudge',
					workspaceId: nudgeTarget.workspaceId,
					machineId: nudgeTarget.machineId,
					sessionId: nudgeTarget.sessionId,
				},
				markdown: 'Please rebase',
			});
			expect(draftStore().load()).toBeNull();
		},
	);

	it('keeps the draft and its operation ID after a refusal, and Send repeats that same operation', async () => {
		const results: ComposeSendResult[] = [
			{ kind: 'failed', failure: 'refused', message: 'That Mac is not allowed in this workspace.' },
			{ kind: 'confirmed' },
		];
		const send = vi.fn(
			async (_request: ComposeSendRequest): Promise<ComposeSendResult> =>
				results.shift() ?? { kind: 'confirmed' },
		);
		mountShell(send);
		await userEvent.click(page.getByRole('button', { name: 'Nudge reviewer-agent' }));
		await userEvent.click(page.getByRole('textbox', { name: 'Nudge message' }));
		await userEvent.keyboard('Please rebase');

		await userEvent.click(page.getByRole('button', { name: 'Send nudge' }));

		await expect
			.element(page.getByText('That Mac is not allowed in this workspace.'))
			.toBeVisible();
		const kept = draftStore().load();
		expect(kept?.markdown).toBe('Please rebase');
		expect(kept?.pendingWrite?.operationId).toBe('01936f00-0000-7000-8000-000000000001');

		await userEvent.click(page.getByRole('button', { name: 'Send nudge' }));

		await expect.poll(() => draftStore().load()).toBeNull();
		expect(send.mock.calls.map(([request]) => request.operationId)).toEqual([
			'01936f00-0000-7000-8000-000000000001',
			'01936f00-0000-7000-8000-000000000001',
		]);
	});

	it('keeps each organization’s draft to itself when the active organization changes', async () => {
		draftStore().save(
			setComposeDraftUiState(
				{ ...createComposeDraft(nudgeTarget), markdown: 'Acme-only nudge' },
				'minimized',
			),
		);
		const shellFor = (active: typeof organization): ReactElement =>
			createElement(
				LiveSwitchboardShell,
				{
					navigation: signedInNavigationStateSchema.parse({
						...navigation,
						activeOrganization: active,
						choices: [organization, otherOrganization],
					}),
					composeDraftStorage: window.localStorage,
					onSendComposeRequest: vi.fn(),
					createOperationId: sequentialUuidV7s(),
				},
				createElement(NudgingPage),
			);
		mountInBrowser(shellFor(organization));
		await expect
			.element(page.getByRole('button', { name: /^Expand composer: Nudge · reviewer-agent/u }))
			.toBeVisible();

		const root = mountedRoots.at(-1);
		expect(root).toBeDefined();
		flushSync(() => {
			root?.render(shellFor(otherOrganization));
		});

		await expect.poll(() => document.querySelector('[data-sb-compose-state]')).toBeNull();
		await userEvent.click(page.getByRole('button', { name: 'Nudge reviewer-agent' }));
		await userEvent.click(page.getByRole('textbox', { name: 'Nudge message' }));
		await userEvent.keyboard('Beta nudge');
		await expect
			.poll(() => draftStore(otherOrganization.organizationId).load()?.markdown)
			.toBe('Beta nudge');
		expect(draftStore().load()?.markdown).toBe('Acme-only nudge');
	});

	it('restores the organization’s stored draft when another page mounts the shell', async () => {
		const stored = setComposeDraftUiState(
			{ ...createComposeDraft(nudgeTarget), markdown: 'Half-written nudge' },
			'minimized',
		);
		draftStore().save(stored);

		mountShell(vi.fn());

		const pill = page.getByRole('button', { name: /^Expand composer: Nudge · reviewer-agent/u });
		await expect.element(pill).toBeVisible();
		await userEvent.click(pill);
		await expect
			.element(page.getByRole('textbox', { name: 'Nudge message' }))
			.toHaveTextContent('Half-written nudge');
		expect(draftStore().load()?.uiState).toBe('open');
	});

	it('keeps an offline recipient’s draft blocked after the shell remounts on another page', async () => {
		// Arrange: a draft to an offline agent, written on one page.
		const send = vi.fn(async (_request: ComposeSendRequest): Promise<ComposeSendResult> => ({
			kind: 'confirmed',
		}));
		mountShell(send, sequentialUuidV7s(), 'offline');
		await userEvent.click(page.getByRole('button', { name: 'Nudge reviewer-agent' }));
		await userEvent.click(page.getByRole('textbox', { name: 'Nudge message' }));
		await userEvent.keyboard('Please rebase');
		await expect.poll(() => draftStore().load()?.markdown).toBe('Please rebase');
		await expect.element(page.getByText('reviewer-agent is offline')).toBeVisible();

		// Act: a top-level navigation or reload mounts a fresh shell that restores the draft.
		unmountAll();
		mountShell(send);

		// Assert
		const panel = page.getByRole('region', { name: 'Nudge · reviewer-agent' });
		await expect.element(panel).toBeVisible();
		await expect
			.element(page.getByRole('textbox', { name: 'Nudge message' }))
			.toHaveTextContent('Please rebase');
		await expect.element(page.getByText('reviewer-agent is offline')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Send nudge' })).toBeDisabled();
		await expect.element(page.getByRole('button', { name: 'Switch to board post' })).toBeVisible();
		expect(send).not.toHaveBeenCalled();
	});

	it('drops the remembered offline state with the discarded draft', async () => {
		// Arrange
		mountShell(vi.fn(), sequentialUuidV7s(), 'offline');
		await userEvent.click(page.getByRole('button', { name: 'Nudge reviewer-agent' }));
		await expect.element(page.getByText('reviewer-agent is offline')).toBeVisible();

		// Act
		await userEvent.click(page.getByRole('button', { name: 'Discard draft' }));

		// Assert
		await expect.poll(() => document.querySelector('[data-sb-compose-state]')).toBeNull();
		expect(
			window.localStorage.getItem(
				composeRecipientStorageKey(personId, organization.organizationId),
			),
		).toBeNull();
	});
});

describe('phone ⌘K beside the composer (R17)', () => {
	const fab = (): HTMLElement => {
		const found = document.querySelector('[data-sb-phone-agent-fab]');
		if (!(found instanceof HTMLElement)) throw new Error('Missing ⌘K button');
		return found;
	};
	const send = async (): Promise<ComposeSendResult> => ({ kind: 'confirmed' });

	it.each([PHONE_VIEWPORT, { width: 360, height: 800 }])(
		'steps aside for an open composer and sits above a minimized draft at $width px',
		async ({ width, height }) => {
			await page.viewport(width, height);
			mountShell(send);
			const button = fab();
			await expect.element(page.getByRole('button', { name: 'Ask Switchboard' })).toBeVisible();
			expect(getComputedStyle(document.documentElement).scrollPaddingBottom).toBe('129.5px');

			await userEvent.click(page.getByRole('button', { name: 'Nudge reviewer-agent' }));
			await expect.element(page.getByRole('button', { name: 'Minimize composer' })).toBeVisible();
			// Close the keyboard: the composer alone must keep the button away.
			flushSync(() => {
				if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
			});
			expect(document.querySelector('[data-sb-compose-open="true"]')).not.toBeNull();
			await expect.poll(() => getComputedStyle(button).opacity).toBe('0');
			expect(getComputedStyle(button).pointerEvents).toBe('none');
			expect(button.getAttribute('aria-hidden')).toBe('true');

			await userEvent.click(page.getByRole('button', { name: 'Minimize composer' }));
			await expect.poll(() => getComputedStyle(button).opacity).toBe('1');
			expect(fab()).toBe(button);
			const discard = page.getByRole('button', { name: 'Discard draft' });
			expect(button.getBoundingClientRect().bottom).toBeLessThanOrEqual(
				discard.element().getBoundingClientRect().top,
			);
			expect(getComputedStyle(document.documentElement).scrollPaddingBottom).toBe('175px');
			await userEvent.click(discard);
			await expect.poll(() => button.getBoundingClientRect().bottom).toBeGreaterThan(height - 70);
			expect(document.querySelector('[data-sb-compose-minimized]')).toBeNull();
		},
	);
});
