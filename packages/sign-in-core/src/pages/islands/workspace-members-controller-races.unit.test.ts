// @vitest-environment jsdom
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
	answered,
	changeRole,
	click,
	closeSheet,
	createdAt,
	leaveWorkspace,
	memberRecord,
	membersPageOf,
	memberRow,
	membership,
	noJoinRequests,
	observed,
	openMembers,
	openSheetWorkspaceId,
	pendingJoinRequest,
	person,
	refusalBanner,
	releaseMembers,
	releaseWorkspaceId,
	removeMember,
	renderHost,
	researchMembers,
	researchWorkspaceId,
	roleSelect,
	settle,
	standInCentral,
	statusText,
	until,
	useMembersRoot,
	uuid7,
	workspaceRow,
} from '#sign-in-core/pages/islands/workspace-members-test-harness';
import {
	mapWorkspaceMembershipRefusalMessage,
	type WorkspaceTransportOutcome,
} from '#sign-in-core/person-link/workspace-membership-client';
import type {
	WorkspaceJoinRequestReply,
	WorkspaceMembershipReply,
} from '#sign-in-core/person-link/workspace-membership-wire';

useMembersRoot();

type MembershipOutcome = WorkspaceTransportOutcome<WorkspaceMembershipReply>;

const confirmed = (): (() => Promise<boolean>) => vi.fn(async (): Promise<boolean> => true);

