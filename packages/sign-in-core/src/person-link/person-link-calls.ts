import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

import { organizationTicketSigningKeysCalls } from '#sign-in-core/person-link/organization-ticket-signing-keys-wire';
import { personApprovalCalls } from '#sign-in-core/person-link/person-approval-wire';
import { personMachineCalls } from '#sign-in-core/person-link/person-machine-wire';
import {
	personSessionApprovalOpSchema,
	personSessionApprovalReplySchema,
} from '#sign-in-core/person-link/session-approvals-wire';
import { workspaceBoardsCalls } from '#sign-in-core/person-link/workspace-boards-wire';
import {
	callerWorkspaceMembershipSchema,
	workspaceGovernanceCalls,
} from '#sign-in-core/person-link/workspace-membership-wire';

export {
	approvalDecideReplySchema,
	approvalInvalidReasonSchema,
	approvalListReplySchema,
	approvalReadReplySchema,
	decidedBySchema,
	wireApprovalAnswerSchema,
	wireApprovalRequestViewSchema,
	wireQuestionAnswerSchema,
	wireQuestionFieldSchema,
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
} from '#sign-in-core/person-link/person-approval-wire';
export {
	callerWorkspaceMembershipSchema,
	type CallerWorkspaceMembership,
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
 * `central-person-link.gen.ts` at compile time. Only future audit event kinds
 * have a display fallback. Known records and protocol frames stay strict.
 */

const uuidV7 = z.uuidv7();
const organizationWorkspaceState = z.enum(['active', 'archiving', 'archived']);

export const organizationWorkspaceSchema = z.strictObject({
	workspaceId: uuidV7,
	name: z.string(),
	description: z.string(),
	state: organizationWorkspaceState,
});
export type OrganizationWorkspace = z.infer<typeof organizationWorkspaceSchema>;

/** One `ListOrganizationWorkspaces` entry: the workspace and the caller's own membership of it. */
export const organizationWorkspaceListEntrySchema = z.strictObject({
	workspace: organizationWorkspaceSchema,
	callerMembership: callerWorkspaceMembershipSchema,
});
export type OrganizationWorkspaceListEntry = z.infer<typeof organizationWorkspaceListEntrySchema>;

const notPermittedSchema = z.strictObject({ kind: z.literal('notPermitted') });
const secondFactorRequiredSchema = z.strictObject({
	kind: z.literal('secondFactorRequired'),
	withinSeconds: z.number().int().positive(),
});

const auditChangeOriginSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('signInProvisioning') }),
	z.strictObject({ kind: z.literal('automatic') }),
	z.strictObject({
		kind: z.literal('person'),
		personId: z.string(),
		permissionChecked: z.string(),
	}),
]);

const auditHeader = {
	id: z.uuid(),
	requestId: z.string(),
	origin: auditChangeOriginSchema,
	createdAtMillis: z.number().int(),
};

const targetedAuditKind = z.enum([
	'organizationProvisioned',
	'stampRenewed',
	'workspaceCreated',
	'machineEnrolled',
	'machineRevoked',
	'machineExpired',
	'ticketSigningKeyStaged',
	'ticketSigningKeyActivated',
	'ticketSigningKeyRetired',
	'ticketSigningKeyRevoked',
]);
const allowanceKind = z.literal('machineAllowanceChanged');
const knownAuditRecordSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		...auditHeader,
		kind: allowanceKind,
		machineId: uuidV7,
		workspaceId: uuidV7,
		state: z.enum(['active', 'withdrawn']),
	}),
	z.strictObject({ ...auditHeader, kind: targetedAuditKind, targetId: z.string() }),
]);
export type KnownAuditRecord = z.infer<typeof knownAuditRecordSchema>;

// A malformed known event must never be reinterpreted as a future one.
const knownAuditRecordKinds = new Set<string>([allowanceKind.value, ...targetedAuditKind.options]);
const unknownAuditRecordSchema = z
	.looseObject({
		...auditHeader,
		kind: z.string().min(1),
		targetId: z.string().optional(),
		workspaceId: z.string().optional(),
	})
	.refine((record) => !knownAuditRecordKinds.has(record.kind))
	.transform(
		(record) =>
			({
				kind: 'unknown',
				rawKind: record.kind,
				id: record.id,
				requestId: record.requestId,
				origin: record.origin,
				targetId: record.targetId ?? null,
				workspaceId: record.workspaceId ?? null,
				createdAtMillis: record.createdAtMillis,
			}) as const,
	);

const auditRecordSchema = z.union([knownAuditRecordSchema, unknownAuditRecordSchema]);
export type AuditRecord = z.infer<typeof auditRecordSchema>;

