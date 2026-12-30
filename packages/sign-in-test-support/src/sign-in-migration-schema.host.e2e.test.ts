import { expect, it } from 'vitest';
import { z } from 'zod';

import { expectedDeviceCodeAfterUpgrade } from '#sign-in-test-support/storage-cases/device-code-upgrade-case';
import { createStorageTestHost } from '#sign-in-test-support/storage-cases/dual-storage-test-host';
import {
	schemaReadbackSchema,
	type SchemaReadback,
} from '#sign-in-test-support/storage-cases/schema-readback';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	expectedServiceTables,
	organizationColumnExpectations,
	retiredAdmissionTables,
} from '#sign-in-test-support/test-fixtures/organization-schema-expectations';

useControlledSignInClock();
const serviceNames = new Set<string>(expectedServiceTables);
function requireTable(snapshot: SchemaReadback, name: string): SchemaReadback['tables'][number] {
	const table = snapshot.tables.find((candidate) => candidate.name === name);
	if (table === undefined) throw new Error('Migrated table is absent: ' + name);
	return table;
}
function assertApprovedOrganizationSchema(snapshot: SchemaReadback): void {
	expect(
		snapshot.tables.filter((table) => serviceNames.has(table.name)).map((table) => table.name),
	).toEqual([...expectedServiceTables]);
	for (const [name, columns] of Object.entries(organizationColumnExpectations)) {
		const table = requireTable(snapshot, name);
		expect(
			table.columns.map((column) => [
				column.name,
				column.type.toUpperCase(),
				column.notNull,
				column.primaryKey,
			]),
		).toEqual(columns);
		for (const column of table.columns) {
			const expectedDefault =
				name === 'twoFactor' && column.name === 'verified'
					? 'true'
					: name === 'twoFactor' && column.name === 'failedVerificationCount'
						? '0'
						: name === 'organization' && column.name === 'fleetState'
							? "'settingUp'"
							: name === 'member' && column.name === 'role'
								? "'member'"
								: name === 'invitation' && column.name === 'status'
									? "'pending'"
									: column.name === 'acknowledged_revision' ||
										  column.name === 'fleetStampUnansweredTries' ||
										  column.name === 'fleetStampRefusedTries'
										? '0'
										: null;
			expect(column.defaultValue).toBe(expectedDefault);
		}
	}
	for (const retired of retiredAdmissionTables)
		expect(snapshot.tables.some((table) => table.name === retired)).toBe(false);
	for (const [name, columns] of [
		['member', ['organizationId', 'userId']],
		['twoFactor', ['userId']],
		['invitation', ['organizationId', 'inviterId']],
	] as const) {
		expect(
			requireTable(snapshot, name)
				.foreignKeys.map(({ table, from, to, onDelete, onUpdate }) => ({
					table,
					from,
					to,
					onDelete,
					onUpdate,
				}))
				.toSorted((left, right) => left.from.localeCompare(right.from)),
		).toEqual(
			columns
				.map((from) => ({
					table: from === 'organizationId' ? 'organization' : 'user',
					from,
					to: 'id',
					onDelete: 'CASCADE',
					onUpdate: 'NO ACTION',
				}))
				.toSorted((left, right) => left.from.localeCompare(right.from)),
		);
	}
	expect(requireTable(snapshot, 'sign_in_audit').foreignKeys).toEqual([]);
	for (const [table, name, column] of [
		['member', 'member_userId_idx', 'userId'],
		['twoFactor', 'twoFactor_userId_idx', 'userId'],
		['twoFactor', 'twoFactor_secret_idx', 'secret'],
		['member', 'member_organizationId_idx', 'organizationId'],
		['invitation', 'invitation_email_idx', 'email'],
		['invitation', 'invitation_organizationId_idx', 'organizationId'],
		['sign_in_audit', 'sign_in_audit_organization_id', 'organization_id'],
		['sign_in_audit', 'sign_in_audit_request_id', 'request_id'],
	]) {
		if (table === undefined || name === undefined || column === undefined)
			throw new Error('Invalid index fixture');
		expect(requireTable(snapshot, table).indexes.find((index) => index.name === name)).toEqual({
			name,
			unique: 0,
			origin: 'c',
			partial: 0,
			columns: [column],
		});
	}
	// SQLite names ordinary index columns and returns null for an indexed expression.
	expect(
		requireTable(snapshot, 'user').indexes.find((index) => index.name === 'user_lower_email_uidx'),
	).toEqual({ name: 'user_lower_email_uidx', unique: 1, origin: 'c', partial: 0, columns: [null] });
	expect(snapshot.entries.find((entry) => entry.name === 'user_lower_email_uidx')?.sql).toBe(
		'CREATE UNIQUE INDEX `user_lower_email_uidx` ON `user` (lower(`email`))',
	);
	const cli = requireTable(snapshot, 'personCliDeviceCode');
	expect(cli.foreignKeys).toEqual([]);
	expect(cli.indexes.filter((index) => index.origin === 'c')).toEqual([
		{
			name: 'personCliDeviceCode_deviceCode_uidx',
			columns: ['deviceCode'],
			unique: 1,
			origin: 'c',
			partial: 0,
		},
		{
			name: 'personCliDeviceCode_org_status_expires_idx',
			columns: ['organizationId', 'status', 'expiresAt'],
			unique: 0,
			origin: 'c',
			partial: 0,
		},
		{
			name: 'personCliDeviceCode_userCode_uidx',
			columns: ['userCode'],
			unique: 1,
			origin: 'c',
			partial: 0,
		},
	]);
	const cliLogin = requireTable(snapshot, 'person_cli_login');
	expect(
		cliLogin.foreignKeys
			.map(({ table, from, to, onDelete }) => ({ table, from, to, onDelete }))
			.toSorted((left, right) => left.from.localeCompare(right.from)),
	).toEqual([
		{ table: 'oauthClient', from: 'client_id', to: 'clientId', onDelete: 'CASCADE' },
		{ table: 'user', from: 'user_id', to: 'id', onDelete: 'CASCADE' },
	]);
	expect(
		cliLogin.indexes
			.filter((index) => index.origin === 'c')
			.map(({ name, columns, unique, partial }) => ({ name, columns, unique, partial })),
	).toEqual([
		{
			name: 'person_cli_login_approving_session_idx',
			columns: ['user_id', 'approving_session_id', 'dpop_jkt'],
			unique: 0,
			partial: 0,
		},
		{
			name: 'person_cli_login_source_device_code_uidx',
			columns: ['source_device_code_id'],
			unique: 1,
			partial: 1,
		},
		{
			name: 'person_cli_login_user_org_idx',
			columns: ['user_id', 'organization_id'],
			unique: 0,
			partial: 0,
		},
		{
			name: 'person_cli_login_user_revoked_idx',
			columns: ['user_id', 'revoked_at'],
			unique: 0,
			partial: 0,
		},
	]);
	expect(
		requireTable(snapshot, 'oauthRefreshToken')
			.columns.slice(-2)
			.map(({ name, type, defaultValue }) => ({ name, type, defaultValue })),
	).toEqual([
		{ name: 'chain_id', type: 'TEXT', defaultValue: null },
		{ name: 'legacy_adoption_state', type: 'TEXT', defaultValue: "'pending'" },
	]);
	expect(
		snapshot.entries.find((entry) => entry.name === 'oauthRefreshToken_legacy_adoption_pending_idx')
			?.sql,
	).toBe(
		"CREATE INDEX `oauthRefreshToken_legacy_adoption_pending_idx` ON `oauthRefreshToken` (`legacy_adoption_state`) WHERE `legacy_adoption_state` = 'pending'",
	);
	const device = requireTable(snapshot, 'deviceCode');
	expect(device.columns.map((column) => column.name)).toEqual([
		'id',
		'deviceCode',
		'userCode',
		'userId',
		'expiresAt',
		'status',
		'lastPolledAt',
		'pollingInterval',
		'clientId',
		'scope',
		'resources',
		'oauthClientId',
		'machineId',
		'machineLabel',
		'organizationId',
		'enrollmentId',
		'decisionClaim',
	]);
	expect(device.foreignKeys).toEqual([]);
	for (const name of ['machineId', 'machineLabel', 'organizationId'])
		expect(device.columns.find((column) => column.name === name)?.notNull).toBe(1);
	for (const name of ['enrollmentId', 'userId', 'decisionClaim'])
		expect(device.columns.find((column) => column.name === name)?.notNull).toBe(0);
	expect(requireTable(snapshot, 'session').columns.map((column) => column.name)).toEqual([
		'id',
		'expiresAt',
		'token',
		'createdAt',
		'updatedAt',
		'ipAddress',
		'userAgent',
		'userId',
		'activeOrganizationId',
		'secondFactorAt',
		'secondFactorMethod',
	]);
	expect(requireTable(snapshot, 'user').columns.map((column) => column.name)).toEqual([
		'id',
		'name',
		'email',
		'emailVerified',
		'image',
		'createdAt',
		'updatedAt',
		'twoFactorEnabled',
		'secondFactorSetAt',
	]);
	expect(
		requireTable(snapshot, 'user').columns.find((column) => column.name === 'twoFactorEnabled')
			?.defaultValue,
	).toBe('false');
	expect(requireTable(snapshot, 'twoFactor')).toBeDefined();
}

