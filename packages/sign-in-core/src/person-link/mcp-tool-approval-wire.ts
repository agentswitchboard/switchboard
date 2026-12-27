import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

import {
	joinRequestDecisionSchema,
	joinRequestResolutionSchema,
	joinRequestStateSchema,
} from '#sign-in-core/person-link/request-resolution-wire';

/**
 * The approval operations of Central's `mcpPerson` call, and every reply they can get. They stand
 * apart because `/approvals` and the shell's badge send no other operation. `mcp-person-wire.ts`
 * adds them to the whole call, which `person-link-wire-parity.ts` checks against Central's contract.
 */

const uuidV7 = z.uuidv7();
const centralTime = z.iso.datetime({ offset: true });
/** `McpToolName`: 1 to 128 UTF-8 bytes without control characters. */
export const toolName = z
	.string()
	.min(1)
	.refine((name) => !/\p{Cc}/u.test(name) && new TextEncoder().encode(name).byteLength <= 128, {
		message: 'Expected 1 to 128 UTF-8 bytes without control characters',
	});
/** `AttachmentAlias`: 1 to 32 characters, with no `__`, which separates it from a tool's name. */
export const attachmentAlias = z
	.string()
	.max(32)
	.regex(/^[a-z](?:_?[a-z0-9])*$/u);

export const mcpToolApprovalOps = [
	z.strictObject({
		operation: z.literal('listMcpToolApprovals'),
		workspaceId: uuidV7.nullable().optional(),
		filter: z.enum(['waiting', 'all']),
		cursor: uuidV7.nullable().optional(),
		limit: z.number().int().min(1),
	}),
	z.strictObject({ operation: z.literal('readMcpToolApproval'), approvalId: uuidV7 }),
	z.strictObject({
		operation: z.literal('readMcpToolArguments'),
		approvalId: uuidV7,
		/** A UTF-8 byte offset, never a JavaScript string index. */
		fromByte: z.number().int().min(0),
	}),
	z.strictObject({
		operation: z.literal('decideMcpToolApproval'),
		operationId: uuidV7,
		approvalId: uuidV7,
		decision: joinRequestDecisionSchema,
	}),
] as const;

const mcpToolApprovalCard = z.strictObject({
	approvalId: uuidV7,
	operationId: uuidV7,
	workspaceId: uuidV7,
	caller: z.discriminatedUnion('kind', [
		z.strictObject({
			kind: z.literal('machineSession'),
			centralSessionId: uuidV7,
			machineId: uuidV7,
			routerRunId: uuidV7.nullable(),
		}),
		z.strictObject({ kind: z.literal('personOauth'), personId: uuidV7 }),
		z.strictObject({ kind: z.literal('workspaceBot'), botId: uuidV7 }),
	]),
	attachmentId: uuidV7,
	alias: attachmentAlias,
	toolName,
	accountId: uuidV7.nullable(),
	intentDigest: z.string(),
	requiredApproverPersonId: uuidV7.nullable(),
	state: joinRequestStateSchema,
	resolutionReason: joinRequestResolutionSchema.nullable(),
	decidedByPersonId: uuidV7.nullable(),
	decidedAt: centralTime.nullable(),
	consumedAt: centralTime.nullable(),
	expiresAt: centralTime,
	createdAt: centralTime,
});
const mcpToolArguments = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('part'),
		text: z.string().min(1),
		fromByte: z.number().int().min(0),
		nextByte: z.number().int().min(1).nullable(),
		totalBytes: z.number().int().min(1),
	}),
	z.strictObject({ kind: z.literal('expired') }),
]);
export type McpToolApproval = z.infer<typeof mcpToolApprovalCard>;

/** The refusals are the whole call's: Central tags them alike for every operation. */
export const mcpToolApprovalReplies = [
	z.strictObject({
		result: z.literal('approvals'),
		approvals: z.array(mcpToolApprovalCard),
		next: uuidV7.nullable(),
	}),
	z.strictObject({ result: z.literal('approval'), approval: mcpToolApprovalCard }),
	z.strictObject({ result: z.literal('toolArguments'), arguments: mcpToolArguments }),
	z.strictObject({
		result: z.literal('refused'),
		reason: z.discriminatedUnion('kind', [
			z.strictObject({ kind: z.literal('notPermitted') }),
			z.strictObject({ kind: z.literal('notFound') }),
			z.strictObject({ kind: z.literal('conflict') }),
			z.strictObject({ kind: z.literal('staleRevision') }),
			z.strictObject({ kind: z.literal('modeNotAvailable') }),
			z.strictObject({ kind: z.literal('invalidBinding') }),
			z.strictObject({ kind: z.literal('alreadyTerminal') }),
			z.strictObject({ kind: z.literal('operationConflict') }),
			z.strictObject({ kind: z.literal('invalidConnectGrant') }),
			z.strictObject({ kind: z.literal('connectGrantUnavailable') }),
			z.strictObject({ kind: z.literal('invalidRequest') }),
			z.strictObject({ kind: z.literal('invalidPosition') }),
		]),
	}),
] as const;

export const mcpToolApprovalCodec = {
	body: z.discriminatedUnion('operation', mcpToolApprovalOps),
	answer: z.discriminatedUnion('result', mcpToolApprovalReplies),
} as const;
