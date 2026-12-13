// @vitest-environment jsdom
import * as React from 'react';
import { expect, it, vi } from 'vitest';

import {
	allowDeclineApprovalView,
	allowDeclineId,
	allowOptionId,
	approvalId,
	card,
	cardButton,
	cardStatus,
	click,
	decidedAllowDeclineView,
	pageButton,
	personId,
	providerApprovalView,
	readReply,
	renderLiveApprovals,
	standInCentral,
	statusWords,
	useLiveApprovalsRoot,
	waitingAllowDecline,
	type ScriptedReply,
} from '#sign-in-core/pages/islands/live-approvals-test-harness';
import { unreadAfterDecisionNotice } from '#sign-in-core/pages/islands/live-approvals-view';
import type { ApprovalDecideReply } from '#sign-in-core/person-link/person-link-calls';

useLiveApprovalsRoot();

const centralFault: ScriptedReply = { kind: 'refuse', reason: { kind: 'centralFault' } };
const savedAllow: ApprovalDecideReply = {
	kind: 'savedDecision',
	decision: {
		by: { kind: 'person', personId },
		answer: { kind: 'approval', optionId: allowOptionId },
	},
};

it.each<{
	readonly outcome: ApprovalDecideReply;
	/** The card's status afterwards, or null when the card is gone. */
	readonly status: string | null;
	readonly label: string | null;
}>([
	{ outcome: savedAllow, status: 'decided', label: 'Allowed' },
	{
		outcome: {
			kind: 'alreadyDecided',
			by: { kind: 'person', personId },
			at: '2026-11-23T12:01:00Z',
		},
		status: 'decided',
		label: 'Decided',
	},
	{ outcome: { kind: 'tooLate' }, status: 'expired', label: 'Expired' },
	{ outcome: { kind: 'notVisible' }, status: null, label: null },
])(
	'after $outcome.kind, a failed follow-up read leaves the card settled and says so',
	async ({ outcome, status, label }) => {
		// Arrange: every read after the decision fails, so only the decision's answer is known.
		vi.stubGlobal('matchMedia', (query: string) => ({
			matches: query === '(prefers-reduced-motion: reduce)' || query.startsWith('(min-width:'),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
		}));
		let decided = false;
		const central = standInCentral({
			views: [waitingAllowDecline],
			read: () => (decided ? centralFault : undefined),
			decide: () => {
				decided = true;
				return { kind: 'answer', body: outcome };
			},
		});
		const waitingCounts: number[] = [];
		await renderLiveApprovals({ ports: central.ports, waitingCounts });
		await vi.waitFor(() => {
			expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
		});

		// Act
		await click(cardButton(allowDeclineId, 'Allow'));

		// Assert
		await vi.waitFor(() => {
			expect(statusWords()).toBe(unreadAfterDecisionNotice(outcome));
		});
		expect(central.calls.at(-1)).toStrictEqual({
			call: 'readPersonApproval',
			body: { requestId: allowDeclineId },
		});
		expect(cardStatus(allowDeclineId) ?? null).toBe(status);
		if (label !== null) {
			expect(card(allowDeclineId)?.textContent).toContain(label);
			expect(cardButton(allowDeclineId, 'Allow')).toBeUndefined();
			expect(cardButton(allowDeclineId, 'Decline')).toBeUndefined();
		}
		expect(waitingCounts.at(-1)).toBe(0);
		expect(central.decisions()).toHaveLength(1);
	},
);

it('an older Refresh that lands after a decision cannot bring the request back to waiting', async () => {
	// Arrange: the Refresh reads the Allow/Decline approval while it is still waiting and that reply
	// is held; the decision is sent behind it; the read after the decision fails.
	const heldRead = Promise.withResolvers<ScriptedReply>();
	let allowDeclineReads = 0;
	const central = standInCentral({
		views: [waitingAllowDecline, providerApprovalView],
		read: (requestId) => {
			if (requestId !== allowDeclineId) return undefined;
			allowDeclineReads += 1;
			if (allowDeclineReads === 1) return undefined;
			if (allowDeclineReads === 2) {
				const waitingSnapshot = readReply(central.views, allowDeclineId);
				return { kind: 'held', release: heldRead.promise.then(() => waitingSnapshot) };
			}
			return centralFault;
		},
		decide: () => {
			central.views.set(allowDeclineId, decidedAllowDeclineView(allowDeclineId, allowOptionId));
			return { kind: 'answer', body: savedAllow };
		},
	});
	const waitingCounts: number[] = [];
	await renderLiveApprovals({ ports: central.ports, waitingCounts });
	await vi.waitFor(() => {
		expect(pageButton('Refresh')?.disabled).toBe(false);
		expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
	});

	// Act: Refresh, decide while its read of the request is held, then let the stale read through.
	await click(pageButton('Refresh'));
	await vi.waitFor(() => {
		expect(allowDeclineReads).toBe(2);
	});
	await click(cardButton(allowDeclineId, 'Allow'));
	await React.act(async () => {
		heldRead.resolve({ kind: 'close' });
		await heldRead.promise;
	});

	// The stale waiting snapshot lands after the decision. Both loads read the waiting requests
	// before listing history, which must not read either request again.
	await vi.waitFor(() => {
		expect(statusWords()).toBe(unreadAfterDecisionNotice(savedAllow));
		expect(pageButton('Refresh')?.disabled).toBe(false);
	});
	const waitingListing = { call: 'listPersonApprovals', body: { filter: 'waiting' } };
	const allListing = { call: 'listPersonApprovals', body: { filter: 'all' } };
	const readAllowDecline = { call: 'readPersonApproval', body: { requestId: allowDeclineId } };
	const readApproval = { call: 'readPersonApproval', body: { requestId: approvalId } };
	expect(
		central.calls.map((sent) =>
			sent.call === 'decidePersonApproval' ? { call: sent.call } : sent,
		),
	).toStrictEqual([
		waitingListing,
		readAllowDecline,
		readApproval,
		allListing,
		waitingListing,
		readAllowDecline,
		{ call: 'decidePersonApproval' },
		readApproval,
		readAllowDecline,
		allListing,
	]);
	expect(cardStatus(allowDeclineId)).toBe('decided');
	expect(cardButton(allowDeclineId, 'Allow')).toBeUndefined();
	expect(cardStatus(approvalId)).toBe('waiting');
	expect(waitingCounts.at(-1)).toBe(1);
});

