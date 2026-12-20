import { sql, type SQL } from 'drizzle-orm';

import type {
	AtomicStatement,
	AtomicStatementGroup,
} from '#sign-in-core/contracts/sign-in-platform';
import type {
	LifecycleOperation,
	OperationReceipt,
} from '#sign-in-core/signing-keys/custody-operations';
import { MAX_RESERVATIONS_PER_KEK_GENERATION } from '#sign-in-core/signing-keys/dual-slot-kek-machine';
import { authorizesRecoverySeal } from '#sign-in-core/signing-keys/independent-recovery-auth';
import type { SignInDatabase } from '#sign-in-core/storage/models/sign-in-database';
import {
	organization,
	organizationAuthorizationRevisions as revisions,
} from '#sign-in-core/storage/sign-in-schema';
import {
	signInKekRotationOperations as rotations,
	signInKekGenerationReservations as quotas,
	signInKekDualSlotState as ledger,
	signInSigningKeys as keys,
	signInSigningKeyOperations as operations,
	signInSigningKeyState as state,
} from '#sign-in-core/storage/sign-in-signing-key-schema';
interface BatchInput {
	readonly writeSlot?: string | undefined;
	readonly database: SignInDatabase;
	readonly op: LifecycleOperation;
	readonly expectedDbIdentity: string;
	readonly expectedRestoreEpoch: number;
	readonly attemptId: string;
	readonly fingerprint: string;
	readonly receipt: OperationReceipt;
	readonly now: number;
	readonly verified: boolean;
}
interface RowCountBound {
	readonly min: number;
	readonly max: number;
}
const exactlyOne: RowCountBound = { min: 1, max: 1 };
interface CustodyBatch {
	readonly group: AtomicStatementGroup;
	readonly counts: readonly RowCountBound[];
}
const noActive = sql`NOT EXISTS (SELECT 1 FROM ${keys} WHERE slot='active')`;
const roomForRotation = sql`(NOT EXISTS (SELECT 1 FROM ${keys} WHERE slot='grace') OR ${noActive})`;

