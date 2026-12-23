// @vitest-environment jsdom
import * as React from 'react';
import { expect, it, vi } from 'vitest';

import {
	card,
	cardButton,
	cardStatus,
	click,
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
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

useLiveApprovalsRoot();

const approvals = [admissionApproval, createSessionApproval, elevateSessionApproval];

function machineListing(
	label: string,
	machineId: string = admissionApproval.machineId,
): ScriptedReply {
	return {
		kind: 'answer',
		body: {
			next: null,
			machines: [
				{
					machineId,
					enrollmentId: admissionApproval.enrollmentId,
					enrollmentGeneration: 1,
					label,
					state: 'active',
					presence: { kind: 'unknown' },
					allowedWorkspaces: [],
					createdAtMillis: 1,
					updatedAtMillis: 1,
				},
			],
		},
	};
}

function admissionListing(): ScriptedReply {
	return { kind: 'answer', body: { result: 'page', approvals: [admissionApproval], next: null } };
}

it('shows approvals before machine labels arrive and updates the same row after both listings', async (): Promise<void> => {
	const machines = Promise.withResolvers<ScriptedReply>();
	const central = standInCentral({
		views: [providerApprovalView],
		sessionApproval: admissionListing,

		listMachines: () => ({ kind: 'held', release: machines.promise }),
	});
	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });
	expect(central.calls.map(({ call }) => call)).toEqual([
		'listPersonApprovals',
		'listOrganizationMachines',
	]);
	expect(central.sessionCalls).toHaveLength(1);

	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
	expect(central.calls).toHaveLength(2);
	expect(central.calls.at(-1)).toMatchObject({
		call: 'listOrganizationMachines',
		body: { limit: 50, stateFilter: 'all' },
	});
	expect(pageButton('Refresh')?.disabled).toBe(false);
	const row = document.querySelector(`[data-approval-row="${admissionApproval.approvalId}"]`);
	expect(row?.textContent).toContain('…000000f2');
	expect(cardButton(admissionApproval.approvalId, 'Approve admission')?.disabled).toBe(false);
	await React.act(async () => {
		machines.resolve(machineListing('Build host A'));
	});
	expect(row?.textContent).toContain('Claude Code · agent-chat-1 · Build host A');
	expect(card(admissionApproval.approvalId)?.querySelector('dl')?.textContent).toContain(
		'MachineBuild host A',
	);
	expect(card(admissionApproval.approvalId)?.querySelector('details')?.textContent).toContain(
		admissionApproval.machineId,
	);
	expect(card(providerApprovalView.requestId)?.textContent).not.toContain('Build host A');
});

it('resolves the enrollment fallback and keeps the label on a temporary fault and drops it on permission loss', async (): Promise<void> => {
	let refusal: 'centralFault' | 'notPermitted' | null = null;
	const central = standInCentral({
		views: [],
		sessionApproval: admissionListing,
		listMachines: () =>
			refusal === null
				? machineListing('Workstation B', '019a3dce-2000-7000-8000-0000000000a2')
				: { kind: 'refuse', reason: { kind: refusal } },
	});
	await renderLiveApprovals({ ports: central.ports });
	expect(card(admissionApproval.approvalId)?.textContent).toContain('Workstation B');
	refusal = 'centralFault';
	await click(pageButton('Refresh'));
	expect(central.calls.filter(({ call }) => call === 'listOrganizationMachines')).toHaveLength(2);
	expect(card(admissionApproval.approvalId)?.textContent).toContain('Workstation B');
	expect(statusWords()).toBe('');
	refusal = 'notPermitted';
	await click(pageButton('Refresh'));
	expect(central.calls.filter(({ call }) => call === 'listOrganizationMachines')).toHaveLength(3);
	const admission = card(admissionApproval.approvalId);
	expect(admission?.textContent).not.toContain('Workstation B');
	expect(admission?.querySelector('details')?.textContent).toContain(admissionApproval.machineId);
	expect(statusWords()).toBe('');
});

it.each(['notPermitted', '   ', admissionApproval.machineId, '…000000f2'])(
	'keeps the ID in Technical details without a warning for %s',
	async (label) => {
		const central = standInCentral({
			views: [],
			sessionApproval: admissionListing,
			listMachines: () =>
				label === 'notPermitted'
					? { kind: 'refuse', reason: { kind: 'notPermitted' } }
					: machineListing(label),
		});
		await renderLiveApprovals({ ports: central.ports });
		expect(central.calls.at(-1)?.call).toBe('listOrganizationMachines');
		const admission = card(admissionApproval.approvalId);
		expect(admission?.querySelector('dl')?.textContent).not.toContain('Machine');
		expect(admission?.querySelector('details')?.textContent).toContain(admissionApproval.machineId);
		expect(statusWords()).toBe('');
	},
);

it('discards labels and ignores a late machine reply after switching organizations', async (): Promise<void> => {
	const otherOrganization = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a2');
	const held = Promise.withResolvers<ScriptedReply>();
	let refresh = false;
	const first = standInCentral({
		views: [],
		sessionApproval: admissionListing,
		listMachines: () =>
			refresh ? { kind: 'held', release: held.promise } : machineListing('Build host A'),
	});
	await renderLiveApprovals({ ports: first.ports });
	expect(card(admissionApproval.approvalId)?.textContent).toContain('Build host A');
	refresh = true;
	await click(pageButton('Refresh'));
	expect(first.calls.filter(({ call }) => call === 'listOrganizationMachines')).toHaveLength(2);

	const second = standInCentral({
		views: [],
		organizationId: otherOrganization,
		sessionApproval: admissionListing,
	});
	await renderLiveApprovals({ ports: second.ports, organizationId: otherOrganization });
	expect(card(admissionApproval.approvalId)?.textContent).not.toContain('Build host A');
	await React.act(async () => {
		held.resolve(machineListing('Workstation B'));
	});
	expect(card(admissionApproval.approvalId)?.textContent).not.toContain('Workstation B');
	expect(card(admissionApproval.approvalId)?.querySelector('details')?.textContent).toContain(
		admissionApproval.machineId,
	);
});

