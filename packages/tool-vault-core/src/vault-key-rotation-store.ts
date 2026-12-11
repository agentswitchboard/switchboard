import { and, count, eq, gt, isNotNull, isNull, lt, lte } from 'drizzle-orm';

import {
	invalidEntityIdentifier,
	isCanonicalUuidV7,
} from '#tool-vault-core/vault-entity-identifiers';
import {
	computeKekVerifierV1,
	rewrapVaultEnvelopeV1,
	verifyKekVerifierV1,
} from '#tool-vault-core/vault-envelope-crypto';
import { findVaultKek } from '#tool-vault-core/vault-kek-ring';
import {
	vaultCredentials,
	vaultKekCommitFloor,
	vaultKekCommitFloorSlot,
	vaultOAuthCeremonies,
	vaultOAuthClients,
} from '#tool-vault-core/vault-sqlite-schema';
import {
	readCommitFloorRow,
	refuseWriterBelowCommitFloor,
	vaultTimestamp,
	type VaultSqliteDatabase,
	type VaultStoreContext,
} from '#tool-vault-core/vault-store-port';

/**
 * Key-ring boot, the monotonic commit floor and the resumable three-table KEK rotation sweep
 * (program design §3b, Sol F10).
 *
 * - Boot verifies `kek_verifier_v1` against the floor generation's key, refuses a ring whose
 *   write key is below the floor, and advances the floor (setting `needs_resweep`) when the
 *   write key is newer.
 * - The sweep re-wraps row DEKs from older generations in `vault_credentials`,
 *   `vault_oauth_clients` and `vault_oauth_ceremonies` (PKCE verifier and staged result), one
 *   bounded batch per call, each row committed only if it is unchanged since it was read.
 * - An old key may be retired only after all three tables are clear of it and every sealed
 *   OAuth state and poll capability it could have sealed has expired.
 */
export type VaultKeyRingBootResult =
	| {
			readonly ok: true;
			readonly status: 'initialized' | 'ready' | 'rotation_started';
			readonly floorGeneration: number;
			readonly needsResweep: boolean;
	  }
	| {
			readonly ok: false;
			readonly reason:
				| 'invalid_identifier'
				| 'stale_writer'
				| 'floor_key_missing'
				| 'kek_verifier_mismatch'
				| 'concurrent_boot';
	  };

const maxBootAttempts = 3;

/**
 * Verifies and, when the write key is newer, advances the commit floor. Every write here is a
 * compare-and-set on what was read; losing a race to another instance re-reads and decides again.
 */
export async function bootVaultKeyRing(
	context: VaultStoreContext,
	nowMs: number,
): Promise<VaultKeyRingBootResult> {
	if (!isCanonicalUuidV7(context.orgId)) {
		return invalidEntityIdentifier;
	}
	return await bootVaultKeyRingAttempt(context, nowMs, 1);
}

