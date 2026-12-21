import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { LocalKeyRingRootWrapper } from '#tool-vault-core/local-key-ring-root-wrapper';
import {
	openNodeVaultSqliteDatabase,
	type NodeVaultSqliteDatabase,
} from '#tool-vault-core/node-sqlite/node-vault-sqlite-database';
import { createOrgVaultSession, type OrgVaultSession } from '#tool-vault-core/vault-org-session';
import {
	vaultCredentialsV2,
	vaultOAuthClientsV2,
	vaultOAuthCeremoniesV2,
} from '#tool-vault-core/vault-sqlite-v2-schema';
import {
	consumeFirstCeremony,
	firstCeremony,
	firstRefreshLease,
	secretClient,
	credentialMaterial,
	orgA,
	syntheticRootKeyRing,
	vaultEnvironment,
} from '#tool-vault-core/vault-store-test-fixture';

const { ceremonyId, nowMs, personId: sessionPersonId } = firstCeremony;
const validRing = syntheticRootKeyRing(1);
const wrongRing = syntheticRootKeyRing(1, 42);
const unavailable = {
	ok: false,
	reason: 'org_key_unavailable',
	keyFailure: 'authentication_failed',
};
const unreadableCredential = { ok: false, reason: 'credential_unreadable' };
let db: NodeVaultSqliteDatabase;

function openSession(
	rootKeyRing = validRing,
	rootWrapper = new LocalKeyRingRootWrapper(rootKeyRing),
): OrgVaultSession {
	return createOrgVaultSession({
		orgId: orgA,
		rootKeyRing,
		rootWrapper,
		vaultEnvironment,
		transactions: db.transactions,
	});
}
beforeEach(() => {
	db = openNodeVaultSqliteDatabase({ filePath: ':memory:' });
});
afterEach(() => {
	vi.restoreAllMocks();
	db.close();
});

function changeGeneration(envelope: Uint8Array | null | undefined): Uint8Array<ArrayBuffer> {
	if (!envelope) throw new Error('Missing test envelope');
	const copy = new Uint8Array(envelope);
	expect(copy[0]).toBe(2);
	// Flip the high byte, leaving a well-formed generation with no matching key.
	const header = new DataView(copy.buffer);
	header.setUint8(1, header.getUint8(1) ^ 1);
	return copy;
}
it('invalidates only the session key cache and resolves again on demand', async () => {
	const { store } = openSession();
	expect(await store.saveOAuthClient({ client: secretClient, nowMs })).toEqual({ ok: true });
	const wrapper = new LocalKeyRingRootWrapper(validRing);
	const unwrap = vi.spyOn(wrapper, 'unwrapTenantKek');
	const reader = openSession(validRing, wrapper);
	const request = { connectorId: secretClient.connectorId };
	const expected = { ok: true, client: secretClient };
	expect(unwrap).not.toHaveBeenCalled();
	expect(await reader.store.readOAuthClient(request)).toEqual(expected);
	expect(await reader.store.readOAuthClient(request)).toEqual(expected);
	expect(unwrap).toHaveBeenCalledTimes(1);
	reader.invalidateKeyCache();
	expect(unwrap).toHaveBeenCalledTimes(1);
	expect(await reader.store.readOAuthClient(request)).toEqual(expected);
	expect(unwrap).toHaveBeenCalledTimes(2);
});
it('distinguishes an unavailable client key from a corrupted client secret before key lookup', async () => {
	const { store } = openSession();
	expect(await store.saveOAuthClient({ client: secretClient, nowMs })).toEqual({ ok: true });
	const request = { connectorId: secretClient.connectorId };
	const wrong = openSession(wrongRing).store;
	expect(await wrong.readOAuthClient(request)).toEqual(unavailable);
	expect(await wrong.saveOAuthClient({ client: secretClient, nowMs })).toEqual(unavailable);
	const row = db.database.select().from(vaultOAuthClientsV2).get();
	db.database
		.update(vaultOAuthClientsV2)
		.set({ sealedClientSecretEnv: changeGeneration(row?.sealedClientSecretEnv) })
		.run();
	await Promise.all(
		[store, wrong].map(async (reader) => {
			expect(await reader.readOAuthClient(request)).toEqual({
				ok: false,
				reason: 'secret_unreadable',
			});
		}),
	);
});

