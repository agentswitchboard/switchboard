import { z } from 'zod';

import {
	kekGenerationSchema,
	kekIdentitySchema,
	kekSlotSchema,
	runtimeSlotsSchema,
} from '#sign-in-core/signing-keys/dual-slot-kek-slots';
const id = z.uuidv7().lowercase();
const count = z.int().nonnegative();
const counter = count.max(0xffff_ffff);
const ordinaryPhase = z.enum(['steady', 'prepared', 'promoted', 'fenced', 'sweeping', 'drained']);
const loss = z.enum(['writer', 'secondary', 'both', 'restore', 'transient']);
const recoveryPlan = z.strictObject({
	from: ordinaryPhase,
	loss,
	target: kekSlotSchema.nullable(),
	bound: z.boolean(),
});
const cursor = id.nullable();
export const activeKekSchema = z
	.strictObject({
		phase: ordinaryPhase.or(z.literal('recoveryFenced')),
		operationId: id,
		predecessorOperationId: id.nullable(),
		writeIdentity: kekIdentitySchema,
		secondaryIdentity: kekIdentitySchema.nullable(),
		writeFloorGeneration: kekGenerationSchema,
		retiredGenerationFloor: counter,
		maxSeenGeneration: kekGenerationSchema,
		fleetRecoveryEpoch: count,
		sweepCompleted: z.boolean(),
		sweepCursor: cursor,
		recovery: recoveryPlan.nullable(),
		burnedKekIds: z.array(id),
		burnedGenerations: z.array(kekGenerationSchema),
	})
	.refine(
		(record) =>
			record.writeFloorGeneration <= record.writeIdentity.generation &&
			record.writeIdentity.generation <= record.maxSeenGeneration &&
			(record.phase === 'recoveryFenced') === (record.recovery !== null) &&
			(record.phase === 'steady'
				? record.secondaryIdentity === null
				: record.phase === 'recoveryFenced' || record.secondaryIdentity !== null) &&
			record.secondaryIdentity?.slot !== record.writeIdentity.slot &&
			record.secondaryIdentity?.kekId !== record.writeIdentity.kekId &&
			record.secondaryIdentity?.generation !== record.writeIdentity.generation,
	);
export const kekStateSchema = z.union([
	z.strictObject({ phase: z.literal('uninitialized') }),
	activeKekSchema,
]);
export type ActiveKekState = z.infer<typeof activeKekSchema>;
export type DualSlotState = z.infer<typeof kekStateSchema>;
const proof = {
	deploymentSingleVersionProof: z
		.strictObject({ singleVersion: z.boolean(), versionId: z.string().min(1) })
		.optional(),
	runtimeSlotProbeProof: runtimeSlotsSchema.optional(),
};
const request = z.strictObject({ opId: id, predecessorOperationId: id.nullable() });
export const kekTransitionSchema = z.discriminatedUnion('kind', [
	request.extend({ kind: z.literal('initialize'), identity: kekIdentitySchema }),
	request.extend({
		kind: z.literal('bootstrapReplacement'),
		identity: kekIdentitySchema,
		seedEpoch: count,
		maxFleetRecoveryEpoch: count,
		maxOrgMinRecoveryEpoch: count,
		maxSeenGeneration: counter,
	}),
	request.extend({ kind: z.literal('beginPrepare'), identity: kekIdentitySchema }),
	request.extend({ kind: z.literal('abortPrepare') }),
	request.extend({ kind: z.literal('promoteWriter'), ...proof }),
	request.extend({ kind: z.literal('installWriteBarrier') }),
	request.extend({ kind: z.literal('startSweep') }),
	request.extend({ kind: z.literal('advanceSweepPage'), cursor }),
	request.extend({ kind: z.literal('completeSweep'), cursor, remainingOldRows: count }),
	request.extend({ kind: z.literal('finalizeRetirement'), ...proof }),
	request.extend({
		kind: z.literal('enterRecoveryFence'),
		externalRecoveryEpoch: count,
		slotLossAssessment: z.strictObject({ kind: loss }),
		runtimeSlotProbeProof: runtimeSlotsSchema,
	}),
	request.extend({
		kind: z.literal('bindRecoverySlot'),
		identity: kekIdentitySchema,
		oldRowsRevoked: z.boolean().optional(),
	}),
	request.extend({
		kind: z.literal('markRecoveryProgress'),
		cursor,
		revokedCount: count,
		restagedCount: count,
	}),
	request.extend({
		kind: z.literal('abandonFailedRecoverySlot'),
		failedGeneration: kekGenerationSchema,
		identity: kekIdentitySchema,
		runtimeSlotProbeProof: runtimeSlotsSchema,
		oppositeLiveRows: count,
	}),
	request.extend({
		kind: z.literal('completeRecovery'),
		verifiedInventoryComplete: z.boolean(),
		verifiedIssuanceAndReconciliation: z.boolean(),
		runtimeSlotProbeProof: runtimeSlotsSchema,
	}),
]);
export type KekTransition = z.infer<typeof kekTransitionSchema>;
export const reservationSchema = z.strictObject({
	requestedIdentity: kekIdentitySchema,
	runtimeSlots: runtimeSlotsSchema,
	reservationsCommitted: count,
	purpose: z.enum(['normalCustody', 'rotationRewrap', 'recoveryAdminSealing']),
});
export type KekReservation = z.infer<typeof reservationSchema>;
export type ReservationPurpose = KekReservation['purpose'];
export const dualSlotRefusalTags = [
	'AlreadyInitialized',
	'PredecessorMismatch',
	'NonMonotonicGeneration',
	'DuplicateKekId',
	'SlotCollision',
	'MaterialIdentityMismatch',
	'RuntimeSlotDrift',
	'StaleDeployment',
	'ReadersNotReady',
	'UnauthorizedWriter',
	'KekQuotaExhausted',
	'GenerationExhausted',
	'IncompleteInventory',
	'RollbackUnsafe',
	'NonMonotonicRecoveryEpoch',
	'TransientErrorCannotTriggerDestructiveRecovery',
	'InvalidTransition',
] as const;
export type DualSlotRefusal = (typeof dualSlotRefusalTags)[number];
export const dualSlotKekTransitions = [
	['uninitialized', 'initialize', 'steady'],
	['uninitialized', 'bootstrapReplacement', 'recoveryFenced'],
	['steady', 'beginPrepare', 'prepared'],
	['prepared', 'abortPrepare', 'steady'],
	['prepared', 'promoteWriter', 'promoted'],
	['promoted', 'installWriteBarrier', 'fenced'],
	['fenced', 'startSweep', 'sweeping'],
	['sweeping', 'advanceSweepPage', 'sweeping'],
	['sweeping', 'completeSweep', 'drained'],
	['drained', 'finalizeRetirement', 'steady'],
	...ordinaryPhase.options.map((from) => [from, 'enterRecoveryFence', 'recoveryFenced'] as const),
	['recoveryFenced', 'bindRecoverySlot', 'recoveryFenced'],
	['recoveryFenced', 'markRecoveryProgress', 'recoveryFenced'],
	['recoveryFenced', 'abandonFailedRecoverySlot', 'recoveryFenced'],
	['recoveryFenced', 'completeRecovery', 'steady'],
] as const satisfies readonly (readonly [
	DualSlotState['phase'],
	KekTransition['kind'],
	ActiveKekState['phase'],
])[];
