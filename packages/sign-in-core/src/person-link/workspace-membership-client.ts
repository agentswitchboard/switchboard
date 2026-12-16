import type { DirectoryKeyRange } from '#sign-in-core/pages/islands/workspace-members-view-model';
import type {
	CallerWorkspaceMembership,
	WorkspaceJoinRequestOp,
	WorkspaceJoinRequestOperation,
	WorkspaceJoinRequestRefusal,
	WorkspaceJoinRequestReply,
	WorkspaceMembershipOperation,
	WorkspaceMembershipRefusal,
	WorkspaceMembershipReply,
	WorkspaceMembershipRequest,
} from '#sign-in-core/person-link/workspace-membership-wire';

/**
 * Typed ports and clients for 0028's workspace membership and join-request frames. The ports are
 * the person-link transport (to be wired once central ships 0028); the clients own which calls
 * central gates on a recent second factor and how a step-up retries them.
 */

/** Asks the person to confirm a second factor; true once sign-in accepted it. */
export type ConfirmSecondFactor = () => Promise<boolean>;

/**
 * Asked after the link renewed and before the step-up's retry is sent: false when the change is no
 * longer wanted (its sheet closed, or its workspace was hidden meanwhile), so nothing more is sent.
 */
export type ShouldContinue = () => boolean;

/** One send over the person link: central's parsed reply, or no answer at all. */
export type WorkspaceTransportOutcome<Reply> =
	| { readonly kind: 'answered'; readonly reply: Reply }
	/** No answer: the same request, with the same operation ID, is safe to repeat. */
	| { readonly kind: 'unavailable' };

/**
 * One port send: the transport outcome, or `cancelled` when the send's `shouldContinue` said no
 * before any frame went out (only a send given `shouldContinue` is ever cancelled).
 */
export type WorkspaceSendOutcome<Reply> =
	| WorkspaceTransportOutcome<Reply>
	| { readonly kind: 'cancelled' };

/** A send with no `shouldContinue` is never cancelled; were it, nothing was answered. */
function withoutCancel<Reply>(
	outcome: WorkspaceSendOutcome<Reply>,
): WorkspaceTransportOutcome<Reply> {
	return outcome.kind === 'cancelled' ? { kind: 'unavailable' } : outcome;
}

/** A client call: the transport outcome, or a step-up the person declined (nothing more was sent). */
export type WorkspaceCallOutcome<Reply> =
	| WorkspaceTransportOutcome<Reply>
	| { readonly kind: 'not-confirmed' };

export type CallerMembershipsOutcome =
	| {
			readonly kind: 'listed';
			readonly coveredRange?: DirectoryKeyRange;
			readonly entries: readonly {
				readonly workspaceId: string;
				readonly callerMembership: CallerWorkspaceMembership;
			}[];
	  }
	| { readonly kind: 'unavailable' };

/**
 * The person link's `WorkspaceMembership` frame. `send` parses central's reply with
 * `workspaceMembershipReplySchema`; a refused link, a broken reply or no reply is `unavailable`.
 */
export interface WorkspaceMembershipPort {
	/** With `shouldContinue`, nothing is sent once it says no (the send is `cancelled`). */
	readonly send: (
		request: WorkspaceMembershipRequest,
		shouldContinue?: ShouldContinue,
	) => Promise<WorkspaceSendOutcome<WorkspaceMembershipReply>>;
	/** After a confirmed step-up: the next send rides a new link whose token carries the factor. */
	readonly renewAfterSecondFactor: () => Promise<void>;
	/** The caller's membership of each workspace, from 0028's `ListOrganizationWorkspaces` entries. */
	readonly listCallerMemberships: () => Promise<CallerMembershipsOutcome>;
}

/** The person link's `WorkspaceJoinRequest` frame, with the same transport rules. */
export interface WorkspaceJoinRequestPort {
	readonly send: (
		request: WorkspaceJoinRequestOp,
		shouldContinue?: ShouldContinue,
	) => Promise<WorkspaceSendOutcome<WorkspaceJoinRequestReply>>;
	readonly renewAfterSecondFactor: () => Promise<void>;
}

/** Both reply unions: only their `refused` variant carries a `reason`. */
interface RefusableReply {
	readonly result: string;
	readonly reason?: { readonly kind: string };
}