async function bootVaultKeyRingAttempt(
	context: VaultStoreContext,
	nowMs: number,
	attempt: number,
): Promise<VaultKeyRingBootResult> {
	if (attempt > maxBootAttempts) {
		return { ok: false, reason: 'concurrent_boot' };
	}
	const writeKey = context.keyRing.writeKey;
	const floor = context.transactions.runInTransaction((database) => readCommitFloorRow(database));
	if (floor === undefined) {
		const verifier = await computeKekVerifierV1(writeKey, context.orgId);
		const inserted = context.transactions.runInTransaction((database) =>
			database
				.insert(vaultKekCommitFloor)
				.values({
					singletonSlot: vaultKekCommitFloorSlot,
					kekCommitFloorGeneration: writeKey.kekGen,
					kekVerifierV1: verifier,
					needsResweep: 0,
					updatedAt: vaultTimestamp(nowMs),
				})
				.onConflictDoNothing()
				.returning()
				.all(),
		);
		return inserted.length === 1
			? { ok: true, status: 'initialized', floorGeneration: writeKey.kekGen, needsResweep: false }
			: await bootVaultKeyRingAttempt(context, nowMs, attempt + 1);
	}
	if (writeKey.kekGen < floor.kekCommitFloorGeneration) {
		return { ok: false, reason: 'stale_writer' };
	}
	const floorKey = findVaultKek(context.keyRing, floor.kekCommitFloorGeneration);
	if (floorKey === null) {
		return { ok: false, reason: 'floor_key_missing' };
	}
	if (!(await verifyKekVerifierV1(floorKey, context.orgId, floor.kekVerifierV1))) {
		return { ok: false, reason: 'kek_verifier_mismatch' };
	}
	if (writeKey.kekGen === floor.kekCommitFloorGeneration) {
		return {
			ok: true,
			status: 'ready',
			floorGeneration: floor.kekCommitFloorGeneration,
			needsResweep: floor.needsResweep === 1,
		};
	}
	const nextVerifier = await computeKekVerifierV1(writeKey, context.orgId);
	const advanced = context.transactions.runInTransaction((database) =>
		database
			.update(vaultKekCommitFloor)
			.set({
				kekCommitFloorGeneration: writeKey.kekGen,
				kekVerifierV1: nextVerifier,
				needsResweep: 1,
				updatedAt: vaultTimestamp(nowMs),
			})
			.where(
				and(
					eq(vaultKekCommitFloor.singletonSlot, vaultKekCommitFloorSlot),
					eq(vaultKekCommitFloor.kekCommitFloorGeneration, floor.kekCommitFloorGeneration),
					eq(vaultKekCommitFloor.kekVerifierV1, floor.kekVerifierV1),
				),
			)
			.returning()
			.all(),
	);
	return advanced.length === 1
		? { ok: true, status: 'rotation_started', floorGeneration: writeKey.kekGen, needsResweep: true }
		: await bootVaultKeyRingAttempt(context, nowMs, attempt + 1);
}

export interface VaultRotationTableCounts {
	readonly credentials: number;
	readonly oauthClients: number;
	readonly ceremonies: number;
}

/** Rows whose envelopes are still wrapped at or below `kekGen`, per table. */
export function countRowsWrappedAtOrBelow(
	database: VaultSqliteDatabase,
	kekGen: number,
): VaultRotationTableCounts {
	const credentials = database
		.select({ rows: count() })
		.from(vaultCredentials)
		.where(
			and(
				isNotNull(vaultCredentials.sealedCredentialEnv),
				lte(vaultCredentials.kekGeneration, kekGen),
			),
		)
		.get();
	const oauthClients = database
		.select({ rows: count() })
		.from(vaultOAuthClients)
		.where(
			and(
				isNotNull(vaultOAuthClients.sealedClientSecretEnv),
				lte(vaultOAuthClients.kekGeneration, kekGen),
			),
		)
		.get();
	const ceremonies = database
		.select({ rows: count() })
		.from(vaultOAuthCeremonies)
		.where(lte(vaultOAuthCeremonies.kekGeneration, kekGen))
		.get();
	return {
		credentials: credentials?.rows ?? 0,
		oauthClients: oauthClients?.rows ?? 0,
		ceremonies: ceremonies?.rows ?? 0,
	};
}

export type VaultRotationSweepResult =
	| {
			readonly ok: true;
			readonly rewrapped: VaultRotationTableCounts;
			readonly unreadableRows: number;
			readonly completed: boolean;
	  }
	| { readonly ok: false; readonly reason: 'vault_not_booted' | 'stale_writer' | 'boot_required' };

type SweepTarget =
	| {
			readonly table: 'credentials';
			readonly accountId: string;
			readonly kekGeneration: number;
			readonly envelope: Uint8Array;
	  }
	| {
			readonly table: 'oauthClients';
			readonly clientConfigId: string;
			readonly kekGeneration: number;
			readonly envelope: Uint8Array;
	  }
	| {
			readonly table: 'ceremonies';
			readonly ceremonyId: string;
			readonly accountId: string;
			readonly kekGeneration: number;
			readonly verifierEnvelope: Uint8Array;
			readonly resultEnvelope: Uint8Array | null;
	  };

