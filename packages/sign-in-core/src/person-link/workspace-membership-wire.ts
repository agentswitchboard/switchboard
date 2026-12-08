import { z } from 'zod';

/**
 * Central's workspace membership and workspace join-request wires (migration 0028), aligned by
 * hand with central's Specta export (`WorkspaceRole`, `JoinRequestResolution` and the
 * `workspaceMembership` / `workspaceJoinRequest` calls). Every record is strict, as central's
 * decoders deny unknown fields; requests are tagged by `operation`, replies by `result`,
 * refusals by `kind`.
 */

/** Every 0028 ID is a canonical (lowercase) UUIDv7, as sign-in's own `uuid7Schema` spells it. */
const uuidV7 = z
	.uuidv7()
	.refine((value) => value === value.toLowerCase(), { message: 'Expected a lowercase UUIDv7' });
/** RFC 3339 UTC, as central writes `created_at` and friends. */
const centralTime = z.iso.datetime({ offset: true });
/** `RequestId`: the caller's idempotency key. */
const operationIdSchema = uuidV7;
/** `WorkspaceId`: a workspace is created at `workspaceId = operationId`. */
const workspaceIdSchema = uuidV7;
const personIdSchema = uuidV7;
const membershipIdSchema = uuidV7;
const joinRequestIdSchema = uuidV7;
/** `limit: u16` on every list, accepted only in 1..=100. */
const pageLimitSchema = z.number().int().min(1).max(100);
/** `NonZeroU32`, for example `withinSeconds: 900`. */
const positiveSecondsSchema = z.number().int().min(1).max(4_294_967_295);
/** Central's `JoinNote` bound, counted in Unicode scalar values (Rust `chars()`), not UTF-16 units. */
const joinNoteMaxScalars = 500;

/** A control character central refuses in a note: any `Cc` but line feed and tab. */
function isRefusedNoteControl(character: string): boolean {
	return /\p{Cc}/u.test(character) && character !== '\n' && character !== '\t';
}

/**
 * `JoinNote` as central's producer checks it (DA-E3, DA-E4): 1 to 500 Unicode scalar values, with
 * no control character but line feed and tab. A lone surrogate is no scalar value (a Rust `String`
 * cannot hold one), so an ill-formed string is refused first.
 */
export const joinNoteSchema = z
	.string()
	.refine((value) => value.isWellFormed(), { message: 'Expected well-formed UTF-16' })
	.refine(
		(value) => {
			const scalars = Array.from(value).length;
			return scalars >= 1 && scalars <= joinNoteMaxScalars;
		},
		{ message: 'Expected 1 to 500 Unicode scalar values' },
	)
	.refine((value) => !Array.from(value).some(isRefusedNoteControl), {
		message: 'Expected no control character but line feed and tab',
	});

/**
 * `WorkspaceRole` as central's Specta export spells it (camelCase). D123 settles three roles;
 * `workspaceMember` is reserved in M2b. The UI spells them `workspace_manager` and friends
 * (`workspace-membership-schema` in switchboard-auth-ui); `workspace-members-view-model` is the
 * one place the two spellings meet.
 */
export const wireWorkspaceRoleSchema = z.enum([
	'workspaceManager',
	'workspaceOperator',
	'workspaceMember',
]);
export type WireWorkspaceRole = z.infer<typeof wireWorkspaceRoleSchema>;

export const membershipStateSchema = z.enum(['active', 'removed']);
export const addedViaSchema = z.enum(['creator', 'invite', 'ownerSelfJoin', 'joinRequestApproved']);

export const workspaceMemberRecordSchema = z.strictObject({
	membershipId: membershipIdSchema,
	workspaceId: workspaceIdSchema,
	personId: personIdSchema,
	role: wireWorkspaceRoleSchema,
	state: membershipStateSchema,
	addedVia: addedViaSchema,
	addedByPersonId: personIdSchema,
	createdAt: centralTime,
	updatedAt: centralTime,
});
export type WorkspaceMemberRecord = z.infer<typeof workspaceMemberRecordSchema>;

/** Must name the listed workspace, else central answers `invalidCursor`. */
export const membershipCursorSchema = z.strictObject({
	workspaceId: workspaceIdSchema,
	membershipId: membershipIdSchema,
});
export type MembershipCursor = z.infer<typeof membershipCursorSchema>;

