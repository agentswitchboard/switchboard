import { describe, expect, it } from 'vitest';

import {
	moveTo,
	refuseWith,
	type StateMachine,
	type StateMachineResult,
} from '#state-machine-core/state-machine-runner';
import type { Transition } from '#state-machine-core/state-machine-vocabulary';
import {
	checkDeclaredTransitions,
	checkStateMachineTransitions,
	type TransitionCase,
} from '#state-machine-core/transition-table-check';

// Mirrors crates/state-machine-core/src/transition_check_test.rs case for case.
type TimerState =
	| { readonly stateTag: 'waiting'; readonly isTerminal: false }
	| { readonly stateTag: 'fired'; readonly isTerminal: true }
	| { readonly stateTag: 'stopped'; readonly isTerminal: true };
type TimerEvent = { readonly eventTag: 'due' } | { readonly eventTag: 'stop' };
type TimerRefusal = { readonly refusalTag: 'finished' };

const waiting: TimerState = { stateTag: 'waiting', isTerminal: false };
const fired: TimerState = { stateTag: 'fired', isTerminal: true };
const stopped: TimerState = { stateTag: 'stopped', isTerminal: true };
const due: TimerEvent = { eventTag: 'due' };
const stop: TimerEvent = { eventTag: 'stop' };

const declared: readonly Transition[] = [
	{ from: 'waiting', event: 'due', to: 'fired', terminal: true },
	{ from: 'waiting', event: 'stop', to: 'stopped', terminal: true },
];

const timer: StateMachine<TimerState, TimerEvent, string, TimerRefusal> = {
	transition(state, event): StateMachineResult<TimerState, string, TimerRefusal> {
		if (state.stateTag !== 'waiting') {
			return refuseWith({ refusalTag: 'finished' });
		}
		return event.eventTag === 'due' ? moveTo(fired, ['fire']) : moveTo(stopped);
	},
	transitions: declared,
};

function everyCase(): readonly TransitionCase<TimerState, TimerEvent>[] {
	return [waiting, fired, stopped].flatMap((state) => [
		{ state, event: due },
		{ state, event: stop },
	]);
}

describe('checkStateMachineTransitions', () => {
	it('accepts a reducer whose every state x event pair reaches exactly the declared edges', () => {
		// Arrange
		const cases = everyCase();

		// Act
		const checked = checkStateMachineTransitions(timer, cases);

		// Assert
		expect(checked).toEqual({ ok: true });
	});

	it('reports a declared edge no case reaches by name', () => {
		// Arrange: no case stops a waiting timer.
		const cases = [{ state: waiting, event: due }];

		// Act
		const checked = checkStateMachineTransitions(timer, cases);

		// Assert
		expect(checked).toEqual({
			ok: false,
			error: { kind: 'unreachable', transition: declared[1] },
		});
	});

	it('reports a move the reducer takes that the table does not declare by name', () => {
		// Arrange: a reducer that also fires a stopped timer.
		const cases = everyCase();

		// Act
		const checked = checkDeclaredTransitions(cases, declared, (state, event) => {
			if (state.stateTag === 'stopped' && event.eventTag === 'due') {
				return fired;
			}
			const result = timer.transition(state, event);
			return result.ok ? result.state : null;
		});

		// Assert
		expect(checked).toEqual({
			ok: false,
			error: {
				kind: 'undeclared',
				transition: { from: 'stopped', event: 'due', to: 'fired', terminal: true },
			},
		});
	});

	it('reports a declared edge whose terminal flag disagrees with the reached state', () => {
		// Arrange: the table claims waiting --due--> fired is non-terminal.
		const mislabelled: readonly Transition[] = [
			{ from: 'waiting', event: 'due', to: 'fired', terminal: false },
			declared[1] ?? { from: 'waiting', event: 'stop', to: 'stopped', terminal: true },
		];

		// Act
		const checked = checkDeclaredTransitions(everyCase(), mislabelled, (state, event) => {
			const result = timer.transition(state, event);
			return result.ok ? result.state : null;
		});

		// Assert
		expect(checked).toEqual({
			ok: false,
			error: {
				kind: 'undeclared',
				transition: { from: 'waiting', event: 'due', to: 'fired', terminal: true },
			},
		});
	});
});
