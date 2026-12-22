import { and, count, eq, isNotNull, or, sql } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';

import {
	importNonExtractableOrgHkdfKey,
	type OrgKeyResolver,
	type OrgKeyResolveResult,
	type ResolvedOrgKey,
} from '#tool-vault-core/org-key-resolver';
import {
	wrappedTenantKekSchema,
	vaultEnvironmentSchema,
	type WrappedTenantKek,
} from '#tool-vault-core/root-kek-ring';
import { randomBytes } from '#tool-vault-core/vault-byte-encoding';
import {
	isCanonicalUuidV7,
	createUuidV7,
	invalidEntityIdentifier,
} from '#tool-vault-core/vault-entity-identifiers';
import {
	rootWrapFormatV1,
	type RootKeyWrapperPort,
} from '#tool-vault-core/vault-root-wrapper-port';
import {
	orgEncryptionKeys as keys,
	vaultOrgMetadata as metadata,
	vaultCredentialsV2 as credentials,
	vaultOAuthClientsV2 as clients,
	vaultOAuthCeremoniesV2 as ceremonies,
	type VaultSqliteSchemaV2,
} from '#tool-vault-core/vault-sqlite-v2-schema';

export type VaultSqliteDatabaseV2 = BaseSQLiteDatabase<'sync', unknown, VaultSqliteSchemaV2>;
/** Reads and the synchronous transaction must use the same per-organization connection. */
export interface OrgKeyStoreContext {
	readonly database: VaultSqliteDatabaseV2;
	readonly orgId: string;
	readonly vaultEnvironment: string;
	readonly rootWrapper: RootKeyWrapperPort;
	readonly resolver: OrgKeyResolver;
	transactionSync<Result>(work: () => Result): Result;
}
interface Mutation extends OrgKeyStoreContext {
	readonly nowMs: number;
}
type KeyRow = typeof keys.$inferSelect;
type KeyFailure = Extract<OrgKeyResolveResult, { ok: false }>;
type PreparedKey =
	| { readonly ok: true; readonly key: ResolvedOrgKey; readonly row: KeyRow }
	| KeyFailure;

function readActive(database: VaultSqliteDatabaseV2): KeyRow | undefined {
	return database.select().from(keys).where(eq(keys.keyState, 'active')).get();
}
export function readVaultOwnerOrgId(database: VaultSqliteDatabaseV2): string | undefined {
	return database.select().from(metadata).where(eq(metadata.singletonSlot, 'org')).get()?.orgId;
}

interface WrappedCounts {
	readonly credentials: number;
	readonly oauthClients: number;
	readonly ceremonies: number;
}
function countGeneration(database: VaultSqliteDatabaseV2, generation: number): WrappedCounts {
	const credentialCount = database
		.select({ total: count() })
		.from(credentials)
		.where(
			and(isNotNull(credentials.sealedCredentialEnv), eq(credentials.kekGeneration, generation)),
		)
		.get();
	const clientCount = database
		.select({ total: count() })
		.from(clients)
		.where(and(isNotNull(clients.sealedClientSecretEnv), eq(clients.kekGeneration, generation)))
		.get();
	const pkceCount = database
		.select({ total: count() })
		.from(ceremonies)
		.where(eq(ceremonies.pkceKekGeneration, generation))
		.get();
	const resultCount = database
		.select({ total: count() })
		.from(ceremonies)
		.where(
			and(isNotNull(ceremonies.sealedResultEnv), eq(ceremonies.resultKekGeneration, generation)),
		)
		.get();
	if (!credentialCount || !clientCount || !pkceCount || !resultCount)
		throw new Error('Incomplete key retirement counts');
	return {
		credentials: credentialCount.total,
		oauthClients: clientCount.total,
		ceremonies: pkceCount.total + resultCount.total,
	};
}
function totalWrapped(counts: WrappedCounts): number {
	return counts.credentials + counts.oauthClients + counts.ceremonies;
}
export interface OrgKeyGenerationSummary {
	readonly generationId: string;
	readonly generationNumber: number;
	readonly status: KeyRow['keyState'] | 'ready_to_retire';
	readonly rootProvider: KeyRow['rootProvider'];
	readonly rootKeyRef: string;
	readonly rewrapVersion: number;
	readonly wrappedRecords: number;
	readonly counts: WrappedCounts;
	readonly createdAt: string;
	readonly retiredAt: string | null;
	readonly updatedAt: string;
	readonly retirementBlocker: 'key_is_active' | 'rows_remaining' | null;
}
export type OrgKeyLifecycleInspection =
	| { readonly state: 'uninitialized' }
	| {
			readonly state: 'inconsistent';
			readonly reason: 'missing_key_catalog' | 'missing_owner_metadata';
	  }
	| {
			readonly state: 'ready';
			readonly activeGenerationId: string | null;
			readonly generations: readonly OrgKeyGenerationSummary[];
	  };
