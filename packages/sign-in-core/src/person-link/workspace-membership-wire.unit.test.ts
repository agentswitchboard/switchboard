import { describe, expect, it, vi } from 'vitest';

import {
	createWorkspaceJoinRequestClient,
	createWorkspaceMembershipClient,
	mapWorkspaceJoinRequestRefusalMessage,
	mapWorkspaceMembershipRefusalMessage,
	workspaceUnavailableMessage,
	type WorkspaceTransportOutcome,
} from '#sign-in-core/person-link/workspace-membership-client';
import {
	joinNoteSchema,
	myJoinRequestRecordSchema,
	workspaceJoinRequestOpSchema,
	workspaceJoinRequestRecordSchema,
	workspaceJoinRequestRefusalSchema,
	workspaceJoinRequestReplySchema,
	workspaceMemberRecordSchema,
	workspaceMembershipRefusalSchema,
	workspaceMembershipReplySchema,
	workspaceMembershipRequestSchema,
	type WorkspaceJoinRequestOp,
	type WorkspaceJoinRequestReply,
	type WorkspaceMembershipReply,
	type WorkspaceMembershipRequest,
} from '#sign-in-core/person-link/workspace-membership-wire';

const workspaceId = '019a3dce-2000-7000-8000-0000000000c1';
const operationId = '019a3dce-2000-7000-8000-0000000000d1';
const membershipUuid = '019a3dce-2000-7000-8000-0000000000e1';
const memberPersonId = '019a3dce-2000-7000-8000-0000000000b1';
const managerPersonId = '019a3dce-2000-7000-8000-0000000000b0';
const targetPersonId = '019a3dce-2000-7000-8000-0000000000b2';
const joinRequestUuid = '019a3dce-2000-7000-8000-0000000000f1';
const createdAt = '2026-12-06T10:00:00Z';

const memberRecord = {
	membershipId: membershipUuid,
	workspaceId,
	personId: memberPersonId,
	role: 'workspaceOperator',
	state: 'active',
	addedVia: 'invite',
	addedByPersonId: managerPersonId,
	createdAt,
	updatedAt: createdAt,
} as const;

const membershipRefusalKinds = [
	'notPermitted',
	'workspaceNotFound',
	'workspaceArchived',
	'notMember',
	'notWorkspaceManager',
	'lastWorkspaceManager',
	'targetPersonInactive',
	'targetNotMember',
	'alreadyMember',
	'invalidCursor',
	'operationConflict',
] as const;

const joinRequestRefusalKinds = [
	'notPermitted',
	'notMember',
	'notWorkspaceManager',
	'workspaceNotFound',
	'workspaceArchived',
	'alreadyMember',
	'pendingRequestExists',
	'joinRequestNotFound',
	'joinRequestAlreadyTerminal',
	'invalidCursor',
	'operationConflict',
] as const;

const myJoinRequest = {
	joinRequestId: joinRequestUuid,
	workspaceId,
	requestedRole: 'workspaceOperator',
	note: null,
	state: 'approved',
	resolutionReason: 'managerApproved',
	expiresAt: createdAt,
	createdAt,
	updatedAt: createdAt,
} as const;

/**
 * Every outcome central's producer allows (`checkResolution`, `checkDecision`): which resolution
 * goes with each state, whether a manager decided it, and whether it has ended.
 */
const consistentOutcomes = [
	{ state: 'pending', resolutionReason: null, decidedByManager: false, ended: false },
	{ state: 'approved', resolutionReason: 'managerApproved', decidedByManager: true, ended: true },
	{ state: 'declined', resolutionReason: 'managerDeclined', decidedByManager: true, ended: true },
	{
		state: 'declined',
		resolutionReason: 'requesterStandingChanged',
		decidedByManager: true,
		ended: true,
	},
	{
		state: 'withdrawn',
		resolutionReason: 'requesterWithdrew',
		decidedByManager: false,
		ended: true,
	},
	{ state: 'expired', resolutionReason: 'expired', decidedByManager: false, ended: true },
	{
		state: 'superseded',
		resolutionReason: 'directEnrollment',
		decidedByManager: false,
		ended: true,
	},
	{
		state: 'superseded',
		resolutionReason: 'workspaceArchived',
		decidedByManager: false,
		ended: true,
	},
] as const;

/** A manager's view of a request with one outcome, its decider and time as the outcome requires. */
function managerRecord(outcome: (typeof consistentOutcomes)[number]): Record<string, unknown> {
	return {
		...myJoinRequest,
		requesterPersonId: memberPersonId,
		state: outcome.state,
		resolutionReason: outcome.resolutionReason,
		decidedByPersonId: outcome.decidedByManager ? managerPersonId : null,
		decidedAt: outcome.ended ? createdAt : null,
	};
}

