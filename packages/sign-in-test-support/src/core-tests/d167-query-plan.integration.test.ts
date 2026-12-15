import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { epochMillisecondsSchema } from '../../../sign-in-core/src/contracts/sign-in-platform';
import { createAuthorizationRevisionDeliveryStore } from '../../../sign-in-core/src/storage/authorization-revision-delivery-store';
import { listPendingDeviceCodesForApprover } from '../../../sign-in-core/src/storage/device-code-store';
import { organizationIdSchema } from '../../../sign-in-core/src/storage/models/sign-in-store';
import { createOrganizationMembershipStore } from '../../../sign-in-core/src/storage/organization-membership-store';
import { deviceCode, signInSchema } from '../../../sign-in-core/src/storage/sign-in-schema';

it('bounds device reads and uses clean-start indexes for each hot D1 query on real SQLite', async () => {
	const connection = new Database(':memory:');
	const statements: { query: string; parameters: unknown[] }[] = [];
	const database = drizzle(connection, {
		schema: signInSchema,
		logger: {
			logQuery: (query: string, parameters: unknown[]): void => {
				statements.push({ query, parameters });
			},
		},
	});
	const now = epochMillisecondsSchema.parse(2_208_988_800_000);
	const organizationId = organizationIdSchema.parse('019f0000-0000-7000-8000-00000000d240');
	try {
		migrate(database, {
			migrationsFolder: fileURLToPath(new URL('../../../sign-in-core/drizzle/', import.meta.url)),
		});
		await database.insert(deviceCode).values(
			Array.from({ length: 51 }, (_, index) => ({
				id: `device-${String(index).padStart(2, '0')}`,
				deviceCode: `opaque-device-${String(index)}`,
				userCode: `code-${String(index)}`,
				userId: 'approver',
				organizationId,
				clientId: 'router-client',
				status: 'pending',
				expiresAt: new Date(now + 60_000 + index),
				machineId: `machine-${String(index)}`,
				machineLabel: `Machine ${String(index)}`,
			})),
		);
		statements.length = 0;
		const devices = await listPendingDeviceCodesForApprover({
			openDatabase: () => database,
			organizationId,
			approver: 'approver',
			routerClientId: 'router-client',
			now,
		});
		const revisions = createAuthorizationRevisionDeliveryStore({
			openDatabase: () => database,
			platform: {
				clock: { now: () => now },
				runAtomically: async () => ({ kind: 'failed', reason: 'database-error' }),
			},
		});
		expect((await revisions.readPending({ limit: 50 })).kind).toBe('available');
		expect((await revisions.readPending({ limit: 50, organizationId })).kind).toBe('available');
		const memberships = createOrganizationMembershipStore(() => database);
		expect(
			(
				await memberships.readActiveOrganizationMemberByEmail({
					organizationId,
					email: 'fixture@example.invalid',
				})
			).kind,
		).toBe('available');
		expect((await memberships.readyOrganizationIds()).kind).toBe('available');
		const plans = statements.map(({ query, parameters }) => ({
			query,
			details: z
				.array(z.object({ detail: z.string() }))
				.parse(connection.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...parameters))
				.map((row) => row.detail),
		}));
		expect(plans).toHaveLength(7);
		for (const plan of plans) {
			expect(
				plan.details.filter((detail) => /\bSCAN\b|USE TEMP B-TREE/u.test(detail)),
				plan.query,
			).toEqual([]);
		}
		expect(plans[0]?.details.join(' ')).toContain('deviceCode_approver_pending_idx');
		expect(plans[1]?.details.join(' ')).toContain('organization_pending_revision_idx');
		expect(plans[4]?.details.join(' ')).toContain('person_pending_organization_revision_idx');
		expect(plans[6]?.details.join(' ')).toContain('organization_fleetState_idx');
		expect(devices).toHaveLength(50);
		expect(devices[0]?.userCode).toBe('code-0');
		expect(devices.at(-1)?.userCode).toBe('code-49');
	} finally {
		connection.close();
	}
});
