import {
	assertNever,
	moveTo,
	notAllowed,
	refuseWith,
	staleEvent,
	type StateMachine,
	type StateMachineResult,
} from '#state-machine-core/state-machine-runner';
import type { Transition } from '#state-machine-core/state-machine-vocabulary';

/**
 * E7 Tool Approval on System 2 `durable_action_approvals` (`kind = 'mcp_tool_call'`,
 * program design §4). Human decision only. An approval is consumed at most once, together
 * with arming its E6 operation; a second consume is refused `already_consumed`. An approved
 * but unconsumed approval expires at `consumeDeadlineMs` (decision time + 10 minutes) and the
 * expiry closes its operation `not_dispatched`. Personal-account approvals (F-35) accept a
 * decision only from the pinned owner.
 */
export const mcpApprovalConsumeWindowMs = 10 * 60 * 1000;

export type McpApprovalState =
	| {
			readonly stateTag: 'pending';
			readonly isTerminal: false;
			readonly expiresAtMs: number;
			readonly requiredApproverPersonId: string | null;
	  }
	| {
			readonly stateTag: 'approved_unconsumed';
			readonly isTerminal: false;
			readonly decidedByPersonId: string;
			readonly consumeDeadlineMs: number;
	  }
	| {
			readonly stateTag: 'consumed';
			readonly isTerminal: true;
			readonly decidedByPersonId: string;
			readonly armedLeaseId: string;
	  }
	| { readonly stateTag: 'declined'; readonly isTerminal: true; readonly decidedByPersonId: string }
	| { readonly stateTag: 'withdrawn'; readonly isTerminal: true }
	| { readonly stateTag: 'expired'; readonly isTerminal: true }
	| { readonly stateTag: 'superseded'; readonly isTerminal: true };

export type McpApprovalEvent =
	| { readonly eventTag: 'approve'; readonly approverPersonId: string; readonly nowMs: number }
	| { readonly eventTag: 'decline'; readonly approverPersonId: string; readonly nowMs: number }
	| { readonly eventTag: 'withdraw' }
	| { readonly eventTag: 'supersede' }
	| { readonly eventTag: 'expire'; readonly nowMs: number }
	| { readonly eventTag: 'consume'; readonly armedLeaseId: string; readonly nowMs: number };

export type McpApprovalEffect =
	| { readonly effectTag: 'schedule_consume_deadline'; readonly consumeDeadlineMs: number }
	| { readonly effectTag: 'arm_operation'; readonly armedLeaseId: string }
	| { readonly effectTag: 'close_operation_not_dispatched' };

export type McpApprovalRefusal =
	| { readonly refusalTag: 'approver_not_permitted' }
	| { readonly refusalTag: 'approval_window_closed' }
	| { readonly refusalTag: 'not_approved' }
	| { readonly refusalTag: 'already_consumed' }
	| { readonly refusalTag: 'consume_deadline_passed' }
	| { readonly refusalTag: 'deadline_not_reached' };

export type McpApprovalMachine = StateMachine<
	McpApprovalState,
	McpApprovalEvent,
	McpApprovalEffect,
	McpApprovalRefusal
>;

type McpApprovalResult = StateMachineResult<
	McpApprovalState,
	McpApprovalEffect,
	McpApprovalRefusal
>;

const mcpApprovalTransitions: readonly Transition[] = [
	{ from: 'pending', event: 'approve', to: 'approved_unconsumed', terminal: false },
	{ from: 'pending', event: 'decline', to: 'declined', terminal: true },
	{ from: 'pending', event: 'withdraw', to: 'withdrawn', terminal: true },
	{ from: 'pending', event: 'supersede', to: 'superseded', terminal: true },
	{ from: 'pending', event: 'expire', to: 'expired', terminal: true },
	{ from: 'approved_unconsumed', event: 'consume', to: 'consumed', terminal: true },
	{ from: 'approved_unconsumed', event: 'expire', to: 'expired', terminal: true },
];

