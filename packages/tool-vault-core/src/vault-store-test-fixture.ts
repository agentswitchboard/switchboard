import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
	openNodeVaultSqliteDatabase,
	type NodeVaultSqliteDatabase,
} from '#tool-vault-core/node-sqlite/node-vault-sqlite-database';
import type { VaultCredentialMaterial } from '#tool-vault-core/vault-credential-payload';
import type { VaultKek, VaultKekRing } from '#tool-vault-core/vault-kek-ring';
import {
	createVaultLifecycleStore,
	type VaultLifecycleStore,
} from '#tool-vault-core/vault-lifecycle-store';
import type {
	VaultSqliteDatabase,
	VaultSqliteTransactionPort,
} from '#tool-vault-core/vault-store-port';

/** A deterministic synthetic KEK; `seed` varies the key bytes independently of the generation. */
export function syntheticKek(kekGen: number, seed: number = kekGen): VaultKek {
	const keyMaterial = new Uint8Array(32);
	for (let index = 0; index < keyMaterial.length; index += 1) {
		keyMaterial[index] = (seed * 31 + index * 7) % 256;
	}
	return { kekId: `kek-${kekGen}`, kekGen, keyMaterial };
}

export function syntheticKeyRing(
	writeKekGen: number,
	readKekGens: readonly number[] = [],
): VaultKekRing {
	return {
		writeKey: syntheticKek(writeKekGen),
		readKeys: readKekGens.map((kekGen) => syntheticKek(kekGen)),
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
		runInTransaction<Result>(work: (database: VaultSqliteDatabase) => Result): Result {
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
		keyRing: VaultKekRing,
		orgId?: string,
	): { store: VaultLifecycleStore; database: NodeVaultSqliteDatabase };
	/** Opens a connection whose transactions each run `beforeTransaction` first. */
	openIntercepted(
		keyRing: VaultKekRing,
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
		open(keyRing, orgId = orgA) {
			const database = openNodeVaultSqliteDatabase({ filePath });
			opened.push(database);
			return {
				store: createVaultLifecycleStore({ orgId, keyRing, transactions: database.transactions }),
				database,
			};
		},
		openIntercepted(keyRing, beforeTransaction) {
			const database = openNodeVaultSqliteDatabase({ filePath });
			opened.push(database);
			return createVaultLifecycleStore({
				orgId: orgA,
				keyRing,
				transactions: interceptTransactions(database.transactions, beforeTransaction),
			});
		},
		dispose() {
			for (const database of opened) {
				database.close();
			}
			rmSync(directory, { recursive: true, force: true });
		},
	};
}
