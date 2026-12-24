// @vitest-environment jsdom
import * as React from 'react';
import { expect, it, vi } from 'vitest';

import {
	createdAtMillis,
	element,
	submitManualRevoke,
	noRecords,
	render,
	scriptedCentral as scriptLink,
	emptyWorkspaceHarnessReply,
	status,
	useAdminRoot,
	workspaceEntry,
	type ScriptedReply,
	type SentCall,
} from '#sign-in-core/pages/islands/organization-admin-test-harness';
import {
	click,
	memberRecord,
	memberRow,
	membership,
	openSheetWorkspaceId,
	pendingJoinRequest,
	person,
	refusalBanner,
	releaseWorkspaceId,
	removeMember,
	researchMembers,
	researchWorkspaceId,
	settle,
	until,
	uuid7,
	workspaceRow,
} from '#sign-in-core/pages/islands/workspace-members-test-harness';
import type { CallerWorkspaceMembership } from '#sign-in-core/person-link/workspace-membership-wire';

import * as adminCalls from './organization-admin-calls';

/**
 * `/organization-admin` with no injected 0028 ports: the page's own person link carries both
 * frames, and each directory listing names the caller's memberships.
 */
useAdminRoot();

function scriptedCentral(options: Parameters<typeof scriptLink>[0]): ReturnType<typeof scriptLink> {
	return scriptLink({
		...options,
		reply: (sent: SentCall): ScriptedReply => {
			return emptyWorkspaceHarnessReply(sent) ?? options.reply(sent);
		},
	});
}
const opsWorkspaceId = uuid7('c3');

/** Central behind the page's link: the listing comes from `listing`, 0028's frames from `zeroOne`. */
function liveCentral(props: {
	readonly listing: () => readonly unknown[];
	readonly zeroOne?: (sent: SentCall) => unknown;
	readonly holdReply?: (sent: SentCall) => Promise<void> | undefined;
	/**
	 * The organization's change records on every read (none by default), or central's `notPermitted`
	 * for an Org Member without `organization:readAudit`.
	 */
	readonly records?: readonly unknown[] | 'not-permitted';
}): ReturnType<typeof scriptedCentral> {
	return scriptedCentral({
		...(props.holdReply === undefined ? {} : { holdReply: props.holdReply }),
		reply: (sent): ScriptedReply => {
			switch (sent.call) {
				case 'readOrganizationChangeRecords':
					return {
						kind: 'answer',
						body:
							props.records === 'not-permitted'
								? { result: 'refused', reason: { kind: 'notPermitted' } }
								: { result: 'records', records: props.records ?? [], next: null },
					};
				case 'listOrganizationWorkspaces':
					return { kind: 'answer', body: { workspaces: props.listing(), next: null } };
				case 'revokeOrganizationMachineEnrollment':
					return { kind: 'answer', body: { result: 'revoked' } };
				case 'workspaceMembership':
				case 'workspaceJoinRequest':
					return {
						kind: 'answer',
						body: props.zeroOne?.(sent) ?? { result: 'membersPage', members: [], next: null },
					};
				default:
					return { kind: 'answer', body: noRecords };
			}
		},
	});
}

function badge(workspaceId: string): string {
	return workspaceRow(workspaceId)?.querySelector('[data-workspace-role]')?.textContent ?? '';
}

function callsOf(central: ReturnType<typeof scriptedCentral>, call: string): number {
	return central.sent.filter((sent) => sent.call === call).length;
}

function operationsOf(central: ReturnType<typeof scriptedCentral>, operation: string): number {
	return central.sent.filter((sent) => sent.body['operation'] === operation).length;
}

/** 0028 replies by the operation each frame names. */
function byOperation(replies: Readonly<Record<string, unknown>>): (sent: SentCall) => unknown {
	return (sent) => {
		const operation = sent.body['operation'];
		return typeof operation === 'string' ? replies[operation] : undefined;
	};
}

const secondFactorRequired = {
	result: 'refused',
	reason: { kind: 'secondFactorRequired', withinSeconds: 900 },
} as const;

