import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { expect } from 'vitest';

import { LocalKeyRingRootWrapper } from '#tool-vault-core/local-key-ring-root-wrapper';
import {
	ensureActiveOrgKeyForWrite,
	resolveStoredOrgKey,
	rotateOrgKey,
	inspectOrgKeyLifecycle,
	isActiveOrgKey,
	type OrgKeyStoreContext,
} from '#tool-vault-core/org-key-lifecycle-store';
import { OrgKeyResolver, type ResolvedOrgKey } from '#tool-vault-core/org-key-resolver';
import { encodeUtf8, encodeBase64Url } from '#tool-vault-core/vault-byte-encoding';
import {
	sealVaultEnvelopeV2,
	openVaultEnvelopeV2,
} from '#tool-vault-core/vault-envelope-v2-crypto';
import {
	VAULT_SQLITE_V2_DDL_STATEMENTS,
	vaultSqliteSchemaV2,
	vaultOAuthClientsV2 as clients,
	vaultCredentialsV2 as credentials,
	vaultOAuthCeremoniesV2 as ceremonies,
} from '#tool-vault-core/vault-sqlite-v2-schema';
import { orgA, syntheticUuidV7 as uuid } from '#tool-vault-core/vault-store-test-fixture';

const nowMs = 1790000000000;
export const timestamp = new Date(nowMs).toISOString();
export function rootEntry(
	seed: number,
	rootKeyRef = 'first',
): { rootKeyRef: string; keyBase64Url: string } {
	return { rootKeyRef, keyBase64Url: encodeBase64Url(new Uint8Array(32).fill(seed)) };
}
export interface Fixture extends OrgKeyStoreContext {
	readonly connection: Database.Database;
	readonly nowMs: number;
	readonly transactions: () => number;
}
function createFixture(): Fixture {
	const connection = new Database(':memory:');
	for (const statement of VAULT_SQLITE_V2_DDL_STATEMENTS) connection.exec(statement);
	let transactions = 0;
	return {
		connection,
		database: drizzle(connection, { schema: vaultSqliteSchemaV2 }),
		nowMs,
		orgId: orgA,
		vaultEnvironment: 'test',
		rootWrapper: new LocalKeyRingRootWrapper({ activeRootKeyRef: 'first', keys: [rootEntry(1)] }),
		resolver: new OrgKeyResolver(),
		transactions: () => transactions,
		transactionSync<Result>(work: () => Result): Result {
			transactions += 1;
			return connection.transaction(work).immediate();
		},
	};
}
export async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
	const fixture = createFixture();
	try {
		await run(fixture);
	} finally {
		fixture.connection.close();
	}
}
export async function currentKey(ctx: Fixture): Promise<ResolvedOrgKey> {
	const result = await ensureActiveOrgKeyForWrite(ctx);
	if (!result.ok) throw new Error(result.reason);
	return result.key;
}
const bindings = {
	credential: { rowId: uuid(1), rowVersion: 1, rowGeneration: 1 },
	client: { rowId: uuid(2), rowVersion: 0, rowGeneration: 0 },
	pkce: { rowId: uuid(3), rowVersion: 0, rowGeneration: 1 },
	result: { rowId: uuid(4), rowVersion: 1, rowGeneration: 1 },
};
export type Slot = keyof typeof bindings;
export function binding(
	slot: Slot,
): (typeof bindings)[Slot] & { orgId: string; vaultEnvironment: string } {
	return { orgId: orgA, vaultEnvironment: 'test', ...bindings[slot] };
}
export async function writeSecret(ctx: Fixture, slot: Slot): Promise<void> {
	const orgKey = await currentKey(ctx);
	const envelope = await sealVaultEnvelopeV2({
		orgKey,
		binding: binding(slot),
		plaintext: encodeUtf8(slot),
	});
	const { database } = ctx;
	const generation = orgKey.orgKeyGeneration;
	expect(isActiveOrgKey(database, orgKey)).toBe(true);
	switch (slot) {
		case 'credential':
			database
				.insert(credentials)
				.values({
					accountId: bindings.credential.rowId,
					accountGeneration: 1,
					credentialVersion: 1,
					healthSyncState: 'acked',
					pendingHealthProjection: 'active',
					updatedAt: timestamp,
					sealedCredentialEnv: envelope,
					kekGeneration: generation,
				})
				.run();
			break;
		case 'client':
			database
				.insert(clients)
				.values({
					clientConfigId: bindings.client.rowId,
					connectorId: uuid(6),
					clientMode: 'mcp_dcr',
					issuerUrl: 'https://issuer.example',
					tokenEndpointUrl: 'https://issuer.example/token',
					allowedHostsJson: '[]',
					clientId: 'synthetic',
					updatedAt: timestamp,
					sealedClientSecretEnv: envelope,
					kekGeneration: generation,
				})
				.run();
			break;
		case 'pkce':
			database
				.insert(ceremonies)
				.values({
					ceremonyId: bindings.pkce.rowId,
					accountId: bindings.result.rowId,
					personId: uuid(5),
					connectorId: uuid(6),
					expectedPriorGeneration: 0,
					targetGeneration: 1,
					centralSyncState: 'none',
					expiresAt: timestamp,
					stateDigest: 'synthetic',
					sealedPkceVerifierEnv: envelope,
					pkceKekGeneration: generation,
				})
				.run();
			break;
		case 'result':
			database
				.update(ceremonies)
				.set({
					sealedResultEnv: envelope,
					resultKekGeneration: generation,
					centralSyncState: 'pending',
				})
				.where(eq(ceremonies.ceremonyId, bindings.pkce.rowId))
				.run();
			break;
	}
}

export async function checkSecret(ctx: Fixture, slot: Slot, generation: number): Promise<void> {
	const { database } = ctx;
	const ceremony = database.select().from(ceremonies).get();
	const credential = database.select().from(credentials).get();
	const client = database.select().from(clients).get();
	const stored = {
		credential: [credential?.sealedCredentialEnv, credential?.kekGeneration],
		client: [client?.sealedClientSecretEnv, client?.kekGeneration],
		pkce: [ceremony?.sealedPkceVerifierEnv, ceremony?.pkceKekGeneration],
		result: [ceremony?.sealedResultEnv, ceremony?.resultKekGeneration],
	} as const satisfies Record<
		Slot,
		readonly [Uint8Array | null | undefined, number | null | undefined]
	>;
	const [envelopeBytes, actual] = stored[slot];
	expect(actual).toBe(generation);
	const result = await resolveStoredOrgKey(ctx, generation);
	if (!result.ok || !envelopeBytes) throw new Error('Secret lost');
	const opened = await openVaultEnvelopeV2({
		orgKey: result.key,
		binding: binding(slot),
		envelopeBytes,
	});
	expect(opened).toEqual({ ok: true, plaintext: encodeUtf8(slot), orgKeyGeneration: generation });
}
export function inspect(ctx: Fixture): ReturnType<typeof inspectOrgKeyLifecycle> {
	const changes = ctx.connection.prepare('select total_changes()').pluck();
	const before = changes.get();
	const result = inspectOrgKeyLifecycle(ctx.database);
	expect(changes.get()).toBe(before);
	return result;
}
export async function rotate(ctx: Fixture, generation: number): Promise<void> {
	const before = ctx.transactions();
	expect(await rotateOrgKey({ ...ctx, expectedActiveGeneration: generation })).toEqual({
		ok: true,
		orgKeyGeneration: generation + 1,
	});
	expect(ctx.transactions()).toBe(before + 1);
}
