import { sql, type SQL } from 'drizzle-orm';

import type {
	AtomicStatement,
	AtomicStatementGroup,
} from '#sign-in-core/contracts/sign-in-platform';
import type {
	LifecycleOperation,
	OperationReceipt,
} from '#sign-in-core/signing-keys/custody-operations';
import type { SignInDatabase } from '#sign-in-core/storage/models/sign-in-database';
import { organization } from '#sign-in-core/storage/sign-in-schema';
import {
	signInSigningKeys as keys,
	signInSigningKeyOperations as operations,
	signInSigningKeyState as state,
} from '#sign-in-core/storage/sign-in-signing-key-schema';
interface BatchInput {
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
	if (op.kind === 'genesis')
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
	const normal = sql`EXISTS (SELECT 1 FROM ${state} WHERE ${scoped} AND lifecycle_mode='normal')`;
	switch (op.kind) {
		case 'stage':
			return sql`${normal} AND ${roomForRotation} AND NOT EXISTS (SELECT 1 FROM ${keys} WHERE slot='staged')`;
		case 'activate':
			return sql`${normal} AND ${roomForRotation} AND EXISTS (SELECT 1 FROM ${keys} WHERE slot='staged' AND kid=${op.stagedKid})`;
		case 'retire': {
			const nowSec = Math.floor(input.now / 1000);
			return sql`${normal} AND EXISTS (SELECT 1 FROM ${keys} WHERE slot='grace' AND kid=${op.kid}
 AND ${nowSec}>=max_other_exp_epoch_seconds+30 AND (${nowSec}>=max_statement_exp_epoch_seconds+30
 OR NOT EXISTS (SELECT 1 FROM ${organization}
 WHERE fleetState != 'ready' OR fleetStampSent IS NOT NULL OR fleetStampSigningKeyId IS NULL
 OR (fleetStampSigningKeyId=${op.kid} AND (fleetStampExpiresAt IS NULL OR fleetStampExpiresAt+30>${nowSec})))))`;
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

export function buildCustodyBatch(input: BatchInput): CustodyBatch {
	const { database, op, attemptId, now, expectedDbIdentity: identity } = input;
	const claim = database
		.insert(operations)
		.select(sql`SELECT ${op.opId},${attemptId},${op.kind},${input.fingerprint},${op.adminRequestFingerprint ?? null},${JSON.stringify(input.receipt)},${now}
 WHERE NOT EXISTS (SELECT 1 FROM ${operations} WHERE op_id=${op.opId}) AND ${eligibility(input)}`)
		.returning({ opId: operations.opId, attemptId: operations.attemptId });
	// An earlier successful attempt with the same operation id cannot authorize this batch.
	const won = sql`EXISTS (SELECT 1 FROM ${operations} WHERE op_id=${op.opId} AND attempt_id=${attemptId})`;
	const group: [AtomicStatement, ...AtomicStatement[]] = [claim];
	const counts: RowCountBound[] = [];
	function append(statement: AtomicStatement, bound: RowCountBound = exactlyOne): void {
		group.push(statement);
		counts.push(bound);
	}
	function insertKey(
		request: Extract<LifecycleOperation, { kind: 'genesis' | 'stage' | 'beginRecovery' }>,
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
	function changeState(change: Partial<typeof state.$inferInsert>): void {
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
					.select(sql`SELECT 1,${identity},'normal',0,1,NULL,NULL,${now} WHERE ${won}`)
					.returning({ id: state.id }),
			);
			insertKey(op, 'active');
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