it('Wrangler D1 migrations and the Drizzle SQLite migrator install the same approved service schema', async () => {
	const snapshots = await Promise.all(
		(['d1-workerd', 'better-sqlite3'] as const).map(async (leg) => {
			const host = await createStorageTestHost(leg);
			try {
				const snapshot = schemaReadbackSchema.parse(
					await host.runCommand({
						kind: 'schema-readback',
						details: leg === 'd1-workerd' ? 'catalog' : 'metadata',
					}),
				);
				expect(
					snapshot.entries
						.filter(
							(entry) =>
								entry.type === 'trigger' &&
								['deviceCode', 'personCliDeviceCode'].includes(entry.table),
						)
						.map((entry) => entry.name),
				).toEqual([
					'deviceCode_unique_userCode_insert',
					'deviceCode_unique_userCode_update',
					'personCliDeviceCode_unique_userCode_insert',
					'personCliDeviceCode_unique_userCode_update',
				]);
				expect(await host.runCommand({ kind: 'device-code-constraints' })).toEqual([
					true,
					true,
					true,
					true,
				]);
				const metadataNames = snapshot.tables
					.filter((table) => !serviceNames.has(table.name))
					.map((table) => table.name);
				expect(metadataNames).toEqual(
					leg === 'd1-workerd' ? ['d1_migrations', 'sqlite_sequence'] : ['__drizzle_migrations'],
				);
				expect(
					snapshot.tables
						.filter((table) => serviceNames.has(table.name))
						.map((table) => table.name),
				).toEqual([...expectedServiceTables]);
				if (leg === 'better-sqlite3') assertApprovedOrganizationSchema(snapshot);
				return snapshot.entries.filter((entry) => serviceNames.has(entry.table));
			} finally {
				await host.close();
			}
		}),
	);
	expect(snapshots[0]).toEqual(snapshots[1]);
});

