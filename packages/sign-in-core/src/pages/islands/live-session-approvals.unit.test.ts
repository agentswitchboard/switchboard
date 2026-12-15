// @vitest-environment jsdom
import * as React from 'react';
import { expect, it, vi } from 'vitest';

import {
	card,
	cardButton,
	cardStatus,
	click,
	listedWorkspace,
	pageButton,
	providerApprovalView,
	renderLiveApprovals,
	standInCentral,
	statusWords,
	useLiveApprovalsRoot,
	type ScriptedReply,
	type SentCall,
	type StandInCentral,
} from '#sign-in-core/pages/islands/live-approvals-test-harness';
import { passkeyNotCompletedWords } from '#sign-in-core/pages/islands/organization-admin-step-up';
import {
	admissionApproval,
	approvedAdmission,
	createSessionApproval,
	elevateSessionApproval,
	sessionWorkspaceId,
} from '#sign-in-core/person-link/session-approvals-test-fixtures';

useLiveApprovalsRoot();

const approvals = [admissionApproval, createSessionApproval, elevateSessionApproval];

it('retries a failed continuation, appends new cards and keeps the settled decision', async () => {
	const held = Promise.withResolvers<ScriptedReply>();
	let pages = 0;
	const central = standInCentral({
		views: [],
		sessionApproval: ({ body }) => {
			if (body['operation'] === 'decideSessionApproval')
				return { kind: 'answer', body: { result: 'decided', approval: approvedAdmission } };
			pages++;
			if (pages === 11) return { kind: 'refuse', reason: { kind: 'centralFault' } };
			if (pages === 12) return { kind: 'held', release: held.promise };
			return {
				kind: 'answer',
				body: {
					result: 'page',
					approvals: pages === 1 ? [admissionApproval] : [],
					next: {
						ownerPersonId: admissionApproval.ownerPersonId,
						approvalId: `01890f2e-7b4c-7cc0-98c4-000000000${String(200 + pages)}`,
					},
				},
			};
		},
	});
	await renderLiveApprovals({ ports: central.ports });
	expect(
		Array.from(document.querySelectorAll('[role="tab"]'), (tab) => tab.textContent?.trim()),
	).toEqual(['Waiting 2+', 'Decided', 'All']);
	await click(cardButton(admissionApproval.approvalId, 'Approve admission'));
	await click(pageButton('Load more session approvals'));
	expect(statusWords()).toContain('Try again');
	expect(cardStatus(admissionApproval.approvalId)).toBe('approved');
	await click(pageButton('Load more session approvals'));
	expect(pageButton('Loading more…')?.disabled).toBe(true);
	expect(central.sessionCalls.at(-1)?.body['after']).toEqual({
		ownerPersonId: admissionApproval.ownerPersonId,
		approvalId: '01890f2e-7b4c-7cc0-98c4-000000000210',
	});
	await React.act(async () => {
		held.resolve({
			kind: 'answer',
			body: { result: 'page', approvals: [admissionApproval, createSessionApproval], next: null },
		});
	});
	expect(pageButton('Load more session approvals')).toBeUndefined();
	expect(statusWords()).toBe('');
	await click(pageButton('All 3'));
	expect(cardStatus(admissionApproval.approvalId)).toBe('approved');
	expect(cardStatus(createSessionApproval.approvalId)).toBe('waiting');
});

it('ignores a continuation superseded by Refresh even before the new listing arrives', async () => {
	const more = Promise.withResolvers<ScriptedReply>();
	const refresh = Promise.withResolvers<ScriptedReply>();
	let pages = 0;
	const central = standInCentral({
		views: [],
		sessionApproval: () => {
			pages++;
			if (pages > 10)
				return { kind: 'held', release: pages === 11 ? more.promise : refresh.promise };
			return {
				kind: 'answer',
				body: {
					result: 'page',
					approvals: [admissionApproval],
					next: {
						ownerPersonId: admissionApproval.ownerPersonId,
						approvalId: `01890f2e-7b4c-7cc0-98c4-000000000${String(200 + pages)}`,
					},
				},
			};
		},
	});
	await renderLiveApprovals({ ports: central.ports });
	await click(pageButton('Load more session approvals'));
	await click(pageButton('Refresh'));
	await React.act(async () => {
		more.resolve({
			kind: 'answer',
			body: { result: 'page', approvals: [createSessionApproval], next: null },
		});
	});
	expect(pages).toBe(12);
	expect(card(createSessionApproval.approvalId)).toBeNull();
	expect(card(admissionApproval.approvalId)).not.toBeNull();
	await React.act(async () => {
		refresh.resolve({
			kind: 'answer',
			body: { result: 'page', approvals: [elevateSessionApproval], next: null },
		});
	});
	expect(card(admissionApproval.approvalId)).toBeNull();
	expect(card(elevateSessionApproval.approvalId)).not.toBeNull();
	expect(pageButton('Refresh')?.disabled).toBe(false);
});