describe("join-request values as central's producer checks them", () => {
	const emoji = '\u{1F600}';

	it('counts a join note in Unicode scalar values, not UTF-16 units', (): void => {
		expect(emoji.repeat(500)).toHaveLength(1000);
		expect(joinNoteSchema.safeParse(emoji.repeat(500)).success).toBe(true);
		expect(joinNoteSchema.safeParse(emoji.repeat(501)).success).toBe(false);
		expect(joinNoteSchema.safeParse('x'.repeat(500)).success).toBe(true);
		expect(joinNoteSchema.safeParse('').success).toBe(false);
	});

	it('refuses a lone surrogate, which is no Unicode scalar value, but keeps a surrogate pair', (): void => {
		for (const lone of ['\ud800', '\udc00'])
			expect(joinNoteSchema.safeParse(`release ${lone} week`).success, JSON.stringify(lone)).toBe(
				false,
			);
		// A high surrogate with no low one after it, at the end of the note.
		expect(joinNoteSchema.safeParse(`release week ${emoji.slice(0, 1)}`).success).toBe(false);
		expect(joinNoteSchema.safeParse(`release ${emoji} week`).success).toBe(true);
	});

	it('allows line feed and tab in a note and refuses every other control character', (): void => {
		for (const allowed of ['first line\nsecond line', 'name\tvalue'])
			expect(joinNoteSchema.safeParse(allowed).success, JSON.stringify(allowed)).toBe(true);
		for (const refused of ['\r', '\0', '\u001b', '\u0085', '\u007f'])
			expect(
				joinNoteSchema.safeParse(`release ${refused} week`).success,
				JSON.stringify(refused),
			).toBe(false);
	});

	it.each(consistentOutcomes)(
		'accepts $state with $resolutionReason and the decider and time it requires',
		(outcome): void => {
			expect(workspaceJoinRequestRecordSchema.safeParse(managerRecord(outcome)).success).toBe(true);
			expect(
				myJoinRequestRecordSchema.safeParse({
					...myJoinRequest,
					state: outcome.state,
					resolutionReason: outcome.resolutionReason,
				}).success,
			).toBe(true);
		},
	);

	it.each([
		[
			'approved with workspaceArchived',
			{ state: 'approved', resolutionReason: 'workspaceArchived' },
		],
		['pending with a resolution', { state: 'pending', resolutionReason: 'expired' }],
		['declined with managerApproved', { state: 'declined', resolutionReason: 'managerApproved' }],
		['superseded with no resolution', { state: 'superseded', resolutionReason: null }],
	] as const)('refuses %s on either projection', (_case, mismatch): void => {
		const approved = consistentOutcomes[1];
		expect(
			workspaceJoinRequestRecordSchema.safeParse({ ...managerRecord(approved), ...mismatch })
				.success,
		).toBe(false);
		expect(myJoinRequestRecordSchema.safeParse({ ...myJoinRequest, ...mismatch }).success).toBe(
			false,
		);
	});

	it.each([
		['pending with a decision time', 0, { decidedAt: createdAt }],
		['withdrawn naming a decider', 4, { decidedByPersonId: managerPersonId }],
		['expired without a decision time', 5, { decidedAt: null }],
		['approved naming no decider', 1, { decidedByPersonId: null }],
		['superseded naming a decider', 6, { decidedByPersonId: managerPersonId }],
	] as const)("refuses a manager's record %s", (_case, index, override): void => {
		const outcome = consistentOutcomes[index];
		expect(
			workspaceJoinRequestRecordSchema.safeParse({ ...managerRecord(outcome), ...override })
				.success,
		).toBe(false);
	});
});