export const workspaceMembershipRequestSchema = z.discriminatedUnion('operation', [
	z.strictObject({
		operation: z.literal('addMember'),
		operationId: operationIdSchema,
		workspaceId: workspaceIdSchema,
		targetPersonId: personIdSchema,
		role: wireWorkspaceRoleSchema,
	}),
	z.strictObject({
		operation: z.literal('updateMemberRole'),
		operationId: operationIdSchema,
		workspaceId: workspaceIdSchema,
		targetPersonId: personIdSchema,
		role: wireWorkspaceRoleSchema,
	}),
	z.strictObject({
		operation: z.literal('removeMember'),
		operationId: operationIdSchema,
		workspaceId: workspaceIdSchema,
		targetPersonId: personIdSchema,
	}),
	z.strictObject({
		operation: z.literal('leaveWorkspace'),
		operationId: operationIdSchema,
		workspaceId: workspaceIdSchema,
	}),
	z.strictObject({
		operation: z.literal('joinWorkspaceAsOwner'),
		operationId: operationIdSchema,
		workspaceId: workspaceIdSchema,
	}),
	z.strictObject({
		operation: z.literal('listMembers'),
		workspaceId: workspaceIdSchema,
		after: membershipCursorSchema.nullable(),
		limit: pageLimitSchema,
	}),
]);
export type WorkspaceMembershipRequest = z.infer<typeof workspaceMembershipRequestSchema>;
export type WorkspaceMembershipOperation<
	Operation extends WorkspaceMembershipRequest['operation'],
> = Extract<WorkspaceMembershipRequest, { readonly operation: Operation }>;

export const workspaceMembershipRefusalSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('notPermitted') }),
	z.strictObject({
		kind: z.literal('secondFactorRequired'),
		withinSeconds: positiveSecondsSchema,
	}),
	z.strictObject({ kind: z.literal('workspaceNotFound') }),
	z.strictObject({ kind: z.literal('workspaceArchived') }),
	z.strictObject({ kind: z.literal('notMember') }),
	z.strictObject({ kind: z.literal('notWorkspaceManager') }),
	z.strictObject({ kind: z.literal('lastWorkspaceManager') }),
	z.strictObject({ kind: z.literal('targetPersonInactive') }),
	z.strictObject({ kind: z.literal('targetNotMember') }),
	z.strictObject({ kind: z.literal('alreadyMember') }),
	z.strictObject({ kind: z.literal('invalidCursor') }),
	z.strictObject({ kind: z.literal('operationConflict') }),
]);
export type WorkspaceMembershipRefusal = z.infer<typeof workspaceMembershipRefusalSchema>;

export const workspaceMembershipReplySchema = z.discriminatedUnion('result', [
	z.strictObject({ result: z.literal('member'), membership: workspaceMemberRecordSchema }),
	z.strictObject({
		result: z.literal('removed'),
		workspaceId: workspaceIdSchema,
		personId: personIdSchema,
	}),
	z.strictObject({
		result: z.literal('left'),
		workspaceId: workspaceIdSchema,
		personId: personIdSchema,
	}),
	z.strictObject({
		result: z.literal('membersPage'),
		members: z.array(workspaceMemberRecordSchema),
		next: membershipCursorSchema.nullable(),
	}),
	z.strictObject({ result: z.literal('refused'), reason: workspaceMembershipRefusalSchema }),
]);
export type WorkspaceMembershipReply = z.infer<typeof workspaceMembershipReplySchema>;

/**
 * `CallerWorkspaceMembership` on each `ListOrganizationWorkspaces` entry (0028): the caller's own
 * active role, a pending join request of the caller's, or no membership.
 */
export const callerWorkspaceMembershipSchema = z.enum([
	'activeManager',
	'activeOperator',
	'activeMember',
	'joinPending',
	'notMember',
]);
export type CallerWorkspaceMembership = z.infer<typeof callerWorkspaceMembershipSchema>;

export const joinRequestStateSchema = z.enum([
	'pending',
	'approved',
	'declined',
	'withdrawn',
	'expired',
	'superseded',
]);
export type JoinRequestState = z.infer<typeof joinRequestStateSchema>;
export const joinRequestDecisionSchema = z.enum(['approve', 'decline']);

