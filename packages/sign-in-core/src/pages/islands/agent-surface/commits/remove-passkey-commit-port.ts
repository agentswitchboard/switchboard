import type {
	PasskeyManagementPorts,
	PasskeyMutationResult,
} from '#sign-in-core/pages/islands/live-security-view';

import type { CardCommitPort, CardValues, CommitOutcome } from './card-commit-ports';

/** The Security page, the only page that holds the person's passkey ports. */
export const securityPagePath = '/me';

const stepUpRequiredMessage =
	'Removing a passkey needs a recent confirmation. Confirm it’s you on Security, then press Remove passkey again.';
const notRemovedMessage = 'That passkey wasn’t removed. Try again, or cancel.';

/**
 * Remove passkey runs only on Security (R9): anywhere else, pressing it hands the prepared card
 * to Security and removes nothing. Removal carries no operation id, so settling reads the
 * person's passkey list: gone means removed; still listed, or no list, stays unconfirmed, because
 * an earlier removal may still be in flight (R19, V5).
 */
export function createRemovePasskeyCommitPort(props: {
	/** The page this port was built on. */
	readonly currentPath: string;
	readonly passkeyPorts: Pick<PasskeyManagementPorts, 'list' | 'remove'>;
	/** The draft's current values, read when settling after a page load. */
	readonly currentValues: () => CardValues;
}): CardCommitPort {
	const onSecurity = props.currentPath === securityPagePath;
	return {
		run: async (values): Promise<CommitOutcome> => {
			if (!onSecurity) return { kind: 'needs-page', page: 'security' };
			let removed: PasskeyMutationResult;
			try {
				removed = await props.passkeyPorts.remove(values['passkeyId'] ?? '');
			} catch {
				return { kind: 'unconfirmed' };
			}
			if (removed === true) return { kind: 'committed' };
			return {
				kind: 'rejected',
				message: removed === 'step-up-required' ? stepUpRequiredMessage : notRemovedMessage,
				nextAttemptNeedsNewId: false,
			};
		},
		settle: async (): Promise<CommitOutcome> => {
			if (!onSecurity) return { kind: 'needs-page', page: 'security' };
			const passkeyId = props.currentValues()['passkeyId'] ?? '';
			try {
				const listed = await props.passkeyPorts.list();
				return listed.some((passkey) => passkey.id === passkeyId)
					? { kind: 'unconfirmed' }
					: { kind: 'committed' };
			} catch {
				return { kind: 'unconfirmed' };
			}
		},
	};
}
