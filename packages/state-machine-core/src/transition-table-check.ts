import type { StateMachine } from '#state-machine-core/state-machine-runner';
import {
	transitionsAreEqual,
	type EventTag,
	type RefusalTag,
	type StateTag,
	type Transition,
} from '#state-machine-core/state-machine-vocabulary';

/** Mirrors Rust `TransitionCheckError` (`crates/state-machine-core/src/transition_check.rs`). */
export type TransitionCheckError =
	| { readonly kind: 'undeclared'; readonly transition: Transition }
	| { readonly kind: 'unreachable'; readonly transition: Transition };

export type TransitionCheckResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly error: TransitionCheckError };

/** One `(state, event)` fixture fed to a transition check. */
export interface TransitionCase<State, Event> {
	readonly state: State;
	readonly event: Event;
}

/**
 * Checks a reducer against its declared table: every transition `apply` takes for the
 * supplied cases is declared, and every declared transition is taken by some case. `apply`
 * returns the next state, or `null` when the reducer refused the event. Cases run in the
 * order given, and `apply` is called once per case.
 *
 * Supply all state/event fixtures, including payload cases that select distinct edges.
 */
export function checkDeclaredTransitions<State extends StateTag, Event extends EventTag>(
	cases: Iterable<TransitionCase<State, Event>>,
	declared: readonly Transition[],
	apply: (state: State, event: Event) => StateTag | null,
): TransitionCheckResult {
	const reached: Transition[] = [];
	for (const { state, event } of cases) {
		const next = apply(state, event);
		if (next === null) {
			continue;
		}
		const transition: Transition = {
			from: state.stateTag,
			event: event.eventTag,
			to: next.stateTag,
			terminal: next.isTerminal,
		};
		if (!declared.some((row) => transitionsAreEqual(row, transition))) {
			return { ok: false, error: { kind: 'undeclared', transition } };
		}
		if (!reached.some((row) => transitionsAreEqual(row, transition))) {
			reached.push(transition);
		}
	}
	for (const transition of declared) {
		if (!reached.some((row) => transitionsAreEqual(row, transition))) {
			return { ok: false, error: { kind: 'unreachable', transition } };
		}
	}
	return { ok: true };
}

/** {@link checkDeclaredTransitions} for a {@link StateMachine}. */
export function checkStateMachineTransitions<
	State extends StateTag,
	Event extends EventTag,
	Effect,
	DomainError extends RefusalTag,
>(
	machine: StateMachine<State, Event, Effect, DomainError>,
	cases: Iterable<TransitionCase<State, Event>>,
): TransitionCheckResult {
	return checkDeclaredTransitions(cases, machine.transitions, (state, event) => {
		const result = machine.transition(state, event);
		return result.ok ? result.state : null;
	});
}