describe('workspace membership wire (0028)', () => {
	it('round-trips every membership request and denies unknown fields', (): void => {
		const requests: readonly WorkspaceMembershipRequest[] = [
			{
				operation: 'addMember',
				operationId,
				workspaceId,
				targetPersonId: targetPersonId,
				role: 'workspaceManager',
			},
			{
				operation: 'updateMemberRole',
				operationId,
				workspaceId,
				targetPersonId: targetPersonId,
				role: 'workspaceOperator',
			},
			{ operation: 'removeMember', operationId, workspaceId, targetPersonId: targetPersonId },
			{ operation: 'leaveWorkspace', operationId, workspaceId },
			{ operation: 'joinWorkspaceAsOwner', operationId, workspaceId },
			{
				operation: 'listMembers',
				workspaceId,
				after: { workspaceId, membershipId: membershipUuid },
				limit: 100,
			},
		];
		for (const request of requests) {
			expect(workspaceMembershipRequestSchema.parse(request)).toEqual(request);
			expect(
				workspaceMembershipRequestSchema.safeParse({ ...request, extra: true }).success,
				request.operation,
			).toBe(false);
		}
	});

	it('bounds a member page to 1..=100 and keeps the cursor strict', (): void => {
		const list = { operation: 'listMembers', workspaceId, after: null } as const;
		expect(workspaceMembershipRequestSchema.safeParse({ ...list, limit: 0 }).success).toBe(false);
		expect(workspaceMembershipRequestSchema.safeParse({ ...list, limit: 101 }).success).toBe(false);
		expect(workspaceMembershipRequestSchema.safeParse({ ...list, limit: 1 }).success).toBe(true);
		expect(
			workspaceMembershipRequestSchema.safeParse({
				...list,
				limit: 10,
				after: { workspaceId, membershipId: membershipUuid, generation: 3 },
			}).success,
		).toBe(false);
	});

	it("decodes member records strictly, every D123 role in central's camelCase only", (): void => {
		for (const role of ['workspaceManager', 'workspaceOperator', 'workspaceMember'] as const) {
			expect(workspaceMemberRecordSchema.parse({ ...memberRecord, role }).role).toBe(role);
		}
		expect(workspaceMemberRecordSchema.safeParse({ ...memberRecord, role: 'owner' }).success).toBe(
			false,
		);
		// The UI's spelling is not the wire's: central never sends it.
		for (const uiRole of ['workspace_manager', 'workspace_operator', 'workspace_member'] as const) {
			expect(
				workspaceMemberRecordSchema.safeParse({ ...memberRecord, role: uiRole }).success,
				uiRole,
			).toBe(false);
		}
		expect(
			workspaceMemberRecordSchema.safeParse({ ...memberRecord, membershipGeneration: 1 }).success,
		).toBe(false);
	});

	it.each([
		['a person ID that is not a UUID', { personId: 'person-1' }],
		['a UUIDv4 membership ID', { membershipId: '019a3dce-2000-4000-8000-0000000000e1' }],
		['an uppercase adding person', { addedByPersonId: '019A3DCE-2000-7000-8000-0000000000B0' }],
		['a workspace ID that is not a UUID', { workspaceId: 'research' }],
	] as const)('refuses a member record with %s', (_case, override): void => {
		expect(workspaceMemberRecordSchema.safeParse({ ...memberRecord, ...override }).success).toBe(
			false,
		);
	});

	it('refuses non-UUIDv7 operation, target and cursor IDs', (): void => {
		const add = {
			operation: 'addMember',
			operationId,
			workspaceId,
			targetPersonId,
			role: 'workspaceOperator',
		} as const;
		expect(workspaceMembershipRequestSchema.safeParse(add).success).toBe(true);
		expect(
			workspaceMembershipRequestSchema.safeParse({ ...add, operationId: 'op-1' }).success,
		).toBe(false);
		expect(
			workspaceMembershipRequestSchema.safeParse({ ...add, targetPersonId: 'person-2' }).success,
		).toBe(false);
		expect(
			workspaceMembershipRequestSchema.safeParse({
				operation: 'listMembers',
				workspaceId,
				after: { workspaceId, membershipId: 'membership-1' },
				limit: 10,
			}).success,
		).toBe(false);
	});

	it('decodes every membership reply and all twelve closed refusals', (): void => {
		const replies: readonly WorkspaceMembershipReply[] = [
			{ result: 'member', membership: memberRecord },
			{ result: 'removed', workspaceId, personId: memberPersonId },
			{ result: 'left', workspaceId, personId: memberPersonId },
			{ result: 'membersPage', members: [memberRecord], next: null },
			{ result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } },
			...membershipRefusalKinds.map((kind) => ({ result: 'refused', reason: { kind } }) as const),
		];
		for (const reply of replies) expect(workspaceMembershipReplySchema.parse(reply)).toEqual(reply);
		expect(membershipRefusalKinds).toHaveLength(11);
	});

	it('requires a positive withinSeconds and refuses unknown refusal kinds', (): void => {
		expect(
			workspaceMembershipRefusalSchema.safeParse({ kind: 'secondFactorRequired', withinSeconds: 0 })
				.success,
		).toBe(false);
		expect(
			workspaceMembershipRefusalSchema.safeParse({ kind: 'secondFactorRequired' }).success,
		).toBe(false);
		expect(
			workspaceMembershipRefusalSchema.safeParse({ kind: 'notMember', workspaceId }).success,
		).toBe(false);
		expect(workspaceMembershipRefusalSchema.safeParse({ kind: 'workspaceHidden' }).success).toBe(
			false,
		);
	});

	it('words hidden and missing workspaces identically, naming no workspace', (): void => {
		const notMember = mapWorkspaceMembershipRefusalMessage({ kind: 'notMember' });
		expect(notMember).toBe('This workspace is unavailable or you are not a member.');
		expect(notMember).toBe(workspaceUnavailableMessage);
		expect(mapWorkspaceJoinRequestRefusalMessage({ kind: 'notMember' })).toBe(notMember);
		expect(mapWorkspaceJoinRequestRefusalMessage({ kind: 'workspaceNotFound' })).toBe(notMember);
		for (const kind of membershipRefusalKinds) {
			expect(mapWorkspaceMembershipRefusalMessage({ kind }).length, kind).toBeGreaterThan(0);
		}
	});
});