async function selectWorkspace(): Promise<void> {
	await click(pageButton('Workspace'));
	const option = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find(
		(item) => item.textContent?.trim() === `${sessionWorkspaceId} (2)`,
	);
	expect(option).toBeDefined();
	await React.act(async () => option?.click());
}

it('keeps a selected workspace when its name arrives after the session cards', async () => {
	const held = Promise.withResolvers<ScriptedReply>();
	const central = standInCentral({
		views: [],
		sessionApproval: () => ({ kind: 'answer', body: { result: 'page', approvals, next: null } }),
		listWorkspaces: () => ({ kind: 'held', release: held.promise }),
	});
	await renderLiveApprovals({ ports: central.ports });
	await selectWorkspace();
	expect(card(admissionApproval.approvalId)).not.toBeNull();
	expect(card(elevateSessionApproval.approvalId)).toBeNull();
	await React.act(async () => {
		held.resolve({
			kind: 'answer',
			body: { workspaces: [listedWorkspace(sessionWorkspaceId, 'production-ops')], next: null },
		});
	});
	expect(workspaceDetail(admissionApproval.approvalId)?.textContent).toBe('production-ops');
	expect(card(createSessionApproval.approvalId)).not.toBeNull();
	expect(card(elevateSessionApproval.approvalId)).toBeNull();
	expect(document.querySelector('[data-filter="Workspace"]')?.textContent).toContain(
		'production-ops',
	);
});

it('shows both session action kinds alongside existing approvals, with shared filters and waiting count', async () => {
	const central = standInCentral({
		views: [providerApprovalView],
		sessionApproval: () => ({ kind: 'answer', body: { result: 'page', approvals, next: null } }),
	});
	const waitingCounts: number[] = [];
	await renderLiveApprovals({ ports: central.ports, waitingCounts });

	expect(waitingCounts.at(-1)).toBe(4);
	expect(pageButton('Waiting 5')).toBeDefined();
	expect(card(providerApprovalView.requestId)).not.toBeNull();
	expect(card(admissionApproval.approvalId)?.textContent).toContain(
		'Admit local chat session to workspace?',
	);
	expect(card(createSessionApproval.approvalId)?.textContent).toContain(
		'Allow full access for new session?',
	);
	expect(card(elevateSessionApproval.approvalId)?.textContent).toContain(
		'Elevate running session to full access?',
	);
	expect(card(admissionApproval.approvalId)?.textContent).toContain('Expires in 8m');
	await selectWorkspace();
	expect(card(admissionApproval.approvalId)).not.toBeNull();
	expect(card(createSessionApproval.approvalId)).not.toBeNull();
	expect(card(elevateSessionApproval.approvalId)).toBeNull();
});

