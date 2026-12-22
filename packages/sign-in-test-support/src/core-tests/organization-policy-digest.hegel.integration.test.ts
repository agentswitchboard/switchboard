import { fileURLToPath } from 'node:url';

import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import Database from 'better-sqlite3';
import { eq, sql } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it } from 'vitest';

import { epochMillisecondsSchema } from '../../../sign-in-core/src/contracts/sign-in-platform';
import { fleetPermissionPolicyDigest as target } from '../../../sign-in-core/src/organizations/fleet-permission-policy-digest';
import {
	runOrganizationPolicyDigestAdvancement as advance,
	verifyOrganizationPolicyDigestCompleteness as audit,
	type OrganizationPolicyDigestAdvancementDependencies,
} from '../../../sign-in-core/src/organizations/organization-policy-digest-advancement';
import {
	organizationIdSchema,
	type OrganizationId,
} from '../../../sign-in-core/src/storage/models/sign-in-store';
import { createOrganizationMembershipStore } from '../../../sign-in-core/src/storage/organization-membership-store';
import {
	createOrganizationPolicyDigestStore,
	type OrganizationFencePolicyState,
} from '../../../sign-in-core/src/storage/organization-policy-digest-store';
import {
	organization,
	organizationAuthorizationRevisions as fence,
	signInSchema,
} from '../../../sign-in-core/src/storage/sign-in-schema';

const now = epochMillisecondsSchema.parse(2_208_988_800_000);
const oldDigest = 'a'.repeat(64);
const hegelSettings = {
	testCases: 40,
	seed: 20261222,
	derandomize: true,
	database: hegel.Database.disabled,
};

function org(index: number): OrganizationId {
	return organizationIdSchema.parse(`01900000-0000-7000-8000-${String(index).padStart(12, '0')}`);
}

function storedFence(
	index: number,
	state: OrganizationFencePolicyState = 'active',
	digest = oldDigest,
): typeof fence.$inferInsert {
	return {
		id: org(index),
		state,
		permissionPolicyDigest: digest,
		revision: 1,
		acknowledgedRevision: 1,
		acknowledgedAt: 10,
		createdAt: 1,
		updatedAt: 10,
		nextAttemptAt: 50,
	};
}

function migratedDatabase(connection: Database.Database): {
	readonly db: BetterSQLite3Database<typeof signInSchema>;
	readonly policyDigests: ReturnType<typeof createOrganizationPolicyDigestStore>;
	readonly organizations: ReturnType<typeof createOrganizationMembershipStore>;
	readonly snapshot: () => (typeof fence.$inferSelect)[];
} {
	const db = drizzle(connection, { schema: signInSchema });
	migrate(db, {
		migrationsFolder: fileURLToPath(new URL('../../../sign-in-core/drizzle/', import.meta.url)),
	});
	const openDatabase = (): BetterSQLite3Database<typeof signInSchema> => db;
	const policyDigests = createOrganizationPolicyDigestStore({
		openDatabase,
		platform: { clock: { now: () => now } },
	});
	const organizations = createOrganizationMembershipStore({
		openDatabase,
		platform: {
			runAtomically: async () => {
				throw new Error('Inventory must only read');
			},
		},
	});
	const snapshot = (): (typeof fence.$inferSelect)[] =>
		db.select().from(fence).orderBy(fence.id).all();
	return { db, policyDigests, organizations, snapshot };
}

it('changes only selected mismatched active fences below the revision limit and schedules them in one statement', async () => {
	const connection = new Database(':memory:');
	try {
		const { db, policyDigests, snapshot } = migratedDatabase(connection);
		db.insert(fence)
			.values([
				storedFence(7),
				storedFence(6),
				storedFence(5, 'deleted'),
				storedFence(4, 'stopped'),
				{ ...storedFence(3), revision: Number.MAX_SAFE_INTEGER },
				storedFence(2, 'active', target),
				storedFence(1),
			])
			.run();
		const before = snapshot();
		const selection = { organizationIds: [6, 5, 4, 3, 2, 1].map(org), targetPolicyDigest: target };
		expect(await policyDigests.advanceActiveOrganizationFences(selection)).toEqual({
			kind: 'available',
			value: [org(1), org(6)],
		});
		const expected = before.map((row) =>
			row.id === org(1) || row.id === org(6)
				? {
						...row,
						revision: 2,
						nextAttemptAt: now,
						updatedAt: now,
						permissionPolicyDigest: target,
					}
				: row,
		);
		expect(snapshot()).toEqual(expected);
		expect(await policyDigests.advanceActiveOrganizationFences(selection)).toEqual({
			kind: 'available',
			value: [],
		});
		expect(snapshot()).toEqual(expected);
		expect(
			await policyDigests.readOrganizationFences({ organizationIds: [org(6), org(1)] }),
		).toEqual({
			kind: 'available',
			value: [1, 6].map((index) => ({
				organizationId: org(index),
				state: 'active',
				permissionPolicyDigest: target,
				revision: 2,
				acknowledgedRevision: 1,
			})),
		});
	} finally {
		connection.close();
	}
});

