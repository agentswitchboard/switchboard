import {
	assertNever,
	moveTo,
	notAllowed,
	refuseWith,
	type StateMachine,
	type StateMachineResult,
} from '#state-machine-core/state-machine-runner';
import type { Transition } from '#state-machine-core/state-machine-vocabulary';

/**
 * E4 Connected Account access lifecycle (`mcp_connected_accounts.access_state`, program
 * design §6): the ceremony- and generation-fenced connect/reconnect saga and the conditional
 * disconnect saga.
 *
 * - `start_ceremony` records the sole ceremony allowed to activate, overwriting any
 *   unactivated competitor. A live reconnect keeps the account `connected` on its current
 *   generation; a brand-new or disconnected account waits in `replacing`.
 * - `activate_account` first recognises a lost-ack retry of the exact last activation
 *   (`already_activated`), then applies one CAS: pending ceremony, expected prior generation
 *   and `replacing | connected`. Anything else is `stale_or_cancelled_ceremony`.
 * - `disconnect_account` bumps the generation to the disconnect generation and clears the
 *   pending ceremony in the same step, so no delayed callback can revive the account.
 * - `complete_disconnect` applies only to the exact disconnect generation, so a late
 *   completion never moves a newer connected generation back to `disconnected`.
 */
export type AccountAccessState =
	| {
			readonly stateTag: 'replacing';
			readonly isTerminal: false;
			readonly accountGeneration: number;
			readonly pendingCeremonyId: string;
			readonly lastActivatedCeremonyId: string | null;
	  }
	| {
			readonly stateTag: 'connected';
			readonly isTerminal: false;
			readonly accountGeneration: number;
			readonly pendingCeremonyId: string | null;
			readonly lastActivatedCeremonyId: string | null;
	  }
	| {
			readonly stateTag: 'disconnecting';
			readonly isTerminal: false;
			readonly accountGeneration: number;
			readonly lastActivatedCeremonyId: string | null;
	  }
	| {
			readonly stateTag: 'disconnected';
			readonly isTerminal: false;
			readonly accountGeneration: number;
			readonly lastActivatedCeremonyId: string | null;
	  };

export type AccountAccessEvent =
	| { readonly eventTag: 'start_ceremony'; readonly ceremonyId: string }
	| {
			readonly eventTag: 'activate_account';
			readonly ceremonyId: string;
			readonly expectedPriorGeneration: number;
			readonly targetGeneration: number;
	  }
	| { readonly eventTag: 'disconnect_account' }
	| { readonly eventTag: 'complete_disconnect'; readonly disconnectGeneration: number };

export type AccountAccessEffect =
	| {
			readonly effectTag: 'ceremony_prepared';
			readonly ceremonyId: string;
			readonly expectedPriorGeneration: number;
			readonly targetGeneration: number;
	  }
	| {
			readonly effectTag: 'activated';
			readonly ceremonyId: string;
			readonly accountGeneration: number;
	  }
	| {
			readonly effectTag: 'already_activated';
			readonly ceremonyId: string;
			readonly accountGeneration: number;
	  }
	| { readonly effectTag: 'purge_credential'; readonly disconnectGeneration: number };

export type AccountAccessRefusal =
	| { readonly refusalTag: 'stale_or_cancelled_ceremony' }
	| { readonly refusalTag: 'already_disconnecting' }
	| { readonly refusalTag: 'stale_disconnect_completion' };

export type AccountAccessMachine = StateMachine<
	AccountAccessState,
	AccountAccessEvent,
	AccountAccessEffect,
	AccountAccessRefusal
>;

type AccountAccessResult = StateMachineResult<
	AccountAccessState,
	AccountAccessEffect,
	AccountAccessRefusal
>;

const accountAccessTransitions: readonly Transition[] = [
	{ from: 'replacing', event: 'start_ceremony', to: 'replacing', terminal: false },
	{ from: 'connected', event: 'start_ceremony', to: 'connected', terminal: false },
	{ from: 'disconnected', event: 'start_ceremony', to: 'replacing', terminal: false },
	{ from: 'replacing', event: 'activate_account', to: 'connected', terminal: false },
	{ from: 'connected', event: 'activate_account', to: 'connected', terminal: false },
	{ from: 'replacing', event: 'disconnect_account', to: 'disconnecting', terminal: false },
	{ from: 'connected', event: 'disconnect_account', to: 'disconnecting', terminal: false },
	{ from: 'disconnecting', event: 'complete_disconnect', to: 'disconnected', terminal: false },
];

/** The state Central creates for a brand-new account at ceremony start (generation 0). */
export function newAccountAwaitingCeremony(ceremonyId: string): AccountAccessState {
	return {
		stateTag: 'replacing',
		isTerminal: false,
		accountGeneration: 0,
		pendingCeremonyId: ceremonyId,
		lastActivatedCeremonyId: null,
	};
}