function selectSweepTargets(
	database: VaultSqliteDatabase,
	floorGeneration: number,
	batchSize: number,
): SweepTarget[] {
	const targets: SweepTarget[] = [];
	for (const row of database
		.select()
		.from(vaultCredentials)
		.where(
			and(
				isNotNull(vaultCredentials.sealedCredentialEnv),
				lt(vaultCredentials.kekGeneration, floorGeneration),
			),
		)
		.limit(batchSize)
		.all()) {
		if (row.sealedCredentialEnv !== null && row.kekGeneration !== null) {
			targets.push({
				table: 'credentials',
				accountId: row.accountId,
				kekGeneration: row.kekGeneration,
				envelope: row.sealedCredentialEnv,
			});
		}
	}
	for (const row of database
		.select()
		.from(vaultOAuthClients)
		.where(
			and(
				isNotNull(vaultOAuthClients.sealedClientSecretEnv),
				lt(vaultOAuthClients.kekGeneration, floorGeneration),
			),
		)
		.limit(Math.max(0, batchSize - targets.length))
		.all()) {
		if (row.sealedClientSecretEnv !== null && row.kekGeneration !== null) {
			targets.push({
				table: 'oauthClients',
				clientConfigId: row.clientConfigId,
				kekGeneration: row.kekGeneration,
				envelope: row.sealedClientSecretEnv,
			});
		}
	}
	for (const row of database
		.select()
		.from(vaultOAuthCeremonies)
		.where(lt(vaultOAuthCeremonies.kekGeneration, floorGeneration))
		.limit(Math.max(0, batchSize - targets.length))
		.all()) {
		targets.push({
			table: 'ceremonies',
			ceremonyId: row.ceremonyId,
			accountId: row.accountId,
			kekGeneration: row.kekGeneration,
			verifierEnvelope: row.sealedPkceVerifierEnv,
			resultEnvelope: row.sealedResultEnv,
		});
	}
	return targets;
}

/** Commits `work` only while this writer's key is still at the commit floor; `null` when refused. */
function commitWhenWriterCurrent<Row>(
	context: VaultStoreContext,
	work: (database: VaultSqliteDatabase) => Row[],
): Row[] | null {
	return context.transactions.runInTransaction((database) =>
		refuseWriterBelowCommitFloor(database, context.keyRing.writeKey.kekGen) === null
			? work(database)
			: null,
	);
}

type SweepRowOutcome = 'rewrapped' | 'unreadable' | 'changed' | 'stale_writer';

function committedOutcome(updated: readonly unknown[] | null): SweepRowOutcome {
	if (updated === null) return 'stale_writer';
	return updated.length === 1 ? 'rewrapped' : 'changed';
}

