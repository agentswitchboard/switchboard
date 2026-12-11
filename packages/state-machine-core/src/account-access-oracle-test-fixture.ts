import type {
	AccountAccessEvent,
	AccountAccessRefusal,
	AccountAccessState,
} from '#state-machine-core/account-access-machine';
import { assertNever, type StateMachineResult } from '#state-machine-core/state-machine-runner';

/**
 * E4 contract oracles for generated account-access sequences (spec E4, program design §6).
 * They encode the documented saga rules independently of the reducer, so a generated walk can
 * judge each step from the prior state and the event alone.
 */
type ActivateAccountEvent = Extract<AccountAccessEvent, { eventTag: 'activate_account' }>;

/** E4 CAS: the pending ceremony, the expected prior generation, and a one-step target. */
export function activationMatchesCas(
	previous: AccountAccessState,
	event: ActivateAccountEvent,
): boolean {
	return (
		(previous.stateTag === 'replacing' || previous.stateTag === 'connected') &&
		previous.pendingCeremonyId === event.ceremonyId &&
		previous.accountGeneration === event.expectedPriorGeneration &&
		event.targetGeneration === event.expectedPriorGeneration + 1
	);
}

/** E4 lost-ack retry: exactly the last activation, already applied. */
export function activationIsLostAckRetry(
	previous: AccountAccessState,
	event: ActivateAccountEvent,
): boolean {
	return (
		previous.stateTag === 'connected' &&
		previous.accountGeneration === event.targetGeneration &&
		previous.lastActivatedCeremonyId === event.ceremonyId
	);
}

/** E4 contract: which refusals an account step must produce. */
export function expectedAccountRefusal(
	previous: AccountAccessState,
	event: AccountAccessEvent,
): AccountAccessRefusal['refusalTag'] | null {
	switch (event.eventTag) {
		case 'activate_account':
			return activationMatchesCas(previous, event) || activationIsLostAckRetry(previous, event)
				? null
				: 'stale_or_cancelled_ceremony';
		case 'disconnect_account':
			return previous.stateTag === 'disconnecting' ? 'already_disconnecting' : null;
		case 'complete_disconnect':
			return previous.stateTag === 'replacing' ||
				previous.stateTag === 'connected' ||
				(previous.stateTag === 'disconnecting' &&
					previous.accountGeneration !== event.disconnectGeneration)
				? 'stale_disconnect_completion'
				: null;
		case 'start_ceremony':
			return null;
		default:
			return assertNever(event);
	}
}

/** The pending ceremony a state carries; disconnecting and disconnected states carry none. */
function pendingCeremonyOf(state: AccountAccessState): string | null {
	return state.stateTag === 'replacing' || state.stateTag === 'connected'
		? state.pendingCeremonyId
		: null;
}

/**
 * Same account state by value: every domain field matches. The contract promises an unchanged
 * account on a lost-ack retry, not the same object, so a reducer may return an equal copy.
 */
export function accountStatesEqual(left: AccountAccessState, right: AccountAccessState): boolean {
	return (
		left.stateTag === right.stateTag &&
		left.isTerminal === right.isTerminal &&
		left.accountGeneration === right.accountGeneration &&
		pendingCeremonyOf(left) === pendingCeremonyOf(right) &&
		left.lastActivatedCeremonyId === right.lastActivatedCeremonyId
	);
}

/**
 * E4 activation judged from state alone: a CAS-matching activation must connect the target
 * generation for its ceremony; a lost-ack retry must leave the account unchanged by value; and
 * no step may change the last activated ceremony except a CAS-matching activation.
 */
export function checkAccountActivation(
	previous: AccountAccessState,
	event: AccountAccessEvent,
	result: StateMachineResult<AccountAccessState, unknown, AccountAccessRefusal>,
	invalidatedCeremonies: ReadonlySet<string>,
): string | null {
	const casMatch = event.eventTag === 'activate_account' && activationMatchesCas(previous, event);
	if (event.eventTag === 'activate_account' && casMatch) {
		if (
			!result.ok ||
			result.state.stateTag !== 'connected' ||
			result.state.accountGeneration !== event.targetGeneration ||
			result.state.lastActivatedCeremonyId !== event.ceremonyId ||
			result.state.pendingCeremonyId !== null
		)
			return 'a CAS-matching activation did not connect its target generation';
		if (invalidatedCeremonies.has(event.ceremonyId))
			return `ceremony ${event.ceremonyId} started before a disconnect activated`;
	}
	if (event.eventTag === 'activate_account' && activationIsLostAckRetry(previous, event)) {
		if (!result.ok || !accountStatesEqual(result.state, previous))
			return 'a lost-ack retry changed the account';
	}
	if (
		result.ok &&
		!casMatch &&
		result.state.lastActivatedCeremonyId !== previous.lastActivatedCeremonyId
	)
		return 'the last activated ceremony changed outside a CAS-matching activation';
	return null;
}
