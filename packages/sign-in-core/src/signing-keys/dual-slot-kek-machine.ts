import {
	dualSlotKekTransitions,
	type ActiveKekState,
	type DualSlotState,
	type KekTransition,
	type DualSlotRefusal,
	type KekReservation,
} from '#sign-in-core/signing-keys/dual-slot-kek-contract';
import {
	sameKek,
	type KekMaterialIdentity,
	type RuntimeSlots,
	type KekSlotId,
} from '#sign-in-core/signing-keys/dual-slot-kek-slots';
export * from '#sign-in-core/signing-keys/dual-slot-kek-contract';
export const MAX_RESERVATIONS_PER_KEK_GENERATION = 268_435_456;
type Outcome = ActiveKekState | DualSlotRefusal;
function other(slot: KekSlotId): KekSlotId {
	return slot === 'slotA' ? 'slotB' : 'slotA';
}
function matches(slots: RuntimeSlots, key: KekMaterialIdentity): boolean {
	const observed = slots[key.slot];
	return observed.kind === 'present' && sameKek(observed.identity, key);
}
export function authorizeKekReservation(
	current: DualSlotState,
	reservation: KekReservation,
): 'authorized' | DualSlotRefusal {
	if (current.phase === 'uninitialized') return 'UnauthorizedWriter';
	const key = current.writeIdentity;
	if (!sameKek(key, reservation.requestedIdentity))
		return key.kekId === reservation.requestedIdentity.kekId
			? 'MaterialIdentityMismatch'
			: 'UnauthorizedWriter';
	const runtime = reservation.runtimeSlots[key.slot];
	if (runtime.kind !== 'present' || runtime.identity.kekId !== key.kekId) return 'StaleDeployment';
	if (!matches(reservation.runtimeSlots, key)) return 'MaterialIdentityMismatch';
	if (current.phase === 'recoveryFenced') {
		if (
			reservation.purpose === 'normalCustody' ||
			(reservation.purpose === 'rotationRewrap' &&
				!(
					current.recovery?.loss === 'writer' &&
					current.recovery.bound &&
					current.secondaryIdentity
				))
		)
			return 'UnauthorizedWriter';
		if (
			current.recovery &&
			!current.recovery.bound &&
			['writer', 'both'].includes(current.recovery.loss)
		)
			return 'UnauthorizedWriter';
	} else if (reservation.purpose === 'recoveryAdminSealing') return 'UnauthorizedWriter';
	return reservation.reservationsCommitted < 0 ||
		reservation.reservationsCommitted >= MAX_RESERVATIONS_PER_KEK_GENERATION
		? 'KekQuotaExhausted'
		: 'authorized';
}
function burn(current: ActiveKekState, key: KekMaterialIdentity): Outcome {
	if (current.maxSeenGeneration === 0xffff_ffff) return 'GenerationExhausted';
	if (current.burnedKekIds.includes(key.kekId)) return 'DuplicateKekId';
	if (
		key.generation <= current.maxSeenGeneration ||
		current.burnedGenerations.includes(key.generation)
	)
		return 'NonMonotonicGeneration';
	return {
		...current,
		maxSeenGeneration: key.generation,
		burnedKekIds: [...current.burnedKekIds, key.kekId],
		burnedGenerations: [...current.burnedGenerations, key.generation],
	};
}
function enterFence(
	current: ActiveKekState,
	event: Extract<KekTransition, { kind: 'enterRecoveryFence' }>,
): Outcome {
	const {
		slotLossAssessment: { kind: loss },
		externalRecoveryEpoch,
		runtimeSlotProbeProof: slots,
	} = event;
	if (current.phase === 'recoveryFenced') return 'InvalidTransition';
	if (loss === 'transient') return 'TransientErrorCannotTriggerDestructiveRecovery';
	if (externalRecoveryEpoch <= current.fleetRecoveryEpoch) return 'NonMonotonicRecoveryEpoch';
	const write = current.writeIdentity;
	const secondary = current.secondaryIdentity;
	if (loss === 'secondary' && (!secondary || current.phase === 'prepared'))
		return 'InvalidTransition';
	const healthy = matches(slots, write);
	const readable = secondary !== null && matches(slots, secondary);
	let target: KekSlotId | null = null;
	switch (loss) {
		case 'restore':
			if (!healthy) return 'RuntimeSlotDrift';
			break;
		case 'both':
			if (slots.slotA.kind === 'present' || slots.slotB.kind === 'present')
				return 'RuntimeSlotDrift';
			target =
				current.phase === 'steady' || current.phase === 'prepared' ? other(write.slot) : 'slotA';
			break;
		case 'writer':
			if (healthy) return 'RuntimeSlotDrift';
			if (current.phase === 'steady' || current.phase === 'prepared' || current.phase === 'drained')
				target = other(write.slot);
			else {
				if (!readable) return 'RuntimeSlotDrift';
				target = write.slot;
			}
			break;
		case 'secondary':
			if (!healthy || readable) return 'RuntimeSlotDrift';
			target = other(write.slot);
			break;
		default:
			return loss satisfies never;
	}
	return {
		...current,
		phase: 'recoveryFenced',
		fleetRecoveryEpoch: externalRecoveryEpoch,
		recovery: { from: current.phase, loss, target, bound: false },
	};
}
function bindSlot(
	current: ActiveKekState,
	command: Extract<KekTransition, { kind: 'bindRecoverySlot' | 'abandonFailedRecoverySlot' }>,
): Outcome {
	const plan = current.recovery;
	if (!plan) return 'InvalidTransition';
	const writer = current.writeIdentity;
	let survivor = current.secondaryIdentity;
	if (command.kind === 'bindRecoverySlot') {
		if (plan.bound || plan.target === null) return 'InvalidTransition';
		if (command.identity.slot !== plan.target) return 'SlotCollision';
		if (plan.loss === 'secondary' && !command.oldRowsRevoked) return 'IncompleteInventory';
		if (plan.loss === 'secondary') survivor = writer;
		else if (plan.loss !== 'writer' || plan.from === 'prepared' || plan.from === 'drained')
			survivor = null;
	} else {
		const slots = command.runtimeSlotProbeProof;
		if (
			(!plan.bound && plan.loss !== 'restore' && plan.loss !== 'secondary') ||
			command.failedGeneration !== writer.generation
		)
			return 'InvalidTransition';
		if (slots[writer.slot].kind === 'present') return 'RollbackUnsafe';
		if (command.oppositeLiveRows > 0) {
			if (!survivor || !matches(slots, survivor)) return 'RuntimeSlotDrift';
			if (command.identity.slot !== writer.slot) return 'SlotCollision';
		} else {
			if (slots[other(writer.slot)].kind !== 'absent') return 'RollbackUnsafe';
			if (command.identity.slot === writer.slot) return 'SlotCollision';
			survivor = null;
		}
	}
	const next = burn(current, command.identity);
	if (typeof next === 'string') return next;
	return {
		...next,
		writeIdentity: command.identity,
		secondaryIdentity: survivor,
		writeFloorGeneration: command.identity.generation,
		recovery: { ...plan, bound: true, target: null },
	};
}
export function transitionDualSlotKek(state: DualSlotState, command: KekTransition): Outcome {
	if (command.kind === 'initialize' || command.kind === 'bootstrapReplacement') {
		if (state.phase !== 'uninitialized') return 'AlreadyInitialized';
		if (command.predecessorOperationId !== null) return 'PredecessorMismatch';
		if (command.identity.slot !== 'slotA') return 'SlotCollision';
		const replacement = command.kind === 'bootstrapReplacement';
		if (replacement) {
			if (
				command.seedEpoch <= Math.max(command.maxFleetRecoveryEpoch, command.maxOrgMinRecoveryEpoch)
			)
				return 'NonMonotonicRecoveryEpoch';
			if (command.maxSeenGeneration === 0xffff_ffff) return 'GenerationExhausted';
			if (command.identity.generation <= command.maxSeenGeneration) return 'NonMonotonicGeneration';
		}
		return {
			phase: replacement ? 'recoveryFenced' : 'steady',
			operationId: command.opId,
			predecessorOperationId: null,
			writeIdentity: command.identity,
			secondaryIdentity: null,
			writeFloorGeneration: command.identity.generation,
			retiredGenerationFloor: 0,
			maxSeenGeneration: command.identity.generation,
			fleetRecoveryEpoch: replacement ? command.seedEpoch : 0,
			sweepCompleted: false,
			sweepCursor: null,
			recovery: replacement ? { from: 'steady', loss: 'both', bound: true, target: null } : null,
			burnedGenerations: [command.identity.generation],
			burnedKekIds: [command.identity.kekId],
		};
	}
	if (
		state.phase === 'uninitialized' ||
		!dualSlotKekTransitions.some(([from, kind]) => from === state.phase && kind === command.kind)
	)
		return 'InvalidTransition';
	if (command.predecessorOperationId !== state.operationId || command.opId === state.operationId)
		return 'PredecessorMismatch';
	const current = {
		...state,
		operationId: command.opId,
		predecessorOperationId: state.operationId,
	};
	const writer = current.writeIdentity;
	const secondary = current.secondaryIdentity;
	switch (command.kind) {
		case 'beginPrepare':
			if (command.identity.slot === writer.slot || secondary) return 'SlotCollision';
			return burn(
				{
					...current,
					phase: 'prepared',
					secondaryIdentity: command.identity,
					sweepCompleted: false,
				},
				command.identity,
			);
		case 'abortPrepare':
			return { ...current, phase: 'steady', secondaryIdentity: null };
		case 'promoteWriter': {
			const slots = command.runtimeSlotProbeProof;
			if (
				!secondary ||
				!command.deploymentSingleVersionProof?.singleVersion ||
				!slots ||
				slots.slotA.kind !== 'present' ||
				slots.slotB.kind !== 'present'
			)
				return 'ReadersNotReady';
			if (!matches(slots, writer) || !matches(slots, secondary)) return 'MaterialIdentityMismatch';
			return { ...current, phase: 'promoted', writeIdentity: secondary, secondaryIdentity: writer };
		}
		case 'installWriteBarrier':
			return secondary
				? {
						...current,
						phase: 'fenced',
						writeFloorGeneration: writer.generation,
						retiredGenerationFloor: secondary.generation,
					}
				: 'InvalidTransition';
		case 'startSweep':
			return { ...current, phase: 'sweeping', sweepCursor: null };
		case 'advanceSweepPage':
		case 'markRecoveryProgress':
			return { ...current, sweepCursor: command.cursor };
		case 'completeSweep':
			return command.cursor !== null ||
				current.sweepCursor !== null ||
				command.remainingOldRows !== 0
				? 'IncompleteInventory'
				: { ...current, phase: 'drained', sweepCompleted: true };
		case 'finalizeRetirement':
		case 'completeRecovery': {
			if (
				command.kind === 'finalizeRetirement' &&
				!command.deploymentSingleVersionProof?.singleVersion
			)
				return 'ReadersNotReady';
			if (
				command.kind === 'completeRecovery' &&
				(!command.verifiedInventoryComplete ||
					!command.verifiedIssuanceAndReconciliation ||
					current.sweepCursor !== null ||
					(!current.recovery?.bound &&
						current.recovery?.loss !== 'secondary' &&
						current.recovery?.loss !== 'restore'))
			)
				return 'IncompleteInventory';
			if (!command.runtimeSlotProbeProof || !matches(command.runtimeSlotProbeProof, writer))
				return 'ReadersNotReady';
			if (command.runtimeSlotProbeProof[other(writer.slot)].kind !== 'absent')
				return 'RollbackUnsafe';
			return {
				...current,
				phase: 'steady',
				writeFloorGeneration:
					command.kind === 'completeRecovery'
						? Math.max(current.writeFloorGeneration, writer.generation)
						: current.writeFloorGeneration,
				secondaryIdentity: null,
				recovery: null,
				sweepCompleted: false,
			};
		}
		case 'enterRecoveryFence':
			return enterFence(current, command);
		case 'bindRecoverySlot':
		case 'abandonFailedRecoverySlot':
			return bindSlot(current, command);
		default:
			return command satisfies never;
	}
}
