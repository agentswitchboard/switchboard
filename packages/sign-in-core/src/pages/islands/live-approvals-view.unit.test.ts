// @vitest-environment jsdom
import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	allowDeclineId,
	allowOptionId,
	approvalId,
	card,
	cardButton,
	click,
	decidedAllowDeclineView,
	declineOptionId,
	endedAllowDeclineId,
	listedSummary,
	pageButton,
	personId,
	providerApprovalView,
	renderLiveApprovals,
	standInCentral,
	statusWords,
	timedOutAllowDecline,
	useLiveApprovalsRoot,
	waitingAllowDecline,
	type ScriptedReply,
} from '#sign-in-core/pages/islands/live-approvals-test-harness';
import {
	decisionOutcomeWords,
	moreWaitingWords,
} from '#sign-in-core/pages/islands/live-approvals-view';
import { maxPersonApprovalPages } from '#sign-in-core/pages/islands/person-approvals-calls';

useLiveApprovalsRoot();

it("renders central's approvals above the machine logins and counts the waiting ones", async () => {
	// Arrange
	const central = standInCentral({
		views: [providerApprovalView, waitingAllowDecline, timedOutAllowDecline],
	});
	const waitingCounts: number[] = [];

	// Act
	await renderLiveApprovals({ ports: central.ports, waitingCounts });
	await vi.waitFor(() => {
		expect(document.querySelectorAll('[data-sb-approval-card]')).toHaveLength(2);
	});

	// Assert
	expect(document.querySelector('[data-sb-view="m2-approvals-inbox"]')?.textContent).toContain(
		'Waiting (2)',
	);
	expect(card(endedAllowDeclineId)).toBeNull();
	expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
	await click(pageButton('Decided (1)'));
	expect(card(endedAllowDeclineId)?.getAttribute('data-sb-approval-status')).toBe('timedOut');
	expect(card(endedAllowDeclineId)?.querySelector('time')?.dateTime).toBe(
		timedOutAllowDecline.window.deadline,
	);
	expect(cardButton(endedAllowDeclineId, 'Allow')).toBeUndefined();
	expect(card(allowDeclineId)).toBeNull();
	const machineLogins = document.querySelector('section[aria-label="Machine logins"]');
	expect(machineLogins?.querySelector('[data-sb-view="pending-machine-logins"]')).not.toBeNull();
	expect(machineLogins?.textContent).toContain('build-mac');
	expect(machineLogins?.querySelector('a[href="/device?user_code=WDJB-MJHT"]')?.textContent).toBe(
		'Review',
	);
	// `/approvals` never repeats the page heading or squats a machine-code entry form.
	expect([...document.querySelectorAll('h1')].map((heading) => heading.textContent)).toEqual([
		'Approvals',
	]);
	expect(document.querySelector('input[name="user_code"]')).toBeNull();
	expect(document.body.textContent).not.toContain('Code shown on your machine');
	expect(waitingCounts.at(-1)).toBe(2);
	// Waiting requests are listed on their own first; the history listing adds only the ended one.
	expect(central.calls).toStrictEqual([
		{ call: 'listPersonApprovals', body: { filter: 'waiting' } },
		{ call: 'listPersonApprovals', body: { filter: 'all' } },
		{ call: 'readPersonApproval', body: { requestId: approvalId } },
		{ call: 'readPersonApproval', body: { requestId: allowDeclineId } },
		{ call: 'readPersonApproval', body: { requestId: endedAllowDeclineId } },
	]);
	expect(document.querySelector('[data-sb-live-approvals-more-waiting]')).toBeNull();
});