/** Re-wraps one target and commits it only if the row still holds the envelopes that were read. */
async function rewrapSweepTarget(
	context: VaultStoreContext,
	target: SweepTarget,
): Promise<SweepRowOutcome> {
	const rewrap = async (
		rowId: string,
		envelopeBytes: Uint8Array,
	): Promise<Uint8Array<ArrayBuffer> | null> => {
		const result = await rewrapVaultEnvelopeV1({
			keyRing: context.keyRing,
			orgId: context.orgId,
			rowId,
			envelopeBytes,
		});
		return result.ok ? result.envelopeBytes : null;
	};
	const writeKekGen = context.keyRing.writeKey.kekGen;
	switch (target.table) {
		case 'credentials': {
			const next = await rewrap(target.accountId, target.envelope);
			if (next === null) return 'unreadable';
			const updated = commitWhenWriterCurrent(context, (database) =>
				database
					.update(vaultCredentials)
					.set({ sealedCredentialEnv: next, kekGeneration: writeKekGen })
					.where(
						and(
							eq(vaultCredentials.accountId, target.accountId),
							eq(vaultCredentials.kekGeneration, target.kekGeneration),
							eq(vaultCredentials.sealedCredentialEnv, target.envelope),
						),
					)
					.returning({ accountId: vaultCredentials.accountId })
					.all(),
			);
			return committedOutcome(updated);
		}
		case 'oauthClients': {
			const next = await rewrap(target.clientConfigId, target.envelope);
			if (next === null) return 'unreadable';
			const updated = commitWhenWriterCurrent(context, (database) =>
				database
					.update(vaultOAuthClients)
					.set({ sealedClientSecretEnv: next, kekGeneration: writeKekGen })
					.where(
						and(
							eq(vaultOAuthClients.clientConfigId, target.clientConfigId),
							eq(vaultOAuthClients.kekGeneration, target.kekGeneration),
							eq(vaultOAuthClients.sealedClientSecretEnv, target.envelope),
						),
					)
					.returning({ clientConfigId: vaultOAuthClients.clientConfigId })
					.all(),
			);
			return committedOutcome(updated);
		}
		case 'ceremonies': {
			const nextVerifier = await rewrap(target.ceremonyId, target.verifierEnvelope);
			const nextResult =
				target.resultEnvelope === null
					? null
					: await rewrap(target.accountId, target.resultEnvelope);
			if (nextVerifier === null || (target.resultEnvelope !== null && nextResult === null))
				return 'unreadable';
			const updated = commitWhenWriterCurrent(context, (database) =>
				database
					.update(vaultOAuthCeremonies)
					.set({
						sealedPkceVerifierEnv: nextVerifier,
						sealedResultEnv: nextResult,
						kekGeneration: writeKekGen,
					})
					.where(
						and(
							eq(vaultOAuthCeremonies.ceremonyId, target.ceremonyId),
							eq(vaultOAuthCeremonies.kekGeneration, target.kekGeneration),
							eq(vaultOAuthCeremonies.sealedPkceVerifierEnv, target.verifierEnvelope),
							target.resultEnvelope === null
								? isNull(vaultOAuthCeremonies.sealedResultEnv)
								: eq(vaultOAuthCeremonies.sealedResultEnv, target.resultEnvelope),
						),
					)
					.returning({ ceremonyId: vaultOAuthCeremonies.ceremonyId })
					.all(),
			);
			return committedOutcome(updated);
		}
		default: {
			const unhandled: never = target;
			throw new Error(`unhandled sweep target ${JSON.stringify(unhandled)}`);
		}
	}
}

export interface SweepVaultKekRotationProps {
	/** Upper bound on rows re-wrapped by this call, across all three tables in table order. */
	readonly batchSize: number;
	readonly nowMs: number;
}

/**
 * One bounded, idempotent step of the rotation sweep. Call until `completed`; a crash between
 * calls loses nothing because each row records its own `kek_generation` and `needs_resweep`
 * stays set until no row below the floor remains.
 */
