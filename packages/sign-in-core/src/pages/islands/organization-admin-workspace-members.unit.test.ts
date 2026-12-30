// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';

import {
	createdAtMillis,
	element,
	submitManualRevoke,
	noRecords,
	render,
	scriptedCentral,
	status,
	submitStepUp,
	unmountAdminRoot,
	useAdminRoot,
	workspaceEntry,
	type ScriptedCentral,
	type ScriptedReply,
} from '#sign-in-core/pages/islands/organization-admin-test-harness';
import {
	answered,
	changeSelectElement,
	click,
	closeSheet,
	memberRecord,
	membersPageOf,
	memberRow,
	membership,
	noJoinRequests,
	person,
	refusalBanner,
	releaseWorkspaceId,
	removeMember,
	researchMembers,
	researchWorkspaceId,
	secondFactorRequired,
	settle,
	standInCentral,
	until,
	uuid7,
	workspaceRow,
	type StandInCentral,
} from '#sign-in-core/pages/islands/workspace-members-test-harness';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';
import {
	workspaceUnavailableMessage,
	type WorkspaceTransportOutcome,
} from '#sign-in-core/person-link/workspace-membership-client';
import type { WorkspaceMembershipReply } from '#sign-in-core/person-link/workspace-membership-wire';

useAdminRoot();

/** Central's B2 calls list the workspaces and records; 0028's frames come from `members`. */
function adminCentral(
	workspaces: readonly unknown[] = [workspaceEntry(researchWorkspaceId, 'research')],
	records: readonly unknown[] = [],
): ScriptedCentral {
	return scriptedCentral({
		reply: (sent): ScriptedReply => ({
			kind: 'answer',
			body:
				sent.call === 'listOrganizationWorkspaces'
					? { workspaces, next: null }
					: sent.call === 'readOrganizationChangeRecords'
						? { result: 'records', records, next: null }
						: noRecords,
		}),
	});
}

async function renderAdmin(
	members: StandInCentral,
	canJoinWorkspacesAsOwner = false,
): Promise<void> {
	await render(adminCentral(), false, {
		ports: {
			workspaceMembershipPort: members.membershipPort,
			workspaceJoinRequestPort: members.joinRequestPort,
		},
		canJoinWorkspacesAsOwner,
	});
	// Wait for the directory codecs loaded by the real link before looking for the member control.
	await act(async () => {
		await vi.dynamicImportSettled();
	});
}

function stepUpShown(): boolean {
	return document.getElementById('step-up') !== null;
}

it('declines a waiting step-up when the members sheet closes, sending no retry', async (): Promise<void> => {
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'activeManager' },
		membership: (request) =>
			request.operation === 'listMembers' ? membersPageOf(researchMembers) : secondFactorRequired,
		joinRequest: noJoinRequests,
	});
	await renderAdmin(members);
	await click('Members of research');
	await until('members loaded', () => memberRow(membership.linus) !== null);

	await removeMember(membership.linus);
	await until('the step-up is asked for inside the sheet', stepUpShown);
	await closeSheet();
	await until('declined', () => status() === 'Not confirmed; nothing was changed.');
	await settle();

	expect(members.sent.filter((request) => request.operation === 'removeMember')).toHaveLength(1);
	expect(members.renewals()).toBe(0);
	expect(stepUpShown()).toBe(false);
});

it('never prompts for a step-up that arrives after its sheet closed, sending no retry', async (): Promise<void> => {
	const firstAnswer = Promise.withResolvers<WorkspaceTransportOutcome<WorkspaceMembershipReply>>();
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'activeManager' },
		membership: (request) =>
			request.operation === 'listMembers' ? membersPageOf(researchMembers) : firstAnswer.promise,
		joinRequest: noJoinRequests,
	});
	await renderAdmin(members);
	await click('Members of research');
	await until('members loaded', () => memberRow(membership.linus) !== null);

	await removeMember(membership.linus);
	await closeSheet();
	firstAnswer.resolve(secondFactorRequired);
	await until('declined', () => status() === 'Not confirmed; nothing was changed.');
	await settle();

	expect(stepUpShown()).toBe(false);
	expect(members.sent.filter((request) => request.operation === 'removeMember')).toHaveLength(1);
	expect(members.renewals()).toBe(0);
});

it("dismisses a showing step-up when notMember hides an Org Owner's workspace, sending no retry", async (): Promise<void> => {
	const laterPage = Promise.withResolvers<WorkspaceTransportOutcome<WorkspaceMembershipReply>>();
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'activeManager' },
		membership: (request) => {
			if (request.operation !== 'listMembers') return secondFactorRequired;
			return request.after === null
				? membersPageOf(researchMembers, {
						workspaceId: researchWorkspaceId,
						membershipId: membership.linus,
					})
				: laterPage.promise;
		},
		joinRequest: noJoinRequests,
	});
	// An Org Owner keeps the hidden workspace's sheet, with its NotMember banner (R8).
	await renderAdmin(members, true);
	await click('Members of research');
	await until('members loaded', () => memberRow(membership.linus) !== null);

	await click('Load more');
	await removeMember(membership.linus);
	await until('the step-up is asked for inside the sheet', stepUpShown);
	laterPage.resolve(answered({ result: 'refused', reason: { kind: 'notMember' } }));
	await until('declined', () => status() === 'Not confirmed; nothing was changed.');
	await settle();

	expect(stepUpShown()).toBe(false);
	expect(refusalBanner()?.getAttribute('data-sb-membership-refusal')).toBe('NotMember');
	expect(members.sent.filter((request) => request.operation === 'removeMember')).toHaveLength(1);
	expect(members.renewals()).toBe(0);
});

