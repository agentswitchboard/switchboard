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
 * E6 Tool-Call Operation (`mcp_operations`, program design §4): at-most-once external
 * dispatch. An `armed` operation that does not settle before `armedDeadlineMs` (+60s; Vault's
 * fetch timeout is 45s) ends `ambiguous` and is never retried; a late settle is refused
 * `already_ambiguous`. A pending operation whose approval is declined, withdrawn or expired
 * closes `not_dispatched` (the diagram's `pending --> [*]` exit) without ever arming.
 */
export const mcpOperationArmedDeadlineMs = 60_000;
export const mcpOperationMaxResultBytes = 256 * 1024;

export type McpOperationAmbiguousReason =
	| 'vault_fetch_timeout'
	| 'portal_dropped'
	| 'network_error'
	| 'armed_deadline_elapsed';

export type McpOperationNotDispatchedReason = 'declined' | 'withdrawn' | 'expired';

export type McpOperationState =
	| { readonly stateTag: 'ready'; readonly isTerminal: false }
	| { readonly stateTag: 'pending'; readonly isTerminal: false; readonly approvalId: string }
	| {
			readonly stateTag: 'armed';
			readonly isTerminal: false;
			readonly dispatchLeaseId: string;
			readonly armedDeadlineMs: number;
	  }
	| {
			readonly stateTag: 'completed';
			readonly isTerminal: false;
			readonly dispatchLeaseId: string;
			readonly resultSizeBytes: number;
	  }
	| {
			readonly stateTag: 'ambiguous';
			readonly isTerminal: true;
			readonly ambiguousReason: McpOperationAmbiguousReason;
	  }
	| {
			readonly stateTag: 'not_dispatched';
			readonly isTerminal: true;
			readonly notDispatchedReason: McpOperationNotDispatchedReason;
	  }
	| { readonly stateTag: 'result_expired'; readonly isTerminal: true };

export type McpOperationEvent =
	| { readonly eventTag: 'arm'; readonly dispatchLeaseId: string; readonly nowMs: number }
	| {
			readonly eventTag: 'close_not_dispatched';
			readonly reason: McpOperationNotDispatchedReason;
	  }
	| {
			readonly eventTag: 'settle_completed';
			readonly dispatchLeaseId: string;
			readonly nowMs: number;
			readonly resultSizeBytes: number;
	  }
	| {
			readonly eventTag: 'settle_ambiguous';
			readonly dispatchLeaseId: string;
			readonly reason: Exclude<McpOperationAmbiguousReason, 'armed_deadline_elapsed'>;
	  }
	| { readonly eventTag: 'armed_deadline_reached'; readonly nowMs: number }
	| { readonly eventTag: 'retention_elapsed' };

export type McpOperationEffect =
	| { readonly effectTag: 'schedule_armed_deadline'; readonly armedDeadlineMs: number }
	| { readonly effectTag: 'store_bounded_result'; readonly dispatchLeaseId: string }
	| { readonly effectTag: 'report_ambiguous'; readonly reason: McpOperationAmbiguousReason }
	| {
			readonly effectTag: 'report_not_dispatched';
			readonly reason: McpOperationNotDispatchedReason;
	  }
	| { readonly effectTag: 'purge_result' };

export type McpOperationRefusal =
	| { readonly refusalTag: 'lease_mismatch' }
	| { readonly refusalTag: 'armed_deadline_passed' }
	| { readonly refusalTag: 'result_too_large' }
	| { readonly refusalTag: 'already_ambiguous' }
	| { readonly refusalTag: 'deadline_not_reached' };

export type McpOperationMachine = StateMachine<
	McpOperationState,
	McpOperationEvent,
	McpOperationEffect,
	McpOperationRefusal
>;

type McpOperationResult = StateMachineResult<
	McpOperationState,
	McpOperationEffect,
	McpOperationRefusal
>;

const mcpOperationTransitions: readonly Transition[] = [
	{ from: 'ready', event: 'arm', to: 'armed', terminal: false },
	{ from: 'pending', event: 'arm', to: 'armed', terminal: false },
	{ from: 'pending', event: 'close_not_dispatched', to: 'not_dispatched', terminal: true },
	{ from: 'armed', event: 'settle_completed', to: 'completed', terminal: false },
	{ from: 'armed', event: 'settle_ambiguous', to: 'ambiguous', terminal: true },
	{ from: 'armed', event: 'armed_deadline_reached', to: 'ambiguous', terminal: true },
	{ from: 'completed', event: 'retention_elapsed', to: 'result_expired', terminal: true },
];

function armOperation(dispatchLeaseId: string, nowMs: number): McpOperationResult {
	const armedDeadlineMs = nowMs + mcpOperationArmedDeadlineMs;
	return moveTo({ stateTag: 'armed', isTerminal: false, dispatchLeaseId, armedDeadlineMs }, [
		{ effectTag: 'schedule_armed_deadline', armedDeadlineMs },
	]);
}

function endAmbiguous(reason: McpOperationAmbiguousReason): McpOperationResult {
	return moveTo({ stateTag: 'ambiguous', isTerminal: true, ambiguousReason: reason }, [
		{ effectTag: 'report_ambiguous', reason },
	]);
}

function transitionArmed(
	state: Extract<McpOperationState, { stateTag: 'armed' }>,
	event: McpOperationEvent,
): McpOperationResult {
	switch (event.eventTag) {
		case 'settle_completed':
			if (event.dispatchLeaseId !== state.dispatchLeaseId) {
				return refuseWith({ refusalTag: 'lease_mismatch' });
			}
			if (event.nowMs >= state.armedDeadlineMs) {
				return refuseWith({ refusalTag: 'armed_deadline_passed' });
			}
			if (event.resultSizeBytes > mcpOperationMaxResultBytes) {
				return refuseWith({ refusalTag: 'result_too_large' });
			}
			return moveTo(
				{
					stateTag: 'completed',
					isTerminal: false,
					dispatchLeaseId: state.dispatchLeaseId,
					resultSizeBytes: event.resultSizeBytes,
				},
				[{ effectTag: 'store_bounded_result', dispatchLeaseId: state.dispatchLeaseId }],
			);
		case 'settle_ambiguous':
			if (event.dispatchLeaseId !== state.dispatchLeaseId) {
				return refuseWith({ refusalTag: 'lease_mismatch' });
			}
			return endAmbiguous(event.reason);
		case 'armed_deadline_reached':
			if (event.nowMs < state.armedDeadlineMs) {
				return refuseWith({ refusalTag: 'deadline_not_reached' });
			}
			return endAmbiguous('armed_deadline_elapsed');
		case 'arm':
		case 'close_not_dispatched':
		case 'retention_elapsed':
			return notAllowed(state, event);
		default:
			return assertNever(event);
	}
}

function transitionMcpOperation(
	state: McpOperationState,
	event: McpOperationEvent,
): McpOperationResult {
	switch (state.stateTag) {
		case 'ready':
			return event.eventTag === 'arm'
				? armOperation(event.dispatchLeaseId, event.nowMs)
				: notAllowed(state, event);
		case 'pending':
			if (event.eventTag === 'arm') {
				return armOperation(event.dispatchLeaseId, event.nowMs);
			}
			if (event.eventTag === 'close_not_dispatched') {
				return moveTo(
					{ stateTag: 'not_dispatched', isTerminal: true, notDispatchedReason: event.reason },
					[{ effectTag: 'report_not_dispatched', reason: event.reason }],
				);
			}
			return notAllowed(state, event);
		case 'armed':
			return transitionArmed(state, event);
		case 'completed':
			if (event.eventTag === 'retention_elapsed') {
				return moveTo({ stateTag: 'result_expired', isTerminal: true }, [
					{ effectTag: 'purge_result' },
				]);
			}
			// A repeated settle after completion is a duplicate delivery of an older step.
			return event.eventTag === 'settle_completed' || event.eventTag === 'settle_ambiguous'
				? staleEvent()
				: notAllowed(state, event);
		case 'ambiguous':
			// Post-deadline settles never resurrect an ambiguous operation.
			return event.eventTag === 'settle_completed'
				? refuseWith({ refusalTag: 'already_ambiguous' })
				: staleEvent();
		case 'not_dispatched':
		case 'result_expired':
			return staleEvent();
		default:
			return assertNever(state);
	}
}

export const mcpOperationMachine: McpOperationMachine = {
	transition: transitionMcpOperation,
	transitions: mcpOperationTransitions,
};