/** `JoinRequestResolution`: why a join request ended, closed as central's Specta export names it. */
export const joinRequestResolutionSchema = z.enum([
	'managerApproved',
	'managerDeclined',
	'requesterStandingChanged',
	'requesterWithdrew',
	'expired',
	'directEnrollment',
	'workspaceArchived',
]);
export type JoinRequestResolution = z.infer<typeof joinRequestResolutionSchema>;

/** The resolutions central's producer allows for each state (`checkResolution`). */
const resolutionsByState: {
	readonly [State in JoinRequestState]: readonly (JoinRequestResolution | null)[];
} = {
	pending: [null],
	approved: ['managerApproved'],
	declined: ['managerDeclined', 'requesterStandingChanged'],
	withdrawn: ['requesterWithdrew'],
	expired: ['expired'],
	superseded: ['directEnrollment', 'workspaceArchived'],
};

/** Why a record's resolution cannot go with its state, or null when it can. */
export function resolutionMismatch(record: {
	readonly state: JoinRequestState;
	readonly resolutionReason: JoinRequestResolution | null;
}): string | null {
	return resolutionsByState[record.state].includes(record.resolutionReason)
		? null
		: `A ${record.state} join request cannot have resolution ${String(record.resolutionReason)}`;
}

/**
 * Why a manager's record names its decider or decision time wrongly for its state, or null when
 * it is right (`checkDecision`): only a manager's approval or decline names who decided, and every
 * request that ended has a time it ended.
 */
export function decisionMismatch(record: {
	readonly state: JoinRequestState;
	readonly decidedByPersonId: string | null;
	readonly decidedAt: string | null;
}): string | null {
	const decidedByManager = record.state === 'approved' || record.state === 'declined';
	if ((record.decidedByPersonId !== null) !== decidedByManager)
		return `A ${record.state} join request ${decidedByManager ? 'must' : 'cannot'} name its decider`;
	const ended = record.state !== 'pending';
	if ((record.decidedAt !== null) !== ended)
		return `A ${record.state} join request ${ended ? 'must' : 'cannot'} have a decision time`;
	return null;
}

/** The requester's own projection: never names the manager who decided. */
export const myJoinRequestRecordSchema = z
	.strictObject({
		joinRequestId: joinRequestIdSchema,
		workspaceId: workspaceIdSchema,
		requestedRole: wireWorkspaceRoleSchema,
		note: joinNoteSchema.nullable(),
		state: joinRequestStateSchema,
		resolutionReason: joinRequestResolutionSchema.nullable(),
		expiresAt: centralTime,
		createdAt: centralTime,
		updatedAt: centralTime,
	})
	.superRefine((record, context) => {
		const resolution = resolutionMismatch(record);
		if (resolution !== null)
			context.addIssue({ code: 'custom', message: resolution, path: ['resolutionReason'] });
	});
export type MyJoinRequestRecord = z.infer<typeof myJoinRequestRecordSchema>;

/** An active Workspace Manager's projection: names the requester and the deciding manager. */
export const workspaceJoinRequestRecordSchema = z
	.strictObject({
		joinRequestId: joinRequestIdSchema,
		workspaceId: workspaceIdSchema,
		requesterPersonId: personIdSchema,
		requestedRole: wireWorkspaceRoleSchema,
		note: joinNoteSchema.nullable(),
		state: joinRequestStateSchema,
		resolutionReason: joinRequestResolutionSchema.nullable(),
		decidedByPersonId: personIdSchema.nullable(),
		decidedAt: centralTime.nullable(),
		expiresAt: centralTime,
		createdAt: centralTime,
		updatedAt: centralTime,
	})
	.superRefine((record, context) => {
		const resolution = resolutionMismatch(record);
		if (resolution !== null)
			context.addIssue({ code: 'custom', message: resolution, path: ['resolutionReason'] });
		const decision = decisionMismatch(record);
		if (decision !== null) context.addIssue({ code: 'custom', message: decision, path: ['state'] });
	});
export type WorkspaceJoinRequestRecord = z.infer<typeof workspaceJoinRequestRecordSchema>;

/** Must name the caller, else central answers `invalidCursor`. */
export const myJoinRequestCursorSchema = z.strictObject({
	requesterPersonId: personIdSchema,
	joinRequestId: joinRequestIdSchema,
});
/** Must name the listed workspace, else central answers `invalidCursor`. */
export const workspaceJoinRequestCursorSchema = z.strictObject({
	workspaceId: workspaceIdSchema,
	joinRequestId: joinRequestIdSchema,
});

