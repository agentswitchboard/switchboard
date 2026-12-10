/** @jsxImportSource react */
import {
	StepUpConfirmationDialog,
	StepUpConfirmationForm,
	type StepUpMethodView,
	type StepUpPendingMethod,
} from '@agent-collaboration/switchboard-auth-ui/ceremony';
import * as React from 'react';

import type { SecondFactorCode } from '#sign-in-core/pages/islands/organization-admin-calls';

export interface StepUpConfirmationProps {
	readonly verify: (factor: SecondFactorCode) => Promise<boolean>;
	/** Offered first when the browser can confirm with a passkey. */
	readonly confirmPasskey?: () => Promise<boolean>;
	readonly heading?: string;
	readonly description?: string;
	/**
	 * `inline` (the default) sits in the page or sheet that asked; `dialog` opens a compact modal
	 * over the page, and dismissing it declines.
	 */
	readonly presentation?: 'inline' | 'dialog';
	readonly finish: (confirmed: boolean) => void;
}

const failedWords: Readonly<Record<StepUpMethodView, string>> = {
	app: "That code wasn't accepted. Check the code and try again, or cancel.",
	recovery: "That code wasn't accepted. Check the code and try again, or cancel.",
	passkey: "Passkey confirmation didn't complete. Try again, use a code, or cancel.",
};

const unansweredWords = "Couldn't confirm right now. Try again, or cancel.";

/**
 * Sign-in's own confirmation before central or sign-in retries a change: a passkey where offered,
 * an app code, or a recovery code, with pending and inline error feedback. A passkey that does not
 * complete moves straight to the app code, its error still shown.
 */
export function StepUpConfirmation(props: StepUpConfirmationProps): React.ReactElement {
	const { confirmPasskey } = props;
	const [verifying, setVerifying] = React.useState<StepUpPendingMethod>(null);
	const [error, setError] = React.useState<string | null>(null);
	const [activeMethod, setActiveMethod] = React.useState<StepUpMethodView>(
		confirmPasskey === undefined ? 'app' : 'passkey',
	);
	const mounted = React.useRef(true);

	React.useEffect(() => {
		mounted.current = true;
		return (): void => {
			mounted.current = false;
		};
	}, []);

	function confirmWith(method: StepUpMethodView, confirmation: () => Promise<boolean>): void {
		if (verifying !== null) return;
		setError(null);
		setVerifying(method);
		const failed = (words: string): void => {
			setVerifying(null);
			setError(words);
			// A passkey that did not complete leaves the person one step from a code.
			if (method === 'passkey') setActiveMethod('app');
		};
		void confirmation().then(
			(confirmed): void => {
				if (!mounted.current) return;
				if (confirmed) {
					props.finish(true);
					return;
				}
				failed(failedWords[method]);
			},
			(): void => {
				if (!mounted.current) return;
				failed(unansweredWords);
			},
		);
	}

	const formProps = {
		...(props.heading === undefined ? {} : { heading: props.heading }),
		...(props.description === undefined ? {} : { description: props.description }),
		pendingMethod: verifying,
		errorMessage: error,
		showPasskeyOption: confirmPasskey !== undefined,
		activeMethod,
		onActiveMethodChange: (method: StepUpMethodView): void => {
			setError(null);
			setActiveMethod(method);
		},
		...(confirmPasskey === undefined
			? {}
			: {
					onConfirmPasskey: (): void => {
						confirmWith('passkey', confirmPasskey);
					},
				}),
		onConfirmAppCode: (code: string): void => {
			confirmWith('app', () => props.verify({ factor: 'app', code }));
		},
		onConfirmRecoveryCode: (code: string): void => {
			confirmWith('recovery', () => props.verify({ factor: 'recovery', code }));
		},
	};

	if (props.presentation === 'dialog') {
		return (
			<StepUpConfirmationDialog
				{...formProps}
				open
				showCancel
				onOpenChange={(open): void => {
					if (!open && verifying === null) props.finish(false);
				}}
			/>
		);
	}
	return (
		<StepUpConfirmationForm
			{...formProps}
			showCancel
			onCancel={(): void => {
				props.finish(false);
			}}
		/>
	);
}
