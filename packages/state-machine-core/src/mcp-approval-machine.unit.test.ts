import { describe, expect, it } from 'vitest';

import {
	mcpApprovalMachine,
	type McpApprovalEvent,
	type McpApprovalState,
} from '#state-machine-core/mcp-approval-machine';
import {
	checkDeclaredTransitions,
	checkStateMachineTransitions,
	type TransitionCase,
} from '#state-machine-core/transition-table-check';

const owner = 'person-owner';
const decidedAtMs = 5_000;
/** E7 contract literal: the consume window is +10m, pinned independently of production constants. */
const consumeDeadlineMs = decidedAtMs + 600_000;

const pendingOwnerOnly: McpApprovalState = {
	stateTag: 'pending',
	isTerminal: false,
	expiresAtMs: 100_000,
	requiredApproverPersonId: owner,
};

const approved: McpApprovalState = {
	stateTag: 'approved_unconsumed',
	isTerminal: false,
	decidedByPersonId: owner,
	consumeDeadlineMs,
};

const states: readonly McpApprovalState[] = [
	pendingOwnerOnly,
	approved,
	{ stateTag: 'consumed', isTerminal: true, decidedByPersonId: owner, armedLeaseId: 'lease-1' },
	{ stateTag: 'declined', isTerminal: true, decidedByPersonId: owner },
	{ stateTag: 'withdrawn', isTerminal: true },
	{ stateTag: 'expired', isTerminal: true },
	{ stateTag: 'superseded', isTerminal: true },
];

const events: readonly McpApprovalEvent[] = [
	{ eventTag: 'approve', approverPersonId: owner, nowMs: decidedAtMs },
	{ eventTag: 'approve', approverPersonId: 'person-other', nowMs: decidedAtMs },
	{ eventTag: 'decline', approverPersonId: owner, nowMs: decidedAtMs },
	{ eventTag: 'withdraw' },
	{ eventTag: 'supersede' },
	{ eventTag: 'expire', nowMs: 99_999 },
	{ eventTag: 'expire', nowMs: 100_000 },
	{ eventTag: 'expire', nowMs: consumeDeadlineMs },
	{ eventTag: 'consume', armedLeaseId: 'lease-1', nowMs: consumeDeadlineMs - 1 },
	{ eventTag: 'consume', armedLeaseId: 'lease-1', nowMs: consumeDeadlineMs },
];

function everyCase(): readonly TransitionCase<McpApprovalState, McpApprovalEvent>[] {
	return states.flatMap((state) => events.map((event) => ({ state, event })));
}

describe('mcpApprovalMachine (System 2 mcp_tool_call)', () => {
	it('takes exactly its declared table across every state x event fixture', () => {
		// Act
		const checked = checkStateMachineTransitions(mcpApprovalMachine, everyCase());

		// Assert
		expect(checked).toEqual({ ok: true });
	});

	it('is caught when a reducer lets a consumed approval be consumed again', () => {
		// Act
		const checked = checkDeclaredTransitions(
			everyCase(),
			mcpApprovalMachine.transitions,
			(state, event) => {
				if (state.stateTag === 'consumed' && event.eventTag === 'consume') {
					return state;
				}
				const result = mcpApprovalMachine.transition(state, event);
				return result.ok ? result.state : null;
			},
		);

		// Assert
		expect(checked).toEqual({
			ok: false,
			error: {
				kind: 'undeclared',
				transition: { from: 'consumed', event: 'consume', to: 'consumed', terminal: true },
			},
		});
	});

	it('approves with a consume deadline ten minutes after the decision', () => {
		// Act
		const decided = mcpApprovalMachine.transition(pendingOwnerOnly, {
			eventTag: 'approve',
			approverPersonId: owner,
			nowMs: decidedAtMs,
		});

		// Assert
		expect(decided).toEqual({
			ok: true,
			state: approved,
			effects: [{ effectTag: 'schedule_consume_deadline', consumeDeadlineMs }],
		});
	});

	it('refuses a personal-account decision from anyone but the pinned owner (F-35)', () => {
		// Act
		const intruder = mcpApprovalMachine.transition(pendingOwnerOnly, {
			eventTag: 'approve',
			approverPersonId: 'person-other',
			nowMs: decidedAtMs,
		});

		// Assert
		expect(intruder).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'approver_not_permitted' } },
		});
	});

	it('consumes once and refuses reuse as already_consumed', () => {
		// Arrange
		const first = mcpApprovalMachine.transition(approved, {
			eventTag: 'consume',
			armedLeaseId: 'lease-1',
			nowMs: decidedAtMs + 1,
		});

		// Act
		const second = first.ok
			? mcpApprovalMachine.transition(first.state, {
					eventTag: 'consume',
					armedLeaseId: 'lease-2',
					nowMs: decidedAtMs + 2,
				})
			: first;

		// Assert
		expect(first.ok && first.effects).toEqual([
			{ effectTag: 'arm_operation', armedLeaseId: 'lease-1' },
		]);
		expect(second).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'already_consumed' } },
		});
	});

	it('expires an approved but unconsumed approval at the consume deadline and closes its operation', () => {
		// Act
		const beforeDeadline = mcpApprovalMachine.transition(approved, {
			eventTag: 'expire',
			nowMs: consumeDeadlineMs - 1,
		});
		const atDeadline = mcpApprovalMachine.transition(approved, {
			eventTag: 'expire',
			nowMs: consumeDeadlineMs,
		});
		const staleConsume = mcpApprovalMachine.transition(approved, {
			eventTag: 'consume',
			armedLeaseId: 'lease-1',
			nowMs: consumeDeadlineMs,
		});

		// Assert
		expect(beforeDeadline).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'deadline_not_reached' } },
		});
		expect(atDeadline).toEqual({
			ok: true,
			state: { stateTag: 'expired', isTerminal: true },
			effects: [{ effectTag: 'close_operation_not_dispatched' }],
		});
		expect(staleConsume).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'consume_deadline_passed' } },
		});
	});

	it('refuses to consume an approval that is still pending', () => {
		// Act
		const premature = mcpApprovalMachine.transition(pendingOwnerOnly, {
			eventTag: 'consume',
			armedLeaseId: 'lease-1',
			nowMs: decidedAtMs,
		});

		// Assert
		expect(premature).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'not_approved' } },
		});
	});

	it('refuses every event on every terminal state', () => {
		// Arrange
		const terminalCases = everyCase().filter((entry) => entry.state.isTerminal);

		// Act
		const accepted = terminalCases.filter(
			(entry) => mcpApprovalMachine.transition(entry.state, entry.event).ok,
		);

		// Assert
		expect(terminalCases.length).toBeGreaterThan(0);
		expect(accepted).toEqual([]);
	});
});
