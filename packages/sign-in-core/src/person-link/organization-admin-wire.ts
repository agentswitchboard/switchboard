import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

const uuidV7 = z.uuidv7();
const organizationWorkspaceState = z.enum(['active', 'archiving', 'archived']);

export const organizationWorkspaceSchema = z.strictObject({
	workspaceId: uuidV7,
	name: z.string(),
	description: z.string(),
	state: organizationWorkspaceState,
});
export type OrganizationWorkspace = z.infer<typeof organizationWorkspaceSchema>;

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
export const organizationAdminCalls = {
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
} as const;