/**
 * Sends once; on `secondFactorRequired` the person confirms, the link renews and the identical
 * request (same operation ID) is sent once more. A second `secondFactorRequired` is answered as is.
 * When `shouldContinue` says no once the link renewed, or while the retry waits for the renewed
 * link to open, the retry is never sent (`not-confirmed`).
 */
async function sendWithStepUp<Request, Reply extends RefusableReply>(props: {
	readonly send: (
		request: Request,
		shouldContinue?: ShouldContinue,
	) => Promise<WorkspaceSendOutcome<Reply>>;
	readonly renewAfterSecondFactor: () => Promise<void>;
	readonly request: Request;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly shouldContinue: ShouldContinue | undefined;
}): Promise<WorkspaceCallOutcome<Reply>> {
	const first = withoutCancel(await props.send(props.request));
	if (first.kind !== 'answered' || first.reply.reason?.kind !== 'secondFactorRequired')
		return first;
	if (!(await props.confirmSecondFactor())) return { kind: 'not-confirmed' };
	await props.renewAfterSecondFactor();
	if (props.shouldContinue?.() === false) return { kind: 'not-confirmed' };
	const retried = await props.send(props.request, props.shouldContinue);
	return retried.kind === 'cancelled' ? { kind: 'not-confirmed' } : retried;
}

/** A step-up gated call: its confirmation, and optionally whether the retry is still wanted. */
type GatedCall<Request, Reply> = (
	request: Request,
	confirmSecondFactor: ConfirmSecondFactor,
	shouldContinue?: ShouldContinue,
) => Promise<WorkspaceCallOutcome<Reply>>;

/**
 * Typed calls over a `WorkspaceMembershipPort`. Only the admin writes central gates on a recent
 * second factor (900 s) take `confirmSecondFactor`; leaving and listing never ask for one.
 */
export interface WorkspaceMembershipClient {
	readonly listMembers: (
		request: WorkspaceMembershipOperation<'listMembers'>,
	) => Promise<WorkspaceTransportOutcome<WorkspaceMembershipReply>>;
	readonly addMember: GatedCall<
		WorkspaceMembershipOperation<'addMember'>,
		WorkspaceMembershipReply
	>;
	readonly updateMemberRole: GatedCall<
		WorkspaceMembershipOperation<'updateMemberRole'>,
		WorkspaceMembershipReply
	>;
	readonly removeMember: GatedCall<
		WorkspaceMembershipOperation<'removeMember'>,
		WorkspaceMembershipReply
	>;
	/** Voluntary, never step-up gated (R7); a lost reply is retried with the same operation ID. */
	readonly leaveWorkspace: (
		request: WorkspaceMembershipOperation<'leaveWorkspace'>,
	) => Promise<WorkspaceTransportOutcome<WorkspaceMembershipReply>>;
	readonly joinWorkspaceAsOwner: GatedCall<
		WorkspaceMembershipOperation<'joinWorkspaceAsOwner'>,
		WorkspaceMembershipReply
	>;
}

export function createWorkspaceMembershipClient(
	port: WorkspaceMembershipPort,
): WorkspaceMembershipClient {
	const gated: GatedCall<WorkspaceMembershipRequest, WorkspaceMembershipReply> = (
		request,
		confirmSecondFactor,
		shouldContinue,
	) =>
		sendWithStepUp({
			send: port.send,
			renewAfterSecondFactor: port.renewAfterSecondFactor,
			request,
			confirmSecondFactor,
			shouldContinue,
		});
	const once = async (
		request: WorkspaceMembershipRequest,
	): Promise<WorkspaceTransportOutcome<WorkspaceMembershipReply>> =>
		withoutCancel(await port.send(request));
	return {
		listMembers: once,
		addMember: gated,
		updateMemberRole: gated,
		removeMember: gated,
		leaveWorkspace: once,
		joinWorkspaceAsOwner: gated,
	};
}

