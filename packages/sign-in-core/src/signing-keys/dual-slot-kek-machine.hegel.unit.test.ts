import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { it, expect } from 'vitest';

import {
	transitionDualSlotKek,
	authorizeKekReservation,
	dualSlotRefusalTags,
	dualSlotKekTransitions,
	type DualSlotState,
	type ActiveKekState,
	type KekTransition,
	type DualSlotRefusal,
} from '#sign-in-core/signing-keys/dual-slot-kek-machine';
import {
	type KekMaterialIdentity,
	type RuntimeSlots,
} from '#sign-in-core/signing-keys/dual-slot-kek-slots';
import { encodeSigningBytes } from '#sign-in-core/signing-keys/pq-crypto-port';

type EventBody<T> = T extends KekTransition ? Omit<T, 'opId' | 'predecessorOperationId'> : never;
function probe(...keys: KekMaterialIdentity[]): RuntimeSlots {
	const slots: RuntimeSlots = { slotA: { kind: 'absent' }, slotB: { kind: 'absent' } };
	for (const identity of keys) slots[identity.slot] = { kind: 'present', identity };
	return slots;
}
it('keeps one writer, burns abandoned identities and preserves the healthy reader across generated histories', () => {
	const reached = new Set<string>();
	const edges = new Set<string>();
	const refusals = new Set<string>();
	let trials = 0;
	hegel.test(
		(trial) => {
			const draw = (minValue: number, maxValue: number): number =>
				trial.draw(generators.integers({ minValue, maxValue }));
			let index = draw(0, 1_000_000);
			const uuid = (): string => '019f0000-0000-7000-8000-' + String(++index).padStart(12, '0');
			const key = (generation: number, slot: 'slotA' | 'slotB'): KekMaterialIdentity => ({
				generation,
				slot,
				kekId: uuid(),
				fingerprintB64url: encodeSigningBytes(new Uint8Array(64).fill(draw(0, 255))),
			});
			const first = key(draw(1, 0xffff_fffa), 'slotA');
			const aborted = key(first.generation + 1, 'slotB');
			const second = key(draw(first.generation + 2, 0xffff_fffd), 'slotB');
			const third = key(second.generation + 1, 'slotB');
			const fourth = key(second.generation + 2, 'slotA');
			const empty = { phase: 'uninitialized' } as const;
			function step(
				from: DualSlotState,
				body: EventBody<KekTransition>,
				expected: ActiveKekState['phase'] | DualSlotRefusal,
			): ActiveKekState {
				const opId = uuid();
				const predecessorOperationId = from.phase === 'uninitialized' ? null : from.operationId;
				const result = transitionDualSlotKek(from, { ...body, opId, predecessorOperationId });
				if (typeof result === 'string') {
					expect(result).toBe(expected);
					refusals.add(result);
					if (from.phase === 'uninitialized') throw new Error('Unexpected constructor refusal');
					return from;
				}
				expect(result.phase).toBe(expected);
				expect(result.operationId).toBe(opId);
				expect(result.predecessorOperationId).toBe(predecessorOperationId);
				expect(result.maxSeenGeneration).toBe(Math.max(...result.burnedGenerations));
				expect(result.burnedKekIds).toContain(result.writeIdentity.kekId);
				expect(result.writeFloorGeneration).toBeLessThanOrEqual(result.writeIdentity.generation);
				if (from.phase !== 'uninitialized') {
					expect(result.writeFloorGeneration).toBeGreaterThanOrEqual(from.writeFloorGeneration);
					expect(result.burnedKekIds.slice(0, from.burnedKekIds.length)).toEqual(from.burnedKekIds);
				}
				edges.add([from.phase, body.kind, result.phase].join('/'));
				reached.add(result.phase);
				return result;
			}
			const initialize = { kind: 'initialize', identity: first } as const;
			const steady = step(empty, initialize, 'steady');
			step(steady, initialize, 'AlreadyInitialized');
			const stale = transitionDualSlotKek(steady, {
				kind: 'beginPrepare',
				opId: uuid(),
				predecessorOperationId: uuid(),
				identity: second,
			});
			expect(stale).toBe('PredecessorMismatch');
			if (typeof stale === 'string') refusals.add(stale);
			const prepare = { kind: 'beginPrepare', identity: aborted } as const;
			const reset = step(step(steady, prepare, 'prepared'), { kind: 'abortPrepare' }, 'steady');
			step(
				reset,
				{ ...prepare, identity: { ...aborted, generation: second.generation } },
				'DuplicateKekId',
			);
			step(
				reset,
				{ ...prepare, identity: { ...second, generation: aborted.generation } },
				'NonMonotonicGeneration',
			);
			step(reset, { ...prepare, identity: fourth }, 'SlotCollision');
			const prepared = step(reset, { ...prepare, identity: second }, 'prepared');
			expect(prepared.writeIdentity).toEqual(first);
			const proof = { singleVersion: true, versionId: uuid() };
			step(
				prepared,
				{ kind: 'promoteWriter', deploymentSingleVersionProof: proof },
				'ReadersNotReady',
			);
			step(
				prepared,
				{
					kind: 'promoteWriter',
					deploymentSingleVersionProof: proof,
					runtimeSlotProbeProof: probe(first, {
						...second,
						fingerprintB64url: encodeSigningBytes(
							new Uint8Array(64).fill(draw(1, 255)).map((v, i) => (i === 0 ? v : 0)),
						),
					}),
				},
				'MaterialIdentityMismatch',
			);
			const promoted = step(
				prepared,
				{
					kind: 'promoteWriter',
					deploymentSingleVersionProof: proof,
					runtimeSlotProbeProof: probe(first, second),
				},
				'promoted',
			);
			expect(promoted.writeIdentity).toEqual(second);
			expect(promoted.writeFloorGeneration).toBe(first.generation);
			const fenced = step(promoted, { kind: 'installWriteBarrier' }, 'fenced');
			expect(fenced.writeFloorGeneration).toBe(second.generation);
			const sweeping = step(fenced, { kind: 'startSweep' }, 'sweeping');
			const page = step(sweeping, { kind: 'advanceSweepPage', cursor: uuid() }, 'sweeping');
			const complete = { kind: 'completeSweep', cursor: null, remainingOldRows: 0 } as const;
			step(page, complete, 'IncompleteInventory');
			const drained = step(
				step(page, { kind: 'advanceSweepPage', cursor: null }, 'sweeping'),
				complete,
				'drained',
			);
			const retire = {
				kind: 'finalizeRetirement',
				deploymentSingleVersionProof: proof,
				runtimeSlotProbeProof: probe(first, second),
			} as const;
			step(drained, retire, 'RollbackUnsafe');
			step(drained, { ...retire, runtimeSlotProbeProof: probe(second) }, 'steady');
			const epoch = draw(1, 1_000_000);
			const enter = {
				kind: 'enterRecoveryFence',
				externalRecoveryEpoch: epoch,
				slotLossAssessment: { kind: 'writer' },
				runtimeSlotProbeProof: probe(),
			} as const;
			step(steady, { ...enter, externalRecoveryEpoch: 0 }, 'NonMonotonicRecoveryEpoch');
			step(
				steady,
				{ ...enter, slotLossAssessment: { kind: 'transient' } },
				'TransientErrorCannotTriggerDestructiveRecovery',
			);
			step(steady, { ...enter, runtimeSlotProbeProof: probe(first) }, 'RuntimeSlotDrift');
			step(
				prepared,
				{
					...enter,
					slotLossAssessment: { kind: 'secondary' },
					runtimeSlotProbeProof: probe(first),
				},
				'InvalidTransition',
			);
			for (const state of [steady, prepared, promoted, fenced, sweeping, drained]) {
				const mixed = ['promoted', 'fenced', 'sweeping'].includes(state.phase);
				const recovery = step(
					state,
					{
						...enter,
						runtimeSlotProbeProof:
							mixed || state === drained
								? probe(first)
								: state === prepared
									? probe(second)
									: probe(),
					},
					'recoveryFenced',
				);
				const identity = state === drained ? fourth : third;
				step(
					recovery,
					{ kind: 'bindRecoverySlot', identity: identity === fourth ? third : fourth },
					'SlotCollision',
				);
				const bound = step(recovery, { kind: 'bindRecoverySlot', identity }, 'recoveryFenced');
				expect(bound.secondaryIdentity).toEqual(mixed ? first : null);
				expect(bound.writeFloorGeneration).toBe(identity.generation);
				if (mixed) {
					const both = step(
						state,
						{ ...enter, slotLossAssessment: { kind: 'both' } },
						'recoveryFenced',
					);
					expect(
						step(both, { kind: 'bindRecoverySlot', identity: fourth }, 'recoveryFenced')
							.secondaryIdentity,
					).toBeNull();
					const lostReader = step(
						state,
						{
							...enter,
							slotLossAssessment: { kind: 'secondary' },
							runtimeSlotProbeProof: probe(second),
						},
						'recoveryFenced',
					);
					expect(lostReader.writeIdentity).toEqual(second);
					step(lostReader, { kind: 'bindRecoverySlot', identity: fourth }, 'IncompleteInventory');
				}
				if (state === steady) {
					const progress = step(
						bound,
						{
							kind: 'markRecoveryProgress',
							cursor: null,
							revokedCount: draw(1, 3),
							restagedCount: 1,
						},
						'recoveryFenced',
					);
					const replacement = step(
						progress,
						{
							kind: 'abandonFailedRecoverySlot',
							identity: fourth,
							oppositeLiveRows: 0,
							failedGeneration: third.generation,
							runtimeSlotProbeProof: probe(),
						},
						'recoveryFenced',
					);
					expect(replacement.writeFloorGeneration).toBe(fourth.generation);
					step(
						replacement,
						{
							kind: 'completeRecovery',
							verifiedInventoryComplete: true,
							verifiedIssuanceAndReconciliation: true,
							runtimeSlotProbeProof: probe(fourth),
						},
						'steady',
					);
				}
			}
			const bootstrap = step(
				empty,
				{
					kind: 'bootstrapReplacement',
					identity: { ...fourth, generation: 0xffff_ffff },
					maxSeenGeneration: second.generation,
					seedEpoch: epoch + 1,
					maxOrgMinRecoveryEpoch: epoch,
					maxFleetRecoveryEpoch: epoch - 1,
				},
				'recoveryFenced',
			);
			const max = step(
				bootstrap,
				{
					kind: 'completeRecovery',
					verifiedInventoryComplete: true,
					verifiedIssuanceAndReconciliation: true,
					runtimeSlotProbeProof: probe(bootstrap.writeIdentity),
				},
				'steady',
			);
			step(max, prepare, 'GenerationExhausted');
			const count = draw(0, 268435455);
			for (const [requestedIdentity, runtimeSlots, reservationsCommitted, expected] of [
				[first, probe(first, second), count, 'authorized'],
				[second, probe(first, second), count, 'UnauthorizedWriter'],
				[first, probe(second), count, 'StaleDeployment'],
				[first, probe(first), draw(268435456, 0xffff_ffff), 'KekQuotaExhausted'],
			] as const) {
				const outcome = authorizeKekReservation(prepared, {
					requestedIdentity,
					runtimeSlots,
					reservationsCommitted,
					purpose: 'normalCustody',
				});
				expect(outcome).toBe(expected);
				if (outcome !== 'authorized') refusals.add(outcome);
			}
			trials++;
		},
		{ derandomize: true, database: hegel.Database.disabled, testCases: 100 },
	);
	expect(reached.size).toBe(7);
	expect(edges).toEqual(new Set(dualSlotKekTransitions.map((edge) => edge.join('/'))));
	expect(refusals).toEqual(new Set(dualSlotRefusalTags));
	console.info({ trials, phases: reached.size, edges: edges.size, refusals: refusals.size });
});
