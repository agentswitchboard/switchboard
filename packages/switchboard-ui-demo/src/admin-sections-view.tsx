import {
	PeoplePanel,
	SecurityPanel,
	WorkspacesPanel,
} from '@agent-collaboration/switchboard-auth-ui';
import { toast } from '@agent-collaboration/switchboard-ui';
import type { ReactElement } from 'react';

import type { PasskeyFixture, PrototypeState } from './prototype-state';

export function WorkspacesSectionView(props: {
	readonly state: PrototypeState;
	readonly onOpenCreateWorkspaceSheet: () => void;
}): ReactElement {
	return (
		<WorkspacesPanel
			workspaces={props.state.workspaces}
			audit={props.state.audit}
			onNewWorkspace={props.onOpenCreateWorkspaceSheet}
			onCopyWorkspaceId={(workspaceId): void => {
				toast.success(`Copied ${workspaceId}`);
			}}
		/>
	);
}

export function PeopleSectionView(props: { readonly passkeyCount: number }): ReactElement {
	return (
		<PeoplePanel
			members={[
				{
					id: 'person-shravan',
					name: 'Shravan',
					email: 'shravan@agentswitchboard.dev',
					roleLabel: 'Owner',
					statusLabel: 'Active',
					securitySummary: `${String(props.passkeyCount)} passkeys`,
				},
			]}
		/>
	);
}

export function SecuritySectionView(props: {
	readonly isPhone: boolean;
	readonly passkeys: readonly PasskeyFixture[];
	readonly onOpenFactorSetup: (tab: 'passkey' | 'totp') => void;
	readonly onRequestRemovePasskey: (passkey: PasskeyFixture) => void;
}): ReactElement {
	return (
		<SecurityPanel
			isPhone={props.isPhone}
			passkeys={props.passkeys}
			onAddPasskey={(): void => {
				props.onOpenFactorSetup('passkey');
			}}
			onRemovePasskey={props.onRequestRemovePasskey}
			onSetupTotp={(): void => {
				props.onOpenFactorSetup('totp');
			}}
			onRegenerateRecoveryCodes={(): void => {
				toast.success('Recovery codes regenerated');
			}}
		/>
	);
}
