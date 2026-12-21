import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { LocalKeyRingRootWrapper } from '#tool-vault-core/local-key-ring-root-wrapper';
import {
	openNodeVaultSqliteDatabase,
	type NodeVaultSqliteDatabase,
} from '#tool-vault-core/node-sqlite/node-vault-sqlite-database';
import { createOrgVaultSession, type OrgVaultSession } from '#tool-vault-core/vault-org-session';
import {
	orgEncryptionKeys,
	vaultOrgMetadata,
	vaultOAuthClientsV2,
	vaultOAuthCeremoniesV2,
	vaultCredentialsV2,
	vaultOutboundAuditV2,
} from '#tool-vault-core/vault-sqlite-v2-schema';
import {
	consumeFirstCeremony,
	firstCeremony,
	secretClient,
	firstRefreshLease,
	credentialMaterial,
	orgA,
	orgB,
	syntheticRootKeyRing,
	syntheticUuidV7,
	vaultEnvironment,
} from '#tool-vault-core/vault-store-test-fixture';

const rootKeyRing = syntheticRootKeyRing(1);
const { nowMs, ceremonyId } = firstCeremony;
let db: NodeVaultSqliteDatabase;
let session: OrgVaultSession;
function openSession(orgId: string = orgA): OrgVaultSession {
	return createOrgVaultSession({
		orgId,
		vaultEnvironment,
		rootKeyRing,
		transactions: db.transactions,
	});
}
beforeEach(() => {
	db = openNodeVaultSqliteDatabase({ filePath: ':memory:' });
	session = openSession();
});
afterEach(() => vi.restoreAllMocks());
afterEach(() => {
	db.close();
});