it("sends no retry when notMember hides an Org Owner's workspace while the link renews", async (): Promise<void> => {
	const laterPage = Promise.withResolvers<WorkspaceTransportOutcome<WorkspaceMembershipReply>>();
	const renewal = Promise.withResolvers<undefined>();
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'activeManager' },
		membership: (request, attempt) => {
			if (request.operation === 'removeMember')
				return attempt === 1
					? secondFactorRequired
					: answered({
							result: 'removed',
							workspaceId: researchWorkspaceId,
							personId: person.linus,
						});
			if (request.operation !== 'listMembers') throw new Error('Unexpected write');
			return request.after === null
				? membersPageOf(researchMembers, {
						workspaceId: researchWorkspaceId,
						membershipId: membership.linus,
					})
				: laterPage.promise;
		},
		joinRequest: noJoinRequests,
		renewal: () => renewal.promise,
	});
	await renderAdmin(members, true);
	await click('Members of research');
	await until('members loaded', () => memberRow(membership.linus) !== null);

	await click('Load more');
	await removeMember(membership.linus);
	await submitStepUp('step-up-app', '123456');
	await until('the link is renewing', () => members.renewals() === 1);
	laterPage.resolve(answered({ result: 'refused', reason: { kind: 'notMember' } }));
	await until('hidden', () => refusalBanner() !== null);
	renewal.resolve(undefined);
	await until('declined', () => status() === 'Not confirmed; nothing was changed.');
	await settle();

	expect(members.sent.filter((request) => request.operation === 'removeMember')).toHaveLength(1);
	expect(refusalBanner()?.getAttribute('data-sb-membership-refusal')).toBe('NotMember');
	expect(memberRow(membership.linus)).toBeNull();
});

it('sends no retry when the page unmounts while the link renews', async (): Promise<void> => {
	const renewal = Promise.withResolvers<undefined>();
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'activeManager' },
		membership: (request, attempt) => {
			if (request.operation === 'listMembers') return membersPageOf(researchMembers);
			return attempt === 1
				? secondFactorRequired
				: answered({ result: 'removed', workspaceId: researchWorkspaceId, personId: person.linus });
		},
		joinRequest: noJoinRequests,
		renewal: () => renewal.promise,
	});
	await renderAdmin(members);
	await click('Members of research');
	await until('members loaded', () => memberRow(membership.linus) !== null);

	await removeMember(membership.linus);
	await submitStepUp('step-up-app', '123456');
	await until('the link is renewing', () => members.renewals() === 1);
	await unmountAdminRoot();
	renewal.resolve(undefined);
	await settle();

	expect(members.sent.filter((request) => request.operation === 'removeMember')).toHaveLength(1);
	expect(members.renewals()).toBe(1);
});

/** The change-records table's Target cells, in row order. */
function auditTargets(): string[] {
	return Array.from(
		document.querySelectorAll('#change-records tr[data-change-record-row] td:nth-child(4)'),
		(cell) => cell.textContent?.trim() ?? '',
	);
}