export function inspectOrgKeyLifecycle(database: VaultSqliteDatabaseV2): OrgKeyLifecycleInspection {
	const rows = database
		.select({
			generationId: keys.orgKeyId,
			generationNumber: keys.orgKeyGeneration,
			keyState: keys.keyState,
			rootProvider: keys.rootProvider,
			rootKeyRef: keys.rootKeyRef,
			rewrapVersion: keys.rewrapVersion,
			createdAt: keys.createdAt,
			retiredAt: keys.retiredAt,
			updatedAt: keys.updatedAt,
		})
		.from(keys)
		.orderBy(keys.orgKeyGeneration)
		.all();
	if (rows.length === 0) {
		const retentionChecks = [
			[metadata, undefined],
			[
				credentials,
				or(isNotNull(credentials.sealedCredentialEnv), isNotNull(credentials.kekGeneration)),
			],
			[clients, or(isNotNull(clients.sealedClientSecretEnv), isNotNull(clients.kekGeneration))],
			[
				ceremonies,
				or(
					isNotNull(ceremonies.pkceKekGeneration),
					isNotNull(ceremonies.sealedResultEnv),
					isNotNull(ceremonies.resultKekGeneration),
				),
			],
		] as const;
		const hasMaterial = retentionChecks.some(
			([table, predicate]) =>
				database
					.select({ present: sql<number>`1` })
					.from(table)
					.where(predicate)
					.limit(1)
					.get() !== undefined,
		);
		return hasMaterial
			? { state: 'inconsistent', reason: 'missing_key_catalog' }
			: { state: 'uninitialized' };
	}
	if (readVaultOwnerOrgId(database) === undefined)
		return { state: 'inconsistent', reason: 'missing_owner_metadata' };
	const generations = rows.map(({ keyState, ...row }): OrgKeyGenerationSummary => {
		const counts = countGeneration(database, row.generationNumber);
		const wrappedRecords = totalWrapped(counts);
		const status = keyState === 'draining' && wrappedRecords === 0 ? 'ready_to_retire' : keyState;
		return Object.assign(row, {
			counts,
			wrappedRecords,
			status,
			retirementBlocker:
				status === 'active' ? 'key_is_active' : status === 'draining' ? 'rows_remaining' : null,
		} as const);
	});
	return {
		state: 'ready',
		activeGenerationId: generations.find((row) => row.status === 'active')?.generationId ?? null,
		generations,
	};
}

