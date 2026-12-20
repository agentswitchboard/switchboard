import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { it, expect } from 'vitest';

import {
	transitionDualSlotKek,
	authorizeKekReservation,
	dualSlotRefusalTags,
	dualSlotKekTransitions,
	type ActiveKekState,
	type KekTransition,
	type DualSlotRefusal,
	type ReservationPurpose,
} from '#sign-in-core/signing-keys/dual-slot-kek-machine';
import type {
	KekMaterialIdentity as Key,
	RuntimeSlots,
	KekSlotId,
} from '#sign-in-core/signing-keys/dual-slot-kek-slots';
import { encodeSigningBytes } from '#sign-in-core/signing-keys/pq-crypto-port';

type EventBody<Event extends KekTransition = KekTransition> = Event extends KekTransition
	? Omit<Event, 'opId' | 'predecessorOperationId'>
	: never;
type Phase = ActiveKekState['phase'];
type Plan = NonNullable<ActiveKekState['recovery']>;
type Trial = hegel.TestCase;
const maxGeneration = 0xffff_ffff;
const quota = 2 ** 28;
const opposite = { slotA: 'slotB', slotB: 'slotA' } as const;

// The model keeps a history of issued keys, including abandoned proposals.
// Commands carry the contract's expected change, never a state taken from the reducer.
interface Model {
	phase: Phase;
	writer: Key;
	reader: Key | null;
	floor: number;
	retired: number;
	epoch: number;
	issued: readonly Key[];
	plan: Plan | null;
	cursor: string | null;
	operation: string;
	predecessor: string | null;
}
class Reach {
	readonly phases = new Set<Phase>();
	readonly edges = new Set<string>();
	readonly refusals = new Set<DualSlotRefusal>();
	readonly reservations = new Set<string>();
	readonly histories = new Set<string>();
	readonly lengths = new Set<number>();
	readonly losses = new Set<string>();
	readonly witnesses = new Set<string>();
}
interface Walk {
	model: Model;
	actual: ActiveKekState;
	reach: Reach;
	nextId: () => string;
	trace: string[];
	rotations: number;
}
function project(model: Model): ActiveKekState {
	return {
		phase: model.phase,
		writeIdentity: model.writer,
		secondaryIdentity: model.reader,
		writeFloorGeneration: model.floor,
		retiredGenerationFloor: model.retired,
		maxSeenGeneration: Math.max(...model.issued.map((key) => key.generation)),
		burnedGenerations: model.issued.map((key) => key.generation),
		burnedKekIds: model.issued.map((key) => key.kekId),
		fleetRecoveryEpoch: model.epoch,
		sweepCompleted: model.phase === 'drained' || model.plan?.from === 'drained',
		recovery: model.plan,
		sweepCursor: model.cursor,
		operationId: model.operation,
		predecessorOperationId: model.predecessor,
	};
}
function choose<const Item>(trial: Trial, items: readonly Item[]): Item {
	return trial.draw(generators.sampledFrom(items));
}
function numberIn(trial: Trial, minValue: number, maxValue: number): number {
	return trial.draw(generators.integers({ minValue, maxValue }));
}
function probe(...identities: Key[]): RuntimeSlots {
	const slots: RuntimeSlots = { slotA: { kind: 'absent' }, slotB: { kind: 'absent' } };
	for (const identity of identities) slots[identity.slot] = { kind: 'present', identity };
	return slots;
}
function tamper(key: Key): Key {
	return {
		...key,
		fingerprintB64url:
			(key.fingerprintB64url.startsWith('A') ? 'B' : 'A') + key.fingerprintB64url.slice(1),
	};
}
function material(trial: Trial, slot: KekSlotId, generation: number, kekId: string): Key {
	return {
		slot,
		generation,
		kekId,
		fingerprintB64url: encodeSigningBytes(new Uint8Array(64).fill(numberIn(trial, 0, 255))),
	};
}
const latest = (model: Model): Key => model.issued.at(-1) ?? model.writer;
function fresh(trial: Trial, walk: Walk, slot: KekSlotId): Key {
	const high = latest(walk.model).generation;
	const generation = high === maxGeneration ? 1 : high + numberIn(trial, 1, maxGeneration - high);
	return material(trial, slot, generation, walk.nextId());
}