describe('workspace members controller: late replies never overwrite newer state', () => {
	it('drops a slow read from an earlier opening once the sheet was reopened', async (): Promise<void> => {
		const firstRead = Promise.withResolvers<MembershipOutcome>();
		let reads = 0;
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: (request) => {
				if (request.operation !== 'listMembers') throw new Error('Unexpected write');
				reads += 1;
				return reads === 1
					? firstRead.promise
					: membersPageOf(researchMembers.filter((record) => record.personId !== person.linus));
			},
			joinRequest: noJoinRequests,
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });

		await click('Members of research');
		await until('first opening', () => openSheetWorkspaceId() === researchWorkspaceId);
		await closeSheet();
		await openMembers('research', membership.grace);
		firstRead.resolve(membersPageOf(researchMembers));
		await settle();

		expect(memberRow(membership.grace)).not.toBeNull();
		expect(memberRow(membership.linus)).toBeNull();
	});

	it('reads the list again when a page arrives after a newer committed write', async (): Promise<void> => {
		const stalePage = Promise.withResolvers<MembershipOutcome>();
		const withoutLinus = researchMembers.filter((record) => record.personId !== person.linus);
		let fullReads = 0;
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: (request) => {
				if (request.operation === 'removeMember')
					return answered({
						result: 'removed',
						workspaceId: researchWorkspaceId,
						personId: person.linus,
					});
				if (request.operation !== 'listMembers') throw new Error('Unexpected write');
				if (request.after !== null) return stalePage.promise;
				fullReads += 1;
				return fullReads === 1
					? membersPageOf(researchMembers, {
							workspaceId: researchWorkspaceId,
							membershipId: membership.linus,
						})
					: membersPageOf(withoutLinus);
			},
			joinRequest: noJoinRequests,
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await openMembers('research', membership.linus);

		await click('Load more');
		await removeMember(membership.linus);
		await until('removed', () => memberRow(membership.linus) === null);
		stalePage.resolve(
			membersPageOf([memberRecord(person.linus, 'workspaceOperator', membership.linus)]),
		);
		await until('read again from the start', () => fullReads === 2);
		await settle();

		expect(memberRow(membership.linus)).toBeNull();
		expect(memberRow(membership.grace)).not.toBeNull();
		expect(
			central.sent.filter(
				(request) => request.operation === 'listMembers' && request.after === null,
			),
		).toHaveLength(2);
	});

	it("never closes another workspace's sheet when a late leave settles", async (): Promise<void> => {
		const lateLeave = Promise.withResolvers<MembershipOutcome>();
		const central = standInCentral({
			callerMemberships: {
				[researchWorkspaceId]: 'activeManager',
				[releaseWorkspaceId]: 'activeManager',
			},
			membership: (request) => {
				if (request.operation === 'leaveWorkspace') return lateLeave.promise;
				if (request.operation !== 'listMembers') throw new Error('Unexpected write');
				return membersPageOf(
					request.workspaceId === releaseWorkspaceId ? releaseMembers : researchMembers,
				);
			},
			joinRequest: noJoinRequests,
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await openMembers('research', membership.linus);

		await leaveWorkspace();
		await closeSheet();
		await openMembers('release', membership.releaseRae);
		lateLeave.resolve(
			answered({ result: 'left', workspaceId: researchWorkspaceId, personId: person.viewer }),
		);
		await until('left', () => statusText() === 'You left the workspace.');

		expect(openSheetWorkspaceId()).toBe(releaseWorkspaceId);
		expect(memberRow(membership.releaseRae)).not.toBeNull();
		// A non-owner who left no longer sees the workspace at all (R8).
		expect(workspaceRow(researchWorkspaceId)).toBeNull();
		expect(
			workspaceRow(releaseWorkspaceId)?.querySelector('[data-workspace-role]')?.textContent,
		).toContain('Manager');
	});

	it("keeps a late refusal out of another workspace's sheet", async (): Promise<void> => {
		const lateRefusal = Promise.withResolvers<MembershipOutcome>();
		const central = standInCentral({
			callerMemberships: {
				[researchWorkspaceId]: 'activeManager',
				[releaseWorkspaceId]: 'activeManager',
			},
			membership: (request) => {
				if (request.operation === 'updateMemberRole') return lateRefusal.promise;
				if (request.operation !== 'listMembers') throw new Error('Unexpected write');
				return membersPageOf(
					request.workspaceId === releaseWorkspaceId ? releaseMembers : researchMembers,
				);
			},
			joinRequest: noJoinRequests,
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await openMembers('research', membership.linus);

		await changeRole('Linus Operator', 'workspace_manager');
		await closeSheet();
		await openMembers('release', membership.releaseRae);
		lateRefusal.resolve(answered({ result: 'refused', reason: { kind: 'lastWorkspaceManager' } }));
		const words = mapWorkspaceMembershipRefusalMessage({ kind: 'lastWorkspaceManager' });
		await until('reported on the page', () => statusText() === words);

		expect(refusalBanner()).toBeNull();
		expect(openSheetWorkspaceId()).toBe(releaseWorkspaceId);
		expect(memberRow(membership.releaseRae)).not.toBeNull();
	});
});

// An Org Owner keeps a hidden workspace's sheet open with its NotMember banner (a non-owner's
// closes, R8), so these run as an Org Owner: the open sheet must not show stale state.
describe('workspace members controller: notMember hides what was shown', () => {
	it('clears a loaded roster, its join requests and every management control', async (): Promise<void> => {
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: (request) =>
				request.operation === 'listMembers'
					? membersPageOf(researchMembers)
					: answered({ result: 'refused', reason: { kind: 'notMember' } }),
			joinRequest: () => ({
				result: 'workspaceRequestsPage',
				requests: [pendingJoinRequest(uuid7('f1'), person.joan)],
				next: null,
			}),
		});
		await renderHost({ central, confirmSecondFactor: confirmed(), canJoinAsOwner: true });
		await openMembers('research', membership.linus);
		await until('join requests', () => observed.controller?.joinRequests.requests.length === 1);
		expect(roleSelect('Linus Operator')).not.toBeNull();

		await changeRole('Linus Operator', 'workspace_manager');
		await until(
			'hidden',
			() => refusalBanner()?.getAttribute('data-sb-membership-refusal') === 'NotMember',
		);

		expect(document.querySelector('[data-workspace-member-row]')).toBeNull();
		expect(document.querySelector('[data-sb-workspace-members] select')).toBeNull();
		expect(
			Array.from(document.querySelectorAll('[data-sb-workspace-members] button')).some(
				(button) => button.textContent?.trim() === 'Remove',
			),
		).toBe(false);
		expect(sheetButtonNamed('Leave workspace')).toBe(false);
		expect(observed.controller?.joinRequests.requests).toEqual([]);
		expect(
			workspaceRow(researchWorkspaceId)?.querySelector('[data-workspace-role]')?.textContent,
		).toContain('—');
	});

	it('drops an approval that settles after notMember instead of repopulating the roster', async (): Promise<void> => {
		const pending = pendingJoinRequest(uuid7('f1'), person.joan);
		const lateDecision = Promise.withResolvers<WorkspaceJoinRequestReply>();
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: (request) =>
				request.operation === 'listMembers'
					? membersPageOf(researchMembers)
					: answered({ result: 'refused', reason: { kind: 'notMember' } }),
			joinRequest: (request) =>
				request.operation === 'listWorkspaceJoinRequests'
					? { result: 'workspaceRequestsPage', requests: [pending], next: null }
					: lateDecision.promise,
		});
		await renderHost({ central, confirmSecondFactor: confirmed(), canJoinAsOwner: true });
		await openMembers('research', membership.linus);
		await until('join requests', () => observed.controller?.joinRequests.requests.length === 1);

		await React.act(async (): Promise<void> => {
			observed.controller?.joinRequests.decide(pending.joinRequestId, 'approve');
		});
		await changeRole('Linus Operator', 'workspace_manager');
		await until('hidden', () => refusalBanner() !== null);
		lateDecision.resolve({
			result: 'decided',
			request: {
				...pending,
				state: 'approved',
				resolutionReason: 'managerApproved',
				decidedByPersonId: person.viewer,
				decidedAt: createdAt,
			},
			membership: memberRecord(person.joan, 'workspaceOperator', membership.joan),
		});
		await until('the approval settled', () => statusText() === 'Join request approved.');
		await settle();

		expect(memberRow(membership.joan)).toBeNull();
		expect(document.querySelector('[data-workspace-member-row]')).toBeNull();
		expect(refusalBanner()?.getAttribute('data-sb-membership-refusal')).toBe('NotMember');
	});

	it('drops a member write that settles after notMember instead of repopulating the roster', async (): Promise<void> => {
		const pending = pendingJoinRequest(uuid7('f1'), person.joan);
		const lateWrite = Promise.withResolvers<MembershipOutcome>();
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: (request) =>
				request.operation === 'listMembers' ? membersPageOf(researchMembers) : lateWrite.promise,
			joinRequest: (request) =>
				request.operation === 'listWorkspaceJoinRequests'
					? { result: 'workspaceRequestsPage', requests: [pending], next: null }
					: { result: 'refused', reason: { kind: 'notMember' } },
		});
		await renderHost({ central, confirmSecondFactor: confirmed(), canJoinAsOwner: true });
		await openMembers('research', membership.linus);
		await until('join requests', () => observed.controller?.joinRequests.requests.length === 1);

		await changeRole('Linus Operator', 'workspace_manager');
		await React.act(async (): Promise<void> => {
			observed.controller?.joinRequests.decide(pending.joinRequestId, 'decline');
		});
		await until('hidden', () => document.querySelector('[data-workspace-member-row]') === null);
		lateWrite.resolve(
			answered({
				result: 'member',
				membership: memberRecord(person.linus, 'workspaceManager', membership.linus),
			}),
		);
		await until('the write settled', () => statusText() === 'Membership saved.');
		await settle();

		expect(document.querySelector('[data-workspace-member-row]')).toBeNull();
		expect(roleSelect('Linus Operator')).toBeNull();
		expect(refusalBanner()?.getAttribute('data-sb-membership-refusal')).toBe('NotMember');
		expect(
			workspaceRow(researchWorkspaceId)?.querySelector('[data-workspace-role]')?.textContent,
		).toContain('—');
	});
});

