/** @jsxImportSource react */
import {
	StepUpConfirmationForm,
	type StepUpPendingMethod,
} from '@agent-collaboration/switchboard-auth-ui/ceremony';
import * as React from 'react';

import type { SecondFactorCode } from '#sign-in-core/pages/islands/organization-admin-calls';

type StepUpMethod = Exclude<StepUpPendingMethod, null>;

export interface StepUpConfirmationProps {
	readonly verify: (factor: SecondFactorCode) => Promise<boolean>;
	/** Offered first when the browser can confirm with a passkey. */
	readonly confirmPasskey?: () => Promise<boolean>;
	readonly heading?: string;
	readonly description?: string;
	readonly finish: (confirmed: boolean) => void;
}

const failedWords: Readonly<Record<StepUpMethod, string>> = {
	app: "That code wasn't accepted. Check the code and try again, or cancel.",
	recovery: "That code wasn't accepted. Check the code and try again, or cancel.",
	passkey: "Passkey confirmation didn't complete. Try again, use a code, or cancel.",
};

/**
 * Sign-in's own confirmation before central or sign-in retries a change: a passkey where offered,
 * an app code, or a recovery code, with pending and inline error feedback.
 */
export function StepUpConfirmation(props: StepUpConfirmationProps): React.ReactElement {
	const [verifying, setVerifying] = React.useState<StepUpPendingMethod>(null);
	const [error, setError] = React.useState<string | null>(null);
	const mounted = React.useRef(true);

	React.useEffect(() => {
		mounted.current = true;
		return (): void => {
			mounted.current = false;
		};
	}, []);

	function confirmWith(method: StepUpMethod, confirmation: () => Promise<boolean>): void {
		if (verifying !== null) return;
		setError(null);
		setVerifying(method);
		void confirmation().then(
			(confirmed): void => {
				if (!mounted.current) return;
				if (confirmed) {
					props.finish(true);
					return;
				}
				setVerifying(null);
				setError(failedWords[method]);
			},
			(): void => {
				if (!mounted.current) return;
				setVerifying(null);
				setError("Couldn't confirm right now. Try again, or cancel.");
			},
		);
	}

	const { confirmPasskey } = props;
	return (
		<StepUpConfirmationForm
			{...(props.heading === undefined ? {} : { heading: props.heading })}
			{...(props.description === undefined ? {} : { description: props.description })}
			pendingMethod={verifying}
			errorMessage={error}
			showPasskeyOption={confirmPasskey !== undefined}
			showCancel
			{...(confirmPasskey === undefined
				? {}
				: {
						onConfirmPasskey: (): void => {
							confirmWith('passkey', confirmPasskey);
						},
					})}
			onConfirmAppCode={(code): void => {
				confirmWith('app', () => props.verify({ factor: 'app', code }));
			}}
			onConfirmRecoveryCode={(code): void => {
				confirmWith('recovery', () => props.verify({ factor: 'recovery', code }));
			}}
			onCancel={(): void => {
				props.finish(false);
			}}
		/>
	);
}