function start(trial: Trial, reach: Reach): Walk {
	let serial = numberIn(trial, 1, 10000000);
	const nextId = (): string => '019f0000-0000-7000-8000-' + String(++serial).padStart(12, '0');
	const replace = trial.draw(generators.booleans());
	const random = numberIn(trial, 1, maxGeneration);
	const generation = choose(trial, [1, random, random, maxGeneration]);
	const writer = material(trial, 'slotA', generation, nextId());
	const maxFleetRecoveryEpoch = numberIn(trial, 0, 100000);
	const maxOrgMinRecoveryEpoch = numberIn(trial, 0, 100000);
	const epoch = replace ? Math.max(maxFleetRecoveryEpoch, maxOrgMinRecoveryEpoch) + 1 : 0;
	const common = { identity: writer, opId: nextId(), predecessorOperationId: null };
	const event: KekTransition = replace
		? {
				...common,
				kind: 'bootstrapReplacement',
				seedEpoch: epoch,
				maxFleetRecoveryEpoch,
				maxOrgMinRecoveryEpoch,
				maxSeenGeneration: generation - 1,
			}
		: { ...common, kind: 'initialize' };
	const model: Model = {
		phase: replace ? 'recoveryFenced' : 'steady',
		writer,
		reader: null,
		floor: generation,
		retired: 0,
		epoch,
		issued: [writer],
		plan: replace ? { from: 'steady', loss: 'both', target: null, bound: true } : null,
		cursor: null,
		operation: common.opId,
		predecessor: null,
	};
	const actual = transitionDualSlotKek({ phase: 'uninitialized' }, structuredClone(event));
	expect(actual).toStrictEqual(project(model));
	if (typeof actual === 'string') throw new Error(actual);
	reach.phases.add(model.phase);
	reach.edges.add(['uninitialized', event.kind, model.phase].join('/'));
	return { model, actual, reach, nextId, trace: [event.kind], rotations: 0 };
}

function attempt(walk: Walk, body: EventBody, outcome: Partial<Model> | DualSlotRefusal): void {
	const { model, reach } = walk;
	const event = {
		...body,
		opId: walk.nextId(),
		predecessorOperationId: outcome === 'PredecessorMismatch' ? walk.nextId() : model.operation,
	};
	const result = transitionDualSlotKek(walk.actual, structuredClone(event));
	expect(walk.actual).toStrictEqual(project(model));
	if (typeof outcome === 'string') {
		expect(result).toBe(outcome);
		reach.refusals.add(outcome);
	} else {
		const next = { ...model, ...outcome, operation: event.opId, predecessor: model.operation };
		expect(result).toStrictEqual(project(next));
		if (typeof result === 'string') throw new Error(result);
		if (result.phase === 'steady') expect(result.writeFloorGeneration).toBe(next.writer.generation);
		walk.actual = result;
		walk.model = next;
		reach.phases.add(next.phase);
		reach.edges.add([model.phase, event.kind, next.phase].join('/'));
		if (body.kind === 'enterRecoveryFence') {
			reach.losses.add(body.slotLossAssessment.kind);
			walk.rotations = 0;
		}
		if (body.kind === 'abandonFailedRecoverySlot' && model.plan && !model.plan.bound)
			reach.witnesses.add('retained ' + model.plan.loss);
		if (body.kind === 'abandonFailedRecoverySlot')
			reach.witnesses.add(body.oppositeLiveRows ? 'live reader' : 'empty reader');
		if (body.kind === 'finalizeRetirement') {
			walk.rotations++;
			if (walk.rotations >= 2 && next.writer.slot === 'slotA') reach.witnesses.add('A to B to A');
		}
	}
	walk.trace.push(body.kind);
}

