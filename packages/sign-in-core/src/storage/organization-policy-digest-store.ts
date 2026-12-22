import { and, asc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import {
	organizationIdSchema,
	type OrganizationId,
} from '#sign-in-core/storage/models/sign-in-store';
import { organizationAuthorizationRevisions as organizationFence } from '#sign-in-core/storage/sign-in-schema';
import { availableStoreValue, readStoreValue } from '#sign-in-core/storage/store-query-results';

const organizationFencePolicyRowSchema = z.strictObject({
	organizationId: organizationIdSchema,
	state: z.enum(['active', 'stopped', 'deleted']),
	revision: z.int().positive(),
	acknowledgedRevision: z.int().nonnegative(),
	permissionPolicyDigest: z.string(),
});
export type OrganizationFencePolicyRow = Readonly<z.infer<typeof organizationFencePolicyRowSchema>>;
export type OrganizationFencePolicyState = OrganizationFencePolicyRow['state'];

export interface OrganizationPolicyDigestStore {
	readonly advanceActiveOrganizationFences: (props: {
		readonly targetPolicyDigest: string;
		readonly organizationIds: readonly OrganizationId[];
	}) => Promise<SignInStoreResult<readonly OrganizationId[]>>;
	readonly readOrganizationFences: (props?: {
		readonly organizationIds?: readonly OrganizationId[];
	}) => Promise<SignInStoreResult<readonly OrganizationFencePolicyRow[]>>;
}

/**
 * authorization-fence-mutations.ts owns creation and deletion. Deletion increments the
 * revision in SQL without an expected revision. This store advances policy in one conditional
 * update, so a racing delete either increments again or makes the fence ineligible first.
 */
export function createOrganizationPolicyDigestStore(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly platform: Pick<SignInPlatform, 'clock'>;
}): OrganizationPolicyDigestStore {
	return {
		async advanceActiveOrganizationFences({
			targetPolicyDigest,
			organizationIds,
		}): Promise<SignInStoreResult<readonly OrganizationId[]>> {
			if (organizationIds.length === 0) return availableStoreValue([]);
			const updated = await readStoreValue(
				async () => {
					const now = props.platform.clock.now();
					return props
						.openDatabase()
						.update(organizationFence)
						.set({
							revision: sql`${organizationFence.revision} + 1`,
							permissionPolicyDigest: targetPolicyDigest,
							nextAttemptAt: now,
							updatedAt: now,
						})
						.where(
							and(
								inArray(organizationFence.id, [...organizationIds]),
								eq(organizationFence.state, 'active'),
								ne(organizationFence.permissionPolicyDigest, targetPolicyDigest),
								lt(organizationFence.revision, Number.MAX_SAFE_INTEGER),
							),
						)
						.returning({ id: organizationFence.id });
				},
				z.array(z.strictObject({ id: organizationIdSchema })),
			);
			if (updated.kind === 'store-unavailable') return updated;
			return availableStoreValue(updated.value.map(({ id }) => id).toSorted());
		},
		async readOrganizationFences(
			options,
		): Promise<SignInStoreResult<readonly OrganizationFencePolicyRow[]>> {
			const ids = options?.organizationIds;
			if (ids?.length === 0) return availableStoreValue([]);
			return readStoreValue(
				async () =>
					props
						.openDatabase()
						.select({
							organizationId: organizationFence.id,
							state: organizationFence.state,
							revision: organizationFence.revision,
							acknowledgedRevision: organizationFence.acknowledgedRevision,
							permissionPolicyDigest: organizationFence.permissionPolicyDigest,
						})
						.from(organizationFence)
						.where(ids === undefined ? undefined : inArray(organizationFence.id, [...ids]))
						.orderBy(asc(organizationFence.id)),
				z.array(organizationFencePolicyRowSchema),
			);
		},
	};
}
