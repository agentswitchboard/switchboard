import type {
	SigningKeyLifecycleSummary,
	SigningKeySummary,
	KeyLifecycleScope,
} from '@agent-collaboration/switchboard-auth-ui/key-lifecycle';

import type {
	OrganizationTicketSigningKeysReply,
	OrganizationTicketSigningKeysRefusal,
} from '#sign-in-core/person-link/organization-ticket-signing-keys-wire';

import type { PasskeyStepUpOutcome } from './passkey-step-up';

export type ListedSigningKeys = Extract<OrganizationTicketSigningKeysReply, { result: 'listed' }>;
const formatter = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium' });
function timestamp(ms: number | null): string | null {
	return ms === null ? null : formatter.format(ms);
}
function remaining(until: number | null, now: number): string | null {
	if (until === null || now >= until) return null;
	const seconds = Math.ceil((until - now) / 1000);
	return (
		(seconds >= 60 ? String(Math.floor(seconds / 60)) + 'm ' : '') + String(seconds % 60) + 's'
	);
}
export function signingKeySummary(
	list: ListedSigningKeys,
	scope: KeyLifecycleScope,
	now: number,
): SigningKeyLifecycleSummary {
	return {
		scope,
		activeKid: list.keys.find((key) => key.lifecycle === 'active')?.kid ?? null,
		custodySummary: 'Signing material stays on the server.',
		lastUpdatedLabel: formatter.format(list.nowMs),
		keys: list.keys.map((key): SigningKeySummary => {
			const {
				kid,
				algorithm,
				lifecycle: status,
				lifecycleGeneration,
				earliestActivateAtMs: start,
				earliestRetireAtMs: end,
			} = key;
			return {
				kid,
				shortKid: kid.length > 16 ? kid.slice(0, 12) : kid,
				algorithm,
				status,
				lifecycleGeneration,
				stagedAtLabel: formatter.format(key.stagedAtMs),
				stageReady: status === 'staged' && start !== null && now >= start,
				stageReadyAtLabel: timestamp(start),
				stageRemainingLabel: status === 'staged' ? remaining(start, now) : null,
				activatedAtLabel: timestamp(key.activatedAtMs),
				gracedAtLabel: timestamp(key.gracedAtMs),
				graceEndsAtLabel: timestamp(end),
				graceRemainingLabel: status === 'grace' ? remaining(end, now) : null,
				retireReady: (status === 'staged' || status === 'grace') && (end === null || now >= end),
				retiredAtLabel: timestamp(key.retiredAtMs),
				revokedAtLabel: timestamp(key.revokedAtMs),
			};
		}),
	};
}

export function formatSigningKeyRefusal(reason: OrganizationTicketSigningKeysRefusal): string {
	switch (reason.kind) {
		case 'notPermitted':
			return 'Only organization owners can manage signing keys.';
		case 'freshPasskeyRequired':
			return (
				'Try again and confirm with your passkey within ' +
				String(reason.withinSeconds) +
				' seconds.'
			);
		case 'operationConflict':
			return 'This action conflicts with an earlier change. Refresh the key list and try again.';
		case 'stagedKeyAlreadyExists':
			return 'A staged key is already waiting to be activated.';
		case 'keyNotFound':
			return 'This signing key was not found. Refresh the key list.';
		case 'stageIntervalNotElapsed':
			return (
				'Wait until ' + formatter.format(reason.earliestActivateAtMs) + ' to activate this key.'
			);
		case 'retireWindowNotElapsed':
			return 'Wait until ' + formatter.format(reason.earliestRetireAtMs) + ' to retire this key.';
		case 'invalidTransition':
			return (
				'The key is now ' + reason.currentLifecycle + '. Refresh the key list before trying again.'
			);
		case 'keyCustodyUnavailable':
			return 'Signing key custody is temporarily unavailable. Try again shortly.';
		default:
			return reason satisfies never;
	}
}
export function formatPasskeyOutcomeForSigningKeys(outcome: PasskeyStepUpOutcome): string | null {
	switch (outcome.kind) {
		case 'confirmed':
			return null;
		case 'cancelled':
			return 'Passkey verification was cancelled. Try again.';
		case 'no-passkey':
			return 'Enroll a passkey in Security (after setting up an authenticator app) to manage signing keys.';
		case 'failed':
			return 'Passkey verification could not be completed. Try again.';
		default:
			return outcome satisfies never;
	}
}