function stepUpShown(): boolean {
	return document.getElementById('step-up') !== null;
}

/** Submits and confirms a revoke: once central answers, the page reads its overview again. */
async function submitRevoke(): Promise<void> {
	await submitManualRevoke(uuid7('f9'));
	await until(
		'the revoke is confirmable',
		() => document.querySelector('[role="alertdialog"]') !== null,
	);
	await click('Revoke machine', element('[role="alertdialog"]', HTMLElement));
}

/** A revoke the page answers by reading its overview, and so its directory, again in place. */
async function revokeAndReread(central: ReturnType<typeof scriptedCentral>): Promise<void> {
	const listingsBefore = callsOf(central, 'listOrganizationWorkspaces');
	await submitRevoke();
	await until(
		'the directory was read again',
		() => callsOf(central, 'listOrganizationWorkspaces') > listingsBefore,
	);
	await settle();
}

it("wires 0028 over the page's own link: memberships come from the listing, with no call of their own", async (): Promise<void> => {
	const central = liveCentral({
		listing: () => [
			workspaceEntry(researchWorkspaceId, 'research', 'activeManager'),
			workspaceEntry(releaseWorkspaceId, 'release', 'joinPending'),
		],
		zeroOne: (sent) =>
			sent.call === 'workspaceJoinRequest'
				? { result: 'workspaceRequestsPage', requests: [], next: null }
				: undefined,
	});
	await render(central);
	await until('memberships shown', () => badge(releaseWorkspaceId).includes('Pending'));

	expect(badge(researchWorkspaceId)).toContain('Manager');
	// A non-owner's pending request offers no self-join.
	expect(workspaceRow(releaseWorkspaceId)?.querySelector('button[aria-label^="Join"]')).toBeNull();
	await until(
		'workspace projections requested',
		() => operationsOf(central, 'listProjections') === 1,
	);
	expect(central.sent.map((sent) => sent.call)).toEqual([
		'readOrganizationChangeRecords',
		'listOrganizationWorkspaces',
		'readWorkspaceHarnessUsage',
		'workspaceExtensions',
		'workspaceExtensions',
	]);

	await click('Members of research');
	await until('the sheet read its roster and join requests over the link', () =>
		central.sent.some((sent) => sent.call === 'workspaceJoinRequest'),
	);

	expect(central.sent.slice(5).map((sent) => [sent.link, sent.call, sent.body])).toEqual([
		[
			1,
			'workspaceMembership',
			{ operation: 'listMembers', workspaceId: researchWorkspaceId, after: null, limit: 100 },
		],
		[
			1,
			'workspaceJoinRequest',
			{
				operation: 'listWorkspaceJoinRequests',
				workspaceId: researchWorkspaceId,
				after: null,
				limit: 100,
			},
		],
	]);
});

it('an Org Member who may not read change records still reaches the roster and join requests of a workspace they manage', async (): Promise<void> => {
	const pending = pendingJoinRequest(uuid7('f1'), person.joan);
	const central = liveCentral({
		records: 'not-permitted',
		listing: () => [workspaceEntry(researchWorkspaceId, 'research', 'activeManager')],
		zeroOne: byOperation({
			listMembers: { result: 'membersPage', members: researchMembers, next: null },
			listWorkspaceJoinRequests: {
				result: 'workspaceRequestsPage',
				requests: [pending],
				next: null,
			},
		}),
	});
	await render(central, false, { canJoinWorkspacesAsOwner: false });
	await until('memberships shown', () => badge(researchWorkspaceId).includes('Manager'));
	await until(
		'workspace projections requested',
		() => operationsOf(central, 'listProjections') === 1,
	);
	expect(status()).toBe('');
	// The records section says access is restricted, never that there are none.
	expect(document.getElementById('change-records')?.textContent).toContain(
		'Organization change records require audit access.',
	);
	expect(document.body.textContent).not.toContain('No change records yet');

	await click('Members of research');
	await until('the roster is shown', () => memberRow(membership.linus) !== null);
	await until(
		'the join requests are shown',
		() => document.querySelector(`[data-sb-join-request="${pending.joinRequestId}"]`) !== null,
	);

	await until(
		'workspace projections requested',
		() => operationsOf(central, 'listProjections') === 1,
	);
	expect(central.sent.map((sent) => sent.call)).toEqual([
		'readOrganizationChangeRecords',
		'listOrganizationWorkspaces',
		'readWorkspaceHarnessUsage',
		'workspaceExtensions',
		'workspaceExtensions',
		'workspaceMembership',
		'workspaceJoinRequest',
	]);
});