function ceremonyPrepared(ceremonyId: string, accountGeneration: number): AccountAccessEffect {
	return {
		effectTag: 'ceremony_prepared',
		ceremonyId,
		expectedPriorGeneration: accountGeneration,
		targetGeneration: accountGeneration + 1,
	};
}

function startCeremony(state: AccountAccessState, ceremonyId: string): AccountAccessResult {
	switch (state.stateTag) {
		case 'replacing':
			return moveTo({ ...state, pendingCeremonyId: ceremonyId }, [
				ceremonyPrepared(ceremonyId, state.accountGeneration),
			]);
		case 'connected':
			// A live reconnect keeps the working generation usable until the new one activates.
			return moveTo({ ...state, pendingCeremonyId: ceremonyId }, [
				ceremonyPrepared(ceremonyId, state.accountGeneration),
			]);
		case 'disconnected':
			return moveTo(
				{
					stateTag: 'replacing',
					isTerminal: false,
					accountGeneration: state.accountGeneration,
					pendingCeremonyId: ceremonyId,
					lastActivatedCeremonyId: state.lastActivatedCeremonyId,
				},
				[ceremonyPrepared(ceremonyId, state.accountGeneration)],
			);
		case 'disconnecting':
			return notAllowed(state, { eventTag: 'start_ceremony' });
		default:
			return assertNever(state);
	}
}

function activateAccount(
	state: AccountAccessState,
	event: Extract<AccountAccessEvent, { eventTag: 'activate_account' }>,
): AccountAccessResult {
	if (
		state.stateTag === 'connected' &&
		state.accountGeneration === event.targetGeneration &&
		state.lastActivatedCeremonyId === event.ceremonyId
	) {
		return moveTo(state, [
			{
				effectTag: 'already_activated',
				ceremonyId: event.ceremonyId,
				accountGeneration: state.accountGeneration,
			},
		]);
	}
	if (
		(state.stateTag === 'replacing' || state.stateTag === 'connected') &&
		state.pendingCeremonyId === event.ceremonyId &&
		state.accountGeneration === event.expectedPriorGeneration &&
		event.targetGeneration === event.expectedPriorGeneration + 1
	) {
		return moveTo(
			{
				stateTag: 'connected',
				isTerminal: false,
				accountGeneration: event.targetGeneration,
				pendingCeremonyId: null,
				lastActivatedCeremonyId: event.ceremonyId,
			},
			[
				{
					effectTag: 'activated',
					ceremonyId: event.ceremonyId,
					accountGeneration: event.targetGeneration,
				},
			],
		);
	}
	return refuseWith({ refusalTag: 'stale_or_cancelled_ceremony' });
}

function disconnectAccount(state: AccountAccessState): AccountAccessResult {
	switch (state.stateTag) {
		case 'replacing':
		case 'connected': {
			const disconnectGeneration = state.accountGeneration + 1;
			return moveTo(
				{
					stateTag: 'disconnecting',
					isTerminal: false,
					accountGeneration: disconnectGeneration,
					lastActivatedCeremonyId: state.lastActivatedCeremonyId,
				},
				[{ effectTag: 'purge_credential', disconnectGeneration }],
			);
		}
		case 'disconnecting':
			return refuseWith({ refusalTag: 'already_disconnecting' });
		case 'disconnected':
			return notAllowed(state, { eventTag: 'disconnect_account' });
		default:
			return assertNever(state);
	}
}

function transitionAccountAccess(
	state: AccountAccessState,
	event: AccountAccessEvent,
): AccountAccessResult {
	switch (event.eventTag) {
		case 'start_ceremony':
			return startCeremony(state, event.ceremonyId);
		case 'activate_account':
			return activateAccount(state, event);
		case 'disconnect_account':
			return disconnectAccount(state);
		case 'complete_disconnect':
			if (state.stateTag !== 'disconnecting') {
				return state.stateTag === 'disconnected'
					? notAllowed(state, event)
					: refuseWith({ refusalTag: 'stale_disconnect_completion' });
			}
			if (state.accountGeneration !== event.disconnectGeneration) {
				return refuseWith({ refusalTag: 'stale_disconnect_completion' });
			}
			return moveTo({
				stateTag: 'disconnected',
				isTerminal: false,
				accountGeneration: state.accountGeneration,
				lastActivatedCeremonyId: state.lastActivatedCeremonyId,
			});
		default:
			return assertNever(event);
	}
}

export const accountAccessMachine: AccountAccessMachine = {
	transition: transitionAccountAccess,
	transitions: accountAccessTransitions,
};
