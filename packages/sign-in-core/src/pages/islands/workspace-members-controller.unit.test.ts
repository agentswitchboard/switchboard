// @vitest-environment jsdom
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
	answered,
	changeRole,
	changeSelectElement,
	click,
	createdAt,
	leaveWorkspace,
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
	releaseWorkspaceId,
	removeMember,
	renderHost,
	researchMembers,
	researchWorkspaceId,
	roleSelect,
	secondFactorRequired,
	standInCentral,
	statusText,
	until,
	useMembersRoot,
	uuid7,
	workspaceRow,
} from '#sign-in-core/pages/islands/workspace-members-test-harness';

useMembersRoot();

describe('useWorkspaceMembersController', () => {
	it('renders caller membership per row and loads the members sheet', async (): Promise<void> => {
		const central = standInCentral({
			callerMemberships: {
				[researchWorkspaceId]: 'activeManager',
				[releaseWorkspaceId]: 'notMember',
			},
			membership: () => membersPageOf(researchMembers),
			joinRequest: noJoinRequests,
		});
		await renderHost({ central, confirmSecondFactor: vi.fn(async () => true) });
		await until(
			'membership badges',
			() =>
				workspaceRow(researchWorkspaceId)
					?.querySelector('[data-workspace-role]')
					?.textContent?.includes('Manager') === true,
		);
		// R8: a non-owner never sees a workspace they are not a member of.
		expect(workspaceRow(releaseWorkspaceId)).toBeNull();

		await openMembers('research', membership.linus);

		expect(central.sent).toEqual([
			{ operation: 'listMembers', workspaceId: researchWorkspaceId, after: null, limit: 100 },
		]);
		expect(memberRow(membership.grace)?.textContent).toContain('Grace Manager');
		expect(memberRow(membership.viewer)?.textContent).toContain('You');
		expect(central.joinRequestsSent).toEqual([
			{
				operation: 'listWorkspaceJoinRequests',
				workspaceId: researchWorkspaceId,
				after: null,
				limit: 100,
			},
		]);
	});

	it.each([
		{
			name: 'addMember',
			act: async (): Promise<void> => {
				const candidate = document.querySelector('select:not([aria-label])');
				if (!(candidate instanceof HTMLSelectElement)) throw new Error('Missing person select');
				await changeSelectElement(candidate, person.joan);
				await click('Add member');
			},
			reply: answered({
				result: 'member',
				membership: memberRecord(person.joan, 'workspaceOperator', membership.joan),
			}),
			settled: (): boolean =>
				memberRow(membership.joan)?.textContent?.includes('Joan Candidate') === true,
		},
		{
			name: 'updateMemberRole',
			act: (): Promise<void> => changeRole('Linus Operator', 'workspace_manager'),
			reply: answered({
				result: 'member',
				membership: memberRecord(person.linus, 'workspaceManager', membership.linus),
			}),
			settled: (): boolean => roleSelect('Linus Operator')?.value === 'workspace_manager',
		},
		{
			name: 'removeMember',
			act: (): Promise<void> => removeMember(membership.linus),
			reply: answered({
				result: 'removed',
				workspaceId: researchWorkspaceId,
				personId: person.linus,
			}),
			settled: (): boolean => memberRow(membership.linus) === null,
		},
	] as const)(
		'$name confirms a second factor, resends the same operation and updates the sheet',
		async ({ name, act, reply, settled }): Promise<void> => {
			const confirmSecondFactor = vi.fn(async (): Promise<boolean> => true);
			const central = standInCentral({
				callerMemberships: { [researchWorkspaceId]: 'activeManager' },
				membership: (request, attempt) =>
					request.operation === 'listMembers'
						? membersPageOf(researchMembers)
						: attempt === 1
							? secondFactorRequired
							: reply,
				joinRequest: noJoinRequests,
			});
			await renderHost({
				central,
				confirmSecondFactor,
				addMemberCandidates: [
					{ personId: person.joan, displayName: 'Joan Candidate', email: null },
				],
			});
			await openMembers('research', membership.linus);

			await act();
			await until(`${name} settled`, settled);

			const writes = central.sent.filter((request) => request.operation === name);
			expect(writes).toHaveLength(2);
			expect(writes[0]).toEqual(writes[1]);
			expect(confirmSecondFactor).toHaveBeenCalledOnce();
			expect(central.renewals()).toBe(1);
			expect(refusalBanner()).toBeNull();
		},
	);

	it('leaves without a second factor and resends the same operation after a lost reply', async (): Promise<void> => {
		const confirmSecondFactor = vi.fn(async (): Promise<boolean> => true);
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: (request, attempt) => {
				if (request.operation === 'listMembers') return membersPageOf(researchMembers);
				return attempt === 1
					? { kind: 'unavailable' }
					: answered({ result: 'left', workspaceId: researchWorkspaceId, personId: person.viewer });
			},
			joinRequest: noJoinRequests,
		});
		await renderHost({ central, confirmSecondFactor });
		await openMembers('research', membership.linus);

		await leaveWorkspace();
		await until(
			'the lost reply is reported',
			() => statusText() === 'Switchboard is unavailable. Try again.',
		);
		await leaveWorkspace();
		await until('left', () => statusText() === 'You left the workspace.');

		const leaves = central.sent.filter((request) => request.operation === 'leaveWorkspace');
		expect(leaves).toHaveLength(2);
		expect(leaves[0]).toEqual(leaves[1]);
		expect(confirmSecondFactor).not.toHaveBeenCalled();
		expect(central.renewals()).toBe(0);
		expect(memberRow(membership.viewer)).toBeNull();
		expect(workspaceRow(researchWorkspaceId)).toBeNull();
	});

	it('lets an Org Owner join an unjoined workspace after a second factor', async (): Promise<void> => {
		const confirmSecondFactor = vi.fn(async (): Promise<boolean> => true);
		const central = standInCentral({
			callerMemberships: { [releaseWorkspaceId]: 'notMember' },
			membership: (_request, attempt) =>
				attempt === 1
					? secondFactorRequired
					: answered({
							result: 'member',
							membership: {
								...memberRecord(
									person.viewer,
									'workspaceManager',
									membership.selfJoin,
									releaseWorkspaceId,
								),
								addedVia: 'ownerSelfJoin',
							},
						}),
		});
		await renderHost({ central, confirmSecondFactor, canJoinAsOwner: true });

		await click('Join release');
		await until(
			'joined',
			() =>
				workspaceRow(releaseWorkspaceId)
					?.querySelector('[data-workspace-role]')
					?.textContent?.includes('Manager') === true,
		);

		const joins = central.sent.filter((request) => request.operation === 'joinWorkspaceAsOwner');
		expect(joins).toHaveLength(2);
		expect(joins[0]).toEqual(joins[1]);
		expect(confirmSecondFactor).toHaveBeenCalledOnce();
		expect(statusText()).toBe('You joined the workspace.');
	});

	it.each([
		{
			kind: 'lastWorkspaceManager',
			banner: 'LastWorkspaceManager',
			act: (): Promise<void> => removeMember(membership.grace),
		},
		{
			kind: 'workspaceArchived',
			banner: 'WorkspaceArchived',
			act: (): Promise<void> => changeRole('Linus Operator', 'workspace_manager'),
		},
	] as const)(
		'shows the $banner banner and keeps the members intact',
		async ({ kind, banner, act }): Promise<void> => {
			const central = standInCentral({
				callerMemberships: { [researchWorkspaceId]: 'activeManager' },
				membership: (request) =>
					request.operation === 'listMembers'
						? membersPageOf(researchMembers)
						: answered({ result: 'refused', reason: { kind } }),
				joinRequest: noJoinRequests,
			});
			await renderHost({ central, confirmSecondFactor: vi.fn(async () => true) });
			await openMembers('research', membership.linus);

			await act();
			await until('banner', () => refusalBanner() !== null);

			expect(refusalBanner()?.getAttribute('data-sb-membership-refusal')).toBe(banner);
			for (const membershipId of [membership.viewer, membership.grace, membership.linus])
				expect(memberRow(membershipId)).not.toBeNull();
			expect(roleSelect('Linus Operator')?.value).toBe('workspace_operator');
		},
	);

	it("shows one neutral banner when central hides an Org Owner's workspace as notMember", async (): Promise<void> => {
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeMember' },
			membership: () => answered({ result: 'refused', reason: { kind: 'notMember' } }),
		});
		await renderHost({
			central,
			confirmSecondFactor: vi.fn(async () => true),
			canJoinAsOwner: true,
		});
		await click('Members of research');
		await until('banner', () => refusalBanner() !== null);

		const banner = refusalBanner();
		expect(banner?.getAttribute('data-sb-membership-refusal')).toBe('NotMember');
		expect(banner?.textContent).not.toContain('research');
		expect(document.querySelector('[data-workspace-member-row]')).toBeNull();
		expect(central.joinRequestsSent).toEqual([]);
	});

	it("decides a pending join request after a second factor and adds the requester's membership", async (): Promise<void> => {
		const confirmSecondFactor = vi.fn(async (): Promise<boolean> => true);
		const pending = pendingJoinRequest(uuid7('f1'), person.joan);
		const central = standInCentral({
			callerMemberships: { [researchWorkspaceId]: 'activeManager' },
			membership: () => membersPageOf(researchMembers),
			joinRequest: (request, attempt) => {
				if (request.operation === 'listWorkspaceJoinRequests')
					return { result: 'workspaceRequestsPage', requests: [pending], next: null };
				if (attempt === 1)
					return {
						result: 'refused',
						reason: { kind: 'secondFactorRequired', withinSeconds: 900 },
					};
				return {
					result: 'decided',
					request: {
						...pending,
						state: 'approved',
						resolutionReason: 'managerApproved',
						decidedByPersonId: person.viewer,
						decidedAt: createdAt,
					},
					membership: memberRecord(person.joan, 'workspaceOperator', membership.joan),
				};
			},
		});
		await renderHost({ central, confirmSecondFactor });
		await openMembers('research', membership.linus);
		await until('join requests', () => observed.controller?.joinRequests.requests.length === 1);

		await React.act(async (): Promise<void> => {
			observed.controller?.joinRequests.decide(pending.joinRequestId, 'approve');
		});
		await until(
			'decided',
			() => observed.controller?.joinRequests.requests[0]?.state === 'approved',
		);

		const decisions = central.joinRequestsSent.filter(
			(request) => request.operation === 'decideJoinRequest',
		);
		expect(decisions).toHaveLength(2);
		expect(decisions[0]).toEqual(decisions[1]);
		expect(confirmSecondFactor).toHaveBeenCalledOnce();
		await until('member added', () => memberRow(membership.joan) !== null);
		expect(statusText()).toBe('Join request approved.');
	});
});
