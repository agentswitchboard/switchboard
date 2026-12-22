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
import {
	organization,
	organizationAuthorizationRevisions as organizationFence,
} from '#sign-in-core/storage/sign-in-schema';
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
		readonly organizationIds?: readonly OrganizationId[] | undefined;
	}) => Promise<SignInStoreResult<readonly OrganizationId[]>>;
	readonly readOrganizationFences: (props?: {
		readonly organizationIds?: readonly OrganizationId[];
	}) => Promise<SignInStoreResult<readonly OrganizationFencePolicyRow[]>>;
}

// Leave room for the update's fixed parameters under D1's 100-parameter limit.
const organizationIdsPerStatement = 80;

function organizationIdBatches(
	ids: readonly OrganizationId[] | undefined,
): (OrganizationId[] | undefined)[] {
	if (ids === undefined) return [undefined];
	const unique = [...new Set(ids)];
	const batches: OrganizationId[][] = [];
	for (let start = 0; start < unique.length; start += organizationIdsPerStatement) {
		batches.push(unique.slice(start, start + organizationIdsPerStatement));
	}
	return batches;
}

/**
 * authorization-fence-mutations.ts owns creation and deletion. Deletion increments the
 * revision in SQL without an expected revision. Each policy update checks the live organization
 * and active fence together, so a racing delete increments again or makes the fence ineligible.
 * Full-fleet updates use one statement. Explicit selections commit all batches together.
 */
export function createOrganizationPolicyDigestStore(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly platform: Pick<SignInPlatform, 'clock' | 'runAtomically'>;
}): OrganizationPolicyDigestStore {
	return {
		async advanceActiveOrganizationFences({
			targetPolicyDigest,
			organizationIds,
		}): Promise<SignInStoreResult<readonly OrganizationId[]>> {
			if (organizationIds?.length === 0) return availableStoreValue([]);
			const updated = await readStoreValue(
				async () => {
					const now = props.platform.clock.now();
					const database = props.openDatabase();
					const inventory = database.select({ id: organization.id }).from(organization);
					const [first, ...rest] = organizationIdBatches(organizationIds).map((batch) =>
						database
							.update(organizationFence)
							.set({
								revision: sql`${organizationFence.revision} + 1`,
								permissionPolicyDigest: targetPolicyDigest,
								nextAttemptAt: now,
								updatedAt: now,
							})
							.where(
								and(
									inArray(organizationFence.id, inventory),
									batch === undefined ? undefined : inArray(organizationFence.id, batch),
									eq(organizationFence.state, 'active'),
									ne(organizationFence.permissionPolicyDigest, targetPolicyDigest),
									lt(organizationFence.revision, Number.MAX_SAFE_INTEGER),
								),
							)
							.returning({ id: organizationFence.id }),
					);
					if (first === undefined) return [];
					if (rest.length === 0) return first;
					const outcome = await props.platform.runAtomically([first, ...rest]);
					if (outcome.kind === 'failed') throw new Error(outcome.reason);
					return outcome.rows.flat();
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
			const result = await readStoreValue(async () => {
				const database = props.openDatabase();
				const rows = await Promise.all(
					organizationIdBatches(ids).map((batch) =>
						database
							.select({
								organizationId: organizationFence.id,
								state: organizationFence.state,
								revision: organizationFence.revision,
								acknowledgedRevision: organizationFence.acknowledgedRevision,
								permissionPolicyDigest: organizationFence.permissionPolicyDigest,
							})
							.from(organizationFence)
							.where(batch === undefined ? undefined : inArray(organizationFence.id, batch))
							.orderBy(asc(organizationFence.id)),
					),
				);
				return rows.flat();
			}, z.array(organizationFencePolicyRowSchema));
			if (
				result.kind === 'store-unavailable' ||
				ids === undefined ||
				ids.length <= organizationIdsPerStatement
			)
				return result;
			return availableStoreValue(
				result.value.toSorted((left, right) =>
					left.organizationId < right.organizationId
						? -1
						: left.organizationId > right.organizationId
							? 1
							: 0,
				),
			);
		},
	};
}