describe('workspace join-request wire (0028)', () => {
	it("omits the deciding manager from the requester's own record", (): void => {
		expect(myJoinRequestRecordSchema.parse(myJoinRequest)).toEqual(myJoinRequest);
		expect(
			myJoinRequestRecordSchema.safeParse({ ...myJoinRequest, decidedByPersonId: managerPersonId })
				.success,
		).toBe(false);
		expect(
			myJoinRequestRecordSchema.safeParse({ ...myJoinRequest, requesterPersonId: memberPersonId })
				.success,
		).toBe(false);
		expect(
			workspaceJoinRequestRecordSchema.parse({
				...myJoinRequest,
				requesterPersonId: memberPersonId,
				decidedByPersonId: managerPersonId,
				decidedAt: createdAt,
			}).decidedByPersonId,
		).toBe(managerPersonId);
	});

	it('decodes only the seven closed join-request resolutions', (): void => {
		for (const outcome of consistentOutcomes)
			expect(
				myJoinRequestRecordSchema.parse({
					...myJoinRequest,
					state: outcome.state,
					resolutionReason: outcome.resolutionReason,
				}).resolutionReason,
			).toBe(outcome.resolutionReason);
		for (const unknown of ['ManagerApproved', 'superseded', ''])
			expect(
				myJoinRequestRecordSchema.safeParse({ ...myJoinRequest, resolutionReason: unknown })
					.success,
				unknown,
			).toBe(false);
		expect(
			workspaceJoinRequestRecordSchema.safeParse({
				...myJoinRequest,
				state: 'superseded',
				requesterPersonId: memberPersonId,
				decidedByPersonId: null,
				decidedAt: createdAt,
				resolutionReason: 'DirectEnrollment',
			}).success,
		).toBe(false);
	});

	it('bounds a join note to 500 characters and requires UUIDv7 request and decider IDs', (): void => {
		const request = {
			operation: 'requestJoin',
			operationId,
			workspaceId,
			requestedRole: 'workspaceOperator',
			note: 'x'.repeat(500),
		} as const;
		expect(workspaceJoinRequestOpSchema.safeParse(request).success).toBe(true);
		expect(
			workspaceJoinRequestOpSchema.safeParse({ ...request, note: 'x'.repeat(501) }).success,
		).toBe(false);
		expect(
			myJoinRequestRecordSchema.safeParse({ ...myJoinRequest, note: 'x'.repeat(501) }).success,
		).toBe(false);
		expect(
			myJoinRequestRecordSchema.safeParse({ ...myJoinRequest, joinRequestId: 'join-1' }).success,
		).toBe(false);
		const managerView = {
			...myJoinRequest,
			requesterPersonId: memberPersonId,
			decidedByPersonId: managerPersonId,
			decidedAt: createdAt,
		};
		expect(workspaceJoinRequestRecordSchema.safeParse(managerView).success).toBe(true);
		expect(
			workspaceJoinRequestRecordSchema.safeParse({ ...managerView, requesterPersonId: 'person-1' })
				.success,
		).toBe(false);
		expect(
			workspaceJoinRequestRecordSchema.safeParse({ ...managerView, decidedByPersonId: 'person-0' })
				.success,
		).toBe(false);
	});

	it('round-trips every join-request operation and reply', (): void => {
		const operations: readonly WorkspaceJoinRequestOp[] = [
			{
				operation: 'requestJoin',
				operationId,
				workspaceId,
				requestedRole: 'workspaceOperator',
				note: 'Release week',
			},
			{ operation: 'withdrawJoinRequest', operationId, joinRequestId: joinRequestUuid },
			{ operation: 'listMyJoinRequests', after: null, limit: 100 },
			{
				operation: 'listWorkspaceJoinRequests',
				workspaceId,
				after: { workspaceId, joinRequestId: joinRequestUuid },
				limit: 50,
			},
			{
				operation: 'decideJoinRequest',
				operationId,
				workspaceId,
				joinRequestId: joinRequestUuid,
				decision: 'decline',
			},
		];
		for (const operation of operations) {
			expect(workspaceJoinRequestOpSchema.parse(operation)).toEqual(operation);
			expect(workspaceJoinRequestOpSchema.safeParse({ ...operation, extra: 1 }).success).toBe(
				false,
			);
		}
		const replies: readonly WorkspaceJoinRequestReply[] = [
			{ result: 'requested', request: myJoinRequest },
			{ result: 'withdrawn', joinRequestId: joinRequestUuid },
			{ result: 'myRequestsPage', requests: [myJoinRequest], next: null },
			{ result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } },
			...joinRequestRefusalKinds.map((kind) => ({ result: 'refused', reason: { kind } }) as const),
		];
		for (const reply of replies)
			expect(workspaceJoinRequestReplySchema.parse(reply)).toEqual(reply);
		expect(joinRequestRefusalKinds).toHaveLength(11);
		expect(
			workspaceJoinRequestRefusalSchema.safeParse({ kind: 'notMember', note: 'x' }).success,
		).toBe(false);
	});
});