const closeNotDispatched: McpApprovalEffect = { effectTag: 'close_operation_not_dispatched' };

function decidePending(
	state: Extract<McpApprovalState, { stateTag: 'pending' }>,
	event: Extract<McpApprovalEvent, { eventTag: 'approve' | 'decline' }>,
): McpApprovalResult {
	if (
		state.requiredApproverPersonId !== null &&
		state.requiredApproverPersonId !== event.approverPersonId
	) {
		return refuseWith({ refusalTag: 'approver_not_permitted' });
	}
	if (event.nowMs >= state.expiresAtMs) {
		return refuseWith({ refusalTag: 'approval_window_closed' });
	}
	if (event.eventTag === 'decline') {
		return moveTo(
			{ stateTag: 'declined', isTerminal: true, decidedByPersonId: event.approverPersonId },
			[closeNotDispatched],
		);
	}
	const consumeDeadlineMs = event.nowMs + mcpApprovalConsumeWindowMs;
	return moveTo(
		{
			stateTag: 'approved_unconsumed',
			isTerminal: false,
			decidedByPersonId: event.approverPersonId,
			consumeDeadlineMs,
		},
		[{ effectTag: 'schedule_consume_deadline', consumeDeadlineMs }],
	);
}

function transitionPending(
	state: Extract<McpApprovalState, { stateTag: 'pending' }>,
	event: McpApprovalEvent,
): McpApprovalResult {
	switch (event.eventTag) {
		case 'approve':
		case 'decline':
			return decidePending(state, event);
		case 'withdraw':
			return moveTo({ stateTag: 'withdrawn', isTerminal: true }, [closeNotDispatched]);
		case 'supersede':
			return moveTo({ stateTag: 'superseded', isTerminal: true }, [closeNotDispatched]);
		case 'expire':
			if (event.nowMs < state.expiresAtMs) {
				return refuseWith({ refusalTag: 'deadline_not_reached' });
			}
			return moveTo({ stateTag: 'expired', isTerminal: true }, [closeNotDispatched]);
		case 'consume':
			return refuseWith({ refusalTag: 'not_approved' });
		default:
			return assertNever(event);
	}
}

function transitionApprovedUnconsumed(
	state: Extract<McpApprovalState, { stateTag: 'approved_unconsumed' }>,
	event: McpApprovalEvent,
): McpApprovalResult {
	switch (event.eventTag) {
		case 'consume':
			if (event.nowMs >= state.consumeDeadlineMs) {
				return refuseWith({ refusalTag: 'consume_deadline_passed' });
			}
			return moveTo(
				{
					stateTag: 'consumed',
					isTerminal: true,
					decidedByPersonId: state.decidedByPersonId,
					armedLeaseId: event.armedLeaseId,
				},
				[{ effectTag: 'arm_operation', armedLeaseId: event.armedLeaseId }],
			);
		case 'expire':
			if (event.nowMs < state.consumeDeadlineMs) {
				return refuseWith({ refusalTag: 'deadline_not_reached' });
			}
			return moveTo({ stateTag: 'expired', isTerminal: true }, [closeNotDispatched]);
		case 'approve':
		case 'decline':
		case 'withdraw':
		case 'supersede':
			return notAllowed(state, event);
		default:
			return assertNever(event);
	}
}

function transitionMcpApproval(
	state: McpApprovalState,
	event: McpApprovalEvent,
): McpApprovalResult {
	switch (state.stateTag) {
		case 'pending':
			return transitionPending(state, event);
		case 'approved_unconsumed':
			return transitionApprovedUnconsumed(state, event);
		case 'consumed':
			return event.eventTag === 'consume'
				? refuseWith({ refusalTag: 'already_consumed' })
				: staleEvent();
		case 'declined':
		case 'withdrawn':
		case 'expired':
		case 'superseded':
			return staleEvent();
		default:
			return assertNever(state);
	}
}

export const mcpApprovalMachine: McpApprovalMachine = {
	transition: transitionMcpApproval,
	transitions: mcpApprovalTransitions,
};