it('skips storage for an empty selection and reports unavailable storage for a nonempty operation', async () => {
	const policyDigests = createOrganizationPolicyDigestStore({
		openDatabase: () => {
			throw new Error('offline');
		},
		platform: { clock: { now: () => now } },
	});
	const empty = { kind: 'available', value: [] };
	expect(await policyDigests.readOrganizationFences({ organizationIds: [] })).toEqual(empty);
	expect(
		await policyDigests.advanceActiveOrganizationFences({
			organizationIds: [],
			targetPolicyDigest: target,
		}),
	).toEqual(empty);
	const failure = { kind: 'store-unavailable', reason: 'database-error' };
	expect(await policyDigests.readOrganizationFences()).toEqual(failure);
	expect(
		await policyDigests.advanceActiveOrganizationFences({
			organizationIds: [org(1)],
			targetPolicyDigest: target,
		}),
	).toEqual(failure);
});

const fleetGenerator = generators.arrays(
	generators.record({
		state: generators.sampledFrom(['active', 'stopped', 'deleted', 'missing'] as const),
		fleetState: generators.sampledFrom(['settingUp', 'ready'] as const),
		current: generators.booleans(),
		fail: generators.booleans(),
	}),
	{ minSize: 1, maxSize: 12 },
);

it('preserves terminal and orphan rows and converges after partial delivery without double bumps', async () => {
	await hegel.testAsync(async (tc) => {
		const generated = tc.draw(fleetGenerator);
		// Every case includes a lost delivery, a successful one and an orphan outside the inventory.
		const ready = { state: 'active', fleetState: 'ready', current: false, fail: false } as const;
		const fleet = [{ ...ready, fail: true }, ready, ...generated].map((entry, index) => ({
			...entry,
			index,
			id: org(index),
		}));
		const connection = new Database(':memory:');
		try {
			const { db, policyDigests, organizations, snapshot } = migratedDatabase(connection);
			db.insert(organization)
				.values(
					fleet.map(({ id, fleetState }) => ({
						id,
						name: id,
						slug: id,
						createdAt: new Date(now),
						fleetState,
					})),
				)
				.run();
			const orphanId = org(fleet.length);
			db.insert(fence)
				.values([
					storedFence(fleet.length),
					...fleet.flatMap(({ index, state, current }) =>
						state === 'missing' ? [] : [storedFence(index, state, current ? target : oldDigest)],
					),
				])
				.run();
			const before = snapshot();
			let recovered = false;
			const attempts: OrganizationId[] = [];
			const deps: OrganizationPolicyDigestAdvancementDependencies = {
				organizations,
				policyDigests,
				loadedPolicyDigest: target,
				prepareOrganizationFleetCall: async (id) => {
					attempts.push(id);
					if (!recovered && fleet.some((entry) => entry.id === id && entry.fail))
						throw new Error('delivery lost');
					db.update(fence)
						.set({ acknowledgedRevision: sql`${fence.revision}` })
						.where(eq(fence.id, id))
						.run();
					return {
						kind: 'ready',
						renewal: { kind: 'current' },
						revisions: { kind: 'delivered', acknowledged: 1, deferred: 0, discrepancies: 0 },
					};
				},
			};
			const changed = fleet.filter((entry) => entry.state === 'active' && !entry.current);
			const pending = changed.filter((entry) => entry.fleetState === 'ready');
			const retry = pending.filter((entry) => entry.fail).map(({ id }) => id);
			const first = await advance(deps);
			expect(first.advancedOrganizationIds).toEqual(changed.map(({ id }) => id));
			expect(first.stillPendingOrganizationIds).toEqual(retry);
			expect(attempts).toEqual(pending.map(({ id }) => id));
			const afterFirst = snapshot();
			recovered = true;
			attempts.length = 0;
			expect(await advance(deps)).toMatchObject({
				advancedOrganizationIds: [],
				drainedOrganizationIds: retry,
				failed: [],
			});
			expect(attempts).toEqual(retry);
			const settled = snapshot();
			expect(await advance(deps)).toMatchObject({
				advancedOrganizationIds: [],
				drainedOrganizationIds: [],
				stillPendingOrganizationIds: [],
				failed: [],
			});
			const active = fleet.filter((entry) => entry.state === 'active');
			const readyCount = active.filter((entry) => entry.fleetState === 'ready').length;
			expect(await audit(deps)).toEqual({
				targetPolicyDigest: target,
				totalActiveOrganizations: active.length,
				totalReadyOrganizations: readyCount,
				matchingAndAcknowledged: readyCount,
				orphanActiveFenceOrganizationIds: [orphanId],
				missingFenceOrganizationIds: fleet
					.filter((entry) => entry.state === 'missing')
					.map(({ id }) => id),
				settingUpOrganizationIds: active
					.filter((entry) => entry.fleetState === 'settingUp')
					.map(({ id }) => id),
				unacknowledgedReadyOrganizationIds: [],
				mismatchedDigestOrganizationIds: [],
			});
			expect(attempts).toEqual(retry);
			expect(snapshot()).toEqual(settled);
			for (const rows of [afterFirst, settled]) {
				expect(rows).toHaveLength(before.length);
				for (const [index, row] of before.entries()) {
					if (
						row.state !== 'active' ||
						row.id === orphanId ||
						row.permissionPolicyDigest === target
					)
						expect(rows[index]).toEqual(row);
					else
						expect(rows[index]).toMatchObject({
							id: row.id,
							revision: row.revision + 1,
							permissionPolicyDigest: target,
						});
				}
			}
		} finally {
			connection.close();
		}
	}, hegelSettings);
});
