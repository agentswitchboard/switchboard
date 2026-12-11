import { describe, expect, it } from 'vitest';

import {
	accountAccessMachine,
	newAccountAwaitingCeremony,
	type AccountAccessEvent,
	type AccountAccessState,
} from '#state-machine-core/account-access-machine';
import {
	checkDeclaredTransitions,
	checkStateMachineTransitions,
	type TransitionCase,
} from '#state-machine-core/transition-table-check';

const states: readonly AccountAccessState[] = [
	{
		stateTag: 'replacing',
		isTerminal: false,
		accountGeneration: 3,
		pendingCeremonyId: 'ceremony-2',
		lastActivatedCeremonyId: 'ceremony-0',
	},
	{
		stateTag: 'connected',
		isTerminal: false,
		accountGeneration: 3,
		pendingCeremonyId: 'ceremony-2',
		lastActivatedCeremonyId: 'ceremony-1',
	},
	{
		stateTag: 'connected',
		isTerminal: false,
		accountGeneration: 4,
		pendingCeremonyId: null,
		lastActivatedCeremonyId: 'ceremony-2',
	},
	{
		stateTag: 'disconnecting',
		isTerminal: false,
		accountGeneration: 4,
		lastActivatedCeremonyId: null,
	},
	{
		stateTag: 'disconnected',
		isTerminal: false,
		accountGeneration: 4,
		lastActivatedCeremonyId: null,
	},
];

const events: readonly AccountAccessEvent[] = [
	{ eventTag: 'start_ceremony', ceremonyId: 'ceremony-3' },
	{
		eventTag: 'activate_account',
		ceremonyId: 'ceremony-2',
		expectedPriorGeneration: 3,
		targetGeneration: 4,
	},
	{
		eventTag: 'activate_account',
		ceremonyId: 'ceremony-1',
		expectedPriorGeneration: 3,
		targetGeneration: 4,
	},
	{
		eventTag: 'activate_account',
		ceremonyId: 'ceremony-2',
		expectedPriorGeneration: 2,
		targetGeneration: 3,
	},
	{ eventTag: 'disconnect_account' },
	{ eventTag: 'complete_disconnect', disconnectGeneration: 4 },
	{ eventTag: 'complete_disconnect', disconnectGeneration: 3 },
];

function everyCase(): readonly TransitionCase<AccountAccessState, AccountAccessEvent>[] {
	return states.flatMap((state) => events.map((event) => ({ state, event })));
}

function applyAll(
	initial: AccountAccessState,
	sequence: readonly AccountAccessEvent[],
): AccountAccessState {
	let current = initial;
	for (const event of sequence) {
		const result = accountAccessMachine.transition(current, event);
		if (result.ok) {
			current = result.state;
		}
	}
	return current;
}

const liveConnected: AccountAccessState = {
	stateTag: 'connected',
	isTerminal: false,
	accountGeneration: 3,
	pendingCeremonyId: null,
	lastActivatedCeremonyId: 'ceremony-1',
};