function scriptedPort<Request, Reply>(
	replies: readonly WorkspaceTransportOutcome<Reply>[],
): {
	readonly send: (request: Request) => Promise<WorkspaceTransportOutcome<Reply>>;
	readonly renewAfterSecondFactor: () => Promise<void>;
	readonly sent: Request[];
	readonly renewals: () => number;
} {
	const sent: Request[] = [];
	let renewals = 0;
	return {
		send: async (request): Promise<WorkspaceTransportOutcome<Reply>> => {
			sent.push(request);
			const reply = replies[sent.length - 1];
			if (reply === undefined) throw new Error('Unscripted send');
			return reply;
		},
		renewAfterSecondFactor: async (): Promise<void> => {
			renewals += 1;
		},
		sent,
		renewals: (): number => renewals,
	};
}

const secondFactorRequired = {
	kind: 'answered',
	reply: { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } },
} as const;

describe('workspace clients (second-factor step-up)', () => {
	it('confirms, renews the link and resends the identical gated write once', async (): Promise<void> => {
		const port = scriptedPort<WorkspaceMembershipRequest, WorkspaceMembershipReply>([
			secondFactorRequired,
			{ kind: 'answered', reply: { result: 'member', membership: memberRecord } },
		]);
		const confirm = vi.fn(async (): Promise<boolean> => true);
		const client = createWorkspaceMembershipClient({
			...port,
			listCallerMemberships: async () => ({ kind: 'listed', entries: [] }),
		});
		const request = {
			operation: 'addMember',
			operationId,
			workspaceId,
			targetPersonId: memberPersonId,
			role: 'workspaceOperator',
		} as const;

		const outcome = await client.addMember(request, confirm);

		expect(outcome).toEqual({
			kind: 'answered',
			reply: { result: 'member', membership: memberRecord },
		});
		expect(confirm).toHaveBeenCalledOnce();
		expect(port.renewals()).toBe(1);
		expect(port.sent).toEqual([request, request]);
	});

	it('sends nothing more when the person declines the step-up', async (): Promise<void> => {
		const port = scriptedPort<WorkspaceJoinRequestOp, WorkspaceJoinRequestReply>([
			secondFactorRequired,
		]);
		const client = createWorkspaceJoinRequestClient(port);

		const outcome = await client.decideJoinRequest(
			{
				operation: 'decideJoinRequest',
				operationId,
				workspaceId,
				joinRequestId: joinRequestUuid,
				decision: 'approve',
			},
			async () => false,
		);

		expect(outcome).toEqual({ kind: 'not-confirmed' });
		expect(port.sent).toHaveLength(1);
		expect(port.renewals()).toBe(0);
	});

	it('never steps up a leave: its refusal is answered as is, sent once', async (): Promise<void> => {
		const port = scriptedPort<WorkspaceMembershipRequest, WorkspaceMembershipReply>([
			secondFactorRequired,
		]);
		const client = createWorkspaceMembershipClient({
			...port,
			listCallerMemberships: async () => ({ kind: 'listed', entries: [] }),
		});

		const outcome = await client.leaveWorkspace({
			operation: 'leaveWorkspace',
			operationId,
			workspaceId,
		});

		expect(outcome).toEqual(secondFactorRequired);
		expect(port.sent).toHaveLength(1);
		expect(port.renewals()).toBe(0);
	});
});