it('arms the button, confirms with the passkey without any dialog, resends the same operation and keeps the settled card in Waiting for 30 seconds', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	try {
		const { approvalId } = admissionApproval;
		const central = standInCentral({
			views: [],
			sessionApproval: ({ link, body }) =>
				body['operation'] === 'listMyMachineSessionApprovals'
					? { kind: 'answer', body: { result: 'page', approvals, next: null } }
					: {
							kind: 'answer',
							body:
								link === 1
									? {
											result: 'refused',
											reason: { kind: 'secondFactorRequired', withinSeconds: 900 },
										}
									: { result: 'decided', approval: approvedAdmission },
						},
		});
		const confirmPasskey = vi.fn(async (): Promise<boolean> => true);
		const waitingCounts: number[] = [];
		await renderLiveApprovals({
			ports: central.ports,
			waitingCounts,
			sessionApprovalFactors: { verifySecondFactor: vi.fn(), confirmPasskey },
		});
		const waitingCard = card(approvalId);
		const detailsGrid = waitingCard?.querySelector('.approval-details-grid');
		expect(waitingCard).not.toBeNull();
		const decisionCalls = (): typeof central.sessionCalls =>
			central.sessionCalls.filter(({ body }) => body['operation'] === 'decideSessionApproval');

		// The first press only arms the card's own button; nothing is sent yet.
		await click(cardButton(approvalId, 'Approve admission'));
		expect(cardButton(approvalId, 'Approve admission')?.getAttribute('data-sb-confirm-phase')).toBe(
			'arming',
		);
		await React.act(async () => {
			vi.advanceTimersByTime(500);
		});
		const armed = cardButton(approvalId, 'Confirm with passkey');
		expect(armed?.getAttribute('data-sb-confirm-phase')).toBe('armed');
		expect(decisionCalls()).toHaveLength(0);

		// The second press decides; Central asks for a factor and the passkey answers, no dialog.
		await click(armed);
		expect(confirmPasskey).toHaveBeenCalledOnce();
		expect(document.querySelector('[data-sb-step-up-dialog]')).toBeNull();
		expect(document.getElementById('step-up')).toBeNull();
		expect(decisionCalls()).toHaveLength(2);
		expect(decisionCalls().map(({ link }) => link)).toEqual([1, 2]);
		expect(decisionCalls()[0]?.body).toEqual(decisionCalls()[1]?.body);
		expect(decisionCalls()[0]?.body).toMatchObject({ approvalId, decision: 'approve' });
		expect(card(approvalId)).toBe(waitingCard);
		expect(card(approvalId)?.querySelector('.approval-details-grid')).toBe(detailsGrid);
		expect(waitingCard?.getAttribute('data-sb-approval-status')).toBe('approved');
		expect(waitingCard?.querySelector('[data-confirm-state="confirmed"]')?.textContent).toBe(
			'Approved',
		);
		expect(waitingCard?.querySelector('button[aria-expanded]')).toBeNull();
		expect(detailsGrid?.getAttribute('aria-hidden')).toBe('false');
		expect(waitingCounts.at(-1)).toBe(2);
		await React.act(async () => {
			vi.advanceTimersByTime(400);
		});
		const details = waitingCard?.querySelector('button[aria-expanded]');
		expect(details).toBeNull();
		expect(detailsGrid?.getAttribute('aria-hidden')).toBe('false');
		expect(waitingCard?.textContent).not.toContain('Expires in');
		expect(cardButton(approvalId, 'Approve admission')).toBeUndefined();

		await React.act(async () => {
			vi.advanceTimersByTime(29_599);
		});
		expect(card(approvalId)).toBe(waitingCard);
		await React.act(async () => {
			vi.advanceTimersByTime(1);
		});
		expect(card(approvalId)).toBeNull();
		await click(pageButton('Decided 1'));
		expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('approved');
	} finally {
		vi.useRealTimers();
	}
});

it('retains the same operation ID for a same-answer retry after a lost decision reply', async () => {
	const { approvalId } = admissionApproval;
	const central = standInCentral({
		views: [],
		sessionApproval: ({ link, body }) => {
			if (body['operation'] === 'listMyMachineSessionApprovals')
				return { kind: 'answer', body: { result: 'page', approvals, next: null } };
			return link === 1
				? { kind: 'close' }
				: { kind: 'answer', body: { result: 'decided', approval: approvedAdmission } };
		},
	});
	await renderLiveApprovals({ ports: central.ports });

	await click(cardButton(approvalId, 'Approve admission'));
	expect(cardButton(approvalId, 'Approve admission')?.disabled).toBe(false);
	await click(cardButton(approvalId, 'Approve admission'));
	const writes = central.sessionCalls.filter(
		({ body }) => body['operation'] === 'decideSessionApproval',
	);
	expect(writes.map(({ link }) => link)).toEqual([1, 2]);
	expect(writes[0]?.body).toEqual(writes[1]?.body);
	expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('approved');
});

it('focuses a matching terminal session approval as the first card in All', async () => {
	const focused = approvedAdmission.approvalId;
	const central = standInCentral({
		views: [providerApprovalView],
		sessionApproval: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [createSessionApproval, approvedAdmission], next: null },
		}),
	});
	await renderLiveApprovals({ ports: central.ports, focusedApprovalId: focused });
	expect(
		document.querySelector('[data-sb-focused-approval]')?.getAttribute('data-sb-focused-approval'),
	).toBe('live');
	expect(pageButton('All 4')?.getAttribute('aria-selected')).toBe('true');
	expect(document.querySelector('[data-sb-approval-card]')).toBe(card(focused));
	expect(document.querySelectorAll('[data-sb-approval-card]').length).toBe(4);
});

/** Lists `approvals`; the first decision asks for a second factor, the retry decides it. */
function stepUpThenDecided(sent: SentCall & { readonly link: number }): ScriptedReply {
	if (sent.body['operation'] === 'listMyMachineSessionApprovals')
		return { kind: 'answer', body: { result: 'page', approvals, next: null } };
	return {
		kind: 'answer',
		body:
			sent.link === 1
				? { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } }
				: { result: 'decided', approval: approvedAdmission },
	};
}

