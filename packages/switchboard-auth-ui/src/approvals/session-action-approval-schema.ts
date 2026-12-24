import { z } from 'zod';

import { ACCOUNT_HARNESS_KINDS } from '../shared/harness-labels';

z.config({ jitless: true });

const accountHarnessKindSchema = z.enum(ACCOUNT_HARNESS_KINDS);
const fullAccessDisplayFields = {
	harness: accountHarnessKindSchema.exactOptional(),
	profileLabel: z.string().min(1).exactOptional(),
	credentialClass: z.enum(['personal', 'orgCommercial']).exactOptional(),
	cwd: z.string().min(1).exactOptional(),
	yoloModeLabel: z.string().min(1).exactOptional(),
};
const sessionActionApprovalStatusSchema = z.enum([
	'waiting',
	'approved',
	'declined',
	'expired',
	'withdrawn',
	'superseded',
]);

const sessionActionApprovalSubjectSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('sessionAdmission'),
		agentSessionId: z.string().min(1),
		harness: accountHarnessKindSchema,
	}),
	z.strictObject({
		kind: z.literal('sessionFullAccess'),
		target: z.discriminatedUnion('kind', [
			z.strictObject({
				kind: z.literal('createSession'),
				endpointId: z.string().min(1),
				operationId: z.string().min(1),
				mode: z.string().min(1),
				...fullAccessDisplayFields,
			}),
			z.strictObject({
				kind: z.literal('elevateSession'),
				centralSessionId: z.string().min(1),
				agentSessionId: z.string().min(1),
				mode: z.string().min(1),
				...fullAccessDisplayFields,
			}),
		]),
		requestedBySessionId: z.string().min(1).nullable(),
		note: z.string().min(1).nullable(),
	}),
]);

export const sessionActionApprovalCardRecordSchema = z.strictObject({
	kind: z.literal('sessionAction'),
	requestId: z.string().min(1),
	workspaceId: z.string().min(1),
	workspace: z.string().min(1),
	machineId: z.string().min(1).exactOptional(),
	machineLabel: z.string().min(1),
	status: sessionActionApprovalStatusSchema,
	subject: sessionActionApprovalSubjectSchema,
	expiresLabel: z.string(),
	decidedAt: z.iso.datetime({ offset: true }).nullable(),
	consumedAt: z.iso.datetime({ offset: true }).nullable(),
});

export type SessionActionApprovalCardRecord = z.infer<typeof sessionActionApprovalCardRecordSchema>;
export type SessionActionApprovalDecision = 'approve' | 'decline';
