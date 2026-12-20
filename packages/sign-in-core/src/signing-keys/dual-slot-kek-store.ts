import { eq, sql, type SQL } from 'drizzle-orm';

import type { SignInPlatform, AtomicStatement } from '#sign-in-core/contracts/sign-in-platform';
import {
	activeKekSchema,
	transitionDualSlotKek,
	kekTransitionSchema,
	type KekTransition,
	type DualSlotState,
	type ActiveKekState,
	type DualSlotRefusal,
} from '#sign-in-core/signing-keys/dual-slot-kek-machine';
import {
	parseSignInDualSlotBindings,
	runtimeSlots,
	sameKek,
	type SignInSlotInputs,
	type SignInKekBindings,
	type RuntimeSlots,
} from '#sign-in-core/signing-keys/dual-slot-kek-slots';
import { requestDigest } from '#sign-in-core/signing-keys/independent-recovery-auth';
import type { SignInPqCrypto } from '#sign-in-core/signing-keys/pq-crypto-port';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import {
	organization,
	organizationAuthorizationRevisions as revisions,
} from '#sign-in-core/storage/sign-in-schema';
import {
	signInKekDualSlotState as ledger,
	signInKekRotationOperations as log,
	signInKekGenerationReservations as quotas,
	signInSigningKeyState as state,
	signInSigningKeys as keys,
	signInSigningKeyOperations as operations,
} from '#sign-in-core/storage/sign-in-signing-key-schema';

export interface KekStoreOptions {
	readonly openFreshPrimaryDatabase: SignInDatabaseFactory;
	readonly platform: Pick<SignInPlatform, 'clock' | 'ids' | 'runAtomically'>;
	readonly pqCrypto: SignInPqCrypto;
	readonly expectedDbIdentity: string;
	readonly slots: SignInSlotInputs;
}
export type RotationOutcome =
	| { kind: 'committed' | 'acknowledged-prior'; result: ActiveKekState }
	| { kind: 'guard-rejected'; reason: DualSlotRefusal }
	| { kind: 'failed' | 'operation-id-reused' };
function reject(reason: DualSlotRefusal): RotationOutcome {
	return { kind: 'guard-rejected', reason };
}

