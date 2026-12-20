import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { canonicalJson } from '#sign-in-core/contracts/canonical-json';
import { buildCustodyBatch } from '#sign-in-core/signing-keys/custody-batch';
import {
	operationKid,
	operationReceiptSchema,
	type CustodyOutcome,
	type LifecycleInputs,
	type LifecycleOperation,
	type CustodySnapshot,
	type SigningKeyRow,
	type WatermarkInput,
	type OperationReceipt,
} from '#sign-in-core/signing-keys/custody-operations';
import {
	authorizeKekReservation,
	MAX_RESERVATIONS_PER_KEK_GENERATION,
	type DualSlotRefusal,
} from '#sign-in-core/signing-keys/dual-slot-kek-machine';
import { runtimeSlots } from '#sign-in-core/signing-keys/dual-slot-kek-slots';
import {
	createDualSlotKekStore,
	type DualSlotKekStore,
	type KekStoreOptions,
} from '#sign-in-core/signing-keys/dual-slot-kek-store';
import {
	isSealedSignInSeed,
	unwrapAndDeriveSignInKey,
	type UnwrapResult,
} from '#sign-in-core/signing-keys/envelope-v1';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import {
	signInKekGenerationReservations as quotas,
	signInKekRotationOperations as rotations,
	signInSigningKeys as keys,
	signInSigningKeyState as state,
	signInSigningKeyOperations as operations,
} from '#sign-in-core/storage/sign-in-signing-key-schema';