it('preserves database identity inside a transaction', () => {
	expect(db.transactions.database).toBe(db.database);
	expect(db.transactions.runInTransaction((txDb) => txDb === db.transactions.database)).toBe(true);
});
it('rejects an invalid state lifetime before the first secret write', async () => {
	const { store } = session;
	expect(
		await store.createOAuthCeremony({ ...firstCeremony, expiresAtMs: nowMs + 900001 }),
	).toEqual({ ok: false, reason: 'invalid_expiry' });
	expect(store.inspectOrgKeyLifecycle()).toEqual({ state: 'uninitialized' });
	expect(db.database.select().from(vaultOrgMetadata).all()).toEqual([]);
	expect(db.database.select().from(vaultOAuthCeremoniesV2).all()).toEqual([]);
});
it('saves a public client without initializing ownership or a key', async () => {
	const { store } = session;
	const client = { ...secretClient, clientSecret: null };
	expect(await store.saveOAuthClient({ client, nowMs })).toEqual({ ok: true });
	expect(await store.readOAuthClient({ connectorId: client.connectorId })).toEqual({
		ok: true,
		client,
	});
	expect(store.inspectOrgKeyLifecycle()).toEqual({ state: 'uninitialized' });
	expect(db.database.select().from(orgEncryptionKeys).all()).toEqual([]);
	expect(db.database.select().from(vaultOrgMetadata).all()).toEqual([]);
	expect(db.database.select().from(vaultOAuthClientsV2).get()).toMatchObject({
		kekGeneration: null,
		sealedClientSecretEnv: null,
	});
});
it('commits one generation for simultaneous first writes from separate resolvers', async () => {
	const wrapper = new LocalKeyRingRootWrapper(rootKeyRing);
	const wrapping = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const wrap = wrapper.wrapTenantKek.bind(wrapper);
	vi.spyOn(wrapper, 'wrapTenantKek').mockImplementationOnce(async (props) => {
		wrapping.resolve();
		await release.promise;
		return await wrap(props);
	});
	const second = createOrgVaultSession({
		orgId: orgA,
		vaultEnvironment,
		rootKeyRing,
		rootWrapper: wrapper,
		transactions: db.transactions,
	});
	expect(second.resolver).not.toBe(session.resolver);
	// Make both sessions take the bootstrap branch before either can commit.
	const saving = second.store.saveOAuthClient({ client: secretClient, nowMs });
	await wrapping.promise;
	const created = await session.store
		.createOAuthCeremony(firstCeremony)
		.finally(() => release.resolve());
	const saved = await saving;
	if (!created.ok) throw new Error(created.reason);
	expect(created.sealedState).toMatch(/^osv2[.]/u);
	expect(saved).toEqual({ ok: true });
	expect(
		db.database
			.select({ generation: orgEncryptionKeys.orgKeyGeneration })
			.from(orgEncryptionKeys)
			.all(),
	).toEqual([{ generation: 1 }]);
	expect(await session.store.readOAuthClient({ connectorId: secretClient.connectorId })).toEqual({
		ok: true,
		client: secretClient,
	});
	expect(
		await second.store.consumeOAuthCeremony({
			sealedState: created.sealedState,
			sessionPersonId: firstCeremony.personId,
			nowMs,
		}),
	).toMatchObject({ ok: true, ceremony: { pkceVerifier: firstCeremony.pkceVerifier } });
});
it('rejects another organization writing either client mode or an audit record', async () => {
	expect(await session.store.initializeOrgKey({ nowMs })).toEqual({
		ok: true,
		orgKeyGeneration: 1,
	});
	const { store } = openSession(orgB);
	await Promise.all(
		[null, secretClient.clientSecret].map(async (clientSecret) => {
			expect(
				await store.saveOAuthClient({ client: { ...secretClient, clientSecret }, nowMs }),
			).toEqual({ ok: false, reason: 'org_mismatch' });
		}),
	);
	expect(
		store.recordOutboundAudit({
			dispatchId: syntheticUuidV7(4),
			operationId: syntheticUuidV7(5),
			workspaceId: syntheticUuidV7(6),
			accountId: null,
			targetHost: 'api.linear.example',
			outcome: 'error',
			httpStatus: null,
			recordedAtMs: nowMs,
		}),
	).toBe('org_mismatch');
	expect(db.database.select().from(vaultOAuthClientsV2).all()).toEqual([]);
	expect(db.database.select().from(vaultOutboundAuditV2).all()).toEqual([]);
});
const stage = { ceremonyId, material: credentialMaterial('initial'), nowMs };
it('keeps a gen-2 result beside gen-1 PKCE and promotes the exact staged generation', async () => {
	const { store } = session;
	await consumeFirstCeremony(store);
	expect(await store.rotateOrgKey({ expectedActiveGeneration: 1, nowMs })).toEqual({
		ok: true,
		orgKeyGeneration: 2,
	});
	expect(await store.stageOAuthCeremonyResult(stage)).toEqual({ ok: true });
	expect(db.database.select().from(vaultOAuthCeremoniesV2).get()).toMatchObject({
		pkceKekGeneration: 1,
		resultKekGeneration: 2,
	});
	expect(await store.rotateOrgKey({ expectedActiveGeneration: 2, nowMs })).toEqual({
		ok: true,
		orgKeyGeneration: 3,
	});
	expect(store.retireOrgKey({ orgKeyGeneration: 2, nowMs })).toEqual({
		ok: false,
		reason: 'rows_remaining',
		remaining: { ceremonies: 1, credentials: 0, oauthClients: 0 },
	});
	expect(await store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual({
		ok: true,
		outcome: 'promoted',
	});
	expect(db.database.select().from(vaultOAuthCeremoniesV2).get()).toMatchObject({
		pkceKekGeneration: 1,
		resultKekGeneration: null,
		sealedResultEnv: null,
	});
	expect(db.database.select().from(vaultCredentialsV2).get()).toMatchObject({ kekGeneration: 2 });
});

it('retries promotion against the new bytes when a sweep replaces the staged result', async () => {
	const { store } = session;
	await consumeFirstCeremony(store);
	expect(await store.stageOAuthCeremonyResult(stage)).toEqual({ ok: true });
	expect(await store.rotateOrgKey({ expectedActiveGeneration: 1, nowMs })).toEqual({
		ok: true,
		orgKeyGeneration: 2,
	});
	const wrapper = new LocalKeyRingRootWrapper(rootKeyRing);
	const reader = createOrgVaultSession({
		orgId: orgA,
		vaultEnvironment,
		rootKeyRing,
		rootWrapper: wrapper,
		transactions: db.transactions,
	});
	const paused = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const unwrap = wrapper.unwrapTenantKek.bind(wrapper);
	vi.spyOn(wrapper, 'unwrapTenantKek').mockImplementationOnce(async (props) => {
		paused.resolve();
		await release.promise;
		return await unwrap(props);
	});
	const pending = reader.store.promoteOAuthCeremonyResult({ ceremonyId, nowMs });
	await paused.promise;
	try {
		expect(await store.sweepOrgKeyRewrap({ batchSize: 10 })).toEqual({
			ok: true,
			completed: true,
			rewrapped: 1,
			changedRows: 0,
			unreadableRows: 0,
		});
	} finally {
		release.resolve();
	}
	expect(await pending).toEqual({ ok: false, reason: 'not_pending' });
	expect(db.database.select().from(vaultCredentialsV2).all()).toEqual([]);
	expect(reader.store.listCeremoniesPendingCentralSync()).toEqual([ceremonyId]);
	expect(await reader.store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual({
		ok: true,
		outcome: 'promoted',
	});
	expect(db.database.select().from(vaultCredentialsV2).get()).toMatchObject({ kekGeneration: 2 });
});

function snapshotRows(): {
	readonly clients: readonly (typeof vaultOAuthClientsV2.$inferSelect)[];
	readonly ceremonies: readonly (typeof vaultOAuthCeremoniesV2.$inferSelect)[];
	readonly credentials: readonly (typeof vaultCredentialsV2.$inferSelect)[];
} {
	const { database } = db;
	return {
		clients: database.select().from(vaultOAuthClientsV2).all(),
		ceremonies: database.select().from(vaultOAuthCeremoniesV2).all(),
		credentials: database.select().from(vaultCredentialsV2).all(),
	};
}

it.each([
	'saveOAuthClient',
	'createOAuthCeremony',
	'stageOAuthCeremonyResult',
	'writeRefreshedCredential',
] as const)('refuses %s if rotation drains its key during DEK wrapping', async (writer) => {
	const { store } = session;
	expect(await store.initializeOrgKey({ nowMs })).toEqual({ ok: true, orgKeyGeneration: 1 });
	if (writer === 'stageOAuthCeremonyResult' || writer === 'writeRefreshedCredential')
		await consumeFirstCeremony(store);
	if (writer === 'writeRefreshedCredential') {
		expect(await store.stageOAuthCeremonyResult(stage)).toEqual({ ok: true });
		expect(await store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual({
			ok: true,
			outcome: 'promoted',
		});
		expect(store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
	}
	expect(await store.rotateOrgKey({ expectedActiveGeneration: 1, nowMs })).toEqual({
		ok: true,
		orgKeyGeneration: 2,
	});
	const before = snapshotRows();
	const paused = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
	let pauseNext = true;
	vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (algorithm, key, data) => {
		if (
			pauseNext &&
			typeof algorithm !== 'string' &&
			algorithm.name === 'AES-GCM' &&
			'additionalData' in algorithm &&
			algorithm.additionalData !== undefined &&
			new TextDecoder().decode(algorithm.additionalData).includes('dek-wrap/v2')
		) {
			pauseNext = false;
			paused.resolve();
			await release.promise;
		}
		return await encrypt(algorithm, key, data);
	});
	const writes = {
		saveOAuthClient: () => store.saveOAuthClient({ client: secretClient, nowMs }),
		createOAuthCeremony: () => store.createOAuthCeremony(firstCeremony),
		stageOAuthCeremonyResult: () => store.stageOAuthCeremonyResult(stage),
		writeRefreshedCredential: () =>
			store.writeRefreshedCredential({
				...firstRefreshLease,
				refreshed: { accessToken: 'fresh', refreshToken: null, accessExpiresAtMs: null },
			}),
	};
	const pending = writes[writer]();
	await paused.promise;
	try {
		expect(await store.rotateOrgKey({ expectedActiveGeneration: 2, nowMs: nowMs + 1000 })).toEqual({
			ok: true,
			orgKeyGeneration: 3,
		});
	} finally {
		release.resolve();
	}
	expect(await pending).toEqual({ ok: false, reason: 'stale_writer' });
	expect(snapshotRows()).toEqual(before);
});
