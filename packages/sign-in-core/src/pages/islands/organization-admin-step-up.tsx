/** @jsxImportSource react */
import {
	StepUpConfirmationDialog,
	StepUpConfirmationForm,
	type StepUpMethodView,
	type StepUpNoticeTone,
	type StepUpPendingMethod,
} from '@agent-collaboration/switchboard-auth-ui/ceremony';
import * as React from 'react';

import type { SecondFactorCode } from '#sign-in-core/pages/islands/organization-admin-calls';

import { passkeyNotCompletedWords } from './step-up-notices';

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
	/**
	 * The method shown first; by default the passkey where one is offered, else the app code. A
	 * caller that already tried the passkey opens on the app code.
	 */
	readonly initialMethod?: StepUpMethodView;
	/** An error already known when the confirmation opens, such as a passkey that did not complete. */
	readonly initialError?: string | null;
	readonly finish: (confirmed: boolean) => void;
}

/** What the person is told when a passkey confirmation did not complete. */

export { passkeyNotCompletedWords };

const failedWords: Readonly<Record<StepUpMethodView, string>> = {
	app: "That code wasn't accepted. Check the code and try again, or cancel.",
	recovery: "That code wasn't accepted. Check the code and try again, or cancel.",
	passkey: passkeyNotCompletedWords,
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
	const [error, setError] = React.useState<string | null>(props.initialError ?? null);
	const [errorTone, setErrorTone] = React.useState<StepUpNoticeTone>(
		props.initialError === passkeyNotCompletedWords ? 'warning' : 'destructive',
	);
	const [activeMethod, setActiveMethod] = React.useState<StepUpMethodView>(() => {
		const initial = props.initialMethod ?? (confirmPasskey === undefined ? 'app' : 'passkey');
		// A passkey is only ever shown while one is offered.
		return initial === 'passkey' && confirmPasskey === undefined ? 'app' : initial;
	});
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
		const failed = (words: string, tone: StepUpNoticeTone): void => {
			setVerifying(null);
			setError(words);
			setErrorTone(tone);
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
				failed(failedWords[method], method === 'passkey' ? 'warning' : 'destructive');
			},
			(): void => {
				if (!mounted.current) return;
				failed(unansweredWords, 'destructive');
			},
		);
	}

	const changeMethod = (method: StepUpMethodView): void => {
		setError(null);
		setActiveMethod(method);
	};

	if (props.presentation === 'dialog') {
		return (
			<StepUpConfirmationDialog
				{...(props.heading === undefined ? {} : { heading: props.heading })}
				{...(props.description === undefined ? {} : { description: props.description })}
				pendingMethod={verifying}
				errorMessage={error}
				noticeTone={errorTone}
				showPasskeyOption={confirmPasskey !== undefined}
				activeMethod={activeMethod}
				onActiveMethodChange={changeMethod}
				onConfirmPasskey={(): void => {
					// Shown only while `showPasskeyOption` says a passkey is offered.
					if (confirmPasskey !== undefined) confirmWith('passkey', confirmPasskey);
				}}
				onConfirmAppCode={(code): void => {
					confirmWith('app', () => props.verify({ factor: 'app', code }));
				}}
				onConfirmRecoveryCode={(code): void => {
					confirmWith('recovery', () => props.verify({ factor: 'recovery', code }));
				}}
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
			{...(props.heading === undefined ? {} : { heading: props.heading })}
			{...(props.description === undefined ? {} : { description: props.description })}
			pendingMethod={verifying}
			errorMessage={error}
			noticeTone={errorTone}
			showPasskeyOption={confirmPasskey !== undefined}
			activeMethod={activeMethod}
			onActiveMethodChange={changeMethod}
			onConfirmPasskey={(): void => {
				// Shown only while `showPasskeyOption` says a passkey is offered.
				if (confirmPasskey !== undefined) confirmWith('passkey', confirmPasskey);
			}}
			onConfirmAppCode={(code): void => {
				confirmWith('app', () => props.verify({ factor: 'app', code }));
			}}
			onConfirmRecoveryCode={(code): void => {
				confirmWith('recovery', () => props.verify({ factor: 'recovery', code }));
			}}
			showCancel
			onCancel={(): void => {
				props.finish(false);
			}}
		/>
	);
}
