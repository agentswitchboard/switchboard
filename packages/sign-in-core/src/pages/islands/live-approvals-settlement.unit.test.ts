// @vitest-environment jsdom
import * as React from 'react';
import { expect, it, vi } from 'vitest';

import {
	approvalId,
	callId,
	card,
	cardButton,
	cardStatus,
	click,
	pageButton,
	personId,
	providerApprovalView,
	readReply,
	renderLiveApprovals,
	standInCentral,
	statusWords,
	unprovenCallView,
	useLiveApprovalsRoot,
	waitingCall,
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
		answer: { kind: 'unprovenCall', decision: 'allow' },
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
		let decided = false;
		const central = standInCentral({
			views: [waitingCall],
			read: () => (decided ? centralFault : undefined),
			decide: () => {
				decided = true;
				return { kind: 'answer', body: outcome };
			},
		});
		const waitingCounts: number[] = [];
		await renderLiveApprovals({ ports: central.ports, waitingCounts });
		await vi.waitFor(() => {
			expect(cardButton(callId, 'Allow')?.disabled).toBe(false);
		});

		// Act
		await click(cardButton(callId, 'Allow'));

		// Assert
		await vi.waitFor(() => {
			expect(statusWords()).toBe(unreadAfterDecisionNotice(outcome));
		});
		expect(central.calls.at(-1)).toStrictEqual({
			call: 'readPersonApproval',
			body: { requestId: callId },
		});
		expect(cardStatus(callId) ?? null).toBe(status);
		if (label !== null) {
			expect(card(callId)?.textContent).toContain(label);
			expect(cardButton(callId, 'Allow')?.disabled).toBe(true);
			expect(cardButton(callId, 'Decline')?.disabled).toBe(true);
		}
		expect(waitingCounts.at(-1)).toBe(0);
		expect(central.decisions()).toHaveLength(1);
	},
);

it('an older Refresh that lands after a decision cannot bring the request back to waiting', async () => {
	// Arrange: the Refresh reads the call while it is still waiting and that reply is held; the
	// decision is sent behind it; the read after the decision fails.
	const heldRead = Promise.withResolvers<ScriptedReply>();
	let callReads = 0;
	const central = standInCentral({
		views: [waitingCall, providerApprovalView],
		read: (requestId) => {
			if (requestId !== callId) return undefined;
			callReads += 1;
			if (callReads === 1) return undefined;
			if (callReads === 2) {
				const waitingSnapshot = readReply(central.views, callId);
				return { kind: 'held', release: heldRead.promise.then(() => waitingSnapshot) };
			}
			return centralFault;
		},
		decide: () => {
			central.views.set(
				callId,
				unprovenCallView(callId, {
					kind: 'ended',
					ending: { kind: 'giver', decision: 'allow', personId },
					endedAt: '2026-11-23T12:01:00Z',
					delivery: { kind: 'owed' },
				}),
			);
			return { kind: 'answer', body: savedAllow };
		},
	});
	const waitingCounts: number[] = [];
	await renderLiveApprovals({ ports: central.ports, waitingCounts });
	await vi.waitFor(() => {
		expect(pageButton('Refresh')?.disabled).toBe(false);
		expect(cardButton(callId, 'Allow')?.disabled).toBe(false);
	});

	// Act: Refresh, decide while its read of the call is held, then let the stale read through.
	await click(pageButton('Refresh'));
	await vi.waitFor(() => {
		expect(callReads).toBe(2);
	});
	await click(cardButton(callId, 'Allow'));
	await React.act(async () => {
		heldRead.resolve({ kind: 'close' });
		await heldRead.promise;
	});

	// Assert: the waiting snapshot was read before the decision and applied after it. Each load lists
	// waiting, then all; both requests are waiting, so only the waiting listing adds reads.
	await vi.waitFor(() => {
		expect(statusWords()).toBe(unreadAfterDecisionNotice(savedAllow));
		expect(pageButton('Refresh')?.disabled).toBe(false);
	});
	const waitingListing = { call: 'listPersonApprovals', body: { filter: 'waiting' } };
	const allListing = { call: 'listPersonApprovals', body: { filter: 'all' } };
	const readCall = { call: 'readPersonApproval', body: { requestId: callId } };
	const readApproval = { call: 'readPersonApproval', body: { requestId: approvalId } };
	expect(
		central.calls.map((sent) =>
			sent.call === 'decidePersonApproval' ? { call: sent.call } : sent,
		),
	).toStrictEqual([
		waitingListing,
		allListing,
		readCall,
		readApproval,
		waitingListing,
		allListing,
		readCall,
		{ call: 'decidePersonApproval' },
		readApproval,
		readCall,
	]);
	expect(cardStatus(callId)).toBe('decided');
	expect(cardButton(callId, 'Allow')?.disabled).toBe(true);
	expect(cardStatus(approvalId)).toBe('waiting');
	expect(waitingCounts.at(-1)).toBe(1);
});