describe('accountAccessMachine (E4)', () => {
	it('takes exactly its declared table across every state x event fixture', () => {
		// Act
		const checked = checkStateMachineTransitions(accountAccessMachine, everyCase());

		// Assert
		expect(checked).toEqual({ ok: true });
	});

	it('is caught when a reducer lets a disconnecting account activate a ceremony', () => {
		// Act: a broken reducer that honours a delayed callback during disconnect.
		const checked = checkDeclaredTransitions(
			everyCase(),
			accountAccessMachine.transitions,
			(state, event) => {
				if (state.stateTag === 'disconnecting' && event.eventTag === 'activate_account') {
					return { ...liveConnected, accountGeneration: event.targetGeneration };
				}
				const result = accountAccessMachine.transition(state, event);
				return result.ok ? result.state : null;
			},
		);

		// Assert
		expect(checked).toEqual({
			ok: false,
			error: {
				kind: 'undeclared',
				transition: {
					from: 'disconnecting',
					event: 'activate_account',
					to: 'connected',
					terminal: false,
				},
			},
		});
	});

	it('activates a brand-new account from generation 0 to 1 through its pending ceremony', () => {
		// Act
		const activated = accountAccessMachine.transition(newAccountAwaitingCeremony('ceremony-new'), {
			eventTag: 'activate_account',
			ceremonyId: 'ceremony-new',
			expectedPriorGeneration: 0,
			targetGeneration: 1,
		});

		// Assert
		expect(activated).toEqual({
			ok: true,
			state: {
				stateTag: 'connected',
				isTerminal: false,
				accountGeneration: 1,
				pendingCeremonyId: null,
				lastActivatedCeremonyId: 'ceremony-new',
			},
			effects: [{ effectTag: 'activated', ceremonyId: 'ceremony-new', accountGeneration: 1 }],
		});
	});

	it('keeps a live reconnect usable on its old generation until the new ceremony activates', () => {
		// Act
		const started = accountAccessMachine.transition(liveConnected, {
			eventTag: 'start_ceremony',
			ceremonyId: 'ceremony-2',
		});

		// Assert
		expect(started).toEqual({
			ok: true,
			state: { ...liveConnected, pendingCeremonyId: 'ceremony-2' },
			effects: [
				{
					effectTag: 'ceremony_prepared',
					ceremonyId: 'ceremony-2',
					expectedPriorGeneration: 3,
					targetGeneration: 4,
				},
			],
		});
	});

	it('answers a lost-ack retry of the exact last activation with already_activated and no change', () => {
		// Arrange
		const activated = applyAll(liveConnected, [
			{ eventTag: 'start_ceremony', ceremonyId: 'ceremony-2' },
			{
				eventTag: 'activate_account',
				ceremonyId: 'ceremony-2',
				expectedPriorGeneration: 3,
				targetGeneration: 4,
			},
		]);

		// Act
		const retried = accountAccessMachine.transition(activated, {
			eventTag: 'activate_account',
			ceremonyId: 'ceremony-2',
			expectedPriorGeneration: 3,
			targetGeneration: 4,
		});

		// Assert
		expect(retried).toEqual({
			ok: true,
			state: activated,
			effects: [{ effectTag: 'already_activated', ceremonyId: 'ceremony-2', accountGeneration: 4 }],
		});
	});

	it('lets a competing newer ceremony overwrite the older one so only the newer one activates', () => {
		// Arrange
		const competing = applyAll(liveConnected, [
			{ eventTag: 'start_ceremony', ceremonyId: 'ceremony-older' },
			{ eventTag: 'start_ceremony', ceremonyId: 'ceremony-newer' },
		]);

		// Act
		const older = accountAccessMachine.transition(competing, {
			eventTag: 'activate_account',
			ceremonyId: 'ceremony-older',
			expectedPriorGeneration: 3,
			targetGeneration: 4,
		});
		const newer = accountAccessMachine.transition(competing, {
			eventTag: 'activate_account',
			ceremonyId: 'ceremony-newer',
			expectedPriorGeneration: 3,
			targetGeneration: 4,
		});

		// Assert
		expect(older).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'stale_or_cancelled_ceremony' } },
		});
		expect(newer.ok && newer.state).toEqual({
			stateTag: 'connected',
			isTerminal: false,
			accountGeneration: 4,
			pendingCeremonyId: null,
			lastActivatedCeremonyId: 'ceremony-newer',
		});
	});

	it('invalidates an in-flight ceremony on disconnect even when its target equals the disconnect generation', () => {
		// Arrange: ceremony-2 targets generation 4; disconnect also produces generation 4.
		const disconnecting = applyAll(liveConnected, [
			{ eventTag: 'start_ceremony', ceremonyId: 'ceremony-2' },
			{ eventTag: 'disconnect_account' },
		]);

		// Act
		const delayedCallback = accountAccessMachine.transition(disconnecting, {
			eventTag: 'activate_account',
			ceremonyId: 'ceremony-2',
			expectedPriorGeneration: 3,
			targetGeneration: 4,
		});

		// Assert
		expect(disconnecting).toEqual({
			stateTag: 'disconnecting',
			isTerminal: false,
			accountGeneration: 4,
			lastActivatedCeremonyId: 'ceremony-1',
		});
		expect(delayedCallback).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'stale_or_cancelled_ceremony' } },
		});
	});

	it('emits a purge for the bumped disconnect generation', () => {
		// Act
		const disconnected = accountAccessMachine.transition(liveConnected, {
			eventTag: 'disconnect_account',
		});

		// Assert
		expect(disconnected.ok && disconnected.effects).toEqual([
			{ effectTag: 'purge_credential', disconnectGeneration: 4 },
		]);
	});

	it('never moves a newer connected generation back to disconnected on a late completion', () => {
		// Arrange: disconnect at generation 4, then reconnect to generation 5 before completion lands.
		const reconnected = applyAll(liveConnected, [
			{ eventTag: 'disconnect_account' },
			{ eventTag: 'complete_disconnect', disconnectGeneration: 4 },
			{ eventTag: 'start_ceremony', ceremonyId: 'ceremony-5' },
			{
				eventTag: 'activate_account',
				ceremonyId: 'ceremony-5',
				expectedPriorGeneration: 4,
				targetGeneration: 5,
			},
		]);

		// Act
		const lateCompletion = accountAccessMachine.transition(reconnected, {
			eventTag: 'complete_disconnect',
			disconnectGeneration: 4,
		});

		// Assert
		expect(reconnected.stateTag).toBe('connected');
		expect(reconnected.accountGeneration).toBe(5);
		expect(lateCompletion).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'stale_disconnect_completion' } },
		});
	});

	it('completes a disconnect only for its exact disconnect generation', () => {
		// Arrange
		const disconnecting: AccountAccessState = {
			stateTag: 'disconnecting',
			isTerminal: false,
			accountGeneration: 4,
			lastActivatedCeremonyId: null,
		};

		// Act
		const wrongGeneration = accountAccessMachine.transition(disconnecting, {
			eventTag: 'complete_disconnect',
			disconnectGeneration: 3,
		});

		// Assert
		expect(wrongGeneration).toEqual({
			ok: false,
			error: { kind: 'domain', error: { refusalTag: 'stale_disconnect_completion' } },
		});
	});
});