function prepare(trial: Trial, walk: Walk): void {
	const { writer, issued } = walk.model;
	const identity = fresh(trial, walk, opposite[writer.slot]);
	attempt(
		walk,
		{ kind: 'beginPrepare', identity },
		latest(walk.model).generation === maxGeneration
			? 'GenerationExhausted'
			: { phase: 'prepared', reader: identity, issued: [...issued, identity] },
	);
}

function advance(trial: Trial, walk: Walk): void {
	const { phase, writer, reader, cursor, plan } = walk.model;
	const deploymentSingleVersionProof = { singleVersion: true, versionId: walk.nextId() };
	const ready = {
		deploymentSingleVersionProof,
		runtimeSlotProbeProof: reader ? probe(writer, reader) : probe(writer),
	};
	switch (phase) {
		case 'steady':
			return prepare(trial, walk);
		case 'prepared':
			if (!reader) throw new Error('Missing proposal');
			if (numberIn(trial, 0, 4) === 1) {
				attempt(walk, { kind: 'abortPrepare' }, { phase: 'steady', reader: null });
				if (reader.generation !== maxGeneration) {
					const retry = fresh(trial, walk, reader.slot);
					attempt(
						walk,
						{ kind: 'beginPrepare', identity: { ...retry, kekId: reader.kekId } },
						'DuplicateKekId',
					);
					attempt(
						walk,
						{ kind: 'beginPrepare', identity: { ...retry, generation: reader.generation } },
						'NonMonotonicGeneration',
					);
					walk.reach.witnesses.add('burn after abort');
				}
				return;
			}
			return attempt(
				walk,
				{ kind: 'promoteWriter', ...ready },
				{ phase: 'promoted', writer: reader, reader: writer },
			);
		case 'promoted':
			if (!reader) throw new Error('Missing retiring key');
			return attempt(
				walk,
				{ kind: 'installWriteBarrier' },
				{ phase: 'fenced', floor: writer.generation, retired: reader.generation },
			);
		case 'fenced':
			return attempt(walk, { kind: 'startSweep' }, { phase: 'sweeping', cursor: null });
		case 'sweeping': {
			if (cursor === null && trial.draw(generators.booleans()))
				return attempt(
					walk,
					{ kind: 'completeSweep', cursor: null, remainingOldRows: 0 },
					{ phase: 'drained' },
				);
			const page = trial.draw(generators.booleans()) ? walk.nextId() : null;
			return attempt(walk, { kind: 'advanceSweepPage', cursor: page }, { cursor: page });
		}
		case 'drained':
			return attempt(
				walk,
				{
					kind: 'finalizeRetirement',
					deploymentSingleVersionProof,
					runtimeSlotProbeProof: probe(writer),
				},
				{ phase: 'steady', reader: null },
			);
		case 'recoveryFenced':
			if (!plan) throw new Error('Missing recovery plan');
			if (plan.target && (plan.loss !== 'secondary' || trial.draw(generators.booleans())))
				return bind(trial, walk, plan);
			if (cursor !== null || numberIn(trial, 0, 3) === 1) return progress(trial, walk);
			return attempt(
				walk,
				{
					kind: 'completeRecovery',
					verifiedInventoryComplete: true,
					verifiedIssuanceAndReconciliation: true,
					runtimeSlotProbeProof: probe(writer),
				},
				{ phase: 'steady', reader: null, plan: null, floor: writer.generation },
			);
		default:
			return phase satisfies never;
	}
}

function progress(trial: Trial, walk: Walk): void {
	const cursor = trial.draw(generators.booleans()) ? null : walk.nextId();
	attempt(
		walk,
		{
			kind: 'markRecoveryProgress',
			cursor,
			revokedCount: numberIn(trial, 0, 3),
			restagedCount: numberIn(trial, 0, 3),
		},
		{ cursor },
	);
}