it('says more waiting requests remain when the waiting listing stops with central offering more', async () => {
	// Arrange: the waiting listing names a fresh cursor on every page.
	let waitingPages = 0;
	const central = standInCentral({
		views: [waitingAllowDecline, timedOutAllowDecline],
		list: (body) => {
			if (body['filter'] !== 'waiting') return undefined;
			waitingPages += 1;
			return {
				kind: 'answer',
				body: {
					kind: 'page',
					items: [listedSummary(waitingAllowDecline)],
					next: `019a3dce-2000-7000-8000-${(0x900 + waitingPages).toString(16).padStart(12, '0')}`,
				},
			};
		},
	});
	const waitingCounts: number[] = [];

	// Act
	await renderLiveApprovals({ ports: central.ports, waitingCounts });

	// Assert
	await vi.waitFor(() => {
		expect(card(allowDeclineId)).not.toBeNull();
	});
	expect(document.querySelector('[data-sb-live-approvals-more-waiting]')?.textContent?.trim()).toBe(
		moreWaitingWords,
	);
	await click(pageButton('Decided (1)'));
	expect(card(endedAllowDeclineId)).not.toBeNull();
	expect(statusWords()).toBe('');
	expect(waitingCounts.at(-1)).toBe(1);
	expect(waitingPages).toBe(maxPersonApprovalPages);
	expect(
		central.calls.filter(
			(sent) => sent.call === 'readPersonApproval' && sent.body['requestId'] === allowDeclineId,
		),
	).toHaveLength(1);
});

it('decides a provider approval with one tap, locks the card in flight, then shows it resolved', async () => {
	// Arrange
	const release = Promise.withResolvers<ScriptedReply>();
	const central = standInCentral({
		views: [providerApprovalView, waitingAllowDecline],
		decide: () => ({ kind: 'held', release: release.promise }),
	});
	const waitingCounts: number[] = [];
	await renderLiveApprovals({ ports: central.ports, waitingCounts });
	await vi.waitFor(() => {
		expect(card(approvalId)).not.toBeNull();
	});
	const allowOnce = card(approvalId)?.querySelector<HTMLButtonElement>(
		'button[aria-keyshortcuts="1"]',
	);

	// Act: one tap, and central holds its reply.
	await click(allowOnce ?? undefined);
	await vi.waitFor(() => {
		expect(central.decisions()).toHaveLength(1);
	});
	const lockedWhileHeld = allowOnce?.disabled;
	central.views.set(approvalId, {
		...providerApprovalView,
		state: {
			kind: 'ended',
			ending: { kind: 'giver', decision: { by: { kind: 'person', personId }, answer: 1 } },
			endedAt: '2026-11-23T12:01:00Z',
			delivery: { kind: 'owed' },
		},
	});
	await React.act(async () => {
		release.resolve({
			kind: 'answer',
			body: {
				kind: 'savedDecision',
				decision: { by: { kind: 'person', personId }, answer: { kind: 'approval', optionId: 1 } },
			},
		});
		await release.promise;
	});

	// Assert
	await vi.waitFor(() => {
		expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('decided');
	});
	expect(lockedWhileHeld).toBe(true);
	const [decided] = central.decisions();
	expect(central.decisions()).toHaveLength(1);
	expect(decided?.['requestId']).toBe(approvalId);
	expect(decided?.['answer']).toStrictEqual({ kind: 'approval', optionId: 1 });
	expect(z.uuidv7().safeParse(decided?.['operationId']).success).toBe(true);
	expect(central.calls.at(-1)).toStrictEqual({
		call: 'readPersonApproval',
		body: { requestId: approvalId },
	});
	expect(statusWords()).toBe('');
	expect(waitingCounts.at(-1)).toBe(1);
});

it.each<{ readonly second: 'Allow' | 'Decline'; readonly sameOperation: boolean }>([
	{ second: 'Allow', sameOperation: true },
	{ second: 'Decline', sameOperation: false },
])(
	'after no reply, sending $second reuses the operation ID: $sameOperation',
	async ({ second, sameOperation }) => {
		// Arrange: the first decision's link closes before central answers.
		let decides = 0;
		const central = standInCentral({
			views: [waitingAllowDecline],
			decide: (body) => {
				decides += 1;
				if (decides === 1) return { kind: 'close' };
				const answer = z
					.object({ kind: z.literal('approval'), optionId: z.number().int() })
					.parse(body['answer']);
				central.views.set(allowDeclineId, decidedAllowDeclineView(allowDeclineId, answer.optionId));
				return {
					kind: 'answer',
					body: {
						kind: 'savedDecision',
						decision: { by: { kind: 'person', personId }, answer },
					},
				};
			},
		});
		await renderLiveApprovals({ ports: central.ports });
		await vi.waitFor(() => {
			expect(cardButton(allowDeclineId, 'Allow')).toBeDefined();
		});

		// Act
		await click(cardButton(allowDeclineId, 'Allow'));
		await vi.waitFor(() => {
			expect(statusWords()).toBe('Central did not answer. Your decision is safe to send again.');
		});
		await click(cardButton(allowDeclineId, second));

		// Assert
		await vi.waitFor(() => {
			expect(card(allowDeclineId)?.getAttribute('data-sb-approval-status')).not.toBe('waiting');
		});
		const [first, retried] = central.decisions();
		expect(retried?.['operationId'] === first?.['operationId']).toBe(sameOperation);
		expect(retried?.['answer']).toStrictEqual({
			kind: 'approval',
			optionId: second === 'Allow' ? allowOptionId : declineOptionId,
		});
		expect(statusWords()).toBe('');
	},
);