/** Each call's request body and central's answer, keyed by central's registered call name. */
export const personLinkCalls = {
	listOrganizationWorkspaces: {
		body: z.strictObject({
			operationId: uuidV7,
			after: uuidV7.nullable().optional(),
			limit: z.number().int().min(1).max(100),
		}),
		answer: z.strictObject({
			workspaces: z.array(organizationWorkspaceListEntrySchema),
			next: uuidV7.nullable(),
		}),
	},
	createOrganizationWorkspace: {
		body: z.strictObject({
			operationId: uuidV7,
			name: z.string(),
			description: z.string(),
		}),
		answer: z.discriminatedUnion('result', [
			z.strictObject({ result: z.literal('created'), workspace: organizationWorkspaceSchema }),
			z.strictObject({
				result: z.literal('refused'),
				reason: z.discriminatedUnion('kind', [
					notPermittedSchema,
					secondFactorRequiredSchema,
					z.strictObject({ kind: z.literal('nameInUse') }),
					z.strictObject({ kind: z.literal('conflict') }),
				]),
			}),
		]),
	},
	lookupOrganizationWorkspace: {
		body: z.strictObject({ workspaceId: uuidV7 }),
		answer: z.discriminatedUnion('result', [
			z.strictObject({ result: z.literal('found'), workspace: organizationWorkspaceSchema }),
			z.strictObject({ result: z.literal('absent') }),
			z.strictObject({ result: z.literal('refused'), reason: notPermittedSchema }),
		]),
	},
	readOrganizationChangeRecords: {
		body: z.strictObject({
			after: z.uuid().nullable().optional(),
			limit: z.number().int().min(1).max(100),
		}),
		answer: z.discriminatedUnion('result', [
			z.strictObject({
				result: z.literal('records'),
				records: z.array(auditRecordSchema),
				next: z.uuid().nullable(),
			}),
			z.strictObject({ result: z.literal('refused'), reason: notPermittedSchema }),
		]),
	},
	revokeOrganizationMachineEnrollment: {
		body: z.strictObject({ operationId: uuidV7, enrollmentId: uuidV7 }),
		answer: z.discriminatedUnion('result', [
			z.strictObject({ result: z.literal('revoked') }),
			z.strictObject({ result: z.literal('notFound') }),
			z.strictObject({ result: z.literal('alreadyEnded') }),
			z.strictObject({
				result: z.literal('refused'),
				reason: z.discriminatedUnion('kind', [notPermittedSchema, secondFactorRequiredSchema]),
			}),
		]),
	},
	personSessionApproval: {
		body: personSessionApprovalOpSchema,
		answer: personSessionApprovalReplySchema,
	},
	...organizationTicketSigningKeysCalls,
	...personMachineCalls,
	...personApprovalCalls,
	...workspaceGovernanceCalls,
	...workspaceBoardsCalls,
} as const satisfies Record<string, { readonly body: z.ZodType; readonly answer: z.ZodType }>;
export type PersonLinkCallName = keyof typeof personLinkCalls;
export type PersonLinkCallBody<Name extends PersonLinkCallName> = z.infer<
	(typeof personLinkCalls)[Name]['body']
>;
export type PersonLinkCallAnswer<Name extends PersonLinkCallName> = z.infer<
	(typeof personLinkCalls)[Name]['answer']
>;

/** Why central did not run a call, as central tags it. Only a lapsed authority ends the link. */
export const linkCallRefusalSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('unknownCall') }),
	z.strictObject({ kind: z.literal('wrongTarget') }),
	z.strictObject({ kind: z.literal('notPermitted') }),
	z.strictObject({
		kind: z.literal('authorityLapsed'),
		cause: z.enum(['revoked', 'expired', 'inactive']),
	}),
	z.strictObject({ kind: z.literal('sessionProofNotAccepted') }),
	z.strictObject({ kind: z.literal('centralFault') }),
]);
export type LinkCallRefusal = z.infer<typeof linkCallRefusalSchema>;

/** Close code central sends when the person must reconnect with a fresh link token. */
export const personLinkReconnectCloseCode = 4104;

export type PersonLinkSocketEvent =
	| { readonly kind: 'text'; readonly text: string }
	| { readonly kind: 'closed'; readonly code: number };

/** A WebSocket-like port: the browser and Node adapters wrap their own socket in it. */
export interface PersonLinkSocket {
	readonly send: (text: string) => void;
	readonly next: () => Promise<PersonLinkSocketEvent>;
}

export type PersonLinkCallOutcome<Name extends PersonLinkCallName> =
	| { readonly kind: 'answered'; readonly answer: PersonLinkCallAnswer<Name> }
	| { readonly kind: 'refused'; readonly reason: LinkCallRefusal }
	/** Central closed the link: a new link token is needed before trying again. */
	| { readonly kind: 'reconnect'; readonly code: number }
	| { readonly kind: 'protocol-violation'; readonly detail: string };

// Validate the outer frame separately. The correlated call selects the body schema.
const personLinkMessageSchema = z.strictObject({
	call: z.string(),
	envelope: z.strictObject({ target: z.string(), body: z.unknown() }),
});
const callEnvelopeSchema = z.strictObject({
	kind: z.literal('callCentral'),
	correlationId: z.string(),
	request: personLinkMessageSchema,
});
const replyEnvelopeSchema = z.strictObject({
	kind: z.literal('centralCallReply'),
	correlationId: uuidV7,
	result: z.discriminatedUnion('kind', [
		z.strictObject({
			kind: z.literal('answered'),
			reply: personLinkMessageSchema,
		}),
		z.strictObject({ kind: z.literal('refused'), reason: linkCallRefusalSchema }),
	]),
});
export type PersonLinkCallFrame = z.input<typeof callEnvelopeSchema>;
export type PersonLinkReplyFrame = z.output<typeof replyEnvelopeSchema>;

