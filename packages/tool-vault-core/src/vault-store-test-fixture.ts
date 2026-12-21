import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
	openNodeVaultSqliteDatabase,
	type NodeVaultSqliteDatabase,
} from '#tool-vault-core/node-sqlite/node-vault-sqlite-database';
import type { VaultSqliteDatabaseV2 } from '#tool-vault-core/org-key-lifecycle-store';
import type { RootKekRing } from '#tool-vault-core/root-kek-ring';
import { encodeBase64Url } from '#tool-vault-core/vault-byte-encoding';
import type { VaultCredentialMaterial } from '#tool-vault-core/vault-credential-payload';
import type { VaultLifecycleStore } from '#tool-vault-core/vault-lifecycle-store';
import { createOrgVaultSession } from '#tool-vault-core/vault-org-session';
import type { VaultSqliteTransactionPort } from '#tool-vault-core/vault-store-port';

export const vaultEnvironment = 'test';
export function syntheticRootKeyRing(index: number, seed: number = index): RootKekRing {
	const rootKeyRef = `root.${index}`;
	return {
		activeRootKeyRef: rootKeyRef,
		keys: [{ rootKeyRef, keyBase64Url: encodeBase64Url(new Uint8Array(32).fill(seed)) }],
	};
}

/** A distinct canonical lowercase UUIDv7 per `sequence`, for ceremony, lease and dispatch ids. */
export function syntheticUuidV7(sequence: number): string {
	return `01900000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
}

export const orgA = '01900000-0000-7000-8000-0000000000a0';
export const orgB = '01900000-0000-7000-8000-0000000000b0';
export const alice = '01900000-0000-7000-8000-00000000a11c';
export const connectorLinear = '01900000-0000-7000-8000-00000000c0c0';
export const accountLinear = '01900000-0000-7000-8000-00000000acc1';

export function credentialMaterial(
	accessToken: string,
	overrides: Partial<VaultCredentialMaterial> = {},
): VaultCredentialMaterial {
	return {
		ownerPersonId: alice,
		providerSubject: 'linear-user-42',
		grantedScopes: ['issues:write'],
		allowedHosts: ['api.linear.example'],
		tokenType: 'Bearer',
		accessToken,
		refreshToken: `refresh-${accessToken}`,
		accessExpiresAtMs: 3_600_000,
		...overrides,
	};
}

/**
 * Runs `beforeTransaction(n)` just before the n-th (1-based) transaction on `inner` begins, so a
 * test can interleave another instance's write between an operation's read and its commit.
 */
export function interceptTransactions(
	inner: VaultSqliteTransactionPort,
	beforeTransaction: (transactionNumber: number) => void,
): VaultSqliteTransactionPort {
	let transactionNumber = 0;
	return {
		database: inner.database,
		runInTransaction<Result>(work: (database: VaultSqliteDatabaseV2) => Result): Result {
			transactionNumber += 1;
			beforeTransaction(transactionNumber);
			return inner.runInTransaction(work);
		},
	};
}

/** One file-backed Vault database under a test-owned temporary directory. */
export interface TemporaryVaultFile {
	readonly filePath: string;
	open(
		rootKeyRing: RootKekRing,
		orgId?: string,
	): { store: VaultLifecycleStore; database: NodeVaultSqliteDatabase };
	/** Opens a connection whose transactions each run `beforeTransaction` first. */
	openIntercepted(
		rootKeyRing: RootKekRing,
		beforeTransaction: (transactionNumber: number) => void,
	): VaultLifecycleStore;
	dispose(): void;
}

export function createTemporaryVaultFile(): TemporaryVaultFile {
	const directory = mkdtempSync(path.join(tmpdir(), 'tool-vault-core-'));
	const filePath = path.join(directory, 'org-vault.sqlite');
	const opened: NodeVaultSqliteDatabase[] = [];
	return {
		filePath,
		open(rootKeyRing, orgId = orgA) {
			const database = openNodeVaultSqliteDatabase({ filePath });
			opened.push(database);
			return {
				store: createOrgVaultSession({
					orgId,
					rootKeyRing,
					vaultEnvironment,
					transactions: database.transactions,
				}).store,
				database,
			};
		},
		openIntercepted(rootKeyRing, beforeTransaction) {
			const database = openNodeVaultSqliteDatabase({ filePath });
			opened.push(database);
			return createOrgVaultSession({
				vaultEnvironment,
				orgId: orgA,
				rootKeyRing,
				transactions: interceptTransactions(database.transactions, beforeTransaction),
			}).store;
		},
		dispose() {
			for (const database of opened) {
				database.close();
			}
			rmSync(directory, { recursive: true, force: true });
		},
	};
}

export const secretClient = {
	clientConfigId: syntheticUuidV7(310),
	connectorId: connectorLinear,
	clientMode: 'platform_app',
	issuerUrl: 'https://accounts.example',
	tokenEndpointUrl: 'https://accounts.example/token',
	allowedHosts: ['api.linear.example'],
	clientId: 'synthetic',
	clientSecret: 'synthetic-secret',
} as const;
export const firstCeremony = {
	ceremonyId: syntheticUuidV7(311),
	personId: alice,
	connectorId: connectorLinear,
	accountId: accountLinear,
	expectedPriorGeneration: 0,
	targetGeneration: 1,
	pkceVerifier: 'synthetic-verifier',
	nowMs: 2_000_000,
	expiresAtMs: 2_900_000,
} as const;
export const firstRefreshLease = {
	accountId: accountLinear,
	accountGeneration: 1,
	refreshLeaseId: syntheticUuidV7(312),
	leaseDurationMs: 30_000,
	nowMs: firstCeremony.nowMs,
};

export async function consumeFirstCeremony(store: VaultLifecycleStore): Promise<void> {
	const created = await store.createOAuthCeremony(firstCeremony);
	if (!created.ok) throw new Error(created.reason);
	const consumed = await store.consumeOAuthCeremony({
		sealedState: created.sealedState,
		sessionPersonId: alice,
		nowMs: firstCeremony.nowMs,
	});
	if (!consumed.ok) throw new Error(consumed.reason);
}
