import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

/**
 * `person-link-wire-parity.ts` checks workspace membership and join requests against
 * `central-person-link.gen.ts` at compile time. Central denies unknown fields and tags
 * requests by `operation`, replies by `result` and refusals by `kind`.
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
import {
	decisionMismatch,
	joinNoteSchema,
	joinRequestDecisionSchema,
	joinRequestResolutionSchema,
	joinRequestStateSchema,
	resolutionMismatch,
} from '#sign-in-core/person-link/request-resolution-wire';
export * from '#sign-in-core/person-link/request-resolution-wire';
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