/** Typed calls over a `WorkspaceJoinRequestPort`; only a manager's decision is step-up gated. */
export interface WorkspaceJoinRequestClient {
	readonly requestJoin: (
		request: WorkspaceJoinRequestOperation<'requestJoin'>,
	) => Promise<WorkspaceTransportOutcome<WorkspaceJoinRequestReply>>;
	readonly withdrawJoinRequest: (
		request: WorkspaceJoinRequestOperation<'withdrawJoinRequest'>,
	) => Promise<WorkspaceTransportOutcome<WorkspaceJoinRequestReply>>;
	readonly listMyJoinRequests: (
		request: WorkspaceJoinRequestOperation<'listMyJoinRequests'>,
	) => Promise<WorkspaceTransportOutcome<WorkspaceJoinRequestReply>>;
	readonly listWorkspaceJoinRequests: (
		request: WorkspaceJoinRequestOperation<'listWorkspaceJoinRequests'>,
	) => Promise<WorkspaceTransportOutcome<WorkspaceJoinRequestReply>>;
	readonly decideJoinRequest: GatedCall<
		WorkspaceJoinRequestOperation<'decideJoinRequest'>,
		WorkspaceJoinRequestReply
	>;
}

export function createWorkspaceJoinRequestClient(
	port: WorkspaceJoinRequestPort,
): WorkspaceJoinRequestClient {
	const once = async (
		request: WorkspaceJoinRequestOp,
	): Promise<WorkspaceTransportOutcome<WorkspaceJoinRequestReply>> =>
		withoutCancel(await port.send(request));
	return {
		requestJoin: once,
		withdrawJoinRequest: once,
		listMyJoinRequests: once,
		listWorkspaceJoinRequests: once,
		decideJoinRequest: (request, confirmSecondFactor, shouldContinue) =>
			sendWithStepUp({
				send: port.send,
				renewAfterSecondFactor: port.renewAfterSecondFactor,
				request,
				confirmSecondFactor,
				shouldContinue,
			}),
	};
}

/** Neutral for hidden and missing workspaces alike: never discloses that a workspace exists. */
export const workspaceUnavailableMessage = 'This workspace is unavailable or you are not a member.';

export function mapWorkspaceMembershipRefusalMessage(refusal: WorkspaceMembershipRefusal): string {
	switch (refusal.kind) {
		case 'notPermitted':
			return "You don't have permission to change this workspace's members.";
		case 'secondFactorRequired':
			return 'Confirm with your second factor to finish this change.';
		case 'workspaceNotFound':
			return 'This workspace no longer exists.';
		case 'workspaceArchived':
			return 'This workspace is archived, so its members can no longer change.';
		case 'notMember':
			return workspaceUnavailableMessage;
		case 'notWorkspaceManager':
			return "Only a Workspace Manager can change this workspace's members.";
		case 'lastWorkspaceManager':
			return 'A workspace needs at least one Workspace Manager. Make someone else a manager first.';
		case 'targetPersonInactive':
			return 'That person is no longer active in this organization.';
		case 'targetNotMember':
			return 'That person is no longer a member of this workspace.';
		case 'alreadyMember':
			return 'That person is already a member of this workspace.';
		case 'invalidCursor':
			return 'The member list changed while it was loading. Open it again.';
		case 'operationConflict':
			return 'That change collided with an earlier request. Try again.';
		default:
			return refusal satisfies never;
	}
}

export function mapWorkspaceJoinRequestRefusalMessage(
	refusal: WorkspaceJoinRequestRefusal,
): string {
	switch (refusal.kind) {
		case 'notPermitted':
			return "You don't have permission to request or decide workspace access.";
		case 'secondFactorRequired':
			return 'Confirm with your second factor to finish this decision.';
		case 'notMember':
		case 'workspaceNotFound':
			return workspaceUnavailableMessage;
		case 'notWorkspaceManager':
			return 'Only a Workspace Manager can decide join requests.';
		case 'workspaceArchived':
			return 'This workspace is archived, so nobody can join it.';
		case 'alreadyMember':
			return 'That person is already a member of this workspace.';
		case 'pendingRequestExists':
			return 'A join request for this workspace is already waiting.';
		case 'joinRequestNotFound':
			return 'That join request is no longer available.';
		case 'joinRequestAlreadyTerminal':
			return 'That join request was already decided, withdrawn or expired.';
		case 'invalidCursor':
			return 'The request list changed while it was loading. Open it again.';
		case 'operationConflict':
			return 'That decision collided with an earlier request. Try again.';
		default:
			return refusal satisfies never;
	}
}
