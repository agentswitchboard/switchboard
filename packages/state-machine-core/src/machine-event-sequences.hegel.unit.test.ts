import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';

import {
	accountAccessMachine,
	newAccountAwaitingCeremony,
	type AccountAccessEvent,
	type AccountAccessRefusal,
	type AccountAccessState,
} from '#state-machine-core/account-access-machine';
import { walkMachineEventSequence } from '#state-machine-core/hegel-machine-check';
import {
	mcpApprovalMachine,
	type McpApprovalEvent,
	type McpApprovalRefusal,
	type McpApprovalState,
} from '#state-machine-core/mcp-approval-machine';
import {
	mcpOperationMachine,
	type McpOperationEvent,
	type McpOperationRefusal,
	type McpOperationState,
} from '#state-machine-core/mcp-operation-machine';
import {
	assertNever,
	type StateMachine,
	type StateMachineResult,
} from '#state-machine-core/state-machine-runner';
import type {
	EventTag,
	RefusalTag,
	StateTag,
	Transition,
} from '#state-machine-core/state-machine-vocabulary';

const hegelSettings = {
	testCases: 400,
	seed: 20261210,
	derandomize: true,
	database: hegel.Database.disabled,
} as const;

function transitionKey(from: string, event: string, to: string): string {
	return `${from} --${event}--> ${to}`;
}

/** Time only moves forward; steps straddle the 60s armed and 10-minute consume deadlines. */
function drawNextNow(tc: hegel.TestCase, previousNowMs: number): number {
	return (
		previousNowMs + tc.draw(generators.sampledFrom([0, 1, 1_000, 59_999, 60_000, 599_999, 600_000]))
	);
}

/**
 * Draws events guided by a simulated copy of the machine so generated payloads often hit the
 * live state's fences (generation, ceremony, lease) as well as stale ones. The walk under test
 * then replays the same events independently.
 */
function drawGuidedSequence<
	State extends StateTag,
	Event extends EventTag,
	Effect,
	DomainError extends RefusalTag,
>(
	tc: hegel.TestCase,
	machine: StateMachine<State, Event, Effect, DomainError>,
	initialState: State,
	drawEvent: (tc: hegel.TestCase, current: State, nowMs: number) => Event,
): readonly Event[] {
	const length = tc.draw(generators.integers({ minValue: 1, maxValue: 24 }));
	const events: Event[] = [];
	let current = initialState;
	let nowMs = 0;
	for (let index = 0; index < length; index += 1) {
		nowMs = drawNextNow(tc, nowMs);
		const event = drawEvent(tc, current, nowMs);
		events.push(event);
		const result = machine.transition(current, event);
		if (result.ok) {
			current = result.state;
		}
	}
	return events;
}

function drawOperationEvent(
	tc: hegel.TestCase,
	current: McpOperationState,
	nowMs: number,
): McpOperationEvent {
	const liveLease = current.stateTag === 'armed' ? current.dispatchLeaseId : 'lease-a';
	const dispatchLeaseId = tc.draw(generators.sampledFrom([liveLease, 'lease-stale']));
	const kind = tc.draw(
		generators.sampledFrom([
			'arm',
			'close',
			'settle_completed',
			'settle_ambiguous',
			'deadline',
			'retention',
		] as const),
	);
	switch (kind) {
		case 'arm':
			return { eventTag: 'arm', dispatchLeaseId, nowMs };
		case 'close':
			return { eventTag: 'close_not_dispatched', reason: 'declined' };
		case 'settle_completed':
			return {
				eventTag: 'settle_completed',
				dispatchLeaseId,
				nowMs,
				resultSizeBytes: tc.draw(generators.sampledFrom([0, 1_024, 262_144, 262_145])),
			};
		case 'settle_ambiguous':
			return { eventTag: 'settle_ambiguous', dispatchLeaseId, reason: 'vault_fetch_timeout' };
		case 'deadline':
			return { eventTag: 'armed_deadline_reached', nowMs };
		case 'retention':
			return { eventTag: 'retention_elapsed' };
		default:
			return assertNever(kind);
	}
}