export interface CustodyReader {
	readonly expectedDbIdentity: string;
	readFreshCustodySnapshot(): Promise<CustodySnapshot>;
	unwrap(row: SigningKeyRow): Promise<UnwrapResult>;
}
export type SigningCustody = CustodyReader & {
	advanceWatermark(input: WatermarkInput): Promise<boolean>;
};
export type SignInSigningKeyCustody = SigningCustody & {
	readonly kekStore: DualSlotKekStore;
	readOperation(opId: string): Promise<typeof operations.$inferSelect | undefined>;
} & {
	[Kind in keyof LifecycleInputs]: (request: LifecycleInputs[Kind]) => Promise<CustodyOutcome>;
};
const uuid = z.uuidv7().lowercase();
const generation = z.int().nonnegative().lt(Number.MAX_SAFE_INTEGER);
async function classifyMiss(
	options: KekStoreOptions,
	input: {
		op: LifecycleOperation;
		fingerprint: string;
		verified: boolean;
		preflightRefusal?: DualSlotRefusal;
	},
): Promise<CustodyOutcome> {
	const { op, fingerprint, verified } = input;
	const [prior] = await options
		.openFreshPrimaryDatabase()
		.select()
		.from(operations)
		.where(eq(operations.opId, op.opId));
	if (prior) {
		const admin = op.adminRequestFingerprint !== undefined;
		if (admin && prior.adminRequestFingerprint === null) return { kind: 'operation-id-reused' };
		if (
			prior.operationKind !== op.kind ||
			(admin
				? prior.adminRequestFingerprint !== op.adminRequestFingerprint ||
					prior.requestFingerprint !== fingerprint
				: prior.requestFingerprint !== fingerprint)
		)
			return { kind: 'operation-id-reused' };
		const result = operationReceiptSchema.parse(JSON.parse(prior.resultJson));
		if (
			'oldDbIdentity' in result
				? op.kind !== 'fenceOldDatabase' || result.oldDbIdentity !== options.expectedDbIdentity
				: op.kind === 'fenceOldDatabase' || (!admin && result.kid !== operationKid(op))
		)
			return { kind: 'failed' };
		return { kind: 'acknowledged-prior', result };
	}
	if (
		(
			await options
				.openFreshPrimaryDatabase()
				.select({ id: rotations.id })
				.from(rotations)
				.where(eq(rotations.opId, op.opId))
		).length
	)
		return { kind: 'operation-id-reused' };
	if (input.preflightRefusal) return { kind: 'guard-rejected', reason: input.preflightRefusal };
	if ('sealedSeed' in op) {
		const [quota] = await options
			.openFreshPrimaryDatabase()
			.select()
			.from(quotas)
			.where(eq(quotas.kekId, op.sealedSeed.row.kekId));
		if (quota && quota.reservationsCommitted >= MAX_RESERVATIONS_PER_KEK_GENERATION)
			return { kind: 'guard-rejected', reason: 'KekQuotaExhausted' };
	}
	const { state: current, keys: rows } = await readFreshCustodySnapshot(
		options.openFreshPrimaryDatabase,
	);
	if (current?.dbIdentity === options.expectedDbIdentity) {
		if (
			op.kind === 'beginRecovery' &&
			current.lifecycleMode === 'recovering' &&
			current.recoveryStagedKid !== null
		)
			return { kind: 'already-staged', kid: current.recoveryStagedKid };
		if (
			op.kind === 'stage' &&
			current.lifecycleMode === 'normal' &&
			current.keySetGeneration === op.expectedGen &&
			(rows.some((row) => row.slot === 'staged') ||
				(rows.some((row) => row.slot === 'active') && rows.some((row) => row.slot === 'grace')))
		)
			return { kind: 'guard-rejected', reason: 'RotationBusy' };
	}
	return { kind: 'guard-rejected', reason: verified ? 'stale-or-ineligible' : 'unverified-key' };
}
async function readFreshCustodySnapshot(
	openDatabase: SignInDatabaseFactory,
): Promise<CustodySnapshot> {
	// One joined read binds key membership to the exact generation being published.
	const rows = await openDatabase()
		.select({ state, key: keys })
		.from(state)
		.leftJoin(keys, sql`1=1`)
		.where(eq(state.id, 1));
	return { state: rows[0]?.state ?? null, keys: rows.flatMap((row) => (row.key ? [row.key] : [])) };
}
export function createSignInSigningKeyCustody(options: KekStoreOptions): SignInSigningKeyCustody {
	const { platform, openFreshPrimaryDatabase: openDatabase, expectedDbIdentity } = options;
	const kekStore = createDualSlotKekStore(options);
	uuid.parse(expectedDbIdentity);
	const readSnapshot = (): Promise<CustodySnapshot> => readFreshCustodySnapshot(openDatabase);
	const unwrap = async (row: SigningKeyRow): Promise<UnwrapResult> => {
		const ledger = await kekStore.readDualSlotState();
		const readableIdentities =
			ledger.phase === 'uninitialized'
				? []
				: [ledger.writeIdentity, ...(ledger.secondaryIdentity ? [ledger.secondaryIdentity] : [])];
		return unwrapAndDeriveSignInKey({
			...options,
			row,
			readableIdentities,
			bindings: await kekStore.bindings(),
		});
	};
	async function execute(op: LifecycleOperation): Promise<CustodyOutcome> {
		try {
			const needsSeed = 'sealedSeed' in op;
			if (
				needsSeed &&
				(!isSealedSignInSeed(op.sealedSeed) || op.sealedSeed.row.dbIdentity !== expectedDbIdentity)
			)
				return { kind: 'guard-rejected', reason: 'invalid-sealed-seed' };
			const kid = operationKid(op);
			if (
				!uuid.safeParse(op.opId).success ||
				(kid !== null && !uuid.safeParse(kid).success) ||
				(op.kind !== 'genesis' && !generation.safeParse(op.expectedGen).success) ||
				(op.kind === 'replaceRecoveryStage' && !uuid.safeParse(op.failedStagedKid).success) ||
				(op.kind === 'beginRecovery' && !generation.safeParse(op.attestedOldRestoreEpoch).success)
			)
				return { kind: 'guard-rejected', reason: 'invalid-request' };
			const request = canonicalJson({
				kind: op.kind,
				expectedDbIdentity,
				kid,
				expectedGen: op.kind === 'genesis' ? null : op.expectedGen,
				envelope: needsSeed ? op.sealedSeed.row.wrappedSeedB64url : null,
				expectedOldEnvelope: op.kind === 'rewrap' ? op.expectedOldEnvelope : null,
				...(op.payloadDigest ? { payloadDigest: op.payloadDigest } : {}),
				...(op.kind === 'replaceRecoveryStage' ? { failedStagedKid: op.failedStagedKid } : {}),
				attestedOldRestoreEpoch: op.kind === 'beginRecovery' ? op.attestedOldRestoreEpoch : null,
			});
			const digest = await options.pqCrypto.sha512(new TextEncoder().encode(request));
			const fingerprint =
				op.payloadDigest ??
				Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
			// A concurrent winner can consume the last reservation after the admin's first lookup.
			const refused = (preflightRefusal: DualSlotRefusal): Promise<CustodyOutcome> =>
				classifyMiss(options, { op, fingerprint, verified: true, preflightRefusal });
			let writeSlot;
			if (needsSeed) {
				const ledger = await kekStore.readDualSlotState();
				if (ledger.phase === 'uninitialized') return await refused('UnauthorizedWriter');
				const row = op.sealedSeed.row;
				writeSlot = ledger.writeIdentity.slot;
				const purpose = op.recoveryAuthorization
					? 'recoveryAdminSealing'
					: op.kind === 'rewrap'
						? 'rotationRewrap'
						: 'normalCustody';
				const [quota] = await openDatabase()
					.select({ count: quotas.reservationsCommitted })
					.from(quotas)
					.where(eq(quotas.kekId, row.kekId));
				if (!quota || !Number.isSafeInteger(quota.count))
					return await refused('UnauthorizedWriter');
				const verdict = authorizeKekReservation(ledger, {
					purpose,
					requestedIdentity: {
						slot: writeSlot,
						kekId: row.kekId,
						generation: row.kekGeneration,
						fingerprintB64url: row.kekFingerprint,
					},
					runtimeSlots: runtimeSlots(await kekStore.bindings()),
					reservationsCommitted: quota.count,
				});
				if (verdict !== 'authorized') return await refused(verdict);
			}
			const snapshot = await readSnapshot();
			const current = snapshot.state;
			let verified = true;
			if (op.kind === 'completeRecovery') {
				const staged = snapshot.keys.find(
					(row) => row.kid === op.stagedKid && row.slot === 'staged',
				);
				verified =
					current?.dbIdentity === expectedDbIdentity &&
					current.lifecycleMode === 'recovering' &&
					current.recoveryStagedKid === op.stagedKid &&
					staged !== undefined &&
					(await unwrap(staged)).ok;
			}
			const now = platform.clock.now();
			const expectedRestoreEpoch = current?.restoreEpoch ?? 0;
			let receipt: OperationReceipt;
			if (op.kind === 'fenceOldDatabase') {
				receipt = {
					oldDbIdentity: expectedDbIdentity,
					fencedAt: now,
					lastRestoreEpoch: expectedRestoreEpoch,
					lastKeySetGeneration: op.expectedGen,
				};
			} else {
				if (kid === null) return { kind: 'guard-rejected', reason: 'invalid-request' };
				receipt = { kid };
			}
			const attemptId = platform.ids.nextId();
			const { group, counts } = buildCustodyBatch({
				writeSlot,
				op,
				attemptId,
				receipt,
				now,
				database: openDatabase(),
				expectedDbIdentity,
				expectedRestoreEpoch,
				fingerprint,
				verified,
			});
			const batch = await platform.runAtomically(group);
			if (batch.kind === 'failed' || batch.rows.length !== group.length) return { kind: 'failed' };
			const [claim, ...siblings] = batch.rows;
			if (claim?.length === 0) {
				if (siblings.some((rows) => rows.length !== 0)) return { kind: 'failed' };
				return await classifyMiss(options, { op, fingerprint, verified });
			}
			if (
				claim?.length !== 1 ||
				siblings.some((rows, index) => {
					const bound = counts[index];
					return bound === undefined || rows.length < bound.min || rows.length > bound.max;
				})
			)
				return { kind: 'failed' };
			return { kind: 'committed', result: receipt };
		} catch {
			return { kind: 'failed' };
		}
	}
	async function advanceWatermark({ kid, track, exp }: WatermarkInput): Promise<boolean> {
		if (!Number.isSafeInteger(exp) || exp < 0) return false;
		const change =
			track === 'statement'
				? { maxStatementExpEpochSeconds: sql`MAX(max_statement_exp_epoch_seconds,${exp})` }
				: { maxOtherExpEpochSeconds: sql`MAX(max_other_exp_epoch_seconds,${exp})` };
		const rows = await openDatabase()
			.update(keys)
			.set(change)
			.where(sql`kid=${kid} AND slot='active' AND db_identity=${expectedDbIdentity}
 AND EXISTS (SELECT 1 FROM ${state} WHERE id=1 AND db_identity=${expectedDbIdentity} AND lifecycle_mode='normal')`)
			.returning({ kid: keys.kid });
		return rows.length === 1;
	}
	return {
		kekStore,
		async readOperation(opId) {
			const [row] = await openDatabase().select().from(operations).where(eq(operations.opId, opId));
			return row;
		},
		readFreshCustodySnapshot: readSnapshot,
		expectedDbIdentity,
		unwrap,
		advanceWatermark,
		genesis: (request) => execute({ ...request, kind: 'genesis' }),
		stage: (request) => execute({ ...request, kind: 'stage' }),
		activate: (request) => execute({ ...request, kind: 'activate' }),
		retire: (request) => execute({ ...request, kind: 'retire' }),
		revoke: (request) => execute({ ...request, kind: 'revoke' }),
		rewrap: (request) => execute({ ...request, kind: 'rewrap' }),
		fenceOldDatabase: (request) => execute({ ...request, kind: 'fenceOldDatabase' }),
		stageRecoveryReplacement: (request) =>
			execute({ ...request, kind: 'stageRecoveryReplacement' }),
		replaceRecoveryStage: (request) => execute({ ...request, kind: 'replaceRecoveryStage' }),
		beginRecovery: (request) => execute({ ...request, kind: 'beginRecovery' }),
		completeRecovery: (request) => execute({ ...request, kind: 'completeRecovery' }),
	};
}
