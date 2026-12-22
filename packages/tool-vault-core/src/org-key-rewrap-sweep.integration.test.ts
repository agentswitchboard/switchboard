import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { LocalKeyRingRootWrapper } from '#tool-vault-core/local-key-ring-root-wrapper';
import {
	openNodeVaultSqliteDatabase,
	type NodeVaultSqliteDatabase,
} from '#tool-vault-core/node-sqlite/node-vault-sqlite-database';
import { createOrgVaultSession, type OrgVaultSession } from '#tool-vault-core/vault-org-session';
import { vaultOAuthClientsV2 as clients } from '#tool-vault-core/vault-sqlite-v2-schema';
import {
	consumeFirstCeremony,
	credentialMaterial,
	firstCeremony,
	orgA,
	secretClient,
	syntheticRootKeyRing,
	syntheticUuidV7 as uuid,
	vaultEnvironment,
} from '#tool-vault-core/vault-store-test-fixture';

const { nowMs, ceremonyId } = firstCeremony;
const rootKeyRing = syntheticRootKeyRing(1);
const options = { orgId: orgA, rootKeyRing, vaultEnvironment };
let db: NodeVaultSqliteDatabase;
let session: OrgVaultSession;
beforeEach(() => {
	db = openNodeVaultSqliteDatabase({ filePath: ':memory:' });
	session = createOrgVaultSession({ ...options, transactions: db.transactions });
});
afterEach(() => {
	vi.restoreAllMocks();
	db.close();
});

it('advances past two unreadable clients while retaining the global retirement blocker', async () => {
	const { store } = session;
	const inputs = [4, 2, 3, 1].map((id) => ({
		...secretClient,
		clientConfigId: uuid(id),
		connectorId: uuid(10 + id),
		clientSecret: `synthetic-${id}`,
	}));
	await Promise.all(
		inputs.map(async (client) =>
			expect(await store.saveOAuthClient({ client, nowMs })).toEqual({ ok: true }),
		),
	);
	db.database
		.update(clients)
		.set({ sealedClientSecretEnv: new Uint8Array([0]) })
		.where(inArray(clients.clientConfigId, [uuid(1), uuid(2)]))
		.run();
	expect(await store.rotateOrgKey({ nowMs, expectedActiveGeneration: 1 })).toEqual({
		ok: true,
		orgKeyGeneration: 2,
	});

	const first = await store.sweepOrgKeyRewrap({ batchSize: 2 });
	expect(first).toEqual({
		ok: true,
		rewrapped: 0,
		unreadableRows: 2,
		changedRows: 0,
		completed: false,
		nextCursor: { table: 'oauthClients', afterRowId: uuid(2) },
	});
	if (!first.ok || !first.nextCursor) throw new Error('Missing sweep cursor');
	expect(await store.sweepOrgKeyRewrap({ batchSize: 2, cursor: first.nextCursor })).toEqual({
		ok: true,
		rewrapped: 2,
		unreadableRows: 0,
		changedRows: 0,
		completed: false,
		nextCursor: null,
	});
	expect(store.retireOrgKey({ orgKeyGeneration: 1, nowMs })).toEqual({
		ok: false,
		reason: 'rows_remaining',
		remaining: { credentials: 0, oauthClients: 2, ceremonies: 0 },
	});
	await Promise.all(
		inputs
			.filter((client) => client.clientConfigId > uuid(2))
			.map(async (client) =>
				expect(await store.readOAuthClient({ connectorId: client.connectorId })).toEqual({
					ok: true,
					client,
				}),
			),
	);
});

it('resumes across tables without comparing identifiers belonging to different tables', async () => {
	const { store } = session;
	await consumeFirstCeremony(store);
	expect(
		await store.stageOAuthCeremonyResult({
			ceremonyId,
			nowMs,
			material: credentialMaterial('original'),
		}),
	).toEqual({ ok: true });
	expect(await store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual({
		ok: true,
		outcome: 'promoted',
	});
	expect(await store.saveOAuthClient({ client: secretClient, nowMs })).toEqual({ ok: true });
	expect(await store.rotateOrgKey({ nowMs, expectedActiveGeneration: 1 })).toEqual({
		ok: true,
		orgKeyGeneration: 2,
	});
	const credentialsCursor = { table: 'credentials', afterRowId: firstCeremony.accountId } as const;
	const clientsCursor = { table: 'oauthClients', afterRowId: secretClient.clientConfigId } as const;
	expect(await store.sweepOrgKeyRewrap({ batchSize: 1 })).toMatchObject({
		ok: true,
		rewrapped: 1,
		nextCursor: credentialsCursor,
	});
	expect(await store.sweepOrgKeyRewrap({ batchSize: 1, cursor: credentialsCursor })).toMatchObject({
		ok: true,
		rewrapped: 1,
		nextCursor: clientsCursor,
	});
	expect(await store.sweepOrgKeyRewrap({ batchSize: 1, cursor: clientsCursor })).toMatchObject({
		ok: true,
		rewrapped: 1,
		nextCursor: null,
		completed: true,
	});
});

it('unwraps once across five waves of four wrong-key reads until invalidation or a root change', async () => {
	expect(await session.store.saveOAuthClient({ client: secretClient, nowMs })).toEqual({
		ok: true,
	});
	const rootWrapper = new LocalKeyRingRootWrapper(syntheticRootKeyRing(1, 9));
	const unwrap = vi.spyOn(rootWrapper, 'unwrapTenantKek');
	const reader = createOrgVaultSession({ ...options, rootWrapper, transactions: db.transactions });
	const read = (): ReturnType<typeof reader.store.readOAuthClient> =>
		reader.store.readOAuthClient({ connectorId: secretClient.connectorId });
	const refusal = { ok: false, reason: 'org_key_unavailable', keyFailure: 'authentication_failed' };
	const wave = async (): Promise<void> => {
		const results = await Promise.all(Array.from({ length: 4 }, read));
		expect(results).toEqual([refusal, refusal, refusal, refusal]);
	};
	await wave();
	await wave();
	await wave();
	await wave();
	await wave();
	expect(unwrap).toHaveBeenCalledTimes(1);
	reader.invalidateKeyCache();
	expect(await read()).toEqual(refusal);
	expect(unwrap).toHaveBeenCalledTimes(2);
	const recovered = createOrgVaultSession({
		...options,
		transactions: db.transactions,
		resolver: reader.resolver,
	});
	expect(await recovered.store.readOAuthClient({ connectorId: secretClient.connectorId })).toEqual({
		ok: true,
		client: secretClient,
	});
});
