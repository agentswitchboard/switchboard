import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

const uuidV7 = z.uuidv7();
const centralTime = z.iso.datetime({ offset: true });

export const approvalLeaseDurationPresetSchema = z.enum(['1h', '8h', '24h']);
export const approvalLeaseStateSchema = z.enum([
	'pendingActivation',
	'active',
	'expired',
	'revoked',
	'targetEnded',
]);
export const approvalLeaseEndedReasonSchema = z.enum([
	'hardExpiry',
	'routerExpired',
	'revokedByPerson',
	'authorityStandingChanged',
	'targetSessionEnded',
	'routerRunRetired',
]);
export const approvalLeaseTargetSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('topSession'), workspaceId: uuidV7, sessionId: uuidV7 }),
	z.strictObject({ kind: z.literal('workspaceRoot'), workspaceId: uuidV7 }),
]);
export type ApprovalLeaseTarget = z.infer<typeof approvalLeaseTargetSchema>;
export type ApprovalLeaseDurationPreset = z.infer<typeof approvalLeaseDurationPresetSchema>;
export type ApprovalLeaseState = z.infer<typeof approvalLeaseStateSchema>;
export type ApprovalLeaseEndedReason = z.infer<typeof approvalLeaseEndedReasonSchema>;

export const approvalLeaseViewSchema = z.strictObject({
	approvalGrantLeaseId: uuidV7,
	workspaceId: uuidV7,
	target: approvalLeaseTargetSchema,
	issuerPersonId: z.string().min(1),
	durationPreset: approvalLeaseDurationPresetSchema,
	grantedAt: centralTime,
	hardExpiresAt: centralTime,
	state: approvalLeaseStateSchema,
	endedAt: centralTime.nullable(),
	endedReason: approvalLeaseEndedReasonSchema.nullable(),
	armedRunCount: z.number().int().nonnegative(),
});
export type WireApprovalLeaseView = z.infer<typeof approvalLeaseViewSchema>;
const writeRefusals = [
	z.strictObject({ kind: z.literal('notPermitted') }),
	z.strictObject({ kind: z.literal('operationConflict') }),
] as const;
export const grantApprovalLeaseReplySchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('granted'), lease: approvalLeaseViewSchema }),
	z.strictObject({ kind: z.literal('activeLeaseExists'), existingLeaseId: uuidV7 }),
	z.strictObject({ kind: z.literal('targetNotEligible') }),
	...writeRefusals,
]);
export const revokeApprovalLeaseReplySchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('revoked'), lease: approvalLeaseViewSchema }),
	z.strictObject({ kind: z.literal('alreadyEnded'), lease: approvalLeaseViewSchema }),
	z.strictObject({ kind: z.literal('notVisible') }),
	...writeRefusals,
]);
export const listApprovalLeasesReplySchema = z.strictObject({
	kind: z.literal('page'),
	items: z.array(approvalLeaseViewSchema),
	next: uuidV7.nullable(),
});
export type GrantApprovalLeaseReply = z.infer<typeof grantApprovalLeaseReplySchema>;
export type RevokeApprovalLeaseReply = z.infer<typeof revokeApprovalLeaseReplySchema>;
export type ListApprovalLeasesReply = z.infer<typeof listApprovalLeasesReplySchema>;

export const approvalLeaseCalls = {
	grantApprovalLease: {
		body: z.strictObject({
			target: approvalLeaseTargetSchema,
			durationPreset: approvalLeaseDurationPresetSchema,
			operationId: uuidV7,
		}),
		answer: grantApprovalLeaseReplySchema,
	},
	revokeApprovalLease: {
		body: z.strictObject({ approvalGrantLeaseId: uuidV7, operationId: uuidV7 }),
		answer: revokeApprovalLeaseReplySchema,
	},
	listApprovalLeases: {
		body: z.strictObject({
			workspaceId: uuidV7.nullish(),
			includeEnded: z.boolean(),
			cursor: uuidV7.nullish(),
			limit: z.number().int().min(1).max(100),
		}),
		answer: listApprovalLeasesReplySchema,
	},
} as const;
