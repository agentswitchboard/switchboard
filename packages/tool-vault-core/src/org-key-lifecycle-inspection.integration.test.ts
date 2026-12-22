import { expect, it } from 'vitest';

import { openNodeVaultSqliteDatabase } from '#tool-vault-core/node-sqlite/node-vault-sqlite-database';
import {
	currentKey,
	inspect,
	withFixture,
	writeSecret,
} from '#tool-vault-core/org-key-lifecycle-test-fixture';
import { createOrgVaultSession } from '#tool-vault-core/vault-org-session';
import { vaultCredentialsV2 } from '#tool-vault-core/vault-sqlite-v2-schema';
import {
	orgA,
	accountLinear,
	syntheticRootKeyRing,
	vaultEnvironment,
} from '#tool-vault-core/vault-store-test-fixture';

it.each(['metadata', 'credential', 'client', 'pkce'] as const)(
	'refuses an empty key catalog with retained %s',
	async (retained) => {
		await withFixture(async (ctx) => {
			expect(inspect(ctx)).toEqual({ state: 'uninitialized' });
			if (retained === 'metadata') await currentKey(ctx);
			else {
				await writeSecret(ctx, retained);
				ctx.connection.exec('DELETE FROM vault_org_metadata');
			}
			ctx.connection.exec('DELETE FROM org_encryption_keys');
			expect(inspect(ctx)).toEqual({ state: 'inconsistent', reason: 'missing_key_catalog' });
		});
	},
);

it.each(['sealed_client_secret_env', 'kek_generation'])(
	'refuses a partial client envelope missing %s',
	async (column) => {
		await withFixture(async (ctx) => {
			await writeSecret(ctx, 'client');
			ctx.connection.exec('DELETE FROM vault_org_metadata; DELETE FROM org_encryption_keys');
			ctx.connection.exec('UPDATE vault_oauth_clients SET ' + column + ' = NULL');
			expect(inspect(ctx)).toEqual({ state: 'inconsistent', reason: 'missing_key_catalog' });
			ctx.connection.exec(
				'UPDATE vault_oauth_clients SET sealed_client_secret_env = NULL, kek_generation = NULL',
			);
			expect(inspect(ctx)).toEqual({ state: 'uninitialized' });
		});
	},
);

it('refuses keys with no owner metadata', async () => {
	await withFixture(async (ctx) => {
		await currentKey(ctx);
		ctx.connection.exec('DELETE FROM vault_org_metadata');
		expect(inspect(ctx)).toEqual({ state: 'inconsistent', reason: 'missing_owner_metadata' });
	});
});

it('keeps a disconnect tombstone uninitialized before the first secret write', () => {
	const db = openNodeVaultSqliteDatabase({ filePath: ':memory:' });
	try {
		const { store } = createOrgVaultSession({
			orgId: orgA,
			vaultEnvironment,
			rootKeyRing: syntheticRootKeyRing(1),
			transactions: db.transactions,
		});
		expect(
			store.purgeCredential({
				accountId: accountLinear,
				disconnectGeneration: 2,
				nowMs: 2_000_000,
			}),
		).toBe('purged');
		expect(db.database.select().from(vaultCredentialsV2).all()).toMatchObject([
			{
				accountId: accountLinear,
				accountGeneration: 2,
				sealedCredentialEnv: null,
				kekGeneration: null,
			},
		]);
		expect(store.inspectOrgKeyLifecycle()).toEqual({ state: 'uninitialized' });
	} finally {
		db.close();
	}
});

it.each(['sealed_credential_env', 'kek_generation'])(
	'refuses an orphan credential missing only %s',
	async (column) => {
		await withFixture(async (ctx) => {
			await writeSecret(ctx, 'credential');
			ctx.connection.exec('DELETE FROM vault_org_metadata; DELETE FROM org_encryption_keys');
			ctx.connection.exec('UPDATE vault_credentials SET ' + column + ' = NULL');
			expect(inspect(ctx)).toEqual({ state: 'inconsistent', reason: 'missing_key_catalog' });
		});
	},
);
