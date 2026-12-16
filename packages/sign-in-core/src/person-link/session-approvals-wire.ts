import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

import {
	decisionMismatch,
	joinNoteSchema,
	joinRequestDecisionSchema,
	joinRequestResolutionSchema,
	joinRequestStateSchema,
	resolutionMismatch,
} from '#sign-in-core/person-link/workspace-membership-wire';

const uuidV7 = z.uuidv7().refine((value) => value === value.toLowerCase(), {
	message: 'Expected a lowercase UUIDv7',
});
const centralTime = z.iso.datetime({ offset: true });
const harnessKindSchema = z.enum(['codex', 'claude', 'cursor', 'antigravity']);
const sessionApprovalKindSchema = z.enum(['sessionAdmission', 'sessionFullAccess']);
const utf8 = new TextEncoder();
const agentSessionIdSchema = z
	.string()
	.refine(
		(value) =>
			value.isWellFormed() &&
			value.length > 0 &&
			!value.includes('\0') &&
			utf8.encode(value).length <= 4096,
		{ message: 'Expected 1 to 4096 UTF-8 bytes without NUL' },
	);
const fullAccessTargetTextSchema = z
	.string()
	.refine(
		(value) =>
			value.isWellFormed() &&
			/[^\p{White_Space}]/u.test(value) &&
			!/\p{Cc}/u.test(value) &&
			utf8.encode(value).length <= 128,
		{ message: 'Expected nonblank target text up to 128 UTF-8 bytes without control characters' },
	);

const sessionFullAccessTargetSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('createSession'),
		endpointId: fullAccessTargetTextSchema,
		operationId: fullAccessTargetTextSchema,
		mode: fullAccessTargetTextSchema,
	}),
	z.strictObject({
		kind: z.literal('elevateSession'),
		centralSessionId: uuidV7,
		agentSessionId: agentSessionIdSchema,
		mode: fullAccessTargetTextSchema,
	}),
]);

const sessionApprovalSubjectSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('sessionAdmission'),
		agentSessionId: agentSessionIdSchema,
		harness: harnessKindSchema,
	}),
	z.strictObject({
		kind: z.literal('sessionFullAccess'),
		target: sessionFullAccessTargetSchema,
		requestedBySessionId: uuidV7.nullable(),
		note: joinNoteSchema.nullable(),
	}),
]);

export const sessionActionApprovalRecordSchema = z
	.strictObject({
		approvalId: uuidV7,
		workspaceId: uuidV7,
		workspaceName: z.string().min(1),
		machineId: uuidV7,
		enrollmentId: uuidV7,
		ownerPersonId: uuidV7,
		subject: sessionApprovalSubjectSchema,
		state: joinRequestStateSchema,
		resolutionReason: joinRequestResolutionSchema.nullable(),
		decidedByPersonId: uuidV7.nullable(),
		decidedAt: centralTime.nullable(),
		consumedAt: centralTime.nullable(),
		expiresAt: centralTime,
		createdAt: centralTime,
		updatedAt: centralTime,
	})
	.superRefine((record, context) => {
		for (const message of [resolutionMismatch(record), decisionMismatch(record)]) {
			if (message !== null) context.addIssue({ code: 'custom', message });
		}
		if (record.consumedAt !== null && record.state !== 'approved') {
			context.addIssue({
				code: 'custom',
				path: ['consumedAt'],
				message: 'Only approved requests can be consumed',
			});
		}
	});

const sessionApprovalCursorSchema = z.strictObject({
	ownerPersonId: uuidV7,
	approvalId: uuidV7,
});
export const personSessionApprovalOpSchema = z.discriminatedUnion('operation', [
	z.strictObject({
		operation: z.literal('listMyMachineSessionApprovals'),
		workspaceId: uuidV7.nullable(),
		kind: sessionApprovalKindSchema.nullable(),
		after: sessionApprovalCursorSchema.nullable(),
		limit: z.number().int().min(1).max(100),
	}),
	z.strictObject({ operation: z.literal('readSessionApproval'), approvalId: uuidV7 }),
	z.strictObject({
		operation: z.literal('decideSessionApproval'),
		operationId: uuidV7,
		approvalId: uuidV7,
		decision: joinRequestDecisionSchema,
	}),
	z.strictObject({
		operation: z.literal('withdrawSessionApproval'),
		operationId: uuidV7,
		approvalId: uuidV7,
	}),
]);

const personSessionApprovalRefusalSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('notPermitted') }),
	z.strictObject({
		kind: z.literal('secondFactorRequired'),
		withinSeconds: z.number().int().min(1).max(4_294_967_295),
	}),
	z.strictObject({ kind: z.literal('notMachineOwner') }),
	z.strictObject({ kind: z.literal('notMember') }),
	z.strictObject({ kind: z.literal('workspaceArchived') }),
	z.strictObject({ kind: z.literal('approvalNotFound') }),
	z.strictObject({ kind: z.literal('approvalAlreadyTerminal') }),
	z.strictObject({ kind: z.literal('invalidCursor') }),
	z.strictObject({ kind: z.literal('operationConflict') }),
]);

export const personSessionApprovalReplySchema = z.discriminatedUnion('result', [
	z.strictObject({
		result: z.literal('page'),
		approvals: z.array(sessionActionApprovalRecordSchema),
		next: sessionApprovalCursorSchema.nullable(),
	}),
	z.strictObject({ result: z.literal('approval'), approval: sessionActionApprovalRecordSchema }),
	z.strictObject({ result: z.literal('decided'), approval: sessionActionApprovalRecordSchema }),
	z.strictObject({ result: z.literal('withdrawn'), approvalId: uuidV7 }),
	z.strictObject({ result: z.literal('refused'), reason: personSessionApprovalRefusalSchema }),
]);

export type SessionActionApprovalRecord = z.infer<typeof sessionActionApprovalRecordSchema>;
export type SessionApprovalCursor = z.infer<typeof sessionApprovalCursorSchema>;
export type PersonSessionApprovalOp = z.infer<typeof personSessionApprovalOpSchema>;
export type PersonSessionApprovalReply = z.infer<typeof personSessionApprovalReplySchema>;
export type PersonSessionApprovalRefusal = z.infer<typeof personSessionApprovalRefusalSchema>;