it('says the person may not decide approvals and still shows their machine logins', async () => {
	// Arrange
	const central = standInCentral({
		views: [waitingAllowDecline],
		list: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
	});
	const waitingCounts: number[] = [];

	// Act
	await renderLiveApprovals({ ports: central.ports, waitingCounts });

	// Assert
	await vi.waitFor(() => {
		expect(statusWords()).toBe(
			'You do not have permission to decide approvals in this organization.',
		);
	});
	expect(document.querySelector('[data-sb-view="m2-approvals-inbox"]')).toBeNull();
	expect(document.querySelector('[data-sb-view="pending-machine-logins"]')).not.toBeNull();
	expect(waitingCounts.at(-1)).toBe(0);
	expect(central.calls).toHaveLength(1);
});

it('says approvals are unavailable when central does not answer, and Refresh loads them', async () => {
	// Arrange: the first listing's link closes; later ones answer.
	let listings = 0;
	const central = standInCentral({
		views: [waitingAllowDecline],
		list: () => {
			listings += 1;
			return listings === 1 ? { kind: 'close' } : undefined;
		},
	});
	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });
	await vi.waitFor(() => {
		expect(statusWords()).toBe('Approvals are unavailable right now. Refresh to try again.');
	});
	expect(card(allowDeclineId)).toBeNull();

	// Act
	const refresh = pageButton('Refresh');
	await vi.waitFor(() => {
		expect(refresh?.disabled).toBe(false);
	});
	await click(refresh);

	// Assert
	await vi.waitFor(() => {
		expect(card(allowDeclineId)).not.toBeNull();
	});
	expect(statusWords()).toBe('');
	// The failed load stopped at its first listing; Refresh lists waiting, then all.
	expect(listings).toBe(3);
	// With no machine login waiting, `/approvals` shows no machine-login card at all.
	expect(document.querySelector('section[aria-label="Machine logins"]')).toBeNull();
	expect(document.querySelector('[data-sb-view="pending-machine-logins"]')).toBeNull();
});

it.each([
	{ outcome: { kind: 'tooLate' }, words: 'This request ended before your decision arrived.' },
	{
		outcome: {
			kind: 'alreadyDecided',
			by: { kind: 'person', personId },
			at: '2026-11-23T12:01:00Z',
		},
		words: 'This request was already decided.',
	},
	{
		outcome: { kind: 'invalid', reason: { kind: 'invalidAnswer', reason: { kind: 'wrongKind' } } },
		words: 'Central did not accept that answer (wrongKind).',
	},
	{ outcome: { kind: 'notVisible' }, words: 'This request is no longer visible to you.' },
	{
		outcome: { kind: 'operationConflict' },
		words: 'That decision conflicts with an earlier one. Choose again.',
	},
] as const)('tells the person central answered $outcome.kind', async ({ outcome, words }) => {
	// Arrange
	const central = standInCentral({
		views: [waitingAllowDecline],
		decide: () => ({ kind: 'answer', body: outcome }),
	});
	await renderLiveApprovals({ ports: central.ports });
	await vi.waitFor(() => {
		expect(cardButton(allowDeclineId, 'Decline')).toBeDefined();
	});

	// Act
	await click(cardButton(allowDeclineId, 'Decline'));

	// Assert
	await vi.waitFor(() => {
		expect(statusWords()).toBe(words);
	});
	expect(decisionOutcomeWords(outcome)).toBe(words);
	expect(central.decisions()).toHaveLength(1);
});