it('a newer directory listing updates each membership badge and adds a new workspace, keeping the open sheet', async (): Promise<void> => {
	let reread = false;
	const listed = (
		research: CallerWorkspaceMembership,
		release: CallerWorkspaceMembership,
	): readonly unknown[] => [
		workspaceEntry(researchWorkspaceId, 'research', research),
		workspaceEntry(releaseWorkspaceId, 'release', release),
	];
	const central = liveCentral({
		listing: () =>
			reread
				? [
						...listed('activeManager', 'activeManager'),
						workspaceEntry(opsWorkspaceId, 'ops', 'activeManager'),
					]
				: listed('activeOperator', 'notMember'),
	});
	// An Org Owner, so the `notMember` workspace is listed and shown as not joined.
	await render(central, false, { canJoinWorkspacesAsOwner: true });
	await until('memberships shown', () => badge(researchWorkspaceId).includes('Operator'));
	expect(badge(releaseWorkspaceId)).toContain('—');
	await click('Members of research');
	await until('the sheet is open', () => openSheetWorkspaceId() === researchWorkspaceId);
	// The sheet takes focus on the next frame. A blur during arming cancels the revoke.
	const sheet = element('[data-sb-workspace-members]', HTMLElement);
	if (!sheet.contains(document.activeElement)) {
		await new Promise<void>((resolve) => {
			sheet.addEventListener('focusin', () => resolve(), { once: true });
		});
	}
	expect(sheet.contains(document.activeElement)).toBe(true);
	const membershipCallsBefore = central.sent.filter(
		(sent) => sent.call === 'workspaceMembership',
	).length;

	// Act: the directory is read again, now naming the caller a manager of all three.
	reread = true;
	await revokeAndReread(central);
	await until('the new workspace is listed', () => workspaceRow(opsWorkspaceId) !== null);

	// Assert: every row follows the newer listing; the open sheet and its session stay.
	expect(badge(researchWorkspaceId)).toContain('Manager');
	expect(badge(releaseWorkspaceId)).toContain('Manager');
	expect(badge(opsWorkspaceId)).toContain('Manager');
	expect(openSheetWorkspaceId()).toBe(researchWorkspaceId);
	// No membership call was sent to learn them, and the live ports were not rebuilt.
	expect(central.sent.filter((sent) => sent.call === 'workspaceMembership')).toHaveLength(
		membershipCallsBefore,
	);
	expect(central.linksOpened()).toBe(1);
});

it('an Org Owner joins an unjoined workspace over the live link and sees its new membership', async (): Promise<void> => {
	const central = liveCentral({
		listing: () => [workspaceEntry(researchWorkspaceId, 'research', 'notMember')],
		zeroOne: () => ({
			result: 'member',
			membership: {
				...memberRecord(person.viewer, 'workspaceManager', membership.selfJoin),
				addedVia: 'ownerSelfJoin',
			},
		}),
	});
	await render(central, false, { canJoinWorkspacesAsOwner: true });
	await until('the self-join is offered', () => badge(researchWorkspaceId).includes('—'));

	await click('Join research');
	await until('joined', () => badge(researchWorkspaceId).includes('Manager'));

	const joins = central.sent.filter((sent) => sent.call === 'workspaceMembership');
	expect(
		joins.map((sent) => [sent.link, sent.body['operation'], sent.body['workspaceId']]),
	).toEqual([[1, 'joinWorkspaceAsOwner', researchWorkspaceId]]);
	expect(status()).toBe('You joined the workspace.');
});

