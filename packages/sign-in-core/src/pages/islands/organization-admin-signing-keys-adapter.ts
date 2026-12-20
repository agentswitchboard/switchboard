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
	return ms === null ? null : new Date(ms).toISOString();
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
				shortKid: kid.slice(0, 8),
				algorithm,
				status,
				lifecycleGeneration,
				stagedAtLabel: new Date(key.stagedAtMs).toISOString(),
				stageReady: status === 'staged' && start !== null && now >= start,
				stageReadyAtLabel: timestamp(start),
				stageRemainingLabel: status === 'staged' ? remaining(start, now) : null,
				activatedAtLabel: timestamp(key.activatedAtMs),
				gracedAtLabel: timestamp(key.gracedAtMs),
				graceEndsAtLabel: end === null ? null : formatter.format(end),
				lastIssuedExpiresAtLabel: timestamp(key.lastIssuedExpiresAtMs),
				earliestRetireAtLabel: timestamp(end),
				graceRemainingLabel: status === 'grace' ? remaining(end, now) : null,
				retireReady: status === 'staged' || (status === 'grace' && (end === null || now >= end)),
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
			return `Passkey confirmation expired. Tap the action again and confirm within ${reason.withinSeconds} seconds.`;
		case 'stagedKeyAlreadyExists':
			return 'A new key is already staged and waiting to be activated. Refresh to see its status.';
		case 'stageIntervalNotElapsed':
			return `Still syncing to connected machines and services — you can activate this key at ${formatter.format(reason.earliestActivateAtMs)}.`;
		case 'retireWindowNotElapsed':
			return `Existing connections may still use this key until ${formatter.format(reason.earliestRetireAtMs)}. You can retire it after that.`;
		case 'operationConflict':
		case 'keyNotFound':
		case 'invalidTransition':
			return "This key's state changed in another session. Refresh to see the latest status.";
		case 'keyCustodyUnavailable':
			return 'Signing key custody is temporarily unavailable. Try again shortly.';
		default:
			return reason satisfies never;
	}
}
export const addPasskeyMessage = 'Add a passkey in Personal to manage organization signing keys.';
export function formatPasskeyOutcomeForSigningKeys(outcome: PasskeyStepUpOutcome): string | null {
	switch (outcome.kind) {
		case 'confirmed':
			return null;
		case 'cancelled':
			return 'Passkey check was cancelled. Try again when ready.';
		case 'no-passkey':
			return addPasskeyMessage;
		case 'failed':
			return 'Passkey check could not be completed. Try again.';
		default:
			return outcome satisfies never;
	}
}