export const workspaceJoinRequestOpSchema = z.discriminatedUnion('operation', [
	z.strictObject({
		operation: z.literal('requestJoin'),
		operationId: operationIdSchema,
		workspaceId: workspaceIdSchema,
		requestedRole: wireWorkspaceRoleSchema,
		note: joinNoteSchema.nullable(),
	}),
	z.strictObject({
		operation: z.literal('withdrawJoinRequest'),
		operationId: operationIdSchema,
		joinRequestId: joinRequestIdSchema,
	}),
	z.strictObject({
		operation: z.literal('listMyJoinRequests'),
		after: myJoinRequestCursorSchema.nullable(),
		limit: pageLimitSchema,
	}),
	z.strictObject({
		operation: z.literal('listWorkspaceJoinRequests'),
		workspaceId: workspaceIdSchema,
		after: workspaceJoinRequestCursorSchema.nullable(),
		limit: pageLimitSchema,
	}),
	z.strictObject({
		operation: z.literal('decideJoinRequest'),
		operationId: operationIdSchema,
		workspaceId: workspaceIdSchema,
		joinRequestId: joinRequestIdSchema,
		decision: joinRequestDecisionSchema,
	}),
]);
export type WorkspaceJoinRequestOp = z.infer<typeof workspaceJoinRequestOpSchema>;
export type WorkspaceJoinRequestOperation<Operation extends WorkspaceJoinRequestOp['operation']> =
	Extract<WorkspaceJoinRequestOp, { readonly operation: Operation }>;

export const workspaceJoinRequestRefusalSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('notPermitted') }),
	z.strictObject({
		kind: z.literal('secondFactorRequired'),
		withinSeconds: positiveSecondsSchema,
	}),
	z.strictObject({ kind: z.literal('notMember') }),
	z.strictObject({ kind: z.literal('notWorkspaceManager') }),
	z.strictObject({ kind: z.literal('workspaceNotFound') }),
	z.strictObject({ kind: z.literal('workspaceArchived') }),
	z.strictObject({ kind: z.literal('alreadyMember') }),
	z.strictObject({ kind: z.literal('pendingRequestExists') }),
	z.strictObject({ kind: z.literal('joinRequestNotFound') }),
	z.strictObject({ kind: z.literal('joinRequestAlreadyTerminal') }),
	z.strictObject({ kind: z.literal('invalidCursor') }),
	z.strictObject({ kind: z.literal('operationConflict') }),
]);
export type WorkspaceJoinRequestRefusal = z.infer<typeof workspaceJoinRequestRefusalSchema>;

export const workspaceJoinRequestReplySchema = z.discriminatedUnion('result', [
	z.strictObject({ result: z.literal('requested'), request: myJoinRequestRecordSchema }),
	z.strictObject({ result: z.literal('withdrawn'), joinRequestId: joinRequestIdSchema }),
	z.strictObject({
		result: z.literal('decided'),
		request: workspaceJoinRequestRecordSchema,
		/** Null when the request ended declined, including a requester whose standing changed. */
		membership: workspaceMemberRecordSchema.nullable(),
	}),
	z.strictObject({
		result: z.literal('myRequestsPage'),
		requests: z.array(myJoinRequestRecordSchema),
		next: myJoinRequestCursorSchema.nullable(),
	}),
	z.strictObject({
		result: z.literal('workspaceRequestsPage'),
		requests: z.array(workspaceJoinRequestRecordSchema),
		next: workspaceJoinRequestCursorSchema.nullable(),
	}),
	z.strictObject({ result: z.literal('refused'), reason: workspaceJoinRequestRefusalSchema }),
]);
export type WorkspaceJoinRequestReply = z.infer<typeof workspaceJoinRequestReplySchema>;

/**
 * The two 0028 frames as `CentralCall` names them on the person link (`workspaceMembership`,
 * `workspaceJoinRequest`), with their request bodies and answers.
 */
export const workspaceGovernanceCalls = {
	workspaceMembership: {
		body: workspaceMembershipRequestSchema,
		answer: workspaceMembershipReplySchema,
	},
	workspaceJoinRequest: {
		body: workspaceJoinRequestOpSchema,
		answer: workspaceJoinRequestReplySchema,
	},
} as const;
