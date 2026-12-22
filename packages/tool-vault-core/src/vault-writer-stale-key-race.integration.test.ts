import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { LocalKeyRingRootWrapper } from '#tool-vault-core/local-key-ring-root-wrapper';
import {
	openNodeVaultSqliteDatabase,
	type NodeVaultSqliteDatabase,
} from '#tool-vault-core/node-sqlite/node-vault-sqlite-database';
import * as envelopes from '#tool-vault-core/vault-envelope-v2-crypto';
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
	interceptTransactions,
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
	const swept = await store.sweepOrgKeyRewrap({ batchSize: 10 }).finally(() => release.resolve());
	expect(await pending).toEqual({ ok: false, reason: 'not_pending' });
	expect(swept).toEqual({
		ok: true,
		completed: true,
		rewrapped: 1,
		changedRows: 0,
		nextCursor: null,
		unreadableRows: 0,
	});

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
] as const)('fences %s if rotation drains its key during DEK wrapping', async (writer) => {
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
				expectedCredentialVersion: 1,
				expectedLeaseExpiresAt: firstRefreshLease.nowMs + firstRefreshLease.leaseDurationMs,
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
	if (writer === 'stageOAuthCeremonyResult') {
		expect(await pending).toEqual({ ok: true });
		expect(snapshotRows().ceremonies[0]).toMatchObject({
			pkceKekGeneration: 1,
			resultKekGeneration: 3,
			centralSyncState: 'pending',
		});
		expect(await store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual({
			ok: true,
			outcome: 'promoted',
		});
	} else if (writer === 'writeRefreshedCredential') {
		expect(await pending).toEqual({ ok: true, credentialVersion: 2 });
		expect(snapshotRows().ceremonies).toEqual(before.ceremonies);
	} else {
		expect(await pending).toEqual({ ok: false, reason: 'stale_writer' });
		expect(snapshotRows()).toEqual(before);
		return;
	}
	expect(snapshotRows().credentials[0]).toMatchObject({ kekGeneration: 3, refreshLeaseId: null });
	expect(
		await store.releaseCredentialForDispatch({
			accountId: firstCeremony.accountId,
			accountGeneration: 1,
			allowedHosts: secretClient.allowedHosts,
			targetHost: secretClient.allowedHosts[0],
		}),
	).toMatchObject({
		ok: true,
		credential: { accessToken: writer === 'stageOAuthCeremonyResult' ? 'initial' : 'fresh' },
	});
});

it.each(['secret client', 'public client', 'create', 'stage'])(
	'requires explicit initialization for %s before writing anything',
	async (operation) => {
		const { store } = createOrgVaultSession({
			orgId: orgA,
			vaultEnvironment,
			rootKeyRing,
			transactions: db.transactions,
			requireExplicitOrgKeyInit: true,
		});
		const client =
			operation === 'public client' ? { ...secretClient, clientSecret: null } : secretClient;
		const write = (): ReturnType<
			| typeof store.stageOAuthCeremonyResult
			| typeof store.createOAuthCeremony
			| typeof store.saveOAuthClient
		> => {
			if (operation === 'stage') return store.stageOAuthCeremonyResult(stage);
			if (operation === 'create') return store.createOAuthCeremony(firstCeremony);
			return store.saveOAuthClient({ client, nowMs });
		};
		expect(await write()).toEqual({ ok: false, reason: 'uninitialized' });
		expect(db.database.select().from(orgEncryptionKeys).all()).toEqual([]);
		expect(db.database.select().from(vaultOrgMetadata).all()).toEqual([]);
		expect(snapshotRows()).toEqual({ clients: [], ceremonies: [], credentials: [] });
		expect(await store.initializeOrgKey({ nowMs })).toEqual({ ok: true, orgKeyGeneration: 1 });
		if (operation === 'stage') await consumeFirstCeremony(store);
		expect(await write()).toMatchObject({ ok: true });
		if (operation === 'stage')
			expect(await store.readPendingCeremonyActivation({ ceremonyId })).toMatchObject({ ok: true });
		else if (operation === 'create') expect(snapshotRows().ceremonies).toHaveLength(1);
		else
			expect(await store.readOAuthClient({ connectorId: client.connectorId })).toEqual({
				ok: true,
				client,
			});
	},
);

it.each([1, 2])(
	'bounds refresh retries across %i rotations after sealing and before commit',
	async (rotations) => {
		const { store } = session;
		await consumeFirstCeremony(store);
		expect(await store.stageOAuthCeremonyResult(stage)).toEqual({ ok: true });
		expect(await store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual({
			ok: true,
			outcome: 'promoted',
		});
		expect(store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
		const before = snapshotRows().credentials[0];
		const seal = envelopes.sealVaultEnvelopeV2;
		const generations: number[] = [];
		vi.spyOn(envelopes, 'sealVaultEnvelopeV2').mockImplementation(async (props) => {
			const sealed = await seal(props);
			const expectedActiveGeneration = props.orgKey.orgKeyGeneration;
			generations.push(expectedActiveGeneration);
			if (generations.length <= rotations)
				expect(await store.rotateOrgKey({ expectedActiveGeneration, nowMs })).toEqual({
					ok: true,
					orgKeyGeneration: expectedActiveGeneration + 1,
				});
			return sealed;
		});
		const commits: number[] = [];
		const transactions = interceptTransactions(db.transactions, (step) => {
			if (step > 1 && step <= rotations + 1) {
				const active = db.database
					.select()
					.from(orgEncryptionKeys)
					.all()
					.find((row) => row.keyState === 'active');
				if (active) commits.push(active.orgKeyGeneration);
			}
		});
		const writer = createOrgVaultSession({
			orgId: orgA,
			vaultEnvironment,
			rootKeyRing,
			transactions,
		});
		const result = await writer.store.writeRefreshedCredential({
			...firstRefreshLease,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: firstRefreshLease.nowMs + firstRefreshLease.leaseDurationMs,
			refreshed: { accessToken: 'renewed', refreshToken: 'next-refresh', accessExpiresAtMs: null },
		});
		expect(generations).toEqual([1, 2]);
		expect(commits).toEqual(rotations === 1 ? [2] : [2, 3]);
		if (rotations === 2) {
			expect(result).toEqual({ ok: false, reason: 'stale_writer' });
			expect(snapshotRows().credentials[0]).toEqual({
				...before,
				refreshLeaseId: null,
				refreshLeaseExpiresAt: null,
			});
		} else {
			expect(result).toEqual({ ok: true, credentialVersion: 2 });
			expect(snapshotRows().credentials[0]).toMatchObject({
				kekGeneration: 2,
				refreshLeaseId: null,
			});
		}
		const next = { ...firstRefreshLease, refreshLeaseId: syntheticUuidV7(889) };
		expect(store.acquireRefreshLease(next)).toBe('acquired');
		expect(await session.readForRefresh(next)).toMatchObject({
			ok: true,
			credential: { refreshToken: rotations === 1 ? 'next-refresh' : 'refresh-initial' },
		});
	},
);
