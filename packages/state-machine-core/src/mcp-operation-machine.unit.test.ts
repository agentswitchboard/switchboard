import { describe, expect, it } from 'vitest';

import {
	mcpOperationMachine,
	mcpOperationMaxResultBytes,
	type McpOperationEvent,
	type McpOperationState,
} from '#state-machine-core/mcp-operation-machine';
import {
	checkDeclaredTransitions,
	checkStateMachineTransitions,
	type TransitionCase,
} from '#state-machine-core/transition-table-check';

const leaseId = '01900000-0000-7000-8000-00000000000a';
const armedAtMs = 1_000;
/** E6 contract literal: the armed deadline is +60s, pinned independently of production constants. */
const deadlineMs = armedAtMs + 60_000;

const states: readonly McpOperationState[] = [
	{ stateTag: 'ready', isTerminal: false },
	{ stateTag: 'pending', isTerminal: false, approvalId: 'approval-1' },
	{ stateTag: 'armed', isTerminal: false, dispatchLeaseId: leaseId, armedDeadlineMs: deadlineMs },
	{ stateTag: 'completed', isTerminal: false, dispatchLeaseId: leaseId, resultSizeBytes: 12 },
	{ stateTag: 'ambiguous', isTerminal: true, ambiguousReason: 'vault_fetch_timeout' },
	{ stateTag: 'not_dispatched', isTerminal: true, notDispatchedReason: 'declined' },
	{ stateTag: 'result_expired', isTerminal: true },
];

const events: readonly McpOperationEvent[] = [
	{ eventTag: 'arm', dispatchLeaseId: leaseId, nowMs: armedAtMs },
	{ eventTag: 'close_not_dispatched', reason: 'expired' },
	{
		eventTag: 'settle_completed',
		dispatchLeaseId: leaseId,
		nowMs: deadlineMs - 1,
		resultSizeBytes: 12,
	},
	{
		eventTag: 'settle_completed',
		dispatchLeaseId: leaseId,
		nowMs: deadlineMs,
		resultSizeBytes: 12,
	},
	{
		eventTag: 'settle_completed',
		dispatchLeaseId: 'other-lease',
		nowMs: armedAtMs,
		resultSizeBytes: 12,
	},
	{
		eventTag: 'settle_completed',
		dispatchLeaseId: leaseId,
		nowMs: armedAtMs,
		resultSizeBytes: mcpOperationMaxResultBytes + 1,
	},
	{ eventTag: 'settle_ambiguous', dispatchLeaseId: leaseId, reason: 'portal_dropped' },
	{ eventTag: 'armed_deadline_reached', nowMs: deadlineMs - 1 },
	{ eventTag: 'armed_deadline_reached', nowMs: deadlineMs },
	{ eventTag: 'retention_elapsed' },
];

function everyCase(): readonly TransitionCase<McpOperationState, McpOperationEvent>[] {
	return states.flatMap((state) => events.map((event) => ({ state, event })));
}

function armedState(): Extract<McpOperationState, { stateTag: 'armed' }> {
	return {
		stateTag: 'armed',
		isTerminal: false,
		dispatchLeaseId: leaseId,
		armedDeadlineMs: deadlineMs,
	};
}

