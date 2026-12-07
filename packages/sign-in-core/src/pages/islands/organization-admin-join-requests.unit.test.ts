// @vitest-environment jsdom
import { expect, it } from 'vitest';

import {
	element,
	noRecords,
	render,
	scriptedCentral,
	status,
	submitStepUp,
	useAdminRoot,
	workspaceEntry,
	type ScriptedReply,
} from '#sign-in-core/pages/islands/organization-admin-test-harness';
import {
	answered,
	changeSelectElement,
	click,
	createdAt,
	memberRecord,
	membersPageOf,
	memberRow,
	membership,
	pendingJoinRequest,
	person,
	researchMembers,
	researchWorkspaceId,
	settle,
	standInCentral,
	until,
	uuid7,
	workspaceRow,
	type StandInCentral,
} from '#sign-in-core/pages/islands/workspace-members-test-harness';
import type { WorkspaceJoinRequestReply } from '#sign-in-core/person-link/workspace-membership-wire';

useAdminRoot();

/** The real page over one workspace; 0028's membership and join-request frames come from `members`. */
async function renderAdmin(members: StandInCentral): Promise<void> {
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => ({
			kind: 'answer',
			body:
				sent.call === 'listOrganizationWorkspaces'
					? { workspaces: [workspaceEntry(researchWorkspaceId, 'research')], next: null }
					: noRecords,
		}),
	});
	await render(central, false, {
		ports: {
			workspaceMembershipPort: members.membershipPort,
			workspaceJoinRequestPort: members.joinRequestPort,
		},
	});
}

function stepUpShown(): boolean {
	return document.getElementById('step-up') !== null;
}

function joinRequestRow(joinRequestId: string): HTMLElement {
	return element(`[data-sb-join-request="${joinRequestId}"]`, HTMLElement);
}

function sheetHasButton(name: string): boolean {
	return Array.from(document.querySelectorAll('[data-sb-workspace-members] button')).some(
		(button) => button.textContent?.trim() === name,
	);
}

/** Demoted to an ordinary member: no manager controls or join requests; roster and Leave stay. */
function expectOrdinaryMembershipOnly(): void {
	expect(document.querySelector('[data-sb-join-requests]')).toBeNull();
	expect(document.querySelector('[data-sb-join-request]')).toBeNull();
	expect(document.querySelector('[data-sb-workspace-members] select')).toBeNull();
	expect(sheetHasButton('Approve')).toBe(false);
	expect(sheetHasButton('Remove')).toBe(false);
	expect(memberRow(membership.linus)).not.toBeNull();
	expect(sheetHasButton('Leave workspace')).toBe(true);
	expect(
		workspaceRow(researchWorkspaceId)?.querySelector('[data-workspace-role]')?.textContent,
	).toContain('Operator');
}

it('decides join requests in the members sheet: approval after a step-up, and a standing-changed decline', async (): Promise<void> => {
	const joanRequest = pendingJoinRequest(uuid7('f1'), person.joan);
	const raeRequest = pendingJoinRequest(uuid7('f2'), person.rae);
	const decided = { decidedByPersonId: person.viewer, decidedAt: createdAt };
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'activeManager' },
		membership: () => membersPageOf(researchMembers),
		joinRequest: (request, attempt) => {
			if (request.operation === 'listWorkspaceJoinRequests')
				return { result: 'workspaceRequestsPage', requests: [joanRequest, raeRequest], next: null };
			if (request.operation !== 'decideJoinRequest') throw new Error('Unexpected join request');
			if (request.joinRequestId === joanRequest.joinRequestId)
				return attempt === 1
					? { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } }
					: {
							result: 'decided',
							request: {
								...joanRequest,
								state: 'approved',
								resolutionReason: 'managerApproved',
								...decided,
							},
							membership: memberRecord(person.joan, 'workspaceOperator', membership.joan),
						};
			// Central settles the approval as declined: Rae's standing changed before it committed.
			return {
				result: 'decided',
				request: {
					...raeRequest,
					state: 'declined',
					resolutionReason: 'requesterStandingChanged',
					...decided,
				},
				membership: null,
			};
		},
	});
	await renderAdmin(members);
	await click('Members of research');
	await until(
		'join requests shown in the sheet',
		() =>
			document.querySelector(
				`[data-sb-workspace-members] [data-sb-join-request="${raeRequest.joinRequestId}"]`,
			) !== null,
	);
	expect(joinRequestRow(joanRequest.joinRequestId).textContent).toContain('Pending');

	await click('Approve', joinRequestRow(joanRequest.joinRequestId));
	await submitStepUp('step-up-app', '123456');
	await until(
		'approved',
		() =>
			joinRequestRow(joanRequest.joinRequestId).getAttribute('data-sb-join-request-state') ===
			'approved',
	);
	await until('the requester is a member', () => memberRow(membership.joan) !== null);

	const joanDecisions = members.joinRequestsSent.filter(
		(request) =>
			request.operation === 'decideJoinRequest' &&
			request.joinRequestId === joanRequest.joinRequestId,
	);
	expect(joanDecisions).toHaveLength(2);
	expect(joanDecisions[0]).toEqual(joanDecisions[1]);
	expect(members.renewals()).toBe(1);

	await click('Approve', joinRequestRow(raeRequest.joinRequestId));
	await until(
		'declined',
		() =>
			joinRequestRow(raeRequest.joinRequestId).getAttribute('data-sb-join-request-state') ===
			'declined',
	);

	expect(document.querySelector('[data-sb-join-requests-status]')?.textContent).toBe(
		'Join request declined — requester standing changed.',
	);
	expect(joinRequestRow(raeRequest.joinRequestId).textContent).toContain(
		"Declined because the requester's standing in the organization changed.",
	);
	expect(joinRequestRow(raeRequest.joinRequestId).querySelector('button')).toBeNull();
	expect(document.querySelectorAll('[data-workspace-member-row]')).toHaveLength(4);
	expect(members.renewals()).toBe(1);
});