it('rejects a wrong state root before consumption and a wrong wrapper at verifier unwrap', async () => {
	const { store } = openSession();
	const created = await store.createOAuthCeremony(firstCeremony);
	if (!created.ok) throw new Error(created.reason);
	const request = { sealedState: created.sealedState, nowMs, sessionPersonId };
	expect(await openSession(wrongRing).store.consumeOAuthCeremony(request)).toEqual({
		ok: false,
		reason: 'forged',
	});
	expect(await openSession(syntheticRootKeyRing(2)).store.consumeOAuthCeremony(request)).toEqual({
		ok: false,
		reason: 'unknown_root_key',
	});
	const split = openSession(validRing, new LocalKeyRingRootWrapper(wrongRing));
	expect(await split.store.consumeOAuthCeremony(request)).toEqual(unavailable);
	expect(await store.consumeOAuthCeremony(request)).toEqual({
		ok: false,
		reason: 'replayed_or_unknown',
	});
});
it('classifies a changed PKCE header as unreadable', async () => {
	const { store } = openSession();
	const created = await store.createOAuthCeremony(firstCeremony);
	if (!created.ok) throw new Error(created.reason);
	const row = db.database.select().from(vaultOAuthCeremoniesV2).get();
	db.database
		.update(vaultOAuthCeremoniesV2)
		.set({ sealedPkceVerifierEnv: changeGeneration(row?.sealedPkceVerifierEnv) })
		.run();
	const wrapper = new LocalKeyRingRootWrapper(wrongRing);
	const unwrap = vi.spyOn(wrapper, 'unwrapTenantKek');
	const split = openSession(validRing, wrapper);
	expect(
		await split.store.consumeOAuthCeremony({
			sealedState: created.sealedState,
			nowMs,
			sessionPersonId,
		}),
	).toEqual({ ok: false, reason: 'verifier_unreadable' });
	expect(unwrap).not.toHaveBeenCalled();
});
async function stageResult(): Promise<OrgVaultSession> {
	const session = openSession();
	await consumeFirstCeremony(session.store);
	expect(
		await session.store.stageOAuthCeremonyResult({
			ceremonyId,
			nowMs,
			material: credentialMaterial('initial'),
		}),
	).toEqual({ ok: true });
	return session;
}
it('leaves a staged result pending when either the key or the envelope cannot be read', async () => {
	const session = await stageResult();
	const wrong = openSession(wrongRing);
	expect(await wrong.readPendingCeremonyActivation({ ceremonyId })).toEqual(unavailable);
	expect(await wrong.store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual(unavailable);
	const row = db.database.select().from(vaultOAuthCeremoniesV2).get();
	db.database
		.update(vaultOAuthCeremoniesV2)
		.set({ sealedResultEnv: changeGeneration(row?.sealedResultEnv) })
		.run();
	const unreadable = { ok: false, reason: 'staged_result_unreadable' };
	await Promise.all(
		[session, wrong].map(async (reader) => {
			expect(await reader.readPendingCeremonyActivation({ ceremonyId })).toEqual(unreadable);
			expect(await reader.store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual(
				unreadable,
			);
		}),
	);
	expect(session.store.listCeremoniesPendingCentralSync()).toEqual([ceremonyId]);
	expect(db.database.select().from(vaultCredentialsV2).all()).toEqual([]);
});
it('distinguishes a wrong key from a corrupted credential across refresh and dispatch', async () => {
	const session = await stageResult();
	const { store } = session;
	expect(await store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual({
		ok: true,
		outcome: 'promoted',
	});
	expect(store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
	const wrong = openSession(wrongRing);
	const dispatch = {
		accountId: firstCeremony.accountId,
		accountGeneration: 1,
		allowedHosts: secretClient.allowedHosts,
		targetHost: 'api.linear.example',
	};
	const write = {
		...firstRefreshLease,
		refreshed: { accessToken: 'replacement', refreshToken: null, accessExpiresAtMs: null },
	};
	expect(await wrong.readForRefresh(firstRefreshLease)).toEqual(unavailable);
	expect(await wrong.store.writeRefreshedCredential(write)).toEqual(unavailable);
	expect(await wrong.unlockForArmedDispatch(dispatch)).toEqual(unavailable);
	const row = db.database.select().from(vaultCredentialsV2).get();
	db.database
		.update(vaultCredentialsV2)
		.set({ sealedCredentialEnv: changeGeneration(row?.sealedCredentialEnv) })
		.run();
	await Promise.all(
		[session, wrong].map(async (reader) => {
			expect(await reader.readForRefresh(firstRefreshLease)).toEqual(unreadableCredential);
			expect(await reader.store.writeRefreshedCredential(write)).toEqual(unreadableCredential);
			expect(await reader.unlockForArmedDispatch(dispatch)).toEqual(unreadableCredential);
		}),
	);
});

it('refuses a stored 64-hex OAuth digest and leaves the ceremony unconsumed', async (): Promise<void> => {
	const { store } = openSession();
	const created = await store.createOAuthCeremony(firstCeremony);
	if (!created.ok) throw new Error(created.reason);
	expect(created.stateDigest).toMatch(/^[a-f0-9]{128}$/u);
	db.database
		.update(vaultOAuthCeremoniesV2)
		.set({ stateDigest: created.stateDigest.slice(0, 64) })
		.run();
	expect(
		await store.consumeOAuthCeremony({ sealedState: created.sealedState, nowMs, sessionPersonId }),
	).toEqual({
		ok: false,
		reason: 'replayed_or_unknown',
	});
	expect(db.database.select().from(vaultOAuthCeremoniesV2).get()?.consumedAt).toBeNull();
});

it('names a stored v1 client envelope before resolving a key', async (): Promise<void> => {
	const { store } = openSession();
	expect(await store.saveOAuthClient({ client: secretClient, nowMs })).toEqual({ ok: true });
	const row = db.database.select().from(vaultOAuthClientsV2).get();
	if (!row?.sealedClientSecretEnv) throw new Error('Missing client secret');
	const legacy = new Uint8Array(row.sealedClientSecretEnv);
	legacy[0] = 1;
	db.database.update(vaultOAuthClientsV2).set({ sealedClientSecretEnv: legacy }).run();
	const wrapper = new LocalKeyRingRootWrapper(wrongRing);
	const unwrap = vi.spyOn(wrapper, 'unwrapTenantKek');
	const reader = openSession(wrongRing, wrapper);
	expect(await reader.store.readOAuthClient({ connectorId: secretClient.connectorId })).toEqual({
		ok: false,
		reason: 'unsupported_version',
	});
	expect(unwrap).not.toHaveBeenCalled();
});
