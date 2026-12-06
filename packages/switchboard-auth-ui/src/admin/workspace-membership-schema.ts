import { z } from 'zod';

z.config({ jitless: true });

function assertNever(value: never): never {
	throw new Error(`Unhandled workspace membership variant: ${JSON.stringify(value)}`);
}

/**
 * Workspace-scoped role (D123), distinct from the organization role. `workspace_member` is reserved
 * by migration 0028: decoded and displayed when present, never offered as a choice in M2b.
 */
export const workspaceRoleSchema = z.enum([
	'workspace_manager',
	'workspace_operator',
	'workspace_member',
]);
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;

/** Roles a person can pick in M2b role selectors. */
export const assignableWorkspaceRoleSchema = workspaceRoleSchema.exclude(['workspace_member']);
export type AssignableWorkspaceRole = z.infer<typeof assignableWorkspaceRoleSchema>;

export const ASSIGNABLE_WORKSPACE_ROLES: readonly AssignableWorkspaceRole[] =
	assignableWorkspaceRoleSchema.options;

export function formatWorkspaceRoleLabel(role: WorkspaceRole): string {
	switch (role) {
		case 'workspace_manager':
			return 'Workspace Manager';
		case 'workspace_operator':
			return 'Workspace Operator';
		case 'workspace_member':
			return 'Workspace Member (reserved)';
		default:
			return assertNever(role);
	}
}

/** Compact role label for the `Joined · <role>` membership badge. */
export function formatWorkspaceRoleShortLabel(role: WorkspaceRole): string {
	switch (role) {
		case 'workspace_manager':
			return 'Manager';
		case 'workspace_operator':
			return 'Operator';
		case 'workspace_member':
			return 'Member (reserved)';
		default:
			return assertNever(role);
	}
}

export const workspaceMemberRowSchema = z.strictObject({
	membershipId: z.string().min(1),
	personId: z.string().min(1),
	displayName: z.string().min(1),
	email: z.string().min(1).nullable(),
	role: workspaceRoleSchema,
	/** True for the signed-in viewer's own membership. */
	isSelf: z.boolean(),
	/** Supplied by the caller; demoting, removing, or leaving would leave no Workspace Manager. */
	isLastWorkspaceManager: z.boolean(),
});
export type WorkspaceMemberRow = z.infer<typeof workspaceMemberRowSchema>;

/** Active organization member who can be added to the workspace. */
export const workspaceMemberCandidateSchema = z.strictObject({
	personId: z.string().min(1),
	displayName: z.string().min(1),
	email: z.string().min(1).nullable(),
});
export type WorkspaceMemberCandidate = z.infer<typeof workspaceMemberCandidateSchema>;

/** Typed refusals a membership mutation can return; each renders its own banner copy. */
export const workspaceMembershipRefusalSchema = z.enum([
	'LastWorkspaceManager',
	'SecondFactorRequired',
	'WorkspaceArchived',
	'TargetPersonInactive',
	'TargetNotMember',
	'NotMember',
]);
export type WorkspaceMembershipRefusal = z.infer<typeof workspaceMembershipRefusalSchema>;

export function formatWorkspaceMembershipRefusal(refusal: WorkspaceMembershipRefusal): string {
	switch (refusal) {
		case 'LastWorkspaceManager':
			return 'A workspace needs at least one Workspace Manager. Make someone else a manager first.';
		case 'SecondFactorRequired':
			return 'Confirm with your second factor to finish this change.';
		case 'WorkspaceArchived':
			return 'This workspace is archived, so its members can no longer change.';
		case 'TargetPersonInactive':
			return 'That person is no longer active in this organization.';
		case 'TargetNotMember':
			return 'That person is no longer a member of this workspace.';
		case 'NotMember':
			// Same copy for hidden and unknown workspaces, so existence never leaks (R8).
			return 'Workspace not found, or you are not a member of it.';
		default:
			return assertNever(refusal);
	}
}

/** Lifecycle of one workspace join request, as migration 0028 records it. */
export const workspaceJoinRequestStateSchema = z.enum([
	'pending',
	'approved',
	'declined',
	'withdrawn',
	'expired',
	'superseded',
]);
export type WorkspaceJoinRequestState = z.infer<typeof workspaceJoinRequestStateSchema>;

/**
 * One join request as the Workspace Manager's section shows it. Strict and nullable (never
 * optional), so it stays valid for GenUI's constrained decoding.
 */
export const workspaceJoinRequestRowSchema = z.strictObject({
	joinRequestId: z.string().min(1),
	requesterPersonId: z.string().min(1),
	/** The requester's display name, or null to show their short ID. */
	requesterLabel: z.string().min(1).nullable(),
	requestedRole: workspaceRoleSchema,
	note: z.string().min(1).nullable(),
	state: workspaceJoinRequestStateSchema,
	/** Central's reason for a declined or superseded request (for example `RequesterStandingChanged`). */
	resolutionReason: z.string().min(1).nullable(),
});
export type WorkspaceJoinRequestRow = z.infer<typeof workspaceJoinRequestRowSchema>;

export function formatWorkspaceJoinRequestState(state: WorkspaceJoinRequestState): string {
	switch (state) {
		case 'pending':
			return 'Pending';
		case 'approved':
			return 'Approved';
		case 'declined':
			return 'Declined';
		case 'withdrawn':
			return 'Withdrawn';
		case 'expired':
			return 'Expired';
		case 'superseded':
			return 'Superseded';
		default:
			return assertNever(state);
	}
}

/**
 * Why a request was superseded, in central's terms; never claims a newer request replaced it,
 * because central's reasons say otherwise.
 */
export function describeSupersededJoinRequest(resolutionReason: string | null): string {
	switch (resolutionReason?.toLowerCase() ?? '') {
		case 'directenrollment':
			return 'Superseded — requester was added directly to the workspace.';
		case 'workspacearchived':
			return 'Superseded — workspace was archived.';
		default:
			return 'Join request was superseded.';
	}
}

/** Why a settled request ended as it did, when central said so; null when there is nothing to add. */
export function describeWorkspaceJoinRequestResolution(
	row: WorkspaceJoinRequestRow,
): string | null {
	if (row.state === 'superseded') return describeSupersededJoinRequest(row.resolutionReason);
	if (row.state !== 'declined' || row.resolutionReason === null) return null;
	return row.resolutionReason.toLowerCase() === 'requesterstandingchanged'
		? "Declined because the requester's standing in the organization changed."
		: null;
}

/** Viewer's membership in one workspace row of `WorkspacesPanel`. */
export const workspaceMembershipStatusSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('joined'), role: workspaceRoleSchema }),
	z.strictObject({
		kind: z.literal('notJoined'),
		/** Org Owner capability to self-join through `JoinWorkspaceAsOwner` (R6). */
		canJoinAsOwner: z.boolean(),
		archived: z.boolean(),
	}),
	z.strictObject({
		/** Not joined, with the viewer's own join request pending at central. */
		kind: z.literal('joinPending'),
		/** Org Owner capability to self-join through `JoinWorkspaceAsOwner` (R6). */
		canJoinAsOwner: z.boolean(),
		archived: z.boolean(),
	}),
]);
export type WorkspaceMembershipStatus = z.infer<typeof workspaceMembershipStatusSchema>;