it('a non-owner is offered no self-join of an unjoined workspace', async (): Promise<void> => {
	const central = liveCentral({
		listing: () => [workspaceEntry(researchWorkspaceId, 'research', 'joinPending')],
	});
	await render(central, false, { canJoinWorkspacesAsOwner: false });
	await until('memberships shown', () => badge(researchWorkspaceId).includes('Pending'));

	expect(workspaceRow(researchWorkspaceId)?.querySelector('button[aria-label^="Join"]')).toBeNull();
});

it('a newer listing that says the caller lost the open workspace clears its roster and declines its step-up', async (): Promise<void> => {
	let research: CallerWorkspaceMembership = 'activeManager';
	const central = liveCentral({
		listing: () => [workspaceEntry(researchWorkspaceId, 'research', research)],
		zeroOne: byOperation({
			listMembers: { result: 'membersPage', members: researchMembers, next: null },
			listWorkspaceJoinRequests: { result: 'workspaceRequestsPage', requests: [], next: null },
			removeMember: secondFactorRequired,
		}),
	});
	// An Org Owner keeps the hidden workspace's sheet, with its neutral NotMember banner (R8).
	await render(central, false, { canJoinWorkspacesAsOwner: true });
	await click('Members of research');
	await until('the roster is shown', () => memberRow(membership.linus) !== null);
	await removeMember(membership.linus);
	await until('the step-up is asked for', stepUpShown);

	// Act: the directory is read again and no longer names the caller a member.
	research = 'notMember';
	await revokeAndReread(central);
	await until('hidden', () => refusalBanner() !== null);
	await settle();

	expect(refusalBanner()?.getAttribute('data-sb-membership-refusal')).toBe('NotMember');
	expect(document.querySelector('[data-workspace-member-row]')).toBeNull();
	expect(stepUpShown()).toBe(false);
	expect(operationsOf(central, 'removeMember')).toBe(1);
	expect(badge(researchWorkspaceId)).toContain('—');
});

/** The change-records table's Target cells, in row order. */
function auditTargets(): string[] {
	return Array.from(
		document.querySelectorAll('#change-records tr[data-change-record-row] td:nth-child(4)'),
		(cell) => cell.textContent?.trim() ?? '',
	);
}

it("a complete listing that omits a non-owner's open workspace hides it across the page and declines its step-up (R8)", async (): Promise<void> => {
	let researchListed = true;
	const created = (id: string, targetId: string): unknown => ({
		kind: 'workspaceCreated',
		id,
		requestId: `request-${id}`,
		createdAtMillis,
		targetId,
		origin: { kind: 'automatic' },
	});
	const central = liveCentral({
		// Central lists a non-owner only their own memberships: losing one omits the workspace.
		listing: () => [
			...(researchListed ? [workspaceEntry(researchWorkspaceId, 'research', 'activeManager')] : []),
			workspaceEntry(releaseWorkspaceId, 'release', 'activeOperator'),
		],
		records: [created(uuid7('e9'), researchWorkspaceId), created(uuid7('ea'), releaseWorkspaceId)],
		zeroOne: byOperation({
			listMembers: { result: 'membersPage', members: researchMembers, next: null },
			listWorkspaceJoinRequests: { result: 'workspaceRequestsPage', requests: [], next: null },
			removeMember: secondFactorRequired,
		}),
	});
	await render(central, false, { canJoinWorkspacesAsOwner: false });
	await click('Members of research');
	await until('the roster is shown', () => memberRow(membership.linus) !== null);
	expect(auditTargets()).toEqual(['research', 'release']);
	await removeMember(membership.linus);
	await until('the step-up is asked for', stepUpShown);

	// Act: a complete re-read no longer lists the workspace at all.
	researchListed = false;
	await revokeAndReread(central);
	await until('hidden', () => workspaceRow(researchWorkspaceId) === null);
	await settle();

	// The sheet closed with its roster, its step-up was declined and nothing more was sent.
	expect(openSheetWorkspaceId()).toBeNull();
	expect(document.querySelector('[data-workspace-member-row]')).toBeNull();
	expect(stepUpShown()).toBe(false);
	expect(operationsOf(central, 'removeMember')).toBe(1);
	// R8: neither its row nor its change record remains; the other workspace is untouched.
	expect(badge(releaseWorkspaceId)).toContain('Operator');
	expect(auditTargets()).toEqual(['release']);
	expect(document.body.innerHTML).not.toContain(researchWorkspaceId);
});