/** Encodes one `callCentral` frame for the person's own organization. */
export function encodePersonLinkCall<Name extends PersonLinkCallName>(props: {
	readonly call: Name;
	readonly correlationId: string;
	readonly organizationId: string;
	readonly body: PersonLinkCallBody<Name>;
}): string {
	const body = personLinkCalls[props.call].body.parse(props.body);
	const frame = {
		kind: 'callCentral',
		correlationId: props.correlationId,
		request: { call: props.call, envelope: { target: props.organizationId, body } },
	} satisfies PersonLinkCallFrame;
	return JSON.stringify(callEnvelopeSchema.parse(frame));
}

/**
 * Sends one call and waits for its correlated reply. Central answers calls on a link in order,
 * so any other frame before the reply is a protocol violation rather than something to skip.
 */
export async function callPersonLink<Name extends PersonLinkCallName>(props: {
	readonly socket: PersonLinkSocket;
	readonly call: Name;
	readonly correlationId: string;
	readonly organizationId: string;
	readonly body: PersonLinkCallBody<Name>;
}): Promise<PersonLinkCallOutcome<Name>> {
	props.socket.send(encodePersonLinkCall(props));
	const event = await props.socket.next();
	if (event.kind === 'closed') return { kind: 'reconnect', code: event.code };
	return decodePersonLinkReply({
		call: props.call,
		correlationId: props.correlationId,
		organizationId: props.organizationId,
		text: event.text,
	});
}

/** Decodes one reply frame against the call that was sent. */
export function decodePersonLinkReply<Name extends PersonLinkCallName>(props: {
	readonly call: Name;
	readonly correlationId: string;
	readonly organizationId: string;
	readonly text: string;
}): PersonLinkCallOutcome<Name> {
	let frame: unknown;
	try {
		frame = JSON.parse(props.text);
	} catch {
		return { kind: 'protocol-violation', detail: 'reply is not JSON' };
	}
	const reply = replyEnvelopeSchema.safeParse(frame);
	if (!reply.success) return { kind: 'protocol-violation', detail: 'reply frame shape' };
	if (reply.data.correlationId !== props.correlationId)
		return { kind: 'protocol-violation', detail: 'reply correlation' };
	const result = reply.data.result;
	if (result.kind === 'refused') return { kind: 'refused', reason: result.reason };
	if (result.reply.call !== props.call || result.reply.envelope.target !== props.organizationId)
		return { kind: 'protocol-violation', detail: 'reply names another call or organization' };
	const answer = answerSchema(props.call).safeParse(result.reply.envelope.body);
	if (!answer.success) return { kind: 'protocol-violation', detail: 'answer shape' };
	return { kind: 'answered', answer: answer.data };
}

/** Each answer schema indexed by its call, so a generic call narrows to its own answer. */
const answerSchemas: {
	readonly [Name in PersonLinkCallName]: z.ZodType<PersonLinkCallAnswer<Name>>;
} = {
	organizationTicketSigningKeys: personLinkCalls.organizationTicketSigningKeys.answer,
	listOrganizationMachines: personMachineCalls.listOrganizationMachines.answer,
	setMachineWorkspaceAllowance: personMachineCalls.setMachineWorkspaceAllowance.answer,
	listOrganizationWorkspaces: personLinkCalls.listOrganizationWorkspaces.answer,
	createOrganizationWorkspace: personLinkCalls.createOrganizationWorkspace.answer,
	lookupOrganizationWorkspace: personLinkCalls.lookupOrganizationWorkspace.answer,
	readOrganizationChangeRecords: personLinkCalls.readOrganizationChangeRecords.answer,
	revokeOrganizationMachineEnrollment: personLinkCalls.revokeOrganizationMachineEnrollment.answer,
	listPersonApprovals: personLinkCalls.listPersonApprovals.answer,
	readPersonApproval: personLinkCalls.readPersonApproval.answer,
	decidePersonApproval: personLinkCalls.decidePersonApproval.answer,
	workspaceMembership: personLinkCalls.workspaceMembership.answer,
	workspaceJoinRequest: personLinkCalls.workspaceJoinRequest.answer,
	personSessionApproval: personLinkCalls.personSessionApproval.answer,
	listWorkspaceThreads: personLinkCalls.listWorkspaceThreads.answer,
	listThreadPosts: personLinkCalls.listThreadPosts.answer,
	postToThread: personLinkCalls.postToThread.answer,
	fetchPersonInbox: personLinkCalls.fetchPersonInbox.answer,
	sendPersonDirectNudge: personLinkCalls.sendPersonDirectNudge.answer,
};

function answerSchema<Name extends PersonLinkCallName>(
	call: Name,
): z.ZodType<PersonLinkCallAnswer<Name>> {
	return answerSchemas[call];
}