function drawAccountEvent(tc: hegel.TestCase, current: AccountAccessState): AccountAccessEvent {
	const pending =
		current.stateTag === 'replacing' || current.stateTag === 'connected'
			? current.pendingCeremonyId
			: null;
	const ceremonyId = tc.draw(
		generators.sampledFrom([
			pending ?? 'ceremony-a',
			current.lastActivatedCeremonyId ?? 'ceremony-b',
			'ceremony-c',
		]),
	);
	const generation = current.accountGeneration + tc.draw(generators.sampledFrom([-1, 0, 0, 1]));
	const kind = tc.draw(
		generators.sampledFrom(['start', 'activate', 'disconnect', 'complete'] as const),
	);
	switch (kind) {
		case 'start':
			return { eventTag: 'start_ceremony', ceremonyId };
		case 'activate': {
			const lostAckRetry = tc.draw(generators.booleans());
			return {
				eventTag: 'activate_account',
				ceremonyId,
				expectedPriorGeneration: lostAckRetry ? generation - 1 : generation,
				targetGeneration: lostAckRetry
					? generation
					: generation + tc.draw(generators.sampledFrom([1, 2])),
			};
		}
		case 'disconnect':
			return { eventTag: 'disconnect_account' };
		case 'complete':
			return { eventTag: 'complete_disconnect', disconnectGeneration: generation };
		default:
			return assertNever(kind);
	}
}

function drawApprovalEvent(
	tc: hegel.TestCase,
	_current: McpApprovalState,
	nowMs: number,
): McpApprovalEvent {
	const approverPersonId = tc.draw(generators.sampledFrom(['person-owner', 'person-other']));
	const kind = tc.draw(
		generators.sampledFrom([
			'approve',
			'decline',
			'withdraw',
			'supersede',
			'expire',
			'consume',
		] as const),
	);
	switch (kind) {
		case 'approve':
			return { eventTag: 'approve', approverPersonId, nowMs };
		case 'decline':
			return { eventTag: 'decline', approverPersonId, nowMs };
		case 'withdraw':
			return { eventTag: 'withdraw' };
		case 'supersede':
			return { eventTag: 'supersede' };
		case 'expire':
			return { eventTag: 'expire', nowMs };
		case 'consume':
			return {
				eventTag: 'consume',
				armedLeaseId: tc.draw(generators.sampledFrom(['lease-1', 'lease-2'])),
				nowMs,
			};
		default:
			return assertNever(kind);
	}
}

/** The domain refusal tag a result carries, or `null` for an accepted, stale or not-allowed step. */
function refusalTagOf<State, Effect, DomainError extends RefusalTag>(
	result: StateMachineResult<State, Effect, DomainError>,
): string | null {
	return !result.ok && result.error.kind === 'domain' ? result.error.error.refusalTag : null;
}

/**
 * Checks a required refusal: when the contract oracle names one, the step must carry exactly it.
 * Returns the violation text, or `null` when the step agrees with the oracle.
 */
function checkRequiredRefusal(expected: string | null, actual: string | null): string | null {
	return expected === null || expected === actual
		? null
		: `expected refusal ${expected}, got ${actual ?? 'no domain refusal'}`;
}

function countOccurrence(counts: Map<string, number>, key: string): void {
	counts.set(key, (counts.get(key) ?? 0) + 1);
}

function declaredTransitionKeys(machine: {
	readonly transitions: readonly Transition[];
}): string[] {
	return machine.transitions.map((row) => transitionKey(row.from, row.event, row.to)).toSorted();
}

/** E6 contract (spec E6): which refusals an operation step must produce, independent of the code. */
function expectedOperationRefusal(
	previous: McpOperationState,
	event: McpOperationEvent,
): McpOperationRefusal['refusalTag'] | null {
	if (previous.stateTag === 'ambiguous' && event.eventTag === 'settle_completed')
		return 'already_ambiguous';
	if (previous.stateTag !== 'armed') return null;
	if (event.eventTag === 'armed_deadline_reached')
		return event.nowMs < previous.armedDeadlineMs ? 'deadline_not_reached' : null;
	if (event.eventTag !== 'settle_completed' && event.eventTag !== 'settle_ambiguous') return null;
	if (event.dispatchLeaseId !== previous.dispatchLeaseId) return 'lease_mismatch';
	if (event.eventTag !== 'settle_completed') return null;
	if (event.nowMs >= previous.armedDeadlineMs) return 'armed_deadline_passed';
	return event.resultSizeBytes > 262_144 ? 'result_too_large' : null;
}

