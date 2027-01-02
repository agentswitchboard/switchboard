import '#sign-in-core/person-link/zod-without-jit';
import { organizationAdminCalls } from '#sign-in-core/person-link/organization-admin-wire';
import {
	encodeCallFrame,
	decodeReplyFrame,
	sendCallFrame,
	type CallCodec,
	type PersonLinkCallOutcome,
} from '#sign-in-core/person-link/person-link-core-frame';
export {
	linkCallRefusalSchema,
	personLinkReconnectCloseCode,
	type LinkCallRefusal,
	type PersonLinkSocketEvent,
	type PersonLinkSocket,
	type PersonLinkCallOutcome,
	type PersonLinkCallFrame,
	type PersonLinkReplyFrame,
} from '#sign-in-core/person-link/person-link-core-frame';

import type { z } from 'zod';

import { approvalLeaseCalls } from '#sign-in-core/person-link/approval-leases/approval-leases-wire';
import { mcpPersonCalls } from '#sign-in-core/person-link/mcp-person-wire';
import { organizationTicketSigningKeysCalls } from '#sign-in-core/person-link/organization-ticket-signing-keys-wire';
import { personApprovalCalls } from '#sign-in-core/person-link/person-approval-wire';
import { personMachineCalls } from '#sign-in-core/person-link/person-machine-wire';
import {
	personSessionApprovalOpSchema,
	personSessionApprovalReplySchema,
} from '#sign-in-core/person-link/session-approvals-wire';
import { workspaceBoardsCalls } from '#sign-in-core/person-link/workspace-boards-wire';
import { workspaceGovernanceCalls } from '#sign-in-core/person-link/workspace-membership-wire';

export {
	type ApprovalLeaseDurationPreset,
	type ApprovalLeaseTarget,
	type ApprovalLeaseEndedReason,
	type ApprovalLeaseState,
	approvalLeaseDurationPresetSchema,
	approvalLeaseTargetSchema,
	approvalLeaseStateSchema,
	approvalLeaseEndedReasonSchema,
	approvalLeaseViewSchema,
	grantApprovalLeaseReplySchema,
	revokeApprovalLeaseReplySchema,
	listApprovalLeasesReplySchema,
	type GrantApprovalLeaseReply,
	type RevokeApprovalLeaseReply,
	type ListApprovalLeasesReply,
	type WireApprovalLeaseView,
} from '#sign-in-core/person-link/approval-leases/approval-leases-wire';
export {
	approvalLeaseTargetKindSchema,
	approvalDecideReplySchema,
	approvalInvalidReasonSchema,
	approvalListReplySchema,
	approvalReadReplySchema,
	decidedBySchema,
	wireApprovalAnswerSchema,
	wireApprovalRequestViewSchema,
	wireQuestionAnswerSchema,
	wireQuestionFieldSchema,
	wireToolRequestOfferSchema,
	type ApprovalDecideReply,
	type ApprovalInvalidReason,
	type DecidedBy,
	type WireApprovalAnswer,
	type WireApprovalOffer,
	type WireApprovalRequestView,
	type WireQuestionAnswer,
	type WireQuestionAnswerValue,
	type WireQuestionField,
	type WireQuestionOffer,
	type WireToolRequestOffer,
} from '#sign-in-core/person-link/person-approval-wire';
export {
	workspaceGovernanceCalls,
	workspaceJoinRequestOpSchema,
	workspaceJoinRequestReplySchema,
	workspaceMembershipReplySchema,
	workspaceMembershipRequestSchema,
	type WorkspaceJoinRequestOp,
	type WorkspaceJoinRequestReply,
	type WorkspaceMembershipReply,
	type WorkspaceMembershipRequest,
} from '#sign-in-core/person-link/workspace-membership-wire';
export {
	agentSessionIdSchema,
	boardPostOrderSchema,
	boardThreadCursorSchema,
	personBoardIdentitySchema,
	personBoardPostSchema,
	personBoardRefusalReasonSchema,
	personBoardThreadStateSchema,
	personBoardThreadSummarySchema,
	personDirectNudgeRefusalReasonSchema,
	personDirectNudgeReplySchema,
	personInboxItemSchema,
	personPostToThreadReplySchema,
	personSeatedActorSchema,
	personSessionLivenessSchema,
	postTextSchema,
	sessionRefSchema,
	workspaceBoardsCalls,
	type BoardPostOrder,
	type BoardThreadCursor,
	type PersonBoardIdentity,
	type PersonBoardPost,
	type PersonBoardPostPage,
	type PersonBoardRefusalReason,
	type PersonBoardThreadPage,
	type PersonBoardThreadState,
	type PersonBoardThreadSummary,
	type PersonDirectNudgeRefusalReason,
	type PersonDirectNudgeReply,
	type PersonInboxItem,
	type PersonInboxPage,
	type PersonPostToThreadReply,
	type PersonSeatedActor,
	type PersonSessionLiveness,
	type SessionRef,
} from '#sign-in-core/person-link/workspace-boards-wire';

/**
 * `person-link-wire-parity.ts` checks the browser and CLI calls against
 * `central-person-link.gen.ts` at compile time. Only future audit event and approval
 * request kinds have a display fallback. Known records and protocol frames stay strict.
 */

export {
	callerWorkspaceMembershipSchema,
	type CallerWorkspaceMembership,
	organizationWorkspaceSchema,
	organizationWorkspaceListEntrySchema,
	type OrganizationWorkspace,
	type OrganizationWorkspaceListEntry,
	type KnownAuditRecord,
	type AuditRecord,
} from '#sign-in-core/person-link/organization-admin-wire';
export const personLinkCalls = {
	...organizationAdminCalls,
	personSessionApproval: {
		body: personSessionApprovalOpSchema,
		answer: personSessionApprovalReplySchema,
	},
	...organizationTicketSigningKeysCalls,
	...personMachineCalls,
	...personApprovalCalls,
	...approvalLeaseCalls,
	...workspaceGovernanceCalls,
	...workspaceBoardsCalls,
	...mcpPersonCalls,
} as const satisfies Record<string, { readonly body: z.ZodType; readonly answer: z.ZodType }>;
export type PersonLinkCallName = keyof typeof personLinkCalls;
export type PersonLinkCallBody<Name extends PersonLinkCallName> = z.infer<
	(typeof personLinkCalls)[Name]['body']
>;
export type PersonLinkCallAnswer<Name extends PersonLinkCallName> = z.infer<
	(typeof personLinkCalls)[Name]['answer']
>;

const codecs: { readonly [Name in PersonLinkCallName]: CallCodec<Name> } = personLinkCalls;
export function encodePersonLinkCall<Name extends PersonLinkCallName>(
	props: Parameters<typeof encodeCallFrame<Name>>[0],
): string {
	return encodeCallFrame(props, codecs[props.call]);
}
export function decodePersonLinkReply<Name extends PersonLinkCallName>(
	props: Parameters<typeof decodeReplyFrame<Name>>[0],
): PersonLinkCallOutcome<Name> {
	return decodeReplyFrame(props, codecs[props.call]);
}
export function callPersonLink<Name extends PersonLinkCallName>(
	props: Parameters<typeof sendCallFrame<Name>>[0],
): Promise<PersonLinkCallOutcome<Name>> {
	return sendCallFrame(props, codecs[props.call]);
}
