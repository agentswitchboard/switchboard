import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';

import { createFirstPartyWebFixture } from '#sign-in-test-support/core-tests/first-party-web-fixture';
import { storageCaseTime } from '#sign-in-test-support/storage-cases/storage-case-context';

import { fleetPermissionPolicyDigest } from '../../../sign-in-core/src/organizations/fleet-permission-policy-digest';
import { organizationAuthorizationRevisions } from '../../../sign-in-core/src/storage/sign-in-schema';

const invalidRow = { kind: 'store-unavailable', reason: 'row-unparseable' };

it.each(['revision delivery', 'person-fleet snapshot'] as const)(
	'%s rejects a SQLite fence containing a legacy 64-hex permission policy digest',
	async (reader: 'revision delivery' | 'person-fleet snapshot'): Promise<void> => {
		const fixture = await createFirstPartyWebFixture();
		try {
			const { database, configuration, sub, sid } = fixture;
			const [organizationId] = configuration.configuration.organizationIds;
			if (organizationId === undefined) throw new Error('Missing fixture organization');
			await database.insert(organizationAuthorizationRevisions).values({
				id: organizationId,
				revision: 1,
				state: 'active',
				permissionPolicyDigest: fleetPermissionPolicyDigest,
				nextAttemptAt: storageCaseTime,
				createdAt: storageCaseTime,
				updatedAt: storageCaseTime,
			});
			const { revisionDelivery, authorizations } = configuration.store;
			const pending = { kind: 'due', organizationId, limit: 1 } as const;
			const fence = { permissionPolicyDigest: fleetPermissionPolicyDigest };
			if (reader === 'revision delivery') {
				await expect(revisionDelivery.readOrganization(organizationId)).resolves.toMatchObject({
					kind: 'available',
					value: fence,
				});
				await expect(revisionDelivery.readPending(pending)).resolves.toMatchObject({
					kind: 'available',
					value: { organizations: [fence] },
				});
			} else {
				await expect(authorizations.readPersonFleetSnapshot(sub, sid)).resolves.toMatchObject({
					kind: 'available',
					value: { organizationFence: fence },
				});
			}

			await database
				.update(organizationAuthorizationRevisions)
				.set({ permissionPolicyDigest: 'a'.repeat(64) })
				.where(eq(organizationAuthorizationRevisions.id, organizationId));

			if (reader === 'revision delivery') {
				await expect(revisionDelivery.readOrganization(organizationId)).resolves.toEqual(
					invalidRow,
				);
				await expect(revisionDelivery.readPending(pending)).resolves.toEqual(invalidRow);
			} else {
				await expect(authorizations.readPersonFleetSnapshot(sub, sid)).resolves.toEqual(invalidRow);
			}
		} finally {
			fixture.close();
		}
	},
);
