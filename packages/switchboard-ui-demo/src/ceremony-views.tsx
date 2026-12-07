import {
	CliContinuationView,
	CreateOrganizationView,
	FactorSetupView,
	SignInCardView,
} from '@agent-collaboration/switchboard-auth-ui';
import { toast } from '@agent-collaboration/switchboard-ui';
import type { ReactElement } from 'react';

import { DEMO_VIEWER } from './prototype-state';
import type { PrototypeFlow, PrototypeState } from './prototype-state';

export function CeremonyViews(props: {
	readonly state: PrototypeState;
	readonly onNavigateFlow: (flow: PrototypeFlow) => void;
	readonly onFactorEnrolled: () => void;
	readonly onFactorTabChange: (tab: 'passkey' | 'totp') => void;
	readonly onOrganizationCreated: (cleanName: string) => void;
}): ReactElement {
	const { state } = props;
	const isPhone = state.viewport === 'phone';
	const totpUri = `otpauth://totp/Switchboard:${DEMO_VIEWER.email}?secret=JBSWY3DPEHPK3PXP&issuer=Switchboard`;

	if (state.flow === 'signin') {
		return (
			<SignInCardView
				isPhone={isPhone}
				onPasskeySignIn={(): void => {
					props.onFactorEnrolled();
					toast.success('Signed in with Passkey');
					props.onNavigateFlow('app');
				}}
				onGitHubSignIn={(): void => {
					props.onNavigateFlow('firstrun');
				}}
				onGoogleSignIn={(): void => {
					props.onNavigateFlow('firstrun');
				}}
			/>
		);
	}

	if (state.flow === 'cli') {
		return (
			<CliContinuationView
				cliLabel="codex-router CLI"
				accountEmail={DEMO_VIEWER.email}
				organizationName={state.organizationName}
				isPhone={isPhone}
				onContinueToCli={(): void => {
					toast.success('Session returned to codex-router CLI');
				}}
				onOpenInBrowser={(): void => {
					props.onNavigateFlow('app');
				}}
			/>
		);
	}

	if (state.flow === 'firstrun') {
		return (
			<CreateOrganizationView
				initialName={state.organizationName}
				isPhone={isPhone}
				onSubmit={({ name }): void => {
					props.onOrganizationCreated(name);
					toast.success(`Organization "${name}" created`);
					props.onNavigateFlow('app');
				}}
			/>
		);
	}

	return (
		<FactorSetupView
			activeTab={state.factorTab}
			onTabChange={props.onFactorTabChange}
			totpUri={totpUri}
			setupKey="JBSW Y3DP EHPK 3PXP"
			isPhone={isPhone}
			onAddPasskey={(): void => {
				props.onFactorEnrolled();
				toast.success('Passkey added');
				props.onNavigateFlow('app');
			}}
			onVerifyTotp={(): void => {
				props.onFactorEnrolled();
				toast.success('Authenticator app enabled');
				props.onNavigateFlow('app');
			}}
			onCopySetupKey={(): void => {
				toast.success('Setup key copied');
			}}
			onDismiss={(): void => {
				props.onNavigateFlow('app');
			}}
		/>
	);
}