it('hides session approvals when Refresh fails after a successful read', async () => {
	let failRefresh = false;
	const central = standInCentral({
		views: [],
		sessionApproval: () => (failRefresh ? { kind: 'close' } : admissionListing()),
	});
	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });
	expect(cardButton(admissionApproval.approvalId, 'Approve admission')?.disabled).toBe(false);

	failRefresh = true;
	await click(pageButton('Refresh'));

	expect(central.sessionCalls).toHaveLength(2);
	expect(statusWords()).toBe('Session approvals are unavailable right now. Refresh to try again.');
	expect(card(admissionApproval.approvalId)).toBeNull();
	expect(document.querySelector('[data-approval-row]')).toBeNull();
	expect(document.body.textContent).not.toContain('Nothing is waiting on you.');
});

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
	await click(pageButton('All'));
	expect(pageButton('All 3')).toBeDefined();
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
		(item) => item.textContent?.trim() === 'production-ops (2)',
	);
	expect(option).toBeDefined();
	await React.act(async () => option?.click());
}

it('shows workspace names on the first cards and filters without a workspace lookup', async () => {
	const central = standInCentral({
		views: [],
		sessionApproval: () => ({ kind: 'answer', body: { result: 'page', approvals, next: null } }),
	});
	await renderLiveApprovals({ ports: central.ports });
	expect(central.workspaceCalls).toHaveLength(0);
	expect(workspaceDetail(elevateSessionApproval.approvalId)?.textContent).toBe('staging-ops');
	await selectWorkspace();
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
		expect(
			cardButton(approvalId, 'Confirm with passkey')?.getAttribute('data-sb-confirm-phase'),
		).toBe('arming');
		await React.act(async () => {
			vi.advanceTimersByTime(180);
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
		await click(pageButton('Decided'));
		expect(pageButton('Decided 1')).toBeDefined();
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
		sessionApproval: ({ body }) =>
			body['operation'] === 'readSessionApproval'
				? { kind: 'answer', body: { result: 'approval', approval: approvedAdmission } }
				: {
						kind: 'answer',
						body: {
							result: 'page',
							approvals: [createSessionApproval, approvedAdmission],
							next: null,
						},
					},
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
			vi.advanceTimersByTime(180);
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
		sessionApproval: stepUpThenDecided,
	});
	const confirmPasskey = vi.fn(async (): Promise<boolean> => false);
	const verifySecondFactor = vi.fn(async (): Promise<boolean> => true);
	await renderLiveApprovals({
		ports: central.ports,
		sessionApprovalFactors: { verifySecondFactor, confirmPasskey },
	});
	expect(workspaceDetail(approvalId)?.textContent).toBe('production-ops');
	expect(workspaceDetail(approvalId)?.getAttribute('title')).toBe(sessionWorkspaceId);
	expect(central.workspaceCalls).toHaveLength(0);

	// Act: the armed button's passkey does not complete.
	await armAndConfirm(approvalId, 'Approve admission');

	// Assert: the dialog opens on the app code, saying why, never on the passkey again.
	expect(confirmPasskey).toHaveBeenCalledOnce();
	const dialog = document.querySelector('[data-sb-step-up-dialog]');
	expect(dialog).not.toBeNull();
	expect(dialog?.textContent).toContain('Confirm approving session admission in production-ops.');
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

it('opens the step-up dialog at once on the app code for a person with no passkey and uses the workspace name', async () => {
	// Arrange
	const { approvalId } = admissionApproval;
	const central = standInCentral({
		views: [],
		sessionApproval: stepUpThenDecided,
	});
	await renderLiveApprovals({
		ports: central.ports,
		sessionApprovalFactors: { verifySecondFactor: vi.fn(async (): Promise<boolean> => true) },
	});
	expect(central.workspaceCalls).toHaveLength(0);
	expect(workspaceDetail(approvalId)?.textContent).toBe('production-ops');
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
	expect(dialog?.textContent).toContain('Confirm approving session admission in production-ops.');
	expect(document.getElementById('step-up')?.getAttribute('data-sb-step-up-method')).toBe('app');
	expect(document.getElementById('step-up-passkey')).toBeNull();
	expect(document.getElementById('step-up-error')).toBeNull();

	await submitAppCode('123456');

	await vi.waitFor(() => {
		expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('approved');
	});
	expect(decisionLinks(central)).toEqual([1, 2]);
});

it('shows the renamed workspace from the refreshed session record', async () => {
	let workspaceName = 'production-ops';
	const central = standInCentral({
		views: [],
		sessionApproval: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [{ ...admissionApproval, workspaceName }], next: null },
		}),
	});
	await renderLiveApprovals({ ports: central.ports });
	expect(workspaceDetail(admissionApproval.approvalId)?.textContent).toBe('production-ops');
	workspaceName = 'release-lab';
	await click(pageButton('Refresh'));
	expect(workspaceDetail(admissionApproval.approvalId)?.textContent).toBe('release-lab');
	expect(workspaceDetail(admissionApproval.approvalId)?.getAttribute('title')).toBe(
		sessionWorkspaceId,
	);
	expect(central.workspaceCalls).toHaveLength(0);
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