// A lost writer can be replaced in place only while the other slot is serving live envelopes.
const keepReader = new Set<Phase>(['promoted', 'fenced', 'sweeping']);
function interrupt(trial: Trial, walk: Walk): void {
	const { phase, plan, writer, reader, epoch } = walk.model;
	if (phase === 'recoveryFenced') {
		if (!plan) throw new Error('Missing recovery plan');
		if (plan.bound || plan.loss === 'restore' || plan.loss === 'secondary')
			return abandon(trial, walk);
		if (plan.target) return bind(trial, walk, plan);
		return progress(trial, walk);
	}
	const loss = choose(trial, ['writer', 'secondary', 'both', 'restore', 'transient']);
	const externalRecoveryEpoch = epoch + numberIn(trial, 1, 1000);
	const slots =
		loss === 'both'
			? probe()
			: loss === 'writer'
				? probe(...(reader ? [reader] : []))
				: probe(writer);
	const command = {
		kind: 'enterRecoveryFence',
		externalRecoveryEpoch,
		slotLossAssessment: { kind: loss },
		runtimeSlotProbeProof: slots,
	} as const;
	if (loss === 'transient')
		return attempt(walk, command, 'TransientErrorCannotTriggerDestructiveRecovery');
	if (loss === 'secondary' && (!reader || phase === 'prepared'))
		return attempt(walk, command, 'InvalidTransition');
	const idle = opposite[writer.slot];
	const targets = {
		writer: keepReader.has(phase) ? writer.slot : idle,
		secondary: idle,
		restore: null,
		both: phase === 'steady' || phase === 'prepared' ? idle : 'slotA',
	} as const;
	attempt(walk, command, {
		phase: 'recoveryFenced',
		epoch: externalRecoveryEpoch,
		plan: { from: phase, loss, target: targets[loss], bound: false },
	});
}
function replaceWriter(
	walk: Walk,
	body: Extract<EventBody, { kind: 'bindRecoverySlot' | 'abandonFailedRecoverySlot' }>,
	reader: Key | null,
): void {
	const { plan, issued } = walk.model;
	if (!plan) throw new Error('Missing plan');
	if (latest(walk.model).generation === maxGeneration)
		return attempt(walk, body, 'GenerationExhausted');
	const writer = body.identity;
	attempt(walk, body, {
		writer,
		reader,
		issued: [...issued, writer],
		floor: writer.generation,
		plan: { ...plan, bound: true, target: null },
	});
}
function bind(trial: Trial, walk: Walk, plan: Plan): void {
	if (!plan.target) throw new Error('No recovery target');
	const { reader, writer } = walk.model;
	const identity = fresh(trial, walk, plan.target);
	const survivor =
		plan.loss === 'secondary'
			? writer
			: plan.loss === 'writer' && keepReader.has(plan.from)
				? reader
				: null;
	replaceWriter(walk, { kind: 'bindRecoverySlot', identity, oldRowsRevoked: true }, survivor);
}
function abandon(trial: Trial, walk: Walk): void {
	const { writer, reader } = walk.model;
	const oppositeLiveRows = reader ? numberIn(trial, 0, 3) : 0;
	const survivor = oppositeLiveRows ? reader : null;
	const identity = fresh(trial, walk, survivor ? writer.slot : opposite[writer.slot]);
	const runtimeSlotProbeProof = survivor ? probe(survivor) : probe();
	if (trial.draw(generators.booleans()))
		runtimeSlotProbeProof[writer.slot] = { kind: 'malformed', reason: 'invalid' };
	replaceWriter(
		walk,
		{
			kind: 'abandonFailedRecoverySlot',
			identity,
			failedGeneration: writer.generation,
			oppositeLiveRows,
			runtimeSlotProbeProof,
		},
		survivor,
	);
}
function challenge(trial: Trial, walk: Walk): void {
	const { phase, writer, reader, epoch, plan } = walk.model;
	const deploymentSingleVersionProof = { singleVersion: true, versionId: walk.nextId() };
	const fence = {
		kind: 'enterRecoveryFence',
		externalRecoveryEpoch: epoch + 1,
		slotLossAssessment: { kind: 'writer' },
		runtimeSlotProbeProof: probe(writer),
	} as const;
	const reject = (body: EventBody, reason: DualSlotRefusal): void => attempt(walk, body, reason);
	const missing = { kind: 'promoteWriter', deploymentSingleVersionProof } as const;
	switch (numberIn(trial, 0, 5)) {
		case 0:
			return reject({ kind: 'initialize', identity: writer }, 'AlreadyInitialized');
		case 1:
			return reject(
				phase === 'recoveryFenced'
					? { kind: 'markRecoveryProgress', cursor: null, restagedCount: 0, revokedCount: 0 }
					: fence,
				'PredecessorMismatch',
			);
		case 2:
			return reject(
				phase === 'steady' ? { kind: 'abortPrepare' } : { kind: 'beginPrepare', identity: writer },
				'InvalidTransition',
			);
		case 3:
			if (!plan)
				return reject({ ...fence, externalRecoveryEpoch: epoch }, 'NonMonotonicRecoveryEpoch');
			break;
		case 4:
			if (!plan) return reject(fence, 'RuntimeSlotDrift');
	}
	switch (phase) {
		case 'steady':
			return reject(
				{ kind: 'beginPrepare', identity: { ...writer, kekId: walk.nextId() } },
				'SlotCollision',
			);
		case 'prepared':
			if (!reader) throw new Error('Expected a reader');
			if (trial.draw(generators.booleans())) return reject(missing, 'ReadersNotReady');
			return reject(
				{ ...missing, runtimeSlotProbeProof: probe(writer, tamper(reader)) },
				'MaterialIdentityMismatch',
			);
		case 'promoted':
		case 'fenced':
			return reject({ kind: 'finalizeRetirement' }, 'InvalidTransition');
		case 'sweeping':
			return reject(
				{ kind: 'completeSweep', cursor: null, remainingOldRows: numberIn(trial, 1, 3) },
				'IncompleteInventory',
			);
		case 'drained':
			if (!reader) throw new Error('Missing retiring reader');
			return reject(
				{
					kind: 'finalizeRetirement',
					deploymentSingleVersionProof,
					runtimeSlotProbeProof: probe(writer, reader),
				},
				'RollbackUnsafe',
			);
		case 'recoveryFenced':
			if (plan?.target) {
				const withRows = plan.loss === 'secondary' && trial.draw(generators.booleans());
				const identity = fresh(trial, walk, withRows ? plan.target : opposite[plan.target]);
				return reject(
					{ kind: 'bindRecoverySlot', identity, oldRowsRevoked: false },
					withRows ? 'IncompleteInventory' : 'SlotCollision',
				);
			}
			return reject(
				{
					kind: 'completeRecovery',
					verifiedInventoryComplete: true,
					verifiedIssuanceAndReconciliation: false,
					runtimeSlotProbeProof: probe(writer),
				},
				'IncompleteInventory',
			);
		default:
			return phase satisfies never;
	}
}