describe('workspace members controller: late writes reconcile the same workspace reopened', () => {
	it('closes the reopened sheet and clears its roster when an earlier leave settles', async (): Promise<void> => {
		const lateLeave = Promise.withResolvers<MembershipOutcome>();
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: (request) =>
				request.operation === 'listMembers' ? membersPageOf(researchMembers) : lateLeave.promise,
			joinRequest: noJoinRequests,
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await openMembers('research', membership.linus);

		await leaveWorkspace();
		await closeSheet();
		await openMembers('research', membership.linus);
		lateLeave.resolve(
			answered({ result: 'left', workspaceId: researchWorkspaceId, personId: person.viewer }),
		);
		await until('the reopened sheet closed', () => openSheetWorkspaceId() === null);

		expect(memberRow(membership.linus)).toBeNull();
		expect(statusText()).toBe('You left the workspace.');
		expect(workspaceRow(researchWorkspaceId)).toBeNull();
	});

	it('applies an earlier removal to the reopened roster when it settles', async (): Promise<void> => {
		const lateRemoval = Promise.withResolvers<MembershipOutcome>();
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: (request) =>
				request.operation === 'listMembers' ? membersPageOf(researchMembers) : lateRemoval.promise,
			joinRequest: noJoinRequests,
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await openMembers('research', membership.linus);

		await removeMember(membership.linus);
		await closeSheet();
		await openMembers('research', membership.linus);
		lateRemoval.resolve(
			answered({ result: 'removed', workspaceId: researchWorkspaceId, personId: person.linus }),
		);
		await until('reconciled', () => memberRow(membership.linus) === null);

		expect(openSheetWorkspaceId()).toBe(researchWorkspaceId);
		expect(memberRow(membership.grace)).not.toBeNull();
		expect(statusText()).toBe('Member removed.');
	});
});

