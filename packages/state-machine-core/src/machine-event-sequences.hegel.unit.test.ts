import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';

import {
	accountAccessMachine,
	newAccountAwaitingCeremony,
	type AccountAccessEvent,
	type AccountAccessState,
} from '#state-machine-core/account-access-machine';
import { walkMachineEventSequence } from '#state-machine-core/hegel-machine-check';
import {
	mcpApprovalMachine,
	type McpApprovalEvent,
	type McpApprovalState,
} from '#state-machine-core/mcp-approval-machine';
import {
	mcpOperationMachine,
	type McpOperationEvent,
	type McpOperationState,
} from '#state-machine-core/mcp-operation-machine';
import { assertNever, type StateMachine } from '#state-machine-core/state-machine-runner';
import type { EventTag, RefusalTag, StateTag } from '#state-machine-core/state-machine-vocabulary';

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

describe('generated event sequences', () => {
	it('E6 dispatches at most once, never completes after its deadline, and never revives ambiguity', () => {
		const reached = new Set<string>();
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
					if (!result.ok) return null;
					reached.add(transitionKey(previous.stateTag, event.eventTag, result.state.stateTag));
					if (event.eventTag === 'arm' && ++armCount > 1) return 'armed a second dispatch';
					if (
						event.eventTag === 'settle_completed' &&
						previous.stateTag === 'armed' &&
						event.nowMs >= previous.armedDeadlineMs
					)
						return 'completed at or after the armed deadline';
					if (previous.stateTag === 'ambiguous') return 'ambiguous operation moved again';
					return null;
				},
			});

			// Assert
			expect(walk.violation).toBeNull();
		}, hegelSettings);
		expect([...reached].toSorted()).toEqual(
			mcpOperationMachine.transitions
				.map((row) => transitionKey(row.from, row.event, row.to))
				.toSorted(),
		);
	});

	it('E4 generations never go backwards and no ceremony started before a disconnect ever activates', () => {
		const reached = new Set<string>();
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
					if (!result.ok) return null;
					reached.add(transitionKey(previous.stateTag, event.eventTag, result.state.stateTag));
					if (result.state.accountGeneration < previous.accountGeneration)
						return 'generation decreased';
					if (event.eventTag === 'start_ceremony') {
						invalidatedCeremonies.delete(event.ceremonyId);
						liveCeremonies.add(event.ceremonyId);
					}
					if (event.eventTag === 'disconnect_account') {
						for (const ceremonyId of liveCeremonies) invalidatedCeremonies.add(ceremonyId);
						liveCeremonies.clear();
					}
					const activated = result.effects.find((effect) => effect.effectTag === 'activated');
					if (activated !== undefined) {
						if (invalidatedCeremonies.has(activated.ceremonyId))
							return `ceremony ${activated.ceremonyId} started before a disconnect activated`;
						if (result.state.accountGeneration !== previous.accountGeneration + 1)
							return 'activation skipped a generation';
					}
					if (
						event.eventTag === 'complete_disconnect' &&
						(previous.stateTag !== 'disconnecting' ||
							previous.accountGeneration !== event.disconnectGeneration)
					)
						return 'disconnect completed for the wrong generation';
					return null;
				},
			});

			// Assert
			expect(walk.violation).toBeNull();
		}, hegelSettings);
		expect([...reached].toSorted()).toEqual(
			accountAccessMachine.transitions
				.map((row) => transitionKey(row.from, row.event, row.to))
				.toSorted(),
		);
	});

	it('System 2 approvals are consumed at most once and never at or after the consume deadline', () => {
		const reached = new Set<string>();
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
					if (!result.ok) return null;
					reached.add(transitionKey(previous.stateTag, event.eventTag, result.state.stateTag));
					if (event.eventTag !== 'consume') return null;
					if (++consumeCount > 1) return 'approval consumed twice';
					if (
						previous.stateTag === 'approved_unconsumed' &&
						event.nowMs >= previous.consumeDeadlineMs
					)
						return 'consumed at or after the consume deadline';
					return null;
				},
			});

			// Assert
			expect(walk.violation).toBeNull();
		}, hegelSettings);
		expect([...reached].toSorted()).toEqual(
			mcpApprovalMachine.transitions
				.map((row) => transitionKey(row.from, row.event, row.to))
				.toSorted(),
		);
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