describe('mcpOperationMachine (E6)', () => {
	it('takes exactly its declared table across every state x event fixture', () => {
		// Act
		const checked = checkStateMachineTransitions(mcpOperationMachine, everyCase());

		// Assert
		expect(checked).toEqual({ ok: true });
	});

	it('is caught when a reducer lets a completed operation arm a second dispatch', () => {
		// Act: a broken reducer that re-arms completed operations (a second upstream call).
		const checked = checkDeclaredTransitions(
			everyCase(),
			mcpOperationMachine.transitions,
			(state, event) => {
				if (state.stateTag === 'completed' && event.eventTag === 'arm') {
					return armedState();
				}
				const result = mcpOperationMachine.transition(state, event);
				return result.ok ? result.state : null;
			},
		);

		// Assert
		expect(checked).toEqual({
			ok: false,
			error: {
				kind: 'undeclared',
				transition: { from: 'completed', event: 'arm', to: 'armed', terminal: false },
			},
		});
	});

	it('is caught when the armed deadline sweep edge is never reachable', () => {
		// Arrange: fixtures that never let the +60s alarm fire.
		const withoutDeadline = everyCase().filter(
			(entry) =>
				!(entry.event.eventTag === 'armed_deadline_reached' && entry.event.nowMs >= deadlineMs),
		);

		// Act
		const checked = checkStateMachineTransitions(mcpOperationMachine, withoutDeadline);

		// Assert
		expect(checked).toEqual({
			ok: false,
			error: {
				kind: 'unreachable',
				transition: {
					from: 'armed',
					event: 'armed_deadline_reached',
					to: 'ambiguous',
					terminal: true,
				},
			},
		});
	});

	it('arms with a +60s deadline and sweeps to ambiguous exactly at that deadline', () => {
		// Act
		const armed = mcpOperationMachine.transition(
			{ stateTag: 'ready', isTerminal: false },
			{ eventTag: 'arm', dispatchLeaseId: leaseId, nowMs: armedAtMs },
		);
		const early = mcpOperationMachine.transition(armedState(), {
			eventTag: 'armed_deadline_reached',
			nowMs: deadlineMs - 1,
		});
		const swept = mcpOperationMachine.transition(armedState(), {
			eventTag: 'armed_deadline_reached',
			nowMs: deadlineMs,
		});

		// Assert
		expect(armed).toEqual({
			ok: true,
			state: armedState(),
			effects: [{ effectTag: 'schedule_armed_deadline', armedDeadlineMs: deadlineMs }],
		});
		expect(early).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'deadline_not_reached' } },
		});
		expect(swept).toEqual({
			ok: true,
			state: { stateTag: 'ambiguous', isTerminal: true, ambiguousReason: 'armed_deadline_elapsed' },
			effects: [{ effectTag: 'report_ambiguous', reason: 'armed_deadline_elapsed' }],
		});
	});

	it('refuses a late settle on an ambiguous operation as already_ambiguous', () => {
		// Arrange
		const ambiguous: McpOperationState = {
			stateTag: 'ambiguous',
			isTerminal: true,
			ambiguousReason: 'armed_deadline_elapsed',
		};

		// Act
		const lateSettle = mcpOperationMachine.transition(ambiguous, {
			eventTag: 'settle_completed',
			dispatchLeaseId: leaseId,
			nowMs: deadlineMs + 5,
			resultSizeBytes: 3,
		});

		// Assert
		expect(lateSettle).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'already_ambiguous' } },
		});
	});

	it('refuses a settle at or after the armed deadline, under another lease, or over 256 KB', () => {
		// Act
		const atDeadline = mcpOperationMachine.transition(armedState(), {
			eventTag: 'settle_completed',
			dispatchLeaseId: leaseId,
			nowMs: deadlineMs,
			resultSizeBytes: 3,
		});
		const otherLease = mcpOperationMachine.transition(armedState(), {
			eventTag: 'settle_completed',
			dispatchLeaseId: 'stale-lease',
			nowMs: armedAtMs,
			resultSizeBytes: 3,
		});
		const oversized = mcpOperationMachine.transition(armedState(), {
			eventTag: 'settle_completed',
			dispatchLeaseId: leaseId,
			nowMs: armedAtMs,
			resultSizeBytes: mcpOperationMaxResultBytes + 1,
		});

		// Assert
		expect(atDeadline.ok ? null : atDeadline.error).toEqual({
			kind: 'domain',
			error: { refusalTag: 'armed_deadline_passed' },
		});
		expect(otherLease.ok ? null : otherLease.error).toEqual({
			kind: 'domain',
			error: { refusalTag: 'lease_mismatch' },
		});
		expect(oversized.ok ? null : oversized.error).toEqual({
			kind: 'domain',
			error: { refusalTag: 'result_too_large' },
		});
	});

	it('closes a declined pending operation not_dispatched and refuses every later event as stale', () => {
		// Act
		const closed = mcpOperationMachine.transition(
			{ stateTag: 'pending', isTerminal: false, approvalId: 'approval-1' },
			{ eventTag: 'close_not_dispatched', reason: 'declined' },
		);
		const laterArm =
			closed.ok &&
			mcpOperationMachine.transition(closed.state, {
				eventTag: 'arm',
				dispatchLeaseId: leaseId,
				nowMs: armedAtMs,
			});

		// Assert
		expect(closed).toEqual({
			ok: true,
			state: { stateTag: 'not_dispatched', isTerminal: true, notDispatchedReason: 'declined' },
			effects: [{ effectTag: 'report_not_dispatched', reason: 'declined' }],
		});
		expect(laterArm).toEqual({ ok: false, error: { kind: 'stale' } });
	});

	it('refuses every event on every terminal state', () => {
		// Arrange
		const terminalCases = everyCase().filter((entry) => entry.state.isTerminal);

		// Act
		const accepted = terminalCases.filter(
			(entry) => mcpOperationMachine.transition(entry.state, entry.event).ok,
		);

		// Assert
		expect(terminalCases.length).toBeGreaterThan(0);
		expect(accepted).toEqual([]);
	});

	it('refuses a move outside the table on a live state as not_allowed', () => {
		// Act
		const settleReady = mcpOperationMachine.transition(
			{ stateTag: 'ready', isTerminal: false },
			{ eventTag: 'settle_ambiguous', dispatchLeaseId: leaseId, reason: 'network_error' },
		);

		// Assert
		expect(settleReady).toEqual({
			ok: false,
			error: { kind: 'not_allowed', state: 'ready', event: 'settle_ambiguous' },
		});
	});
});