function reserve(trial: Trial, walk: Walk): void {
	const { writer, reader, plan } = walk.model;
	const purpose = choose(trial, ['normalCustody', 'rotationRewrap', 'recoveryAdminSealing']);
	const used = numberIn(trial, 1, quota - 1);
	const excess = numberIn(trial, quota, maxGeneration);
	const count = choose(trial, [quota - 1, quota, 0, used, excess]);
	const fault = trial.draw(generators.booleans())
		? 'none'
		: choose(trial, ['missing', 'wrongKey', 'changedBytes', 'changedRequest']);
	const wrong = reader ?? { ...writer, kekId: walk.nextId() };
	const requestedIdentity =
		fault === 'wrongKey' ? wrong : fault === 'changedRequest' ? tamper(writer) : writer;
	const slots =
		fault === 'missing' ? probe() : probe(fault === 'changedBytes' ? tamper(writer) : writer);
	const mode = !plan
		? 'ordinary'
		: plan.bound && plan.loss === 'writer' && reader
			? 'caseA'
			: !plan.bound && plan.loss !== 'restore' && plan.loss !== 'secondary'
				? 'awaitingKey'
				: 'recovery';
	const purposes: Record<typeof mode, readonly ReservationPurpose[]> = {
		ordinary: ['normalCustody', 'rotationRewrap'],
		awaitingKey: [],
		caseA: ['recoveryAdminSealing', 'rotationRewrap'],
		recovery: ['recoveryAdminSealing'],
	};
	const errors = {
		missing: 'StaleDeployment',
		wrongKey: 'UnauthorizedWriter',
		changedBytes: 'MaterialIdentityMismatch',
		changedRequest: 'MaterialIdentityMismatch',
	} as const;
	const expected =
		fault !== 'none'
			? errors[fault]
			: !purposes[mode].includes(purpose)
				? 'UnauthorizedWriter'
				: count >= quota
					? 'KekQuotaExhausted'
					: 'authorized';
	const request = { purpose, requestedIdentity, runtimeSlots: slots, reservationsCommitted: count };
	const result = authorizeKekReservation(walk.actual, structuredClone(request));
	expect(result).toBe(expected);
	expect(walk.actual).toStrictEqual(project(walk.model));
	if (result !== 'authorized') walk.reach.refusals.add(result);
	if (fault === 'none') walk.reach.reservations.add([mode, purpose, result].join('/'));
	if (count === quota - 1 && result === 'authorized') walk.reach.witnesses.add('last reservation');
	if (count === quota && result === 'KekQuotaExhausted')
		walk.reach.witnesses.add('first exhausted');
	walk.trace.push(purpose);
}