it.each(['d1-workerd', 'better-sqlite3'] as const)(
	'preserves a populated 0004 device code through migration 0005 on %s',
	async (leg): Promise<void> => {
		const host = await createStorageTestHost(leg, 'before-machine-login');
		try {
			expect(await host.runCommand({ kind: 'seed-device-code-0004' })).toEqual({ seeded: true });
			await host.upgrade();
			expect(await host.runCommand({ kind: 'read-device-code-0005' })).toEqual(
				expectedDeviceCodeAfterUpgrade,
			);
		} finally {
			await host.close();
		}
	},
);

it.each(['d1-workerd', 'better-sqlite3'] as const)(
	'upgrades only the matching 0007 fleet CLI grants and accepts bootstrap and device start on %s',
	async (leg): Promise<void> => {
		const host = await createStorageTestHost(leg, 'before-cli-device-login');
		try {
			const clients = z.array(z.looseObject({ clientId: z.string(), grantTypes: z.string() }));
			const before = clients.parse(await host.runCommand({ kind: 'seed-clients-0007' }));
			expect(before).toHaveLength(11);
			expect(before).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						clientId: 'owner-fleet-cli-local',
						disabled: false,
						grantTypes: '["authorization_code","refresh_token"]',
					}),
					expect.objectContaining({ clientId: 'disabled-fleet', disabled: true }),
					expect.objectContaining({ clientId: 'admin-page-local' }),
					expect.objectContaining({ grantTypes: '["refresh_token"]' }),
					expect.objectContaining({ clientId: 'web-client' }),
				]),
			);

			await host.upgrade();

			const after = clients.parse(await host.runCommand({ kind: 'read-clients-0008' }));
			expect(after).toStrictEqual(
				before.map((client) =>
					client.clientId === 'owner-fleet-cli-local' || client.clientId === 'disabled-fleet'
						? {
								...client,
								grantTypes:
									'["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:device_code"]',
							}
						: client,
				),
			);
			expect(await host.runCommand({ kind: 'exercise-upgraded-fleet-client' })).toEqual({
				bootstrapStatus: 200,
				complete: true,
				startStatus: 200,
				issued: true,
			});
		} finally {
			await host.close();
		}
	},
);