it('a newer listing that says the caller no longer manages the open workspace declines its step-up and drops its join requests', async (): Promise<void> => {
	let research: CallerWorkspaceMembership = 'activeManager';
	const pending = pendingJoinRequest(uuid7('f1'), person.joan);
	const central = liveCentral({
		listing: () => [workspaceEntry(researchWorkspaceId, 'research', research)],
		zeroOne: byOperation({
			listMembers: { result: 'membersPage', members: researchMembers, next: null },
			listWorkspaceJoinRequests: {
				result: 'workspaceRequestsPage',
				requests: [pending],
				next: null,
			},
			decideJoinRequest: secondFactorRequired,
		}),
	});
	await render(central);
	await click('Members of research');
	await until(
		'the join requests are shown',
		() => document.querySelector(`[data-sb-join-request="${pending.joinRequestId}"]`) !== null,
	);
	await click('Approve', element(`[data-sb-join-request="${pending.joinRequestId}"]`, HTMLElement));
	await until('the step-up is asked for', stepUpShown);

	// Act: the directory is read again and names the caller an operator.
	research = 'activeOperator';
	await revokeAndReread(central);
	await until('demoted', () => badge(researchWorkspaceId).includes('Operator'));
	await settle();

	expect(stepUpShown()).toBe(false);
	expect(document.querySelector('[data-sb-join-requests]')).toBeNull();
	expect(document.querySelector('[data-sb-join-request]')).toBeNull();
	expect(operationsOf(central, 'decideJoinRequest')).toBe(1);
	// Still a member: the sheet and its roster stay.
	expect(openSheetWorkspaceId()).toBe(researchWorkspaceId);
	expect(memberRow(membership.linus)).not.toBeNull();
});

const selfJoined = {
	result: 'member',
	membership: {
		...memberRecord(person.viewer, 'workspaceManager', membership.selfJoin),
		addedVia: 'ownerSelfJoin',
	},
} as const;

it("a listing read after a self-join answered supersedes it with central's newer role", async (): Promise<void> => {
	let research: CallerWorkspaceMembership = 'notMember';
	const central = liveCentral({
		listing: () => [workspaceEntry(researchWorkspaceId, 'research', research)],
		zeroOne: byOperation({ joinWorkspaceAsOwner: selfJoined }),
	});
	await render(central, false, { canJoinWorkspacesAsOwner: true });
	await click('Join research');
	await until('joined', () => badge(researchWorkspaceId).includes('Manager'));

	// Act: a read that starts after the join answered names the caller an operator.
	research = 'activeOperator';
	await revokeAndReread(central);
	await until('the newer listing applied', () => badge(researchWorkspaceId).includes('Operator'));

	expect(badge(researchWorkspaceId)).not.toContain('Manager');
});

