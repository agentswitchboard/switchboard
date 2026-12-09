import type {
	KnownPasskeySummary,
	PasskeyListItem,
} from '@agent-collaboration/switchboard-auth-ui';
import * as React from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import {
	LiveSecurityView,
	type PasskeyManagementPorts,
} from '#sign-in-core/pages/islands/live-security-view';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/live-switchboard-shell';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';

export function SignedInSecurity(props: {
	readonly navigation: SignedInNavigationState;
	readonly passkeyPorts: PasskeyManagementPorts;
	readonly linkedAccountsPorts: LinkedAccountsPorts;
	/** Central's person link: the shell's composer posts and nudges over it. */
	readonly personLink?: PersonLinkCallPorts;
}): React.ReactElement {
	const { navigation, passkeyPorts } = props;
	const [loadedPasskeys, setLoadedPasskeys] = React.useState<readonly KnownPasskeySummary[]>([]);
	const [passkeyRefreshVersion, setPasskeyRefreshVersion] = React.useState(0);

	const handlePasskeysChanged = React.useCallback((items: readonly PasskeyListItem[]): void => {
		setLoadedPasskeys(
			items.map((item) => ({
				id: item.id,
				label: item.name,
			})),
		);
	}, []);

	const handleCommitRemovePasskey = React.useCallback(
		async (passkey: KnownPasskeySummary): Promise<void> => {
			const result = await passkeyPorts.remove(passkey.id);
			if (result !== true) {
				throw new Error(
					result === 'step-up-required'
						? 'Confirm your recent passkey or authenticator factor in Security before removing this passkey.'
						: 'Passkey removal did not complete. Please retry.',
				);
			}
			// Drop the removed key optimistically and unconditionally trigger LiveSecurityView refresh
			// BEFORE any follow-up list() call so a transient list() error never leaves a stale key.
			setLoadedPasskeys((prev) => prev.filter((item) => item.id !== passkey.id));
			setPasskeyRefreshVersion((version) => version + 1);
			try {
				const refreshed = await passkeyPorts.list();
				setLoadedPasskeys(refreshed.map((item) => ({ id: item.id, label: item.name })));
			} catch {
				// LiveSecurityView reloads via passkeyRefreshVersion and surfaces its own error state if list still fails.
			}
		},
		[passkeyPorts],
	);

	return (
		<LiveSwitchboardShell
			navigation={navigation}
			knownPasskeys={loadedPasskeys}
			onCommitRemovePasskey={handleCommitRemovePasskey}
			{...(props.personLink === undefined ? {} : { personLink: props.personLink })}
		>
			<LiveSecurityView
				passkeyPorts={passkeyPorts}
				linkedAccountsPorts={props.linkedAccountsPorts}
				onPasskeysChanged={handlePasskeysChanged}
				refreshVersion={passkeyRefreshVersion}
			/>
		</LiveSwitchboardShell>
	);
}
