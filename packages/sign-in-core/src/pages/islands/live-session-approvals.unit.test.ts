// @vitest-environment jsdom
import * as React from 'react';
import { expect, it, vi } from 'vitest';

import {
	card,
	cardButton,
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
} from '#sign-in-core/pages/islands/live-approvals-test-harness';
import {
	admissionApproval,
	approvedAdmission,
	createSessionApproval,
	elevateSessionApproval,
	sessionWorkspaceId,
} from '#sign-in-core/person-link/session-approvals-test-fixtures';

useLiveApprovalsRoot();

const approvals = [admissionApproval, createSessionApproval, elevateSessionApproval];

it('shows both session action kinds alongside existing approvals, with shared filters and waiting count', async () => {
	const central = standInCentral({
		views: [providerApprovalView],
		sessionApproval: () => ({ kind: 'answer', body: { result: 'page', approvals, next: null } }),
	});
	const waitingCounts: number[] = [];
	await renderLiveApprovals({ ports: central.ports, waitingCounts });

	expect(waitingCounts.at(-1)).toBe(4);
	expect(pageButton('Waiting (4)')).toBeDefined();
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
	await click(
		document.querySelector<HTMLButtonElement>('[aria-label="Filter by workspace"]') ?? undefined,
	);
	const workspaceItem = Array.from(
		document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
	).find((item) => item.getAttribute('aria-label') === `${sessionWorkspaceId} (2)`);
	expect(workspaceItem).toBeDefined();
	await React.act(async () => workspaceItem?.click());
	expect(card(admissionApproval.approvalId)).not.toBeNull();
	expect(card(createSessionApproval.approvalId)).not.toBeNull();
	expect(card(elevateSessionApproval.approvalId)).toBeNull();
});

it('resends the same operation after passkey confirmation and keeps the settled card in Waiting for 30 seconds', async () => {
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
		await click(cardButton(approvalId, 'Approve admission'));
		expect(pageButton('Confirm with passkey')).toBeDefined();
		expect(cardButton(approvalId, 'Approve admission')?.disabled).toBe(true);
		const decisionCalls = (): typeof central.sessionCalls =>
			central.sessionCalls.filter(({ body }) => body['operation'] === 'decideSessionApproval');
		expect(decisionCalls()).toHaveLength(1);

		await click(pageButton('Confirm with passkey'));
		expect(confirmPasskey).toHaveBeenCalledOnce();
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
		expect(details?.getAttribute('aria-expanded')).toBe('false');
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
		await click(pageButton('Decided (1)'));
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
	expect(pageButton('All (3)')?.getAttribute('aria-selected')).toBe('true');
	expect(document.querySelector('[data-sb-approval-card]')).toBe(card(focused));
	expect(document.querySelectorAll('[data-sb-approval-card]').length).toBe(3);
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

it("names each session approval's workspace and confirms the decision in a compact dialog that names it", async () => {
	// Arrange
	const { approvalId } = admissionApproval;
	const central = standInCentral({
		views: [],
		workspaces: [listedWorkspace(sessionWorkspaceId, 'sunstack-main')],
		sessionApproval: stepUpThenDecided,
	});
	const confirmPasskey = vi.fn(async (): Promise<boolean> => true);
	await renderLiveApprovals({
		ports: central.ports,
		sessionApprovalFactors: { verifySecondFactor: vi.fn(), confirmPasskey },
	});
	await vi.waitFor(() => {
		expect(workspaceDetail(approvalId)?.textContent).toBe('sunstack-main');
	});
	expect(workspaceDetail(approvalId)?.getAttribute('title')).toBe(sessionWorkspaceId);
	expect(central.workspaceCalls).toHaveLength(1);

	// Act
	await click(cardButton(approvalId, 'Approve admission'));

	// Assert: one modal over the page, passkey first, the code forms not stacked beneath it.
	const dialog = document.querySelector('[role="alertdialog"]');
	expect(dialog).not.toBeNull();
	expect(dialog?.querySelector('#step-up')).not.toBeNull();
	expect(dialog?.textContent).toContain('Confirm approving session admission in sunstack-main.');
	expect(dialog?.querySelector('#step-up-passkey')).not.toBeNull();
	expect(dialog?.querySelector('#step-up-app')).toBeNull();
	expect(dialog?.querySelector('#step-up-recovery')).toBeNull();
	expect(document.querySelectorAll('#step-up')).toHaveLength(1);

	await click(pageButton('Confirm with passkey'));
	expect(confirmPasskey).toHaveBeenCalledOnce();
	await vi.waitFor(() => {
		expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('approved');
	});
	await vi.waitFor(() => {
		expect(document.getElementById('step-up')).toBeNull();
	});
});

it('keeps short workspace and machine IDs, with no banner, when central refuses the workspace listing', async () => {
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

	// Assert: the raw IDs read as their tails, the full value on hover; nothing is reported.
	expect(workspaceDetail(approvalId)?.textContent).toBe('…000000a1');
	expect(workspaceDetail(approvalId)?.getAttribute('title')).toBe(sessionWorkspaceId);
	const machine = card(approvalId)?.querySelector(`[title="${admissionApproval.machineId}"]`);
	expect(machine?.textContent).toBe('…000000f2');
	expect(statusWords()).toBe('');

	// Act: the decision still runs on the same link, through the app code.
	await click(cardButton(approvalId, 'Approve admission'));
	const dialog = document.querySelector('[role="alertdialog"]');
	expect(dialog).not.toBeNull();
	expect(dialog?.textContent).toContain('Confirm approving session admission.');
	expect(dialog?.querySelector('#step-up-passkey')).toBeNull();
	await React.act(async () => {
		const code = document.querySelector<HTMLInputElement>('#step-up-app-code');
		if (code !== null) code.value = '123456';
		document.querySelector<HTMLFormElement>('#step-up-app')?.requestSubmit();
	});

	// Assert
	await vi.waitFor(() => {
		expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('approved');
	});
	const decisions = central.sessionCalls.filter(
		({ body }) => body['operation'] === 'decideSessionApproval',
	);
	expect(decisions.map(({ link }) => link)).toEqual([1, 2]);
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
