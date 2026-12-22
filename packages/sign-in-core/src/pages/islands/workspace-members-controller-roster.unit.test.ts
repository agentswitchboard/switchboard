// @vitest-environment jsdom
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
	answered,
	changeRole,
	changeSelectElement,
	click,
	closeSheet,
	createdAt,
	memberRecord,
	membersPageOf,
	memberRow,
	membership,
	noJoinRequests,
	observed,
	openMembers,
	pendingJoinRequest,
	person,
	refusalBanner,
	renderHost,
	researchMembers,
	researchWorkspaceId,
	standInCentral,
	statusText,
	until,
	useMembersRoot,
	uuid7,
	workspaceRow,
} from '#sign-in-core/pages/islands/workspace-members-test-harness';
import {
	mapWorkspaceMembershipRefusalMessage,
	workspaceUnavailableMessage,
	type WorkspaceTransportOutcome,
} from '#sign-in-core/person-link/workspace-membership-client';
import type {
	WorkspaceJoinRequestReply,
	WorkspaceMembershipReply,
} from '#sign-in-core/person-link/workspace-membership-wire';

useMembersRoot();

const confirmed = (): (() => Promise<boolean>) => vi.fn(async (): Promise<boolean> => true);

function sheetText(): string {
	return document.querySelector('[data-sb-workspace-members]')?.textContent ?? '';
}

describe('workspace join requests: an authority refusal is never stale', () => {
	it('demotes the manager when a Load more answered after a decision says notWorkspaceManager', async (): Promise<void> => {
		const first = pendingJoinRequest(uuid7('f1'), person.joan);
		const second = pendingJoinRequest(uuid7('f2'), person.rae);
		const cursor = { workspaceId: researchWorkspaceId, joinRequestId: second.joinRequestId };
		const laterPage = Promise.withResolvers<WorkspaceJoinRequestReply>();
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: () => membersPageOf(researchMembers),
			joinRequest: (request) => {
				if (request.operation === 'decideJoinRequest')
					return {
						result: 'decided',
						request: {
							...first,
							state: 'declined',
							resolutionReason: 'managerDeclined',
							decidedByPersonId: person.viewer,
							decidedAt: createdAt,
						},
						membership: null,
					};
				if (request.operation !== 'listWorkspaceJoinRequests') throw new Error('Unexpected');
				return request.after === null
					? { result: 'workspaceRequestsPage', requests: [first, second], next: cursor }
					: laterPage.promise;
			},
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await openMembers('research', membership.linus);
		await until('first page', () => observed.controller?.joinRequests.hasMore === true);

		await React.act(async (): Promise<void> => {
			observed.controller?.joinRequests.loadMore();
		});
		await React.act(async (): Promise<void> => {
			observed.controller?.joinRequests.decide(first.joinRequestId, 'decline');
		});
		await until('the decision settled', () => statusText() === 'Join request declined.');
		laterPage.resolve({ result: 'refused', reason: { kind: 'notWorkspaceManager' } });
		await until('demoted', () => document.querySelector('[data-sb-join-requests]') === null);

		expect(observed.controller?.joinRequests.requests).toEqual([]);
		expect(observed.controller?.joinRequests.hasMore).toBe(false);
		expect(
			workspaceRow(researchWorkspaceId)?.querySelector('[data-workspace-role]')?.textContent,
		).toContain('Operator');
		expect(memberRow(membership.linus)).not.toBeNull();
		expect(statusText()).toBe('Only a Workspace Manager can decide join requests.');
	});
});

