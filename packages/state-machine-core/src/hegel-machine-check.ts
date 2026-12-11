import type { StateMachine, StateMachineResult } from '#state-machine-core/state-machine-runner';
import {
	transitionsAreEqual,
	type EventTag,
	type RefusalTag,
	type StateTag,
	type Transition,
} from '#state-machine-core/state-machine-vocabulary';

/**
 * Property-test helper for generated event sequences. Hegel (a dev-only dependency) draws the
 * events; this pure walk applies them and reports the first broken table invariant, so the
 * runtime bundle stays dependency-free.
 *
 * Invariants checked at every step:
 * - every accepted move is a row of the declared table;
 * - a terminal state accepts no further event (each one is refused);
 * - a caller invariant over `(previous state, event, result)` holds.
 */
export type MachineSequenceViolation =
	| {
			readonly kind: 'undeclared_move';
			readonly stepIndex: number;
			readonly transition: Transition;
	  }
	| {
			readonly kind: 'terminal_state_accepted_event';
			readonly stepIndex: number;
			readonly state: string;
			readonly event: string;
	  }
	| {
			readonly kind: 'invariant_failed';
			readonly stepIndex: number;
			readonly description: string;
	  };

export interface MachineSequenceStep<State, Event, Effect, DomainError> {
	readonly previous: State;
	readonly event: Event;
	readonly result: StateMachineResult<State, Effect, DomainError>;
}

export interface MachineSequenceWalk<State, Event, Effect, DomainError> {
	readonly finalState: State;
	readonly steps: readonly MachineSequenceStep<State, Event, Effect, DomainError>[];
	readonly violation: MachineSequenceViolation | null;
}

export interface WalkMachineEventSequenceProps<
	State extends StateTag,
	Event extends EventTag,
	Effect,
	DomainError extends RefusalTag,
> {
	readonly machine: StateMachine<State, Event, Effect, DomainError>;
	readonly initialState: State;
	readonly events: readonly Event[];
	/** Returns a description when the step breaks a machine-specific invariant. */
	readonly stepInvariant?: (
		step: MachineSequenceStep<State, Event, Effect, DomainError>,
	) => string | null;
}

export function walkMachineEventSequence<
	State extends StateTag,
	Event extends EventTag,
	Effect,
	DomainError extends RefusalTag,
>(
	props: WalkMachineEventSequenceProps<State, Event, Effect, DomainError>,
): MachineSequenceWalk<State, Event, Effect, DomainError> {
	const steps: MachineSequenceStep<State, Event, Effect, DomainError>[] = [];
	let current = props.initialState;
	for (const [stepIndex, event] of props.events.entries()) {
		const result = props.machine.transition(current, event);
		const step = { previous: current, event, result };
		steps.push(step);
		if (result.ok && current.isTerminal) {
			return {
				finalState: current,
				steps,
				violation: {
					kind: 'terminal_state_accepted_event',
					stepIndex,
					state: current.stateTag,
					event: event.eventTag,
				},
			};
		}
		if (result.ok) {
			const transition: Transition = {
				from: current.stateTag,
				event: event.eventTag,
				to: result.state.stateTag,
				terminal: result.state.isTerminal,
			};
			if (!props.machine.transitions.some((row) => transitionsAreEqual(row, transition))) {
				return {
					finalState: current,
					steps,
					violation: { kind: 'undeclared_move', stepIndex, transition },
				};
			}
		}
		const description = props.stepInvariant?.(step) ?? null;
		if (description !== null) {
			return {
				finalState: current,
				steps,
				violation: { kind: 'invariant_failed', stepIndex, description },
			};
		}
		if (result.ok) {
			current = result.state;
		}
	}
	return { finalState: current, steps, violation: null };
}