function eligibility(input: BatchInput): SQL {
	const { op, expectedDbIdentity: identity } = input;
	if (op.kind === 'genesis' || (op.kind === 'beginRecovery' && op.expectedGen === 0))
		return sql`NOT EXISTS (SELECT 1 FROM ${state}) AND NOT EXISTS (SELECT 1 FROM ${keys})`;
	const generation = sql`id=1 AND key_set_generation=${op.expectedGen}`;
	if (op.kind === 'beginRecovery')
		return sql`EXISTS (SELECT 1 FROM ${state} WHERE ${generation}
 AND restore_epoch<=${op.attestedOldRestoreEpoch} AND
 ((db_identity<>${identity} AND lifecycle_mode IN ('normal','fenced'))
 OR (db_identity=${identity} AND lifecycle_mode='recovering' AND recovery_staged_kid IS NULL)))`;
	const scoped = sql`${generation} AND db_identity=${identity}`;
	if (op.kind === 'completeRecovery')
		return sql`EXISTS (SELECT 1 FROM ${state} WHERE ${scoped}
 AND lifecycle_mode='recovering' AND recovery_staged_kid=${op.stagedKid})
 AND ${noActive} AND ${Number(input.verified)}=1
 AND EXISTS (SELECT 1 FROM ${keys} WHERE slot='staged' AND kid=${op.stagedKid} AND db_identity=${identity})`;
	if (op.kind === 'replaceRecoveryStage')
		return sql`EXISTS(SELECT 1 FROM ${state} WHERE ${scoped} AND lifecycle_mode='recovering' AND recovery_staged_kid=${op.failedStagedKid}) AND EXISTS(SELECT 1 FROM ${keys} WHERE slot='staged' AND kid=${op.failedStagedKid} AND db_identity=${identity})`;
	const normal = sql`EXISTS (SELECT 1 FROM ${state} WHERE ${scoped} AND lifecycle_mode='normal')`;
	switch (op.kind) {
		case 'stageRecoveryReplacement':
			return sql`${normal} AND ${noActive} AND NOT EXISTS(SELECT 1 FROM ${keys} WHERE slot='staged')`;
		case 'stage':
			return sql`${normal} AND ${roomForRotation} AND NOT EXISTS (SELECT 1 FROM ${keys} WHERE slot='staged')`;
		case 'activate':
			return sql`${normal} AND ${roomForRotation} AND EXISTS (SELECT 1 FROM ${keys} WHERE slot='staged' AND kid=${op.stagedKid})`;
		case 'retire': {
			const nowSec = Math.floor(input.now / 1000);
			return sql`${normal} AND EXISTS (SELECT 1 FROM ${keys} WHERE slot='grace' AND kid=${op.kid}
 AND ${nowSec}>=max_other_exp_epoch_seconds+30 AND (${nowSec}>=max_statement_exp_epoch_seconds+30
 OR NOT EXISTS (SELECT 1 FROM ${organization} o LEFT JOIN ${revisions} r ON r.id=o.id
 WHERE (r.state IS NULL OR r.state NOT IN ('stopped','deleted'))
 AND (o.fleetStampSent IS NOT NULL OR o.fleetStampSigningKeyId=${op.kid}
 OR (o.fleetState='ready' AND o.fleetStampSigningKeyId IS NULL)))))`;
		}
		case 'revoke':
			return sql`${normal} AND EXISTS (SELECT 1 FROM ${keys} WHERE kid=${op.kid} AND slot IN ('active','staged','grace'))`;
		case 'rewrap':
			return sql`${normal} AND EXISTS (SELECT 1 FROM ${keys} WHERE kid=${op.sealedSeed.row.kid} AND slot IN ('active','staged','grace')
 AND wrapped_seed_b64url=${op.expectedOldEnvelope} AND public_key_b64url=${op.sealedSeed.row.publicKeyB64url})`;
		case 'fenceOldDatabase':
			return sql`EXISTS (SELECT 1 FROM ${state} WHERE ${scoped}
 AND lifecycle_mode='normal' AND restore_epoch=${input.expectedRestoreEpoch})`;
		default:
			return op satisfies never;
	}
}