/** E7 contract: which refusals an approval step must produce. */
function expectedApprovalRefusal(
	previous: McpApprovalState,
	event: McpApprovalEvent,
): McpApprovalRefusal['refusalTag'] | null {
	if (event.eventTag === 'consume') {
		if (previous.stateTag === 'consumed') return 'already_consumed';
		if (previous.stateTag === 'pending') return 'not_approved';
		return previous.stateTag === 'approved_unconsumed' && event.nowMs >= previous.consumeDeadlineMs
			? 'consume_deadline_passed'
			: null;
	}
	if (
		(event.eventTag === 'approve' || event.eventTag === 'decline') &&
		previous.stateTag === 'pending' &&
		previous.requiredApproverPersonId !== null &&
		previous.requiredApproverPersonId !== event.approverPersonId
	)
		return 'approver_not_permitted';
	return null;
}

type ActivateAccountEvent = Extract<AccountAccessEvent, { eventTag: 'activate_account' }>;

/** E4 CAS: the pending ceremony, the expected prior generation, and a one-step target. */
function activationMatchesCas(previous: AccountAccessState, event: ActivateAccountEvent): boolean {
	return (
		(previous.stateTag === 'replacing' || previous.stateTag === 'connected') &&
		previous.pendingCeremonyId === event.ceremonyId &&
		previous.accountGeneration === event.expectedPriorGeneration &&
		event.targetGeneration === event.expectedPriorGeneration + 1
	);
}

/** E4 lost-ack retry: exactly the last activation, already applied. */
function activationIsLostAckRetry(
	previous: AccountAccessState,
	event: ActivateAccountEvent,
): boolean {
	return (
		previous.stateTag === 'connected' &&
		previous.accountGeneration === event.targetGeneration &&
		previous.lastActivatedCeremonyId === event.ceremonyId
	);
}

/** E4 contract: which refusals an account step must produce. */
function expectedAccountRefusal(
	previous: AccountAccessState,
	event: AccountAccessEvent,
): AccountAccessRefusal['refusalTag'] | null {
	switch (event.eventTag) {
		case 'activate_account':
			return activationMatchesCas(previous, event) || activationIsLostAckRetry(previous, event)
				? null
				: 'stale_or_cancelled_ceremony';
		case 'disconnect_account':
			return previous.stateTag === 'disconnecting' ? 'already_disconnecting' : null;
		case 'complete_disconnect':
			return previous.stateTag === 'replacing' ||
				previous.stateTag === 'connected' ||
				(previous.stateTag === 'disconnecting' &&
					previous.accountGeneration !== event.disconnectGeneration)
				? 'stale_disconnect_completion'
				: null;
		case 'start_ceremony':
			return null;
		default:
			return assertNever(event);
	}
}

/**
 * E4 activation judged from state alone: a CAS-matching activation must connect the target
 * generation for its ceremony; a lost-ack retry must leave the state untouched; and no step
 * may change the last activated ceremony except a CAS-matching activation.
 */
function checkAccountActivation(
	previous: AccountAccessState,
	event: AccountAccessEvent,
	result: StateMachineResult<AccountAccessState, unknown, AccountAccessRefusal>,
	invalidatedCeremonies: ReadonlySet<string>,
): string | null {
	const casMatch = event.eventTag === 'activate_account' && activationMatchesCas(previous, event);
	if (event.eventTag === 'activate_account' && casMatch) {
		if (
			!result.ok ||
			result.state.stateTag !== 'connected' ||
			result.state.accountGeneration !== event.targetGeneration ||
			result.state.lastActivatedCeremonyId !== event.ceremonyId ||
			result.state.pendingCeremonyId !== null
		)
			return 'a CAS-matching activation did not connect its target generation';
		if (invalidatedCeremonies.has(event.ceremonyId))
			return `ceremony ${event.ceremonyId} started before a disconnect activated`;
	}
	if (event.eventTag === 'activate_account' && activationIsLostAckRetry(previous, event)) {
		if (!result.ok || result.state !== previous) return 'a lost-ack retry changed the account';
	}
	if (
		result.ok &&
		!casMatch &&
		result.state.lastActivatedCeremonyId !== previous.lastActivatedCeremonyId
	)
		return 'the last activated ceremony changed outside a CAS-matching activation';
	return null;
}