function columns(
	recordState: ActiveKekState,
): Omit<typeof ledger.$inferInsert, 'id' | 'createdAt' | 'updatedAt'> {
	const { writeIdentity: writerKey, secondaryIdentity: reader } = recordState;
	return {
		singletonSlot: 'global',
		phase: recordState.phase,
		operationId: recordState.operationId,
		predecessorOperationId: recordState.predecessorOperationId,
		writeSlot: writerKey.slot,
		writeKekId: writerKey.kekId,
		writeGeneration: writerKey.generation,
		writeFingerprint: writerKey.fingerprintB64url,
		secondarySlot: reader?.slot ?? null,
		secondaryKekId: reader?.kekId ?? null,
		secondaryGeneration: reader?.generation ?? null,
		secondaryFingerprint: reader?.fingerprintB64url ?? null,
		writeFloorGeneration: recordState.writeFloorGeneration,
		retiredGenerationFloor: recordState.retiredGenerationFloor,
		maxSeenGeneration: recordState.maxSeenGeneration,
		fleetRecoveryEpoch: recordState.fleetRecoveryEpoch,
		sweepCompleted: recordState.sweepCompleted,
	};
}
function assertRuntime(
	command: KekTransition,
	stateBefore: DualSlotState,
	slots: RuntimeSlots,
): DualSlotRefusal | null {
	if (command.kind === 'initialize' || command.kind === 'bootstrapReplacement') {
		const initial = slots.slotA;
		if (initial.kind !== 'present') return 'StaleDeployment';
		if (!sameKek(initial.identity, command.identity)) return 'MaterialIdentityMismatch';
		if (slots.slotB.kind !== 'absent') return 'RollbackUnsafe';
	}
	if (command.kind === 'beginPrepare' && stateBefore.phase !== 'uninitialized') {
		if (slots[command.identity.slot].kind !== 'absent') return 'SlotCollision';
		const writer = slots[stateBefore.writeIdentity.slot];
		if (writer.kind !== 'present' || !sameKek(writer.identity, stateBefore.writeIdentity))
			return 'StaleDeployment';
	}
	if ('runtimeSlotProbeProof' in command && command.runtimeSlotProbeProof) {
		for (const slot of ['slotA', 'slotB'] as const) {
			const observed = slots[slot];
			const proof = command.runtimeSlotProbeProof[slot];
			if (proof.kind !== observed.kind) return 'RuntimeSlotDrift';
			if (
				proof.kind === 'present' &&
				observed.kind === 'present' &&
				!sameKek(observed.identity, proof.identity)
			)
				return 'MaterialIdentityMismatch';
		}
	}
	return null;
}
function inventoryGuard(
	command: KekTransition,
	recordState: ActiveKekState,
	identity: string,
): SQL {
	const cleared = sql`NOT EXISTS (SELECT 1 FROM ${keys} WHERE slot IN ('active','staged','grace') AND (kek_id IS NULL OR kek_id<>${recordState.writeIdentity.kekId}))`;
	if (command.kind === 'completeSweep' || command.kind === 'finalizeRetirement') return cleared;
	if (command.kind === 'completeRecovery')
		return sql`${cleared} AND EXISTS (SELECT 1 FROM ${state} WHERE db_identity=${identity} AND lifecycle_mode='normal')
AND EXISTS(SELECT 1 FROM ${keys} WHERE slot='active' AND db_identity=${identity})
AND NOT EXISTS(SELECT 1 FROM ${organization} o LEFT JOIN ${revisions} r ON r.id=o.id
 WHERE o.fleetState='ready' AND (r.state IS NULL OR r.state NOT IN ('stopped','deleted'))
 AND (o.fleetStampSent IS NOT NULL OR (o.fleetStampSigningKeyId IS NOT NULL AND o.fleetStampSigningKeyId<>(SELECT kid FROM ${keys} WHERE slot='active'))))`;
	if (command.kind === 'bindRecoverySlot' && recordState.recovery?.loss === 'secondary')
		return sql`NOT EXISTS(SELECT 1 FROM ${keys} WHERE kek_id<>${recordState.secondaryIdentity?.kekId ?? null})`;
	if (command.kind === 'abandonFailedRecoverySlot')
		return sql`(SELECT count(*) FROM ${keys} WHERE kek_id IS NOT NULL AND kek_id<>(SELECT write_kek_id FROM ${ledger}))=${command.oppositeLiveRows}`;
	return sql`1`;
}
export function createDualSlotKekStore(options: KekStoreOptions): DualSlotKekStore {
	const { openFreshPrimaryDatabase: open, platform, pqCrypto, expectedDbIdentity } = options;
	const bindings = (): Promise<SignInKekBindings> =>
		parseSignInDualSlotBindings(options.slots, pqCrypto);
	const runtimeSlotIdentity = async (): Promise<RuntimeSlots> => runtimeSlots(await bindings());
	async function readDualSlotState(): Promise<DualSlotState> {
		const [row] = await open()
			.select({ ledger, result: log.resultJson })
			.from(ledger)
			.leftJoin(log, eq(ledger.operationId, log.opId))
			.where(eq(ledger.singletonSlot, 'global'));
		if (!row) return { phase: 'uninitialized' };
		if (!row.result) throw new Error('Missing rotation receipt');
		const recordState = activeKekSchema.parse(JSON.parse(row.result));
		const stored = new Map<string, unknown>(Object.entries(row.ledger));
		if (Object.entries(columns(recordState)).some(([key, value]) => stored.get(key) !== value))
			throw new Error('Inconsistent custody state');
		return recordState;
	}
	async function transition(raw: KekTransition): Promise<RotationOutcome> {
		const parsed = kekTransitionSchema.safeParse(raw);
		if (!parsed.success) return reject('InvalidTransition');
		const command = parsed.data;
		const fingerprint = await requestDigest(pqCrypto, { expectedDbIdentity, event: command });
		async function prior(): Promise<RotationOutcome | undefined> {
			const [record] = await open().select().from(log).where(eq(log.opId, command.opId));
			if (!record) return undefined;
			return record.requestFingerprint === fingerprint
				? {
						kind: 'acknowledged-prior',
						result: activeKekSchema.parse(JSON.parse(record.resultJson)),
					}
				: { kind: 'operation-id-reused' };
		}
		const replay = await prior();
		if (replay) return replay;
		if (
			(
				await open()
					.select({ opId: operations.opId })
					.from(operations)
					.where(eq(operations.opId, command.opId))
			).length
		)
			return { kind: 'operation-id-reused' };
		const before = await readDualSlotState();
		const result = transitionDualSlotKek(before, command);
		if (typeof result === 'string') return reject(result);
		const failure = assertRuntime(command, before, await runtimeSlotIdentity());
		if (failure) return reject(failure);
		const db = open();
		const now = platform.clock.now();
		const attempt = platform.ids.nextId();
		const cas =
			before.phase === 'uninitialized'
				? sql`NOT EXISTS(SELECT 1 FROM ${ledger}) AND NOT EXISTS(SELECT 1 FROM ${quotas}) AND NOT EXISTS(SELECT 1 FROM ${log}) AND NOT EXISTS(SELECT 1 FROM ${state}) AND NOT EXISTS(SELECT 1 FROM ${keys})`
				: sql`EXISTS(SELECT 1 FROM ${ledger} WHERE singleton_slot='global' AND operation_id=${before.operationId} AND phase=${before.phase})`;
		const claim = db
			.insert(log)
			.select(sql`SELECT ${attempt},${command.opId},${before.phase},${result.phase},${fingerprint},${JSON.stringify(result)},${now},${now}
WHERE ${cas} AND ${inventoryGuard(command, result, expectedDbIdentity)}
AND NOT EXISTS(SELECT 1 FROM ${log} WHERE op_id=${command.opId}) AND NOT EXISTS(SELECT 1 FROM ${operations} WHERE op_id=${command.opId})`)
			.returning({ id: log.id });
		const won = sql`EXISTS(SELECT 1 FROM ${log} WHERE id=${attempt} AND op_id=${command.opId})`;
		const group: [AtomicStatement, ...AtomicStatement[]] = [claim];
		const fields = columns(result);
		if (before.phase === 'uninitialized') {
			const writerKey = result.writeIdentity;
			group.push(
				db
					.insert(ledger)
					.select(
						sql`SELECT ${platform.ids.nextId()},'global',${result.phase},${result.operationId},NULL,${writerKey.slot},${writerKey.kekId},${writerKey.generation},${writerKey.fingerprintB64url},NULL,NULL,NULL,NULL,${writerKey.generation},0,${writerKey.generation},${result.fleetRecoveryEpoch},0,${now},${now} WHERE ${won}`,
					)
					.returning({ id: ledger.id }),
			);
		} else
			group.push(
				db
					.update(ledger)
					.set({ ...fields, updatedAt: now })
					.where(sql`singleton_slot='global' AND ${won}`)
					.returning({ id: ledger.id }),
			);
		if ('identity' in command) {
			const key = command.identity;
			group.push(
				db
					.insert(quotas)
					.select(
						sql`SELECT ${platform.ids.nextId()},${key.generation},${key.kekId},${key.fingerprintB64url},0,${now},${now} WHERE ${won}`,
					)
					.returning({ id: quotas.id }),
			);
		}
		if (
			before.phase !== 'uninitialized' &&
			result.writeFloorGeneration > before.writeFloorGeneration
		)
			group.push(
				db
					.update(state)
					.set({
						minKekGeneration: sql`MAX(min_kek_generation,${result.writeFloorGeneration})`,
						updatedAt: now,
					})
					.where(won)
					.returning({ id: state.id }),
			);
		const batch = await platform.runAtomically(group);
		if (batch.kind === 'failed') return { kind: 'failed' };
		if (batch.rows[0]?.length === 1) return { kind: 'committed', result };
		if (
			(
				await open()
					.select({ id: operations.opId })
					.from(operations)
					.where(eq(operations.opId, command.opId))
			).length
		)
			return { kind: 'operation-id-reused' };
		const concurrent = await prior();
		if (concurrent) return concurrent;
		const latest = await readDualSlotState();
		if (before.phase === 'uninitialized') return reject('AlreadyInitialized');
		return reject(
			latest.phase === 'uninitialized' || latest.operationId !== before.operationId
				? 'PredecessorMismatch'
				: 'IncompleteInventory',
		);
	}
	async function initializeDualSlot(opId: string): Promise<RotationOutcome> {
		const { slotA } = await runtimeSlotIdentity();
		if (slotA.kind !== 'present') return reject('StaleDeployment');
		return transition({
			kind: 'initialize',
			identity: slotA.identity,
			opId,
			predecessorOperationId: null,
		});
	}
	return { readDualSlotState, runtimeSlotIdentity, bindings, transition, initializeDualSlot };
}
export interface DualSlotKekStore {
	readDualSlotState(): Promise<DualSlotState>;
	runtimeSlotIdentity(): Promise<RuntimeSlots>;
	bindings(): Promise<SignInKekBindings>;
	transition(event: KekTransition): Promise<RotationOutcome>;
	initializeDualSlot(opId: string): Promise<RotationOutcome>;
}