function interleave(trial: Trial, walk: Walk): void {
	choose(trial, [advance, interrupt, challenge, reserve])(trial, walk);
}
const machine: hegel.stateful.StateMachine<Walk> = { rules: { advance, interleave } };
it('matches the custody model across generated command sequences', async ({ annotate }) => {
	const reach = new Reach();
	let trials = 0;
	hegel.test(
		(trial) => {
			const walk = start(trial, reach);
			hegel.stateful.run(trial, machine, walk, { stepCount: numberIn(trial, 12, 64) });
			reach.lengths.add(walk.trace.length);
			reach.histories.add(walk.trace.join('/'));
			trials++;
		},
		{ derandomize: true, database: hegel.Database.disabled, testCases: 1000 },
	);
	await annotate(
		JSON.stringify({
			trials,
			histories: reach.histories.size,
			lengths: reach.lengths.size,
			phases: reach.phases.size,
			edges: reach.edges.size,
			refusals: reach.refusals.size,
			reservations: [...reach.reservations],
			witnesses: [...reach.witnesses],
		}),
	);
	expect(reach.lengths.size).toBeGreaterThan(1);
	expect(reach.histories.size).toBeGreaterThan(1);
	expect(reach.phases.size).toBe(7);
	expect(reach.edges.size).toBe(20);
	expect(reach.refusals.size).toBe(17);
	expect(reach.edges).toEqual(new Set(dualSlotKekTransitions.map((edge) => edge.join('/'))));
	expect(reach.refusals).toEqual(new Set(dualSlotRefusalTags));
	expect(reach.losses).toEqual(new Set(['writer', 'both', 'secondary', 'restore']));
	expect(reach.witnesses).toEqual(
		new Set([
			'A to B to A',
			'live reader',
			'empty reader',
			'last reservation',
			'first exhausted',
			'burn after abort',
			'retained restore',
			'retained secondary',
		]),
	);
	for (const scenario of [
		'ordinary/normalCustody/authorized',
		'ordinary/rotationRewrap/authorized',
		'ordinary/recoveryAdminSealing/UnauthorizedWriter',
		'recovery/normalCustody/UnauthorizedWriter',
		'recovery/recoveryAdminSealing/authorized',
		'recovery/rotationRewrap/UnauthorizedWriter',
		'caseA/rotationRewrap/authorized',
		'recovery/recoveryAdminSealing/KekQuotaExhausted',
	])
		expect(reach.reservations).toContain(scenario);
	expect(trials).toBe(1000);
});
