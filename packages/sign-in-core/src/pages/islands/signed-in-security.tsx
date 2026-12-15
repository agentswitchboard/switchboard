import type {
	KnownPasskeySummary,
	PasskeyListItem,
} from '@agent-collaboration/switchboard-auth-ui';
import { useState, useCallback, useMemo, type ReactElement } from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { AgentPageLocation } from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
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
}): ReactElement {
	const { navigation, passkeyPorts } = props;
	const [loadedPasskeys, setLoadedPasskeys] = useState<readonly KnownPasskeySummary[]>([]);
	const [passkeyRefreshVersion, setPasskeyRefreshVersion] = useState(0);

	const handlePasskeysChanged = useCallback((items: readonly PasskeyListItem[]): void => {
		setLoadedPasskeys(
			items.map((item) => ({
				id: item.id,
				label: item.name,
			})),
		);
	}, []);

	const agentPasskeyPorts = useMemo<Pick<PasskeyManagementPorts, 'list' | 'remove'>>(
		() => ({
			list: passkeyPorts.list,
			remove: async (id) => {
				const result = await passkeyPorts.remove(id);
				if (result === true) {
					setLoadedPasskeys((previous) => previous.filter((item) => item.id !== id));
					setPasskeyRefreshVersion((version) => version + 1);
				}
				return result;
			},
		}),
		[passkeyPorts],
	);

	return (
		<LiveSwitchboardShell
			navigation={navigation}
			knownPasskeys={loadedPasskeys}
			passkeyPorts={agentPasskeyPorts}
			{...(props.personLink === undefined ? {} : { personLink: props.personLink })}
		>
			<AgentPageLocation
				page="security"
				selection={null}
				listFilter={null}
				visibleItems={loadedPasskeys.map(({ id, label }) => ({
					itemKind: 'passkey',
					itemId: id,
					title: label,
				}))}
				availableCardKinds={
					navigation.showOrganizationAdmin
						? ['removePasskey', 'createWorkspace']
						: ['removePasskey']
				}
			/>
			<LiveSecurityView
				passkeyPorts={passkeyPorts}
				linkedAccountsPorts={props.linkedAccountsPorts}
				onPasskeysChanged={handlePasskeysChanged}
				refreshVersion={passkeyRefreshVersion}
			/>
		</LiveSwitchboardShell>
	);
}