it('an older Refresh cannot restore a request after a follow-up read returns notVisible', async () => {
	// Arrange: Refresh lists 3 requests. Read 1 (callId) is held while decide queues behind it.
	// When read 1 releases, decide runs -> Refresh queues read 2 (approvalId, immediate) -> decide's
	// follow-up read of callId (notVisible) queues behind read 2 -> Refresh queues read 3 (thirdId,
	// held). Thus follow-up notVisible settles and removes callId WHILE Refresh is still pending on
	// read 3; releasing read 3 then lets the stale Refresh snapshot publish after notVisible.
	const thirdId = '019a3dce-2000-7000-8000-000000000099';
	const thirdCall = unprovenCallView(thirdId, { kind: 'waiting' });
	const heldFirstRead = Promise.withResolvers<ScriptedReply>();
	const heldThirdRead = Promise.withResolvers<ScriptedReply>();
	let callReads = 0;
	let thirdReads = 0;
	const central = standInCentral({
		views: [waitingCall, providerApprovalView, thirdCall],
		read: (requestId) => {
			if (requestId === callId) {
				callReads += 1;
				if (callReads === 1) return undefined;
				if (callReads === 2) {
					const waitingSnapshot = readReply(central.views, callId);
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
		expect(cardButton(callId, 'Allow')?.disabled).toBe(false);
	});

	// Act 1: Start Refresh (parks on read 1), click Allow (queues decide), then release read 1 so
	// decide + read 2 + follow-up notVisible all complete while Refresh parks on read 3.
	await click(pageButton('Refresh'));
	await vi.waitFor(() => {
		expect(callReads).toBe(2);
	});
	await click(cardButton(callId, 'Allow'));
	await React.act(async () => {
		heldFirstRead.resolve({ kind: 'close' });
		await heldFirstRead.promise;
	});

	// Assert 1: follow-up notVisible removed callId WHILE Refresh is still pending on read 3.
	await vi.waitFor(() => {
		expect(thirdReads).toBe(2);
		expect(cardStatus(callId)).toBeUndefined();
	});
	expect(pageButton('Refresh')?.disabled).toBe(true);

	// Act 2: Release Refresh's final read so the older Refresh snapshot publishes AFTER notVisible.
	await React.act(async () => {
		heldThirdRead.resolve({ kind: 'close' });
		await heldThirdRead.promise;
	});

	// Assert 2: the newer notVisible result wins over the older Refresh snapshot; callId stays gone.
	await vi.waitFor(() => {
		expect(pageButton('Refresh')?.disabled).toBe(false);
	});
	expect(cardStatus(callId)).toBeUndefined();
	expect(cardStatus(approvalId)).toBe('waiting');
	expect(cardStatus(thirdId)).toBe('waiting');
	expect(waitingCounts.at(-1)).toBe(2);
});
