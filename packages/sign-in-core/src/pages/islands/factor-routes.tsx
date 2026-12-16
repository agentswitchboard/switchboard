/** @jsxImportSource react */
import {
	FactorRefusalView,
	FactorSetupView,
	RecoveryCodesView,
} from '@agent-collaboration/switchboard-auth-ui/ceremony';
import { buttonVariants, toast } from '@agent-collaboration/switchboard-ui';
import { ArrowLeftIcon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';

type FactorEnrollmentState = Extract<SignInIslandState, { readonly kind: 'factor-enrollment' }>;
type RecoveryCodesState = Extract<SignInIslandState, { readonly kind: 'recovery-codes' }>;
type FactorRefusalState = Extract<SignInIslandState, { readonly kind: 'factor-refusal' }>;

export function FactorEnrollmentRouteView(props: {
	readonly state: FactorEnrollmentState;
	readonly onVerifyAppCode: (code: string) => Promise<boolean>;
}): ReactElement {
	const { state } = props;
	const [verifying, setVerifying] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function handleVerify(code: string): Promise<void> {
		if (verifying) return;
		setVerifying(true);
		setError(null);
		try {
			const ok = await props.onVerifyAppCode(code);
			if (!ok) {
				setError('Invalid code');
				toast.error('Invalid code');
				return;
			}
			location.assign(state.ownerReadyLocation);
		} catch {
			setError('Verification failed. Try again.');
		} finally {
			setVerifying(false);
		}
	}

	return (
		<FactorSetupView
			activeTab="totp"
			onTabChange={(): void => undefined}
			totpUri={state.totpURI}
			setupKey={state.secret}
			backupCodes={state.backupCodes}
			totpPending={verifying}
			errorMessage={error}
			onAddPasskey={(): void => undefined}
			onVerifyTotp={(code): void => {
				void handleVerify(code);
			}}
			onCopySetupKey={(key): void => {
				void navigator.clipboard?.writeText(key);
				toast.success('Setup key copied');
			}}
			footer={
				<div className="flex flex-col">
					<a
						href={state.ownerReadyLocation}
						className={buttonVariants({ variant: 'secondary', size: 'lg' })}
					>
						<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
						<span>Back to your sign-in</span>
					</a>
				</div>
			}
		/>
	);
}

export function RecoveryCodesRouteView(props: {
	readonly state: RecoveryCodesState;
}): ReactElement {
	return (
		<RecoveryCodesView
			codes={props.state.codes}
			onContinue={(): void => {
				location.assign(props.state.ownerReadyLocation);
			}}
			onCopy={(): void => {
				toast.success('Recovery codes copied');
			}}
		/>
	);
}

export function FactorRefusalRouteView(props: {
	readonly state: FactorRefusalState;
}): ReactElement {
	return (
		<FactorRefusalView
			reason={props.state.reason}
			ownerReadyLocation={props.state.ownerReadyLocation}
			fleetContinuation={props.state.resumeProfile === 'fleet'}
		/>
	);
}