/** The Workspace detail row's value on one card. */
function workspaceDetail(approvalId: string): Element | null | undefined {
	const label = Array.from(card(approvalId)?.querySelectorAll('dt') ?? []).find(
		(term) => term.textContent === 'Workspace',
	);
	return label?.nextElementSibling?.querySelector('span');
}

/** Arms a card's button and presses it again, as a person does; timers are faked for the arming. */
async function armAndConfirm(approvalId: string, label: string): Promise<void> {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	try {
		await click(cardButton(approvalId, label));
		await React.act(async () => {
			vi.advanceTimersByTime(500);
		});
	} finally {
		vi.useRealTimers();
	}
	await click(cardButton(approvalId, 'Confirm with passkey'));
}

/** Enters an app code in the open step-up and submits it. */
async function submitAppCode(code: string): Promise<void> {
	await React.act(async () => {
		const input = document.querySelector<HTMLInputElement>('#step-up-app-code');
		if (input !== null) input.value = code;
		document.querySelector<HTMLFormElement>('#step-up-app')?.requestSubmit();
	});
}

/** The links each session decision was sent on, in order. */
function decisionLinks(central: StandInCentral): readonly number[] {
	return central.sessionCalls
		.filter(({ body }) => body['operation'] === 'decideSessionApproval')
		.map(({ link }) => link);
}

it('opens the step-up dialog on the app code, naming the workspace, when the passkey does not complete', async () => {
	// Arrange
	const { approvalId } = admissionApproval;
	const central = standInCentral({
		views: [],
		workspaces: [listedWorkspace(sessionWorkspaceId, 'release-lab')],
		sessionApproval: stepUpThenDecided,
	});
	const confirmPasskey = vi.fn(async (): Promise<boolean> => false);
	const verifySecondFactor = vi.fn(async (): Promise<boolean> => true);
	await renderLiveApprovals({
		ports: central.ports,
		sessionApprovalFactors: { verifySecondFactor, confirmPasskey },
	});
	await vi.waitFor(() => {
		expect(workspaceDetail(approvalId)?.textContent).toBe('release-lab');
	});
	expect(workspaceDetail(approvalId)?.getAttribute('title')).toBe(sessionWorkspaceId);
	expect(central.workspaceCalls).toHaveLength(1);

	// Act: the armed button's passkey does not complete.
	await armAndConfirm(approvalId, 'Approve admission');

	// Assert: the dialog opens on the app code, saying why, never on the passkey again.
	expect(confirmPasskey).toHaveBeenCalledOnce();
	const dialog = document.querySelector('[data-sb-step-up-dialog]');
	expect(dialog).not.toBeNull();
	expect(dialog?.textContent).toContain('Confirm approving session admission in release-lab.');
	expect(document.getElementById('step-up')?.getAttribute('data-sb-step-up-method')).toBe('app');
	expect(document.getElementById('step-up-error')?.textContent).toBe(passkeyNotCompletedWords);
	expect(decisionLinks(central)).toEqual([1]);

	// Act: an app code confirms instead.
	await submitAppCode('123456');

	// Assert: the same decision is retried once on a renewed link, and the card settles.
	await vi.waitFor(() => {
		expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('approved');
	});
	expect(verifySecondFactor).toHaveBeenCalledExactlyOnceWith({ factor: 'app', code: '123456' });
	expect(decisionLinks(central)).toEqual([1, 2]);
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sb-step-up-dialog]')).toBeNull();
	});
});

it('opens the step-up dialog on the app code when the passkey throws, and Cancel there sends nothing more and frees the card', async () => {
	// Arrange
	const { approvalId } = admissionApproval;
	const central = standInCentral({ views: [], sessionApproval: stepUpThenDecided });
	const confirmPasskey = vi.fn(async (): Promise<boolean> => {
		throw new Error('authenticator gone');
	});
	await renderLiveApprovals({
		ports: central.ports,
		sessionApprovalFactors: { verifySecondFactor: vi.fn(), confirmPasskey },
	});

	// Act: the armed button's passkey throws.
	await armAndConfirm(approvalId, 'Approve admission');

	// Assert: a thrown passkey reads as one that did not complete.
	expect(confirmPasskey).toHaveBeenCalledOnce();
	expect(document.querySelector('[data-sb-step-up-dialog]')).not.toBeNull();
	expect(document.getElementById('step-up')?.getAttribute('data-sb-step-up-method')).toBe('app');
	expect(document.getElementById('step-up-error')?.textContent).toBe(passkeyNotCompletedWords);
	expect(cardButton(approvalId, 'Confirming…')?.disabled).toBe(true);

	// Act: the person cancels the dialog.
	await click(document.querySelector<HTMLButtonElement>('#step-up-cancel') ?? undefined);

	// Assert: the dialog closes, the card is free again and nothing more was sent.
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sb-step-up-dialog]')).toBeNull();
	});
	expect(cardButton(approvalId, 'Approve admission')?.disabled).toBe(false);
	expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('waiting');
	expect(decisionLinks(central)).toEqual([1]);
});

