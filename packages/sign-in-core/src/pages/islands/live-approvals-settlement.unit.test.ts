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

it.each(['unavailable', 'notVisible'])(
	'a stale refresh cannot undo a decision followed by %s',
	async (followUp) => {
		// Three pages let the decision and follow-up read finish before the stale batch is published.
		const thirdId = '019a3dce-2000-7000-8000-000000000099';
		const thirdApproval = allowDeclineApprovalView(thirdId, { kind: 'waiting', status: 'pending' });
		const firstPage = Promise.withResolvers<ScriptedReply>();
		const lastPage = Promise.withResolvers<ScriptedReply>();
		let refreshing = false;
		const central = standInCentral({
			views: [waitingAllowDecline, providerApprovalView],
			list: (body) => {
				if (!refreshing || body['filter'] !== 'waiting') return undefined;
				if (body['cursor'] === undefined) return { kind: 'held', release: firstPage.promise };
				if (body['cursor'] === allowDeclineId)
					return {
						kind: 'answer',
						body: { kind: 'page', items: [providerApprovalView], next: approvalId },
					};
				return { kind: 'held', release: lastPage.promise };
			},
			read: () =>
				followUp === 'unavailable'
					? centralFault
					: { kind: 'answer', body: { kind: 'notVisible' } },
			decide: () => {
				central.views.set(allowDeclineId, decidedAllowDeclineView(allowDeclineId, allowOptionId));
				return { kind: 'answer', body: savedAllow };
			},
		});
		const waitingCounts: number[] = [];
		await renderLiveApprovals({ ports: central.ports, waitingCounts });
		refreshing = true;
		await click(pageButton('Refresh'));
		await click(cardButton(allowDeclineId, 'Allow'));
		expect(central.decisions()).toHaveLength(0);
		await React.act(async () => {
			firstPage.resolve({
				kind: 'answer',
				body: { kind: 'page', items: [waitingAllowDecline], next: allowDeclineId },
			});
		});
		const expected = followUp === 'unavailable' ? 'decided' : undefined;
		expect(cardStatus(allowDeclineId)).toBe(expected);
		if (followUp === 'unavailable')
			expect(statusWords()).toBe(unreadAfterDecisionNotice(savedAllow));
		expect(pageButton('Refresh')?.disabled).toBe(true);
		expect(card(thirdId)).toBeNull();
		await React.act(async () => {
			lastPage.resolve({
				kind: 'answer',
				body: { kind: 'page', items: [thirdApproval], next: null },
			});
		});
		expect(pageButton('Refresh')?.disabled).toBe(false);
		const waiting = { call: 'listPersonApprovals', body: { filter: 'waiting', limit: 100 } };
		const all = { call: 'listPersonApprovals', body: { filter: 'all', limit: 100 } };
		expect(
			central.calls.map((sent) =>
				sent.call === 'decidePersonApproval' ? { call: sent.call } : sent,
			),
		).toStrictEqual([
			waiting,
			all,
			waiting,
			{ call: 'decidePersonApproval' },
			{ ...waiting, body: { ...waiting.body, cursor: allowDeclineId } },
			{ call: 'readPersonApproval', body: { requestId: allowDeclineId } },
			{ ...waiting, body: { ...waiting.body, cursor: approvalId } },
			all,
		]);
		expect(cardStatus(allowDeclineId)).toBe(expected);
		expect(cardButton(allowDeclineId, 'Allow')).toBeUndefined();
		expect(cardStatus(approvalId)).toBe('waiting');
		expect(cardStatus(thirdId)).toBe('waiting');
		expect(waitingCounts.at(-1)).toBe(2);
	},
);