it('drops manager-only join requests on notWorkspaceManager, keeping ordinary membership', async (): Promise<void> => {
	const joanRequest = pendingJoinRequest(uuid7('f1'), person.joan);
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'activeManager' },
		membership: () => membersPageOf(researchMembers),
		joinRequest: (request) =>
			request.operation === 'listWorkspaceJoinRequests'
				? { result: 'workspaceRequestsPage', requests: [joanRequest], next: null }
				: { result: 'refused', reason: { kind: 'notWorkspaceManager' } },
	});
	await renderAdmin(members);
	await click('Members of research');
	await until(
		'the manager sees the join requests',
		() => document.querySelector(`[data-sb-join-request="${joanRequest.joinRequestId}"]`) !== null,
	);
	expect(document.querySelector('[data-sb-workspace-members] select')).not.toBeNull();

	await click('Approve', joinRequestRow(joanRequest.joinRequestId));
	await until('demoted', () => document.querySelector('[data-sb-join-requests]') === null);

	expect(status()).toBe('Only a Workspace Manager can decide join requests.');
	expectOrdinaryMembershipOnly();
});

it('dismisses a showing join-request step-up when central demotes the manager, sending no retry', async (): Promise<void> => {
	const joanRequest = pendingJoinRequest(uuid7('f1'), person.joan);
	const raeRequest = pendingJoinRequest(uuid7('f2'), person.rae);
	const raeAnswer = Promise.withResolvers<WorkspaceJoinRequestReply>();
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'activeManager' },
		membership: () => membersPageOf(researchMembers),
		joinRequest: (request) => {
			if (request.operation === 'listWorkspaceJoinRequests')
				return { result: 'workspaceRequestsPage', requests: [joanRequest, raeRequest], next: null };
			if (request.operation !== 'decideJoinRequest') throw new Error('Unexpected join request');
			return request.joinRequestId === raeRequest.joinRequestId
				? raeAnswer.promise
				: { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } };
		},
	});
	await renderAdmin(members);
	await click('Members of research');
	await until(
		'join requests shown',
		() => document.querySelector(`[data-sb-join-request="${raeRequest.joinRequestId}"]`) !== null,
	);

	// Rae's decision is held at central; Joan's asks for a step-up, which is now showing.
	await click('Approve', joinRequestRow(raeRequest.joinRequestId));
	await click('Approve', joinRequestRow(joanRequest.joinRequestId));
	await until('the step-up is asked for inside the sheet', stepUpShown);
	raeAnswer.resolve({ result: 'refused', reason: { kind: 'notWorkspaceManager' } });
	await until('the step-up dismissed', () => !stepUpShown());
	await until('declined', () => status() === 'Not confirmed; nothing was changed.');
	await settle();

	const joanDecisions = members.joinRequestsSent.filter(
		(request) =>
			request.operation === 'decideJoinRequest' &&
			request.joinRequestId === joanRequest.joinRequestId,
	);
	expect(joanDecisions).toHaveLength(1);
	expect(members.renewals()).toBe(0);
	expectOrdinaryMembershipOnly();
});

it('demotes the manager when a member write answers notWorkspaceManager, dismissing a step-up', async (): Promise<void> => {
	const joanRequest = pendingJoinRequest(uuid7('f1'), person.joan);
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'activeManager' },
		membership: (request) =>
			request.operation === 'listMembers'
				? membersPageOf(researchMembers)
				: answered({ result: 'refused', reason: { kind: 'notWorkspaceManager' } }),
		joinRequest: (request) =>
			request.operation === 'listWorkspaceJoinRequests'
				? { result: 'workspaceRequestsPage', requests: [joanRequest], next: null }
				: { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } },
	});
	await renderAdmin(members);
	await click('Members of research');
	await until(
		'join requests shown',
		() => document.querySelector(`[data-sb-join-request="${joanRequest.joinRequestId}"]`) !== null,
	);

	// Joan's approval asks for a step-up; while it shows, a role change is refused.
	await click('Approve', joinRequestRow(joanRequest.joinRequestId));
	await until('the step-up is asked for inside the sheet', stepUpShown);
	const linusRole = document.querySelector<HTMLSelectElement>(
		`[data-workspace-member-row="${membership.linus}"] select`,
	);
	if (linusRole === null) throw new Error('Missing role select');
	await changeSelectElement(linusRole, 'workspace_manager');
	await until('the step-up dismissed', () => !stepUpShown());
	await until('demoted', () => document.querySelector('[data-sb-join-requests]') === null);
	await settle();

	expect(
		members.joinRequestsSent.filter((request) => request.operation === 'decideJoinRequest'),
	).toHaveLength(1);
	expect(members.renewals()).toBe(0);
	expectOrdinaryMembershipOnly();
});
