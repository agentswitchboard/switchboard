import type {
	EventTag,
	RefusalTag,
	StateTag,
	Transition,
	TransitionError,
} from '#state-machine-core/state-machine-vocabulary';

/**
 * The outcome of one transition, mirroring Rust's
 * `Result<(State, Vec<Effect>), TransitionError<Error>>`.
 */
export type StateMachineResult<State, Effect, DomainError> =
	| { readonly ok: true; readonly state: State; readonly effects: readonly Effect[] }
	| { readonly ok: false; readonly error: TransitionError<DomainError> };

/**
 * One item's machine (`crates/state-machine-core/src/state_machine.rs`): its states, events,
 * effects and the table of declared moves. `transition` is pure: it reads only the current
 * state and the event (anything else it needs, such as a time, travels in the event) and
 * returns the next state with the effects its caller runs afterwards. A move not in the table
 * is refused as `not_allowed`; an event from an older run of the item is `stale`.
 *
 * Machines switch on `(state.stateTag, event.eventTag)` exhaustively and end every switch with
 * {@link assertNever}, so a new state or event does not compile until every row is decided.
 * `checkStateMachineTransitions` then proves the reducer takes exactly the declared table.
 */
export interface StateMachine<
	State extends StateTag,
	Event extends EventTag,
	Effect,
	DomainError extends RefusalTag,
> {
	transition(state: State, event: Event): StateMachineResult<State, Effect, DomainError>;
	readonly transitions: readonly Transition[];
}

/** Exhaustiveness guard: compiling a call proves every variant was handled before it. */
export function assertNever(value: never): never {
	throw new Error(`unhandled variant: ${JSON.stringify(value)}`);
}

/** A successful move to `state` with the effects the caller runs afterwards. */
export function moveTo<State, Effect, DomainError>(
	state: State,
	effects: readonly Effect[] = [],
): StateMachineResult<State, Effect, DomainError> {
	return { ok: true, state, effects };
}

/** A domain refusal: the table allows the move but the payload or state does not. */
export function refuseWith<State, Effect, DomainError>(
	error: DomainError,
): StateMachineResult<State, Effect, DomainError> {
	return { ok: false, error: { kind: 'domain', error } };
}

/** The move is not in the machine's table. */
export function notAllowed<State, Effect, DomainError>(
	state: StateTag,
	event: EventTag,
): StateMachineResult<State, Effect, DomainError> {
	return {
		ok: false,
		error: { kind: 'not_allowed', state: state.stateTag, event: event.eventTag },
	};
}

/** The event belongs to an older run of the item, or the item already reached a terminal state. */
export function staleEvent<State, Effect, DomainError>(): StateMachineResult<
	State,
	Effect,
	DomainError
> {
	return { ok: false, error: { kind: 'stale' } };
}
