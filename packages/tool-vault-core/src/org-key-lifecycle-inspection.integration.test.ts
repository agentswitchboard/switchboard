import { expect, it } from 'vitest';

import {
	currentKey,
	inspect,
	withFixture,
	writeSecret,
} from '#tool-vault-core/org-key-lifecycle-test-fixture';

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
