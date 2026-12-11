import { eq } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';

import type { VaultKekRing } from '#tool-vault-core/vault-kek-ring';
import {
	vaultKekCommitFloor,
	vaultKekCommitFloorSlot,
	type VaultSqliteSchema,
} from '#tool-vault-core/vault-sqlite-schema';

/**
 * The one storage seam the Vault lifecycle store needs: a synchronous SQLite transaction over
 * the Drizzle Vault schema. Cloudflare composes it from Durable Object SQLite
 * (`storage.transactionSync`); Node composes it from `better-sqlite3` (`./node-sqlite`).
 *
 * WebCrypto is asynchronous and SQLite transactions here are synchronous, so the store seals or
 * opens envelopes outside a transaction and then commits with a conditional write that
 * re-checks every fence it read (generation, version, lease, envelope bytes).
 */
export type VaultSqliteDatabase = BaseSQLiteDatabase<'sync', unknown, VaultSqliteSchema>;

export interface VaultSqliteTransactionPort {
	/** Runs `work` in one SQLite transaction; a throw rolls the whole transaction back. */
	runInTransaction<Result>(work: (database: VaultSqliteDatabase) => Result): Result;
}

/** Everything a lifecycle operation runs against: one organization's Vault and its key ring. */
export interface VaultStoreContext {
	readonly orgId: string;
	readonly keyRing: VaultKekRing;
	readonly transactions: VaultSqliteTransactionPort;
}

/** Refusal shared by every envelope write: the writer's key is older than the commit floor. */
export type VaultWriterRefusal = 'vault_not_booted' | 'stale_writer';

/** UTC RFC 3339 text for the store's TEXT timestamps; the caller always supplies the time. */
export function vaultTimestamp(epochMs: number): string {
	return new Date(epochMs).toISOString();
}

export function readCommitFloorRow(
	database: VaultSqliteDatabase,
): typeof vaultKekCommitFloor.$inferSelect | undefined {
	return database
		.select()
		.from(vaultKekCommitFloor)
		.where(eq(vaultKekCommitFloor.singletonSlot, vaultKekCommitFloorSlot))
		.get();
}

/**
 * Checked inside every transaction that writes an envelope: a writer whose key generation is
 * below `kek_commit_floor_generation` must not commit, so a stale instance still holding the
 * old ring can never add rows the rotation sweep has already passed.
 */
export function refuseWriterBelowCommitFloor(
	database: VaultSqliteDatabase,
	writeKekGen: number,
): VaultWriterRefusal | null {
	const floor = readCommitFloorRow(database);
	if (floor === undefined) {
		return 'vault_not_booted';
	}
	return writeKekGen < floor.kekCommitFloorGeneration ? 'stale_writer' : null;
}

/** Sorted, lower-cased, de-duplicated host list: the one form hints and payloads are compared in. */
export function normalizeAllowedHosts(hosts: readonly string[]): readonly string[] {
	return [...new Set(hosts.map((host) => host.toLowerCase()))].toSorted();
}

export function bytesAreEqual(left: Uint8Array, right: Uint8Array): boolean {
	if (left.byteLength !== right.byteLength) {
		return false;
	}
	return left.every((byte, index) => byte === right[index]);
}