function parseStoredWrap(row: KeyRow): WrappedTenantKek | null {
	if (!row.wrappedOrgKeyCiphertext || row.rootWrapFormat !== rootWrapFormatV1) return null;
	try {
		const parsed = wrappedTenantKekSchema.safeParse(JSON.parse(row.wrappedOrgKeyCiphertext));
		if (!parsed.success) return null;
		const wrapped = parsed.data;
		return wrapped.rootKeyRef === row.rootKeyRef &&
			wrapped.rootProvider === row.rootProvider &&
			wrapped.orgKeyGeneration === row.orgKeyGeneration
			? wrapped
			: null;
	} catch {
		return null;
	}
}
export async function resolveStoredOrgKey(
	context: OrgKeyStoreContext,
	generation: number,
): Promise<OrgKeyResolveResult> {
	const { database, orgId, rootWrapper, resolver, vaultEnvironment } = context;
	if (!isCanonicalUuidV7(orgId)) return invalidEntityIdentifier;
	if (readVaultOwnerOrgId(database) !== orgId) return { ok: false, reason: 'org_mismatch' };
	const row = database.select().from(keys).where(eq(keys.orgKeyGeneration, generation)).get();
	if (!row) return { ok: false, reason: 'unknown_generation' };
	if (row.keyState === 'retired') return { ok: false, reason: 'already_retired' };
	const wrapped = parseStoredWrap(row);
	if (!wrapped) return { ok: false, reason: 'malformed' };
	resolver.bindScope({ database, rootWrapper, orgId, vaultEnvironment });
	const resolved = await resolver.resolveGeneration(generation, async () => {
		const unwrapped = await rootWrapper.unwrapTenantKek({
			wrapped,
			orgId,
			vaultEnvironment,
			orgKeyId: row.orgKeyId,
			rootWrapFormat: rootWrapFormatV1,
		});
		if (!unwrapped.ok) return unwrapped;
		const hkdfBaseKey = await importNonExtractableOrgHkdfKey(unwrapped.plaintextTenantKek);
		return { ok: true, key: { orgKeyId: row.orgKeyId, orgKeyGeneration: generation, hkdfBaseKey } };
	});
	if (resolved.ok && resolved.key.orgKeyId !== row.orgKeyId)
		return { ok: false, reason: 'authentication_failed' };
	return resolved;
}
async function prepareKey(context: Mutation, orgKeyGeneration: number): Promise<PreparedKey> {
	const { nowMs, orgId, vaultEnvironment, rootWrapper } = context;
	const orgKeyId = createUuidV7(nowMs);
	const timestamp = new Date(nowMs).toISOString();
	const plaintextTenantKek = randomBytes(32);
	try {
		const result = await rootWrapper.wrapTenantKek({
			orgId,
			orgKeyId,
			orgKeyGeneration,
			vaultEnvironment,
			rootWrapFormat: rootWrapFormatV1,
			plaintextTenantKek,
		});
		if (!result.ok) return result;
		const { wrapped } = result;
		if (
			wrapped.orgKeyGeneration !== orgKeyGeneration ||
			wrapped.rootKeyRef !== rootWrapper.activeRootKeyRef ||
			wrapped.rootProvider !== rootWrapper.activeProvider
		)
			return { ok: false, reason: 'malformed' };
		const hkdfBaseKey = await importNonExtractableOrgHkdfKey(plaintextTenantKek);
		return {
			ok: true,
			key: { orgKeyId, orgKeyGeneration, hkdfBaseKey },
			row: {
				orgKeyId,
				orgKeyGeneration,
				keyState: 'active',
				rootProvider: wrapped.rootProvider,
				rootKeyRef: wrapped.rootKeyRef,
				rootWrapFormat: rootWrapFormatV1,
				wrappedOrgKeyCiphertext: JSON.stringify(wrapped),
				rewrapVersion: 1,
				createdAt: timestamp,
				updatedAt: timestamp,
				rotatedAt: null,
				retiredAt: null,
			},
		};
	} finally {
		plaintextTenantKek.fill(0);
	}
}

async function bootstrap(context: Mutation, inserted?: () => void): Promise<OrgKeyResolveResult> {
	const { database, orgId, resolver, rootWrapper, vaultEnvironment } = context;
	if (!isCanonicalUuidV7(orgId)) return invalidEntityIdentifier;
	if (!vaultEnvironmentSchema.safeParse(vaultEnvironment).success)
		return { ok: false, reason: 'malformed' };
	resolver.bindScope({ database, rootWrapper, orgId, vaultEnvironment });
	return await resolver.resolveBootstrap(async () => {
		const prepared = await prepareKey(context, 1);
		if (!prepared.ok) return prepared;
		const won = context.transactionSync(() => {
			database
				.insert(metadata)
				.values({ singletonSlot: 'org', orgId, createdAt: prepared.row.createdAt })
				.onConflictDoNothing()
				.run();
			if (readVaultOwnerOrgId(database) !== orgId) return false;
			return (
				database
					.insert(keys)
					.values(prepared.row)
					.onConflictDoNothing()
					.returning({ id: keys.orgKeyId })
					.get() !== undefined
			);
		});
		if (won) {
			inserted?.();
			return { ok: true, key: prepared.key };
		}
		const active = readActive(database);
		return active
			? await resolveStoredOrgKey(context, active.orgKeyGeneration)
			: { ok: false, reason: 'stale_writer' };
	});
}

export async function resolveActiveOrgKeyForStrictWrite(
	context: OrgKeyStoreContext,
): Promise<OrgKeyResolveResult | { readonly ok: false; readonly reason: 'uninitialized' }> {
	const active = readActive(context.database);
	if (!active) {
		const owner = readVaultOwnerOrgId(context.database);
		if (owner !== undefined && owner !== context.orgId)
			return { ok: false, reason: 'org_mismatch' };
		return { ok: false, reason: 'uninitialized' };
	}
	const result = await resolveStoredOrgKey(context, active.orgKeyGeneration);
	if (result.ok && !isActiveOrgKey(context.database, result.key))
		return { ok: false, reason: 'stale_writer' };
	return result;
}