function reservationGuard(input: BatchInput): SQL {
	const { op } = input;
	const rotation = op.rotationId === undefined ? sql`1` : sql`operation_id=${op.rotationId}`;
	if (!('sealedSeed' in op))
		return op.rotationId === undefined
			? sql`1`
			: sql`EXISTS(SELECT 1 FROM ${ledger} WHERE ${rotation})`;
	const row = op.sealedSeed.row;
	const recovery =
		op.kind === 'beginRecovery' ||
		op.kind === 'replaceRecoveryStage' ||
		op.kind === 'stageRecoveryReplacement' ||
		(op.kind === 'rewrap' && op.recoveryAuthorization);
	const phase = recovery
		? sql`phase='recoveryFenced' AND ${Number(authorizesRecoverySeal(op.recoveryAuthorization, op, input.expectedDbIdentity))}=1`
		: sql`phase IN ('steady','prepared','promoted','fenced','sweeping','drained')`;
	return sql`EXISTS(SELECT 1 FROM ${ledger} WHERE singleton_slot='global' AND ${rotation} AND ${phase}
 AND write_slot=${input.writeSlot ?? null} AND write_kek_id=${row.kekId} AND write_generation=${row.kekGeneration} AND write_fingerprint=${row.kekFingerprint} AND write_floor_generation<=${row.kekGeneration})
 AND NOT EXISTS(SELECT 1 FROM ${state} WHERE min_kek_generation>${row.kekGeneration})
 AND EXISTS(SELECT 1 FROM ${quotas} WHERE kek_id=${row.kekId} AND kek_generation=${row.kekGeneration} AND kek_fingerprint=${row.kekFingerprint} AND reservations_committed>=0 AND reservations_committed<${MAX_RESERVATIONS_PER_KEK_GENERATION})`;
}
export function buildCustodyBatch(input: BatchInput): CustodyBatch {
	const { database, op, attemptId, now, expectedDbIdentity: identity } = input;
	const claim = database
		.insert(operations)
		.select(sql`SELECT ${op.opId},${attemptId},${op.kind},${input.fingerprint},${op.adminRequestFingerprint ?? null},${JSON.stringify({ ...input.receipt, ...(op.sourceKekId ? { sourceKekId: op.sourceKekId } : {}) })},${now}
 WHERE NOT EXISTS (SELECT 1 FROM ${operations} WHERE op_id=${op.opId}) AND NOT EXISTS(SELECT 1 FROM ${rotations} WHERE op_id=${op.opId}) AND ${reservationGuard(input)} AND ${eligibility(input)}`)
		.returning({ opId: operations.opId, attemptId: operations.attemptId });
	// An earlier successful attempt with the same operation id cannot authorize this batch.
	const won = sql`EXISTS (SELECT 1 FROM ${operations} WHERE op_id=${op.opId} AND attempt_id=${attemptId})`;
	const group: [AtomicStatement, ...AtomicStatement[]] = [claim];
	const counts: RowCountBound[] = [];
	function append(statement: AtomicStatement, bound: RowCountBound = exactlyOne): void {
		group.push(statement);
		counts.push(bound);
	}
	if ('sealedSeed' in op)
		append(
			database
				.update(quotas)
				.set({ reservationsCommitted: sql`reservations_committed+1`, updatedAt: now })
				.where(sql`kek_id=${op.sealedSeed.row.kekId} AND ${won}`)
				.returning({ id: quotas.id }),
		);
	function insertKey(
		request: Extract<
			LifecycleOperation,
			{
				kind:
					| 'genesis'
					| 'stage'
					| 'beginRecovery'
					| 'stageRecoveryReplacement'
					| 'replaceRecoveryStage';
			}
		>,
		slot: 'active' | 'staged',
	): void {
		const row = request.sealedSeed.row;
		append(
			database
				.insert(keys)
				.select(sql`SELECT ${row.kid},${identity},${row.algorithm},${row.keyPurpose},${slot},
 ${row.publicKeyB64url},${row.wrappedSeedB64url},${row.kekId},0,0,NULL,${now},${slot === 'active' ? now : null},NULL,NULL WHERE ${won}`)
				.returning({ kid: keys.kid }),
		);
	}
	function changeState(change: {
		[Field in keyof typeof state.$inferInsert]?: (typeof state.$inferInsert)[Field] | SQL;
	}): void {
		append(
			database
				.update(state)
				.set({ ...change, updatedAt: now })
				.where(sql`id=1 AND ${won}`)
				.returning({ id: state.id }),
		);
	}
	function changeKeys(
		change: { [Field in keyof typeof keys.$inferInsert]?: (typeof keys.$inferInsert)[Field] | SQL },
		predicate: SQL,
		bound: RowCountBound = exactlyOne,
	): void {
		append(
			database
				.update(keys)
				.set(change)
				.where(sql`${predicate} AND ${won}`)
				.returning({ kid: keys.kid }),
			bound,
		);
	}
	switch (op.kind) {
		case 'genesis':
			append(
				database
					.insert(state)
					.select(
						sql`SELECT 1,${identity},'normal',0,1,NULL,NULL,${now},${op.sealedSeed.row.kekGeneration},0 WHERE ${won}`,
					)
					.returning({ id: state.id }),
			);
			insertKey(op, 'active');
			break;
		case 'replaceRecoveryStage':
			changeKeys(
				{ slot: 'revoked', wrappedSeedB64url: null, kekId: null, revokedAt: now },
				sql`kid=${op.failedStagedKid} AND slot='staged'`,
			);
			insertKey(op, 'staged');
			changeState({
				recoveryStagedKid: op.sealedSeed.row.kid,
				keySetGeneration: op.expectedGen + 1,
				minKekGeneration: sql`MAX(min_kek_generation,${op.sealedSeed.row.kekGeneration})`,
				recoveryAttemptCount: sql`recovery_attempt_count+1`,
			});
			break;
		case 'stageRecoveryReplacement':
			insertKey(op, 'staged');
			changeState({
				keySetGeneration: op.expectedGen + 1,
				minKekGeneration: sql`MAX(min_kek_generation,${op.sealedSeed.row.kekGeneration})`,
			});
			break;
		case 'stage':
			insertKey(op, 'staged');
			changeState({ keySetGeneration: op.expectedGen + 1 });
			break;
		case 'activate':
			changeKeys({ slot: 'grace' }, sql`slot='active'`, { min: 0, max: 1 });
			changeKeys({ slot: 'active', activatedAt: now }, sql`kid=${op.stagedKid} AND slot='staged'`);
			changeState({ keySetGeneration: op.expectedGen + 1 });
			break;
		case 'retire':
			changeKeys(
				{
					slot: 'retired',
					wrappedSeedB64url: null,
					kekId: null,
					retiredAt: now,
					statementReSignVerifiedAt: sql`CASE WHEN ${Math.floor(now / 1000)} < max_statement_exp_epoch_seconds+30 THEN ${now} ELSE NULL END`,
				},
				sql`kid=${op.kid} AND slot='grace'`,
			);
			changeState({ keySetGeneration: op.expectedGen + 1 });
			break;
		case 'revoke':
			changeKeys(
				{ slot: 'revoked', wrappedSeedB64url: null, kekId: null, revokedAt: now },
				sql`kid=${op.kid}`,
			);
			changeState({ keySetGeneration: op.expectedGen + 1 });
			break;
		case 'rewrap': {
			const row = op.sealedSeed.row;
			changeKeys(
				{ wrappedSeedB64url: row.wrappedSeedB64url, kekId: row.kekId },
				sql`kid=${row.kid} AND wrapped_seed_b64url=${op.expectedOldEnvelope}`,
			);
			break;
		}
		case 'fenceOldDatabase':
			changeState({ lifecycleMode: 'fenced', fencedAt: now });
			break;
		case 'beginRecovery':
			if (op.expectedGen === 0) {
				const { row } = op.sealedSeed;
				append(
					database
						.insert(state)
						.select(
							sql`SELECT 1,${identity},'recovering',${op.attestedOldRestoreEpoch + 1},1,${row.kid},NULL,${now},${row.kekGeneration},0 WHERE ${won}`,
						)
						.returning({ id: state.id }),
				);
				insertKey(op, 'staged');
				break;
			}
			changeKeys(
				{ slot: 'revoked', wrappedSeedB64url: null, kekId: null, revokedAt: now },
				sql`slot IN ('staged','active','grace')`,
				{ min: 0, max: 3 },
			);
			insertKey(op, 'staged');
			// The admission predicate already requires the attestation to cover the stored epoch.
			changeState({
				dbIdentity: identity,
				lifecycleMode: 'recovering',
				restoreEpoch: op.attestedOldRestoreEpoch + 1,
				minKekGeneration: sql`MAX(min_kek_generation,${op.sealedSeed.row.kekGeneration})`,
				keySetGeneration: op.expectedGen + 1,
				recoveryStagedKid: op.sealedSeed.row.kid,
				fencedAt: null,
			});
			break;
		case 'completeRecovery':
			changeKeys({ slot: 'active', activatedAt: now }, sql`kid=${op.stagedKid} AND slot='staged'`);
			changeState({
				lifecycleMode: 'normal',
				recoveryStagedKid: null,
				keySetGeneration: op.expectedGen + 1,
			});
			break;
		default:
			return op satisfies never;
	}
	return { group, counts };
}
