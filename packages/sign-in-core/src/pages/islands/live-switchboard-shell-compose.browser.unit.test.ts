import {
	createComposeDraft,
	createComposeDraftStore,
	setComposeDraftUiState,
	type ComposeDraftStore,
	type ComposeSendRequest,
	type DirectNudgeComposeTarget,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import type { NudgeRecipientLiveness } from '@agent-collaboration/switchboard-ui/markdown';
import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { z } from 'zod';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';
import { composeRecipientStorageKey } from '#sign-in-core/pages/islands/compose-recipient-store';
import { useComposeNudge } from '#sign-in-core/pages/islands/live-compose-nudge';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/live-switchboard-shell';
import type { ComposeSendResult } from '#sign-in-core/pages/islands/person-link-compose-sender';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

const organization = {
	organizationId: '019f0000-0000-7000-8000-0000000000c1',
	organizationName: 'Acme Corp',
	role: 'owner',
};
const navigation = signedInNavigationStateSchema.parse({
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
	return createComposeDraftStore({ storage: window.localStorage, organizationId });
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
		window.localStorage.removeItem(composeRecipientStorageKey(organizationId));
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

describe('LiveSwitchboardShell floating composer in real Chromium', () => {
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

			await userEvent.click(page.getByRole('button', { name: 'Send Nudge' }));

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

		await userEvent.click(page.getByRole('button', { name: 'Send Nudge' }));

		await expect
			.element(page.getByText('That Mac is not allowed in this workspace.'))
			.toBeVisible();
		const kept = draftStore().load();
		expect(kept?.markdown).toBe('Please rebase');
		expect(kept?.pendingWrite?.operationId).toBe('01936f00-0000-7000-8000-000000000001');

		await userEvent.click(page.getByRole('button', { name: 'Send Nudge' }));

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
		await expect.element(page.getByRole('button', { name: 'Send Nudge' })).toBeDisabled();
		await expect.element(page.getByRole('button', { name: 'Post on Board instead' })).toBeVisible();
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
			window.localStorage.getItem(composeRecipientStorageKey(organization.organizationId)),
		).toBeNull();
	});
});