function sheetButtonNamed(name: string): boolean {
	return Array.from(document.querySelectorAll('[data-sb-workspace-members] button')).some(
		(button) => button.textContent?.trim() === name,
	);
}

describe('workspace join requests: settlement and pagination', () => {
	it("reports central's committed decline when an approval lost to a standing change", async (): Promise<void> => {
		const pending = pendingJoinRequest(uuid7('f1'), person.joan);
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: () => membersPageOf(researchMembers),
			joinRequest: (request) =>
				request.operation === 'listWorkspaceJoinRequests'
					? { result: 'workspaceRequestsPage', requests: [pending], next: null }
					: {
							result: 'decided',
							request: {
								...pending,
								state: 'declined',
								resolutionReason: 'requesterStandingChanged',
								decidedByPersonId: person.viewer,
								decidedAt: createdAt,
							},
							membership: null,
						},
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await openMembers('research', membership.linus);
		await until('join requests', () => observed.controller?.joinRequests.requests.length === 1);

		await React.act(async (): Promise<void> => {
			observed.controller?.joinRequests.decide(pending.joinRequestId, 'approve');
		});
		await until(
			'settled',
			() => observed.controller?.joinRequests.requests[0]?.state === 'declined',
		);

		expect(statusText()).toBe('Join request declined — requester standing changed.');
		expect(statusText()).not.toContain('approved');
		expect(memberRow(membership.joan)).toBeNull();
		expect(document.querySelectorAll('[data-workspace-member-row]')).toHaveLength(3);
	});

	it("keeps another workspace's first join-request page when a late decision settles", async (): Promise<void> => {
		const researchRequest = pendingJoinRequest(uuid7('f1'), person.joan);
		const releaseRequest = {
			...pendingJoinRequest(uuid7('f2'), person.rae),
			workspaceId: releaseWorkspaceId,
		};
		const lateDecision = Promise.withResolvers<WorkspaceJoinRequestReply>();
		const releasePage = Promise.withResolvers<WorkspaceJoinRequestReply>();
		const central = standInCentral({
			callerMemberships: {
				[researchWorkspaceId]: 'activeManager',
				[releaseWorkspaceId]: 'activeManager',
			},
			membership: (request) => {
				if (request.operation !== 'listMembers') throw new Error('Unexpected write');
				return membersPageOf(
					request.workspaceId === releaseWorkspaceId ? releaseMembers : researchMembers,
				);
			},
			joinRequest: (request) => {
				if (request.operation === 'decideJoinRequest') return lateDecision.promise;
				if (request.operation !== 'listWorkspaceJoinRequests') throw new Error('Unexpected');
				return request.workspaceId === releaseWorkspaceId
					? releasePage.promise
					: { result: 'workspaceRequestsPage', requests: [researchRequest], next: null };
			},
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await openMembers('research', membership.linus);
		await until('join requests', () => observed.controller?.joinRequests.requests.length === 1);

		await React.act(async (): Promise<void> => {
			observed.controller?.joinRequests.decide(researchRequest.joinRequestId, 'approve');
		});
		await closeSheet();
		await openMembers('release', membership.releaseRae);
		lateDecision.resolve({
			result: 'decided',
			request: {
				...researchRequest,
				state: 'approved',
				resolutionReason: 'managerApproved',
				decidedByPersonId: person.viewer,
				decidedAt: createdAt,
			},
			membership: memberRecord(person.joan, 'workspaceOperator', membership.joan),
		});
		await until('the decision settled', () => statusText() === 'Join request approved.');
		releasePage.resolve({
			result: 'workspaceRequestsPage',
			requests: [releaseRequest],
			next: null,
		});
		await until(
			"release's page shown",
			() => observed.controller?.joinRequests.requests.length === 1,
		);

		expect(
			observed.controller?.joinRequests.requests.map((request) => request.joinRequestId),
		).toEqual([releaseRequest.joinRequestId]);
		expect(observed.controller?.joinRequests.loading).toBe(false);
	});

	it("keeps the reopened sheet's first page when an earlier opening's decision settles", async (): Promise<void> => {
		const decided = pendingJoinRequest(uuid7('f1'), person.joan);
		const waiting = pendingJoinRequest(uuid7('f2'), person.rae);
		const cursor = { workspaceId: researchWorkspaceId, joinRequestId: waiting.joinRequestId };
		const lateDecision = Promise.withResolvers<WorkspaceJoinRequestReply>();
		const reopenedPage = Promise.withResolvers<WorkspaceJoinRequestReply>();
		let listings = 0;
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: () => membersPageOf(researchMembers),
			joinRequest: (request) => {
				if (request.operation === 'decideJoinRequest') return lateDecision.promise;
				listings += 1;
				return listings === 1
					? { result: 'workspaceRequestsPage', requests: [decided], next: null }
					: reopenedPage.promise;
			},
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await openMembers('research', membership.linus);
		await until('join requests', () => observed.controller?.joinRequests.requests.length === 1);

		await React.act(async (): Promise<void> => {
			observed.controller?.joinRequests.decide(decided.joinRequestId, 'approve');
		});
		await closeSheet();
		await openMembers('research', membership.linus);
		await until('the reopened first page is in flight', () => listings === 2);
		lateDecision.resolve({
			result: 'decided',
			request: {
				...decided,
				state: 'approved',
				resolutionReason: 'managerApproved',
				decidedByPersonId: person.viewer,
				decidedAt: createdAt,
			},
			membership: memberRecord(person.joan, 'workspaceOperator', membership.joan),
		});
		await until('the decision settled', () => statusText() === 'Join request approved.');
		// Read before the decision committed: it still lists the decided request as pending.
		reopenedPage.resolve({
			result: 'workspaceRequestsPage',
			requests: [decided, waiting],
			next: cursor,
		});
		await until(
			'the reopened page shown',
			() => observed.controller?.joinRequests.requests.length === 2,
		);

		expect(
			observed.controller?.joinRequests.requests.map((request) => [
				request.joinRequestId,
				request.state,
			]),
		).toEqual([
			[decided.joinRequestId, 'approved'],
			[waiting.joinRequestId, 'pending'],
		]);
		expect(observed.controller?.joinRequests.next).toEqual(cursor);
		expect(observed.controller?.joinRequests.hasMore).toBe(true);
		expect(observed.controller?.joinRequests.loading).toBe(false);
	});

	it('follows the join-request cursor across two pages and shows both', async (): Promise<void> => {
		const first = pendingJoinRequest(uuid7('f1'), person.joan);
		const second = pendingJoinRequest(uuid7('f2'), person.rae);
		const third = pendingJoinRequest(uuid7('f3'), uuid7('b6'));
		const cursor = { workspaceId: researchWorkspaceId, joinRequestId: second.joinRequestId };
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: () => membersPageOf(researchMembers),
			joinRequest: (request) => {
				if (request.operation !== 'listWorkspaceJoinRequests')
					throw new Error('Unexpected decision');
				return request.after === null
					? { result: 'workspaceRequestsPage', requests: [first, second], next: cursor }
					: { result: 'workspaceRequestsPage', requests: [second, third], next: null };
			},
		});
		await renderHost({ central, confirmSecondFactor: confirmed() });
		await openMembers('research', membership.linus);
		await until('first page', () => observed.controller?.joinRequests.hasMore === true);
		expect(observed.controller?.joinRequests.next).toEqual(cursor);

		await React.act(async (): Promise<void> => {
			observed.controller?.joinRequests.loadMore();
		});
		await until('second page', () => observed.controller?.joinRequests.requests.length === 3);

		expect(observed.controller?.joinRequests.hasMore).toBe(false);
		expect(
			observed.controller?.joinRequests.requests.map((request) => request.joinRequestId),
		).toEqual([first.joinRequestId, second.joinRequestId, third.joinRequestId]);
		expect(central.joinRequestsSent).toEqual([
			{
				operation: 'listWorkspaceJoinRequests',
				workspaceId: researchWorkspaceId,
				after: null,
				limit: 100,
			},
			{
				operation: 'listWorkspaceJoinRequests',
				workspaceId: researchWorkspaceId,
				after: cursor,
				limit: 100,
			},
		]);
	});
});