it('a listing whose read started before a self-join answered never overwrites that answer', async (): Promise<void> => {
	const recordsReply = Promise.withResolvers<void>();
	let recordReads = 0;
	const central = liveCentral({
		// Central's listing still says not joined: it is the older fact here.
		listing: () => [workspaceEntry(researchWorkspaceId, 'research', 'notMember')],
		zeroOne: byOperation({ joinWorkspaceAsOwner: selfJoined }),
		holdReply: (sent) => {
			if (sent.call !== 'readOrganizationChangeRecords') return undefined;
			recordReads += 1;
			return recordReads === 2 ? recordsReply.promise : undefined;
		},
	});
	await render(central, false, { canJoinWorkspacesAsOwner: true });
	await until('not joined', () => badge(researchWorkspaceId).includes('—'));

	// A refresh starts and is held at its first read; a self-join is sent behind it on the link.
	await submitRevoke();
	await until('the refresh started', () => callsOf(central, 'readOrganizationChangeRecords') === 2);
	await click('Join research');
	expect(operationsOf(central, 'joinWorkspaceAsOwner')).toBe(0);

	// Act: the refresh goes on; the join answers before the refresh's listing does.
	await React.act(async (): Promise<void> => {
		recordsReply.resolve();
		await Promise.resolve();
	});
	await until('joined', () => badge(researchWorkspaceId).includes('Manager'));
	await until(
		'the older listing arrived',
		() => callsOf(central, 'listOrganizationWorkspaces') === 2,
	);
	await settle();

	expect(central.sent.map((sent) => sent.call).slice(-3)).toEqual([
		'readOrganizationChangeRecords',
		'workspaceMembership',
		'listOrganizationWorkspaces',
	]);
	expect(badge(researchWorkspaceId)).toContain('Manager');
});

it('G5: live ports apply page two and preserve it while a page-one omission hides an open workspace and its audit record', async () => {
	let researchListed = true;
	const central = scriptedCentral({
		reply: ({ call, body }): ScriptedReply => {
			switch (call) {
				case 'readOrganizationChangeRecords':
					return {
						kind: 'answer',
						body: {
							result: 'records',
							next: null,
							records: [researchWorkspaceId, opsWorkspaceId].map((targetId, index) => ({
								kind: 'workspaceCreated',
								id: uuid7((0xe0 + index).toString(16)),
								requestId: `record-${String(index)}`,
								createdAtMillis,
								targetId,
								origin: { kind: 'automatic' },
							})),
						},
					};
				case 'listOrganizationWorkspaces':
					return {
						kind: 'answer',
						body:
							body['after'] === null
								? {
										workspaces: [
											...(researchListed
												? [workspaceEntry(researchWorkspaceId, 'research', 'activeManager')]
												: []),
											workspaceEntry(releaseWorkspaceId, 'release', 'activeOperator'),
										],
										next: releaseWorkspaceId,
									}
								: {
										workspaces: [workspaceEntry(opsWorkspaceId, 'ops', 'activeOperator')],
										next: null,
									},
					};
				case 'workspaceMembership':
					return {
						kind: 'answer',
						body: { result: 'membersPage', members: researchMembers, next: null },
					};
				case 'workspaceJoinRequest':
					return {
						kind: 'answer',
						body: { result: 'workspaceRequestsPage', requests: [], next: null },
					};
				case 'revokeOrganizationMachineEnrollment':
					return { kind: 'answer', body: { result: 'revoked' } };
				default:
					throw new Error('Unexpected call ' + call);
			}
		},
	});
	await render(central, false, { canJoinWorkspacesAsOwner: false });
	await until('live membership subscription', () => badge(researchWorkspaceId).includes('Manager'));
	expect(callsOf(central, 'listOrganizationWorkspaces')).toBe(1);
	await click('Load more workspaces');
	await until('page-two badge', () => badge(opsWorkspaceId).includes('Operator'));
	await click('Members of ops');
	await until('page-two Members sheet', () => openSheetWorkspaceId() === opsWorkspaceId);
	await click('Members of research');
	await until('research sheet', () => openSheetWorkspaceId() === researchWorkspaceId);
	expect(auditTargets()).toEqual(['research', 'ops']);
	researchListed = false;
	await revokeAndReread(central);
	await until('within-range loss closes the sheet', () => openSheetWorkspaceId() === null);
	expect(auditTargets()).toHaveLength(1);
	expect(document.querySelector('#change-records')?.innerHTML).toContain(opsWorkspaceId);
	expect(document.querySelector('#change-records')?.innerHTML).not.toContain(researchWorkspaceId);
	await click('Load more workspaces');
	await until('page two is still a member', () => badge(opsWorkspaceId).includes('Operator'));
});