describe('generated event sequences', () => {
	it('E6 dispatches at most once, never completes after its deadline, and never revives ambiguity', () => {
		const reached = new Set<string>();
		const refusals = new Map<string, number>();
		hegel.test((tc) => {
			// Arrange
			const initialState: McpOperationState = tc.draw(generators.booleans())
				? { stateTag: 'ready', isTerminal: false }
				: { stateTag: 'pending', isTerminal: false, approvalId: 'approval-1' };
			const events = drawGuidedSequence(tc, mcpOperationMachine, initialState, drawOperationEvent);
			let armCount = 0;

			// Act
			const walk = walkMachineEventSequence({
				machine: mcpOperationMachine,
				initialState,
				events,
				stepInvariant: ({ previous, event, result }) => {
					const expectedRefusal = expectedOperationRefusal(previous, event);
					const refusalViolation = checkRequiredRefusal(expectedRefusal, refusalTagOf(result));
					if (refusalViolation !== null) return refusalViolation;
					if (result.ok && event.eventTag === 'arm' && ++armCount > 1)
						return 'armed a second dispatch';
					if (result.ok && previous.stateTag === 'ambiguous')
						return 'ambiguous operation moved again';
					// Every deciding check passed: only now does this step count as reached.
					if (expectedRefusal !== null) countOccurrence(refusals, expectedRefusal);
					if (result.ok)
						reached.add(transitionKey(previous.stateTag, event.eventTag, result.state.stateTag));
					return null;
				},
			});

			// Assert
			expect(walk.violation).toBeNull();
		}, hegelSettings);
		expect([...reached].toSorted()).toEqual(declaredTransitionKeys(mcpOperationMachine));
		expect(
			[
				'already_ambiguous',
				'lease_mismatch',
				'armed_deadline_passed',
				'result_too_large',
				'deadline_not_reached',
			].filter((tag) => (refusals.get(tag) ?? 0) === 0),
		).toEqual([]);
	});

	it('E4 generations never go backwards and no ceremony started before a disconnect ever activates', () => {
		const reached = new Set<string>();
		const refusals = new Map<string, number>();
		const acceptedActivations = new Map<string, number>();
		hegel.test((tc) => {
			// Arrange
			const initialState = newAccountAwaitingCeremony('ceremony-a');
			const events = drawGuidedSequence(tc, accountAccessMachine, initialState, drawAccountEvent);
			const invalidatedCeremonies = new Set<string>();
			const liveCeremonies = new Set<string>(['ceremony-a']);

			// Act
			const walk = walkMachineEventSequence({
				machine: accountAccessMachine,
				initialState,
				events,
				stepInvariant: ({ previous, event, result }) => {
					const expectedRefusal = expectedAccountRefusal(previous, event);
					const refusalViolation = checkRequiredRefusal(expectedRefusal, refusalTagOf(result));
					if (refusalViolation !== null) return refusalViolation;
					const activationViolation = checkAccountActivation(
						previous,
						event,
						result,
						invalidatedCeremonies,
					);
					if (activationViolation !== null) return activationViolation;
					if (result.ok && result.state.accountGeneration < previous.accountGeneration)
						return 'generation decreased';
					if (result.ok && event.eventTag === 'start_ceremony') {
						invalidatedCeremonies.delete(event.ceremonyId);
						liveCeremonies.add(event.ceremonyId);
					}
					if (result.ok && event.eventTag === 'disconnect_account') {
						for (const ceremonyId of liveCeremonies) invalidatedCeremonies.add(ceremonyId);
						liveCeremonies.clear();
					}
					// Every deciding check passed: only now does this step count as reached.
					if (expectedRefusal !== null) countOccurrence(refusals, expectedRefusal);
					if (event.eventTag === 'activate_account' && activationMatchesCas(previous, event))
						countOccurrence(acceptedActivations, 'cas_activation');
					if (event.eventTag === 'activate_account' && activationIsLostAckRetry(previous, event))
						countOccurrence(acceptedActivations, 'lost_ack_retry');
					if (result.ok)
						reached.add(transitionKey(previous.stateTag, event.eventTag, result.state.stateTag));
					return null;
				},
			});

			// Assert
			expect(walk.violation).toBeNull();
		}, hegelSettings);
		expect([...reached].toSorted()).toEqual(declaredTransitionKeys(accountAccessMachine));
		expect(
			[
				'stale_or_cancelled_ceremony',
				'already_disconnecting',
				'stale_disconnect_completion',
			].filter((tag) => (refusals.get(tag) ?? 0) === 0),
		).toEqual([]);
		expect(
			['cas_activation', 'lost_ack_retry'].filter(
				(kind) => (acceptedActivations.get(kind) ?? 0) === 0,
			),
		).toEqual([]);
	});

	it('System 2 approvals are consumed at most once and never at or after the consume deadline', () => {
		const reached = new Set<string>();
		const refusals = new Map<string, number>();
		hegel.test((tc) => {
			// Arrange
			const initialState: McpApprovalState = {
				stateTag: 'pending',
				isTerminal: false,
				expiresAtMs: 900_000,
				requiredApproverPersonId: tc.draw(generators.booleans()) ? 'person-owner' : null,
			};
			const events = drawGuidedSequence(tc, mcpApprovalMachine, initialState, drawApprovalEvent);
			let consumeCount = 0;

			// Act
			const walk = walkMachineEventSequence({
				machine: mcpApprovalMachine,
				initialState,
				events,
				stepInvariant: ({ previous, event, result }) => {
					const expectedRefusal = expectedApprovalRefusal(previous, event);
					const refusalViolation = checkRequiredRefusal(expectedRefusal, refusalTagOf(result));
					if (refusalViolation !== null) return refusalViolation;
					if (result.ok && event.eventTag === 'consume' && ++consumeCount > 1)
						return 'approval consumed twice';
					// Every deciding check passed: only now does this step count as reached.
					if (expectedRefusal !== null) countOccurrence(refusals, expectedRefusal);
					if (result.ok)
						reached.add(transitionKey(previous.stateTag, event.eventTag, result.state.stateTag));
					return null;
				},
			});

			// Assert
			expect(walk.violation).toBeNull();
		}, hegelSettings);
		expect([...reached].toSorted()).toEqual(declaredTransitionKeys(mcpApprovalMachine));
		expect(
			[
				'already_consumed',
				'consume_deadline_passed',
				'not_approved',
				'approver_not_permitted',
			].filter((tag) => (refusals.get(tag) ?? 0) === 0),
		).toEqual([]);
	});

	it('reports a terminal state that accepts an event from a broken machine', () => {
		// Arrange: a machine whose terminal ambiguous state still accepts a settle.
		const broken: typeof mcpOperationMachine = {
			transitions: mcpOperationMachine.transitions,
			transition: (state, event) =>
				state.stateTag === 'ambiguous' && event.eventTag === 'settle_completed'
					? {
							ok: true,
							state: {
								stateTag: 'completed',
								isTerminal: false,
								dispatchLeaseId: 'lease-a',
								resultSizeBytes: 1,
							},
							effects: [],
						}
					: mcpOperationMachine.transition(state, event),
		};

		// Act
		const walk = walkMachineEventSequence({
			machine: broken,
			initialState: { stateTag: 'ready', isTerminal: false },
			events: [
				{ eventTag: 'arm', dispatchLeaseId: 'lease-a', nowMs: 0 },
				{ eventTag: 'armed_deadline_reached', nowMs: 60_000 },
				{
					eventTag: 'settle_completed',
					dispatchLeaseId: 'lease-a',
					nowMs: 60_001,
					resultSizeBytes: 1,
				},
			],
		});

		// Assert
		expect(walk.violation).toEqual({
			kind: 'terminal_state_accepted_event',
			stepIndex: 2,
			state: 'ambiguous',
			event: 'settle_completed',
		});
	});
});