it('hides the workspace across the page once notMember answers a non-owner (R8)', async (): Promise<void> => {
	const listedToShell: (readonly OrganizationWorkspace[])[] = [];
	const researchCreated = {
		kind: 'workspaceCreated',
		id: '019a3dce-2000-7000-8000-0000000000e9',
		requestId: 'request-1',
		createdAtMillis,
		targetId: researchWorkspaceId,
		origin: { kind: 'automatic' },
	};
	const releaseCreated = {
		...researchCreated,
		id: '019a3dce-2000-7000-8000-0000000000ea',
		targetId: releaseWorkspaceId,
	};
	const members = standInCentral({
		callerMemberships: {
			[researchWorkspaceId]: 'activeManager',
			[releaseWorkspaceId]: 'activeManager',
		},
		membership: (request) =>
			request.operation === 'listMembers'
				? membersPageOf(researchMembers)
				: answered({ result: 'refused', reason: { kind: 'notMember' } }),
		joinRequest: noJoinRequests,
	});
	// After a revoke the page reads its overview again; that directory omits the hidden workspace,
	// while the change records still carry its historical record.
	let revoked = false;
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			switch (sent.call) {
				case 'listOrganizationWorkspaces':
					return {
						kind: 'answer',
						body: {
							workspaces: revoked
								? [workspaceEntry(releaseWorkspaceId, 'release')]
								: [
										workspaceEntry(researchWorkspaceId, 'research'),
										workspaceEntry(releaseWorkspaceId, 'release'),
									],
							next: null,
						},
					};
				case 'readOrganizationChangeRecords':
					return {
						kind: 'answer',
						body: { result: 'records', records: [researchCreated, releaseCreated], next: null },
					};
				case 'revokeOrganizationMachineEnrollment':
					revoked = true;
					return { kind: 'answer', body: { result: 'revoked' } };
				default:
					return { kind: 'answer', body: noRecords };
			}
		},
	});
	await render(central, false, {
		ports: {
			workspaceMembershipPort: members.membershipPort,
			workspaceJoinRequestPort: members.joinRequestPort,
		},
		onWorkspacesChanged: (listed): void => {
			listedToShell.push(listed);
		},
	});
	await click('Members of research');
	await until('members loaded', () => memberRow(membership.linus) !== null);
	expect(auditTargets()).toEqual(['research', 'release']);

	await removeMember(membership.linus);
	await until(
		'the sheet closed',
		() => document.querySelector('[data-sb-workspace-members]') === null,
	);

	expect(status()).toBe(workspaceUnavailableMessage);
	expect(workspaceRow(researchWorkspaceId)).toBeNull();
	expect(workspaceRow(releaseWorkspaceId)).not.toBeNull();
	expect(listedToShell.at(-1)?.map((listed) => listed.workspaceId)).toEqual([releaseWorkspaceId]);
	// Its change record is gone too: neither its name nor its ID remains anywhere on the page.
	// (The organization is also called "research", so the name is checked in the two tables.)
	expect(auditTargets()).toEqual(['release']);
	expect(document.getElementById('change-records')?.textContent).not.toContain('research');
	expect(document.getElementById('workspaces')?.textContent).not.toContain('research');
	expect(document.body.innerHTML).not.toContain(researchWorkspaceId);

	// A refreshed overview no longer lists the workspace but still returns its change record:
	// the record stays hidden, because hiding follows membership, not the current listing.
	const shellListingsBefore = listedToShell.length;
	await submitManualRevoke(uuid7('f9'));
	await until(
		'the revoke is confirmable',
		() => document.querySelector('[role="alertdialog"]') !== null,
	);
	await click('Revoke machine', element('[role="alertdialog"]', HTMLElement));
	await until('the overview refreshed', () => listedToShell.length > shellListingsBefore);
	await settle();

	expect(status()).toBe('Machine enrollment revoked.');
	expect(listedToShell.at(-1)?.map((listed) => listed.workspaceId)).toEqual([releaseWorkspaceId]);
	expect(auditTargets()).toEqual(['release']);
	expect(document.getElementById('change-records')?.textContent).not.toContain('research');
	expect(document.body.innerHTML).not.toContain(researchWorkspaceId);
});

it('adds a member through the page when it is given candidates', async (): Promise<void> => {
	const joan = memberRecord(person.joan, 'workspaceOperator', membership.joan);
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'activeManager' },
		membership: (request) =>
			request.operation === 'addMember'
				? answered({ result: 'member', membership: joan })
				: membersPageOf(researchMembers),
		joinRequest: noJoinRequests,
	});
	await render(adminCentral(), false, {
		ports: {
			workspaceMembershipPort: members.membershipPort,
			workspaceJoinRequestPort: members.joinRequestPort,
		},
		addMemberCandidates: [{ personId: person.joan, displayName: 'Joan Candidate', email: null }],
	});
	await click('Members of research');
	await until('members loaded', () => memberRow(membership.linus) !== null);

	const candidate = document.querySelector('[data-sb-workspace-members] select:not([aria-label])');
	if (!(candidate instanceof HTMLSelectElement)) throw new Error('Missing person select');
	await changeSelectElement(candidate, person.joan);
	await click('Add member');
	await until('added', () => memberRow(membership.joan) !== null);

	const adds = members.sent.filter((request) => request.operation === 'addMember');
	expect(adds).toHaveLength(1);
	expect(adds[0]).toMatchObject({
		operation: 'addMember',
		workspaceId: researchWorkspaceId,
		targetPersonId: person.joan,
		// The sheet's UI role reaches central in its own camelCase spelling.
		role: 'workspaceOperator',
	});
	expect(status()).toBe('Membership saved.');
});

it('settles a waiting step-up as declined when the page unmounts, sending no retry', async (): Promise<void> => {
	const members = standInCentral({
		callerMemberships: { [researchWorkspaceId]: 'notMember' },
		membership: () => secondFactorRequired,
	});
	await renderAdmin(members, true);

	await click('Join research');
	await until('the step-up is asked for', stepUpShown);
	await unmountAdminRoot();
	await settle();

	expect(
		members.sent.filter((request) => request.operation === 'joinWorkspaceAsOwner'),
	).toHaveLength(1);
	expect(members.renewals()).toBe(0);
	expect(document.querySelector('[data-workspace-row]')).toBeNull();
});