it('G5: discards a page-two result released after a newer live overview has landed', async () => {
	const barrier = Promise.withResolvers<void>();
	const original = adminCalls.readWorkspacesPage;
	const pageRead = vi.spyOn(adminCalls, 'readWorkspacesPage').mockImplementation(async (input) => {
		const result = await original(input);
		if (input.after !== undefined && input.after !== null) await barrier.promise;
		return result;
	});
	let firstPage = true;
	const central = scriptedCentral({
		reply: ({ call, body }): ScriptedReply => {
			if (call === 'readOrganizationChangeRecords') return { kind: 'answer', body: noRecords };
			if (call === 'revokeOrganizationMachineEnrollment')
				return { kind: 'answer', body: { result: 'revoked' } };
			if (call === 'listOrganizationWorkspaces')
				return {
					kind: 'answer',
					body:
						body['after'] === null
							? {
									workspaces: [
										workspaceEntry(
											researchWorkspaceId,
											firstPage ? 'Before reread' : 'New overview',
											'activeOperator',
										),
									],
									next: firstPage ? researchWorkspaceId : null,
								}
							: {
									workspaces: [workspaceEntry(opsWorkspaceId, 'Stale page two', 'activeOperator')],
									next: null,
								},
				};
			throw new Error('Unexpected call ' + call);
		},
	});
	try {
		await render(central);
		await click('Load more workspaces');
		await until(
			'page-two response held',
			() => callsOf(central, 'listOrganizationWorkspaces') === 2,
		);
		firstPage = false;
		await revokeAndReread(central);
		await until(
			'new overview landed',
			() => document.body.textContent?.includes('New overview') === true,
		);
		await React.act(async () => {
			barrier.resolve();
		});
		await settle();
		expect(workspaceRow(opsWorkspaceId)).toBeNull();
		expect(document.body.textContent).not.toContain('Stale page two');
	} finally {
		barrier.resolve();
		pageRead.mockRestore();
	}
});

it('keeps page one and retries the same workspace continuation after a transient failure', async () => {
	let continuationAttempts = 0;
	const central = scriptedCentral({
		reply: ({ call, body }): ScriptedReply => {
			if (call === 'readOrganizationChangeRecords') return { kind: 'answer', body: noRecords };
			if (call !== 'listOrganizationWorkspaces') throw new Error('Unexpected call ' + call);
			if (body['after'] === null)
				return {
					kind: 'answer',
					body: {
						workspaces: [workspaceEntry(researchWorkspaceId, 'research', 'activeManager')],
						next: researchWorkspaceId,
					},
				};
			continuationAttempts += 1;
			return continuationAttempts === 1
				? { kind: 'refuse', reason: { kind: 'centralFault' } }
				: {
						kind: 'answer',
						body: {
							workspaces: [workspaceEntry(opsWorkspaceId, 'ops', 'activeOperator')],
							next: null,
						},
					};
		},
	});
	await render(central);
	await until('page-one membership', () => badge(researchWorkspaceId).includes('Manager'));
	const firstRow = workspaceRow(researchWorkspaceId);
	await click('Load more workspaces');
	await until(
		'continuation failure shown',
		() => status() === 'More workspaces could not be loaded right now. Try again.',
	);
	expect(workspaceRow(researchWorkspaceId)).toBe(firstRow);
	expect(document.querySelectorAll('[data-workspace-row]')).toHaveLength(1);
	await click('Load more workspaces');
	await until('retried page appended', () => badge(opsWorkspaceId).includes('Operator'));
	expect(workspaceRow(researchWorkspaceId)).toBe(firstRow);
	expect(document.querySelectorAll('[data-workspace-row]')).toHaveLength(2);
	expect(
		central.sent
			.filter((sent) => sent.call === 'listOrganizationWorkspaces')
			.map((sent) => sent.body['after']),
	).toEqual([null, researchWorkspaceId, researchWorkspaceId]);
});