it('opens the step-up dialog at once on the app code for a person with no passkey, keeping short IDs when central refuses the workspace listing', async () => {
	// Arrange
	const { approvalId } = admissionApproval;
	const central = standInCentral({
		views: [],
		listWorkspaces: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
		sessionApproval: stepUpThenDecided,
	});
	await renderLiveApprovals({
		ports: central.ports,
		sessionApprovalFactors: { verifySecondFactor: vi.fn(async (): Promise<boolean> => true) },
	});
	await vi.waitFor(() => {
		expect(central.workspaceCalls).toHaveLength(1);
	});

	// The workspace fallback stays short while Technical details shows the full Machine ID.
	expect(workspaceDetail(approvalId)?.textContent).toBe('…000000a1');
	expect(workspaceDetail(approvalId)?.getAttribute('title')).toBe(sessionWorkspaceId);
	const machineIdLabel = Array.from(card(approvalId)?.querySelectorAll('details dt') ?? []).find(
		(term) => term.textContent === 'Machine ID',
	);
	expect(machineIdLabel?.nextElementSibling?.textContent).toBe(admissionApproval.machineId);
	expect(statusWords()).toBe('');

	// Act: with no passkey the button does not arm; one press decides.
	await click(cardButton(approvalId, 'Approve admission'));

	// Assert: the dialog opens straight on the app code, with no error.
	const dialog = document.querySelector('[data-sb-step-up-dialog]');
	expect(dialog).not.toBeNull();
	expect(dialog?.textContent).toContain('Confirm approving session admission.');
	expect(document.getElementById('step-up')?.getAttribute('data-sb-step-up-method')).toBe('app');
	expect(document.getElementById('step-up-passkey')).toBeNull();
	expect(document.getElementById('step-up-error')).toBeNull();

	await submitAppCode('123456');

	await vi.waitFor(() => {
		expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('approved');
	});
	expect(decisionLinks(central)).toEqual([1, 2]);
});

it('drops a workspace name when a later refresh cannot list workspaces, falling back to the short ID', async () => {
	// Arrange: the first listing names the workspace; the one after Refresh is refused.
	const { approvalId } = admissionApproval;
	let workspaceListings = 0;
	const central = standInCentral({
		views: [],
		listWorkspaces: () => {
			workspaceListings += 1;
			return workspaceListings === 1
				? {
						kind: 'answer',
						body: { workspaces: [listedWorkspace(sessionWorkspaceId, 'release-lab')], next: null },
					}
				: { kind: 'refuse', reason: { kind: 'notPermitted' } };
		},
		sessionApproval: () => ({ kind: 'answer', body: { result: 'page', approvals, next: null } }),
	});
	await renderLiveApprovals({ ports: central.ports });
	await vi.waitFor(() => {
		expect(workspaceDetail(approvalId)?.textContent).toBe('release-lab');
	});

	// Act
	const refresh = pageButton('Refresh');
	await vi.waitFor(() => {
		expect(refresh?.disabled).toBe(false);
	});
	await click(refresh);

	// Assert: the stale name is gone; the card shows the ID's tail, the full ID on hover.
	await vi.waitFor(() => {
		expect(central.workspaceCalls).toHaveLength(2);
		expect(workspaceDetail(approvalId)?.textContent).toBe('…000000a1');
	});
	expect(workspaceDetail(approvalId)?.getAttribute('title')).toBe(sessionWorkspaceId);
	expect(statusWords()).toBe('');
});

it.each(['notPermitted', 'notMember'])(
	'keeps existing live approvals usable when session listing returns %s',
	async (kind) => {
		const central = standInCentral({
			views: [providerApprovalView],
			sessionApproval: () => ({ kind: 'answer', body: { result: 'refused', reason: { kind } } }),
		});
		const waitingCounts: number[] = [];
		await renderLiveApprovals({ ports: central.ports, waitingCounts });
		expect(central.sessionCalls).toHaveLength(1);
		expect(waitingCounts.at(-1)).toBe(1);
		expect(cardButton(providerApprovalView.requestId, 'Allow once')?.disabled).toBe(false);
		expect(document.querySelector('[data-sb-live-approvals-status]')?.textContent).toBe('');
	},
);