export async function sweepVaultKekRotation(
	context: VaultStoreContext,
	props: SweepVaultKekRotationProps,
): Promise<VaultRotationSweepResult> {
	const floor = context.transactions.runInTransaction((database) => readCommitFloorRow(database));
	if (floor === undefined) {
		return { ok: false, reason: 'vault_not_booted' };
	}
	const writeKekGen = context.keyRing.writeKey.kekGen;
	if (writeKekGen < floor.kekCommitFloorGeneration) {
		return { ok: false, reason: 'stale_writer' };
	}
	if (writeKekGen > floor.kekCommitFloorGeneration) {
		return { ok: false, reason: 'boot_required' };
	}
	const targets = context.transactions.runInTransaction((database) =>
		selectSweepTargets(database, floor.kekCommitFloorGeneration, props.batchSize),
	);
	// Each row commits in its own conditional transaction, so a crash keeps every finished row.
	const outcomes = await Promise.all(
		targets.map(async (target) => await rewrapSweepTarget(context, target)),
	);
	const rewrapped = { credentials: 0, oauthClients: 0, ceremonies: 0 };
	let unreadableRows = 0;
	for (const [index, outcome] of outcomes.entries()) {
		const table = targets[index]?.table;
		if (outcome === 'rewrapped' && table !== undefined) rewrapped[table] += 1;
		if (outcome === 'unreadable') unreadableRows += 1;
	}
	const completed = context.transactions.runInTransaction((database) => {
		const remaining = countRowsWrappedAtOrBelow(database, floor.kekCommitFloorGeneration - 1);
		if (remaining.credentials + remaining.oauthClients + remaining.ceremonies > 0) {
			return false;
		}
		database
			.update(vaultKekCommitFloor)
			.set({ needsResweep: 0, updatedAt: vaultTimestamp(props.nowMs) })
			.where(
				and(
					eq(vaultKekCommitFloor.singletonSlot, vaultKekCommitFloorSlot),
					eq(vaultKekCommitFloor.kekCommitFloorGeneration, floor.kekCommitFloorGeneration),
					eq(vaultKekCommitFloor.needsResweep, 1),
				),
			)
			.run();
		return true;
	});
	return { ok: true, rewrapped, unreadableRows, completed };
}

export interface CanRetireVaultKekProps {
	readonly kekGen: number;
	readonly nowMs: number;
	/** The longest lifetime of any poll capability sealed before the floor last moved. */
	readonly pollCapabilityLifetimeMs: number;
}

export type CanRetireVaultKekResult =
	| { readonly retirable: true }
	| {
			readonly retirable: false;
			readonly reason: 'vault_not_booted' | 'still_write_generation' | 'sweep_pending';
	  }
	| {
			readonly retirable: false;
			readonly reason: 'rows_remaining';
			readonly remaining: VaultRotationTableCounts;
	  }
	| {
			readonly retirable: false;
			readonly reason: 'active_ceremonies';
			readonly activeCeremonies: number;
	  }
	| {
			readonly retirable: false;
			readonly reason: 'poll_capability_window_open';
			readonly openUntilMs: number;
	  };

/**
 * The retirement barrier for one old read key: the sweep finished, no row in any of the three
 * tables is still wrapped at or below it, no unconsumed ceremony could still present OAuth state
 * it sealed, and every poll capability it could have sealed has expired.
 */
export function canRetireVaultKek(
	context: VaultStoreContext,
	props: CanRetireVaultKekProps,
): CanRetireVaultKekResult {
	return context.transactions.runInTransaction((database): CanRetireVaultKekResult => {
		const floor = readCommitFloorRow(database);
		if (floor === undefined) {
			return { retirable: false, reason: 'vault_not_booted' };
		}
		if (props.kekGen >= floor.kekCommitFloorGeneration) {
			return { retirable: false, reason: 'still_write_generation' };
		}
		if (floor.needsResweep === 1) {
			return { retirable: false, reason: 'sweep_pending' };
		}
		const remaining = countRowsWrappedAtOrBelow(database, props.kekGen);
		if (remaining.credentials + remaining.oauthClients + remaining.ceremonies > 0) {
			return { retirable: false, reason: 'rows_remaining', remaining };
		}
		const active = database
			.select({ rows: count() })
			.from(vaultOAuthCeremonies)
			.where(
				and(
					isNull(vaultOAuthCeremonies.consumedAt),
					gt(vaultOAuthCeremonies.expiresAt, vaultTimestamp(props.nowMs)),
				),
			)
			.get();
		const activeCeremonies = active?.rows ?? 0;
		if (activeCeremonies > 0) {
			return { retirable: false, reason: 'active_ceremonies', activeCeremonies };
		}
		const openUntilMs = Date.parse(floor.updatedAt) + props.pollCapabilityLifetimeMs;
		if (props.nowMs < openUntilMs) {
			return { retirable: false, reason: 'poll_capability_window_open', openUntilMs };
		}
		return { retirable: true };
	});
}
