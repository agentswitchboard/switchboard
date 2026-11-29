import { z } from 'zod';

import type { JointFixture } from '#sign-in-test-support/test-fixtures/b2e/joint-fixture';

/**
 * Central's read-only, complete observation of one organization (codex-router
 * `collaboration-central-core::signin_test_observation`, R-observe): exactly its fields, each
 * read from central's own rows; nothing here is defaulted or derived.
 */
export const centralObservationSchema = z.strictObject({
	complete: z.literal(true),
	/** The stored compact statement exactly as central received it. */
	statement: z.string().nullable(),
	/** Facts central read from those stored bytes (not a verification); expiry may be absent. */
	stamp: z
		.strictObject({
			digest: z.string(),
			keyId: z.string().nullable(),
			expiresAt: z.number().nullable(),
		})
		.nullable(),
	records: z.array(
		z.strictObject({
			kind: z.string(),
			requestId: z.string(),
			targetId: z.string(),
			createdAtMillis: z.number(),
			workspaceId: z.string().optional(),
			allowanceState: z.enum(['active', 'withdrawn']).optional(),
		}),
	),
	organizationFloor: z.strictObject({ revision: z.number(), state: z.string() }).nullable(),
	personFloors: z.array(
		z.strictObject({
			subjectId: z.string(),
			personId: z.string(),
			revision: z.number(),
			state: z.string(),
		}),
	),
	usedRequests: z.array(z.strictObject({ id: z.string() })),
	workspaces: z.array(z.strictObject({ workspaceId: z.string(), name: z.string() })),
	machines: z.array(
		z.strictObject({
			machineId: z.string(),
			state: z.enum(['enrolled', 'revoked']),
			allowedWorkspaces: z.array(z.string()),
			enrollmentGeneration: z.number(),
		}),
	),
	machineApprovals: z.array(
		z.strictObject({
			approvalId: z.string(),
			requestId: z.string(),
			machineId: z.string(),
			state: z.enum(['approved', 'enrolled', 'ended']),
			endReason: z.enum(['lapsed', 'owner', 'superseded', 'idle']).nullable(),
			allowedWorkspaces: z.array(z.string()),
			baseGeneration: z.number(),
			codeExpiresAt: z.string(),
			machineClientId: z.string().nullable(),
			lastGrantAt: z.string().nullable(),
			endedAt: z.string().nullable(),
			createdAt: z.string(),
		}),
	),
});
export type CentralObservation = z.infer<typeof centralObservationSchema>;

/** Central's observation of `organizationId`, parsed strictly. */
export async function observeCentral(
	joint: Pick<JointFixture, 'observe'>,
	organizationId: string,
): Promise<CentralObservation> {
	return centralObservationSchema.parse(await joint.observe(organizationId));
}
