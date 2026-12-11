/**
 * The pure state-machine vocabulary shared with the Rust `state-machine-core` crate
 * (`crates/state-machine-core/src/vocabulary.rs`): state, event and refusal tags, the
 * reasons a transition does not happen, and one row of a declared transition table.
 *
 * Rust attaches tags through traits on the state, event and refusal types. TypeScript
 * states are plain discriminated unions, so each value carries its tag as a literal field.
 * A machine's state variants type `isTerminal` as a literal too, which keeps a terminal tag
 * from ever being paired with `isTerminal: false`.
 */

/** A state's stable tag, as named in the machine's declared transitions. */
export interface StateTag<Tag extends string = string> {
	readonly stateTag: Tag;
	readonly isTerminal: boolean;
}

/** An event's stable tag, as named in the machine's declared transitions. */
export interface EventTag<Tag extends string = string> {
	readonly eventTag: Tag;
}

/** A domain refusal's stable tag. */
export interface RefusalTag<Tag extends string = string> {
	readonly refusalTag: Tag;
}

/**
 * Why a transition did not happen: the move is not in the machine's table, the domain
 * refused it, or the event belongs to an older run of the item (or the item already ended).
 */
export type TransitionError<DomainError> =
	| { readonly kind: 'not_allowed'; readonly state: string; readonly event: string }
	| { readonly kind: 'domain'; readonly error: DomainError }
	| { readonly kind: 'stale' };

/** One row of a machine's declared transition table. */
export interface Transition<
	From extends string = string,
	Event extends string = string,
	To extends string = string,
> {
	readonly from: From;
	readonly event: Event;
	readonly to: To;
	readonly terminal: boolean;
}

/** True when both rows name the same move; the Rust `Transition` derives the same equality. */
export function transitionsAreEqual(left: Transition, right: Transition): boolean {
	return (
		left.from === right.from &&
		left.event === right.event &&
		left.to === right.to &&
		left.terminal === right.terminal
	);
}