it('an older Refresh cannot restore a request after a follow-up read returns notVisible', async () => {
	// Arrange: Refresh lists 3 requests. Read 1 (allowDeclineId) is held while decide queues behind
	// it. When read 1 releases, decide runs -> Refresh queues read 2 (approvalId, immediate) ->
	// decide's follow-up read of allowDeclineId (notVisible) queues behind read 2 -> Refresh queues
	// read 3 (thirdId, held). Thus follow-up notVisible settles and removes allowDeclineId WHILE
	// Refresh is still pending on read 3; releasing read 3 then lets the stale Refresh snapshot
	// publish after notVisible.
	const thirdId = '019a3dce-2000-7000-8000-000000000099';
	const thirdApproval = allowDeclineApprovalView(thirdId, { kind: 'waiting', status: 'pending' });
	const heldFirstRead = Promise.withResolvers<ScriptedReply>();
	const heldThirdRead = Promise.withResolvers<ScriptedReply>();
	let allowDeclineReads = 0;
	let thirdReads = 0;
	const central = standInCentral({
		views: [waitingAllowDecline, providerApprovalView, thirdApproval],
		read: (requestId) => {
			if (requestId === allowDeclineId) {
				allowDeclineReads += 1;
				if (allowDeclineReads === 1) return undefined;
				if (allowDeclineReads === 2) {
					const waitingSnapshot = readReply(central.views, allowDeclineId);
					return { kind: 'held', release: heldFirstRead.promise.then(() => waitingSnapshot) };
				}
				return { kind: 'answer', body: { kind: 'notVisible' } };
			}
			if (requestId === thirdId) {
				thirdReads += 1;
				if (thirdReads === 1) return undefined;
				const thirdSnapshot = readReply(central.views, thirdId);
				return { kind: 'held', release: heldThirdRead.promise.then(() => thirdSnapshot) };
			}
			return undefined;
		},
		decide: () => ({ kind: 'answer', body: savedAllow }),
	});
	const waitingCounts: number[] = [];
	await renderLiveApprovals({ ports: central.ports, waitingCounts });
	await vi.waitFor(() => {
		expect(pageButton('Refresh')?.disabled).toBe(false);
		expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
	});

	// Act 1: Start Refresh (parks on read 1), click Allow (queues decide), then release read 1 so
	// decide + read 2 + follow-up notVisible all complete while Refresh parks on read 3.
	await click(pageButton('Refresh'));
	await vi.waitFor(() => {
		expect(allowDeclineReads).toBe(2);
	});
	await click(cardButton(allowDeclineId, 'Allow'));
	await React.act(async () => {
		heldFirstRead.resolve({ kind: 'close' });
		await heldFirstRead.promise;
	});

	// Assert 1: follow-up notVisible removed allowDeclineId WHILE Refresh is still pending on read 3.
	await vi.waitFor(() => {
		expect(thirdReads).toBe(2);
		expect(cardStatus(allowDeclineId)).toBeUndefined();
	});
	expect(pageButton('Refresh')?.disabled).toBe(true);

	// Act 2: Release Refresh's final read so the older Refresh snapshot publishes AFTER notVisible.
	await React.act(async () => {
		heldThirdRead.resolve({ kind: 'close' });
		await heldThirdRead.promise;
	});

	// Assert 2: the newer notVisible result wins over the older Refresh snapshot; allowDeclineId
	// stays gone.
	await vi.waitFor(() => {
		expect(pageButton('Refresh')?.disabled).toBe(false);
	});
	expect(cardStatus(allowDeclineId)).toBeUndefined();
	expect(cardStatus(approvalId)).toBe('waiting');
	expect(cardStatus(thirdId)).toBe('waiting');
	expect(waitingCounts.at(-1)).toBe(2);
});