export async function ensureActiveOrgKeyForWrite(context: Mutation): Promise<OrgKeyResolveResult> {
	const active = readActive(context.database);
	const result = active
		? await resolveStoredOrgKey(context, active.orgKeyGeneration)
		: await bootstrap(context);
	if (result.ok && !isActiveOrgKey(context.database, result.key))
		return { ok: false, reason: 'stale_writer' };
	return result;
}
/** Recheck inside the same transaction as the envelope write, after asynchronous sealing. */
export function isActiveOrgKey(database: VaultSqliteDatabaseV2, key: ResolvedOrgKey): boolean {
	const active = readActive(database);
	return active?.orgKeyId === key.orgKeyId && active.orgKeyGeneration === key.orgKeyGeneration;
}
export async function initializeOrgKey(
	context: Mutation,
): Promise<
	KeyFailure | { ok: false; reason: 'already_initialized' } | { ok: true; orgKeyGeneration: 1 }
> {
	const owner = readVaultOwnerOrgId(context.database);
	if (owner !== undefined && owner !== context.orgId) return { ok: false, reason: 'org_mismatch' };
	if (readActive(context.database)) return { ok: false, reason: 'already_initialized' };
	let created = false;
	const result = await bootstrap(context, () => {
		created = true;
	});
	if (!result.ok) return result;
	return created ? { ok: true, orgKeyGeneration: 1 } : { ok: false, reason: 'already_initialized' };
}
export async function rotateOrgKey(
	context: Mutation & { readonly expectedActiveGeneration: number },
): Promise<
	| KeyFailure
	| { ok: false; reason: 'uninitialized' | 'generation_exhausted' }
	| { ok: true; orgKeyGeneration: number }
> {
	const { database, expectedActiveGeneration } = context;
	const active = readActive(database);
	if (!active) return { ok: false, reason: 'uninitialized' };
	if (active.orgKeyGeneration !== expectedActiveGeneration)
		return { ok: false, reason: 'stale_writer' };
	if (expectedActiveGeneration >= 0xffff_ffff) return { ok: false, reason: 'generation_exhausted' };
	const current = await resolveStoredOrgKey(context, expectedActiveGeneration);
	if (!current.ok) return current;
	const prepared = await prepareKey(context, expectedActiveGeneration + 1);
	if (!prepared.ok) return prepared;
	const committed = context.transactionSync(() => {
		if (!isActiveOrgKey(database, current.key)) return false;
		database
			.update(keys)
			.set({
				keyState: 'draining',
				rotatedAt: prepared.row.createdAt,
				updatedAt: prepared.row.createdAt,
			})
			.where(eq(keys.orgKeyId, current.key.orgKeyId))
			.run();
		database.insert(keys).values(prepared.row).run();
		return true;
	});
	if (!committed) return { ok: false, reason: 'stale_writer' };
	context.resolver.invalidateAll();
	return { ok: true, orgKeyGeneration: prepared.row.orgKeyGeneration };
}
export type RetireOrgKeyResult =
	| { ok: true; orgKeyGeneration: number }
	| {
			ok: false;
			reason: 'org_mismatch' | 'unknown_generation' | 'key_is_active' | 'already_retired';
	  }
	| { ok: false; reason: 'rows_remaining'; remaining: WrappedCounts };
export function retireOrgKey(
	context: Mutation & { readonly orgKeyGeneration: number },
): RetireOrgKeyResult {
	const { database, orgKeyGeneration } = context;
	const result = context.transactionSync((): RetireOrgKeyResult => {
		const row = database
			.select()
			.from(keys)
			.where(eq(keys.orgKeyGeneration, orgKeyGeneration))
			.get();
		if (!row) return { ok: false, reason: 'unknown_generation' };
		if (readVaultOwnerOrgId(database) !== context.orgId)
			return { ok: false, reason: 'org_mismatch' };
		if (row.keyState === 'active') return { ok: false, reason: 'key_is_active' };
		if (row.keyState === 'retired') return { ok: false, reason: 'already_retired' };
		const remaining = countGeneration(database, orgKeyGeneration);
		if (totalWrapped(remaining) > 0) return { ok: false, reason: 'rows_remaining', remaining };
		const timestamp = new Date(context.nowMs).toISOString();
		database
			.update(keys)
			.set({
				keyState: 'retired',
				wrappedOrgKeyCiphertext: null,
				retiredAt: timestamp,
				updatedAt: timestamp,
			})
			.where(eq(keys.orgKeyId, row.orgKeyId))
			.run();
		return { ok: true, orgKeyGeneration };
	});
	if (result.ok) context.resolver.invalidateAll();
	return result;
}