describe('workspace members controller: who still sees a hidden workspace (R8)', () => {
	it.each([
		{ who: 'a non-owner', canJoinAsOwner: false },
		{ who: 'an Org Owner', canJoinAsOwner: true },
	])('after notMember, $who sees the row only as an Org Owner', async ({ canJoinAsOwner }) => {
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: (request) =>
				request.operation === 'listMembers'
					? membersPageOf(researchMembers)
					: answered({ result: 'refused', reason: { kind: 'notMember' } }),
			joinRequest: noJoinRequests,
		});
		await renderHost({ central, confirmSecondFactor: confirmed(), canJoinAsOwner });
		await openMembers('research', membership.linus);
		expect(
			workspaceRow(researchWorkspaceId)?.querySelector('[data-workspace-role]')?.textContent,
		).toContain('Manager');

		await changeRole('Linus Operator', 'workspace_manager');
		await until(
			'hidden',
			() => workspaceRow(researchWorkspaceId)?.textContent?.includes('Joined') !== true,
		);

		const joinButton = document.querySelector('button[aria-label="Join research"]');
		if (canJoinAsOwner) {
			// The Org Owner keeps the sheet, now behind its neutral NotMember banner.
			expect(
				workspaceRow(researchWorkspaceId)?.querySelector('[data-workspace-role]')?.textContent,
			).toContain('—');
			expect(joinButton).not.toBeNull();
			expect(refusalBanner()?.getAttribute('data-sb-membership-refusal')).toBe('NotMember');
		} else {
			// The non-owner's sheet closes too: nothing names the workspace any more.
			expect(workspaceRow(researchWorkspaceId)).toBeNull();
			expect(joinButton).toBeNull();
			expect(document.querySelector('[data-sb-workspace-members]')).toBeNull();
			expect(statusText()).toBe(workspaceUnavailableMessage);
		}
	});
});

describe('workspace members controller: a failed roster read is never an empty roster', () => {
	it.each([
		{
			failure: 'no answer',
			outcome: { kind: 'unavailable' } as const,
			words: 'Switchboard is unavailable. Try again.',
		},
		{
			failure: 'a notPermitted refusal',
			outcome: answered({ result: 'refused', reason: { kind: 'notPermitted' } }),
			words: mapWorkspaceMembershipRefusalMessage({ kind: 'notPermitted' }),
		},
	])('shows why after $failure', async ({ outcome, words }): Promise<void> => {
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeMember' },
			membership: (): WorkspaceTransportOutcome<WorkspaceMembershipReply> => outcome,
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });

		await click('Members of research');
		await until(
			'the read failed',
			() => document.querySelector('[data-sb-members-load-error]') !== null,
		);

		expect(document.querySelector('[data-sb-members-load-error]')?.textContent).toContain(words);
		expect(sheetText()).not.toContain('No members to show.');
		expect(document.querySelector('[data-workspace-member-row]')).toBeNull();
	});

	it('clears the error once the sheet reads the members successfully', async (): Promise<void> => {
		let reads = 0;
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeMember' },
			membership: () => {
				reads += 1;
				return reads === 1 ? { kind: 'unavailable' } : membersPageOf(researchMembers);
			},
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await click('Members of research');
		await until('failed', () => document.querySelector('[data-sb-members-load-error]') !== null);

		await closeSheet();
		await openMembers('research', membership.linus);

		expect(document.querySelector('[data-sb-members-load-error]')).toBeNull();
	});
});

describe('workspace members controller: paging after a committed write', () => {
	it('shows a just-added member once when the next page repeats them', async (): Promise<void> => {
		const firstPage = researchMembers.filter((record) => record.personId !== person.grace);
		const joan = memberRecord(person.joan, 'workspaceOperator', membership.joan);
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: (request) => {
				if (request.operation === 'addMember')
					return answered({ result: 'member', membership: joan });
				if (request.operation !== 'listMembers') throw new Error('Unexpected write');
				return request.after === null
					? membersPageOf(firstPage, {
							workspaceId: researchWorkspaceId,
							membershipId: membership.linus,
						})
					: membersPageOf([joan]);
			},
			joinRequest: noJoinRequests,
		});
		await renderHost({
			central,
			confirmSecondFactor: confirmed(),
			addMemberCandidates: [{ personId: person.joan, displayName: 'Joan Candidate', email: null }],
		});
		await openMembers('research', membership.linus);

		const candidate = document.querySelector(
			'[data-sb-workspace-members] select:not([aria-label])',
		);
		if (!(candidate instanceof HTMLSelectElement)) throw new Error('Missing person select');
		await changeSelectElement(candidate, person.joan);
		await click('Add member');
		await until('added', () => memberRow(membership.joan) !== null);
		await click('Load more');
		await until('every page read', () => !sheetText().includes('Load more'));

		expect(
			document.querySelectorAll(`[data-workspace-member-row="${membership.joan}"]`),
		).toHaveLength(1);
		expect(document.querySelectorAll('[data-workspace-member-row]')).toHaveLength(3);
		// With every page read and no duplicate, the viewer is rightly the last Workspace Manager.
		expect(memberRow(membership.viewer)?.textContent).toContain('Last manager');
	});
});
