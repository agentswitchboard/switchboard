/** @jsxImportSource react */
import * as React from 'react';

import type {
	ConfirmSecondFactor,
	SecondFactorCode,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { StepUpConfirmation } from '#sign-in-core/pages/islands/organization-admin-step-up';

export interface CardCommitStepUp {
	/** Handed to a commit port: asks the person to confirm, true once sign-in accepted it. */
	readonly confirmSecondFactor: ConfirmSecondFactor;
	/** The step-up dialog while a confirmation is waiting, else null; the host renders it. */
	readonly stepUpDialog: React.ReactElement | null;
}

/**
 * The person's own second-factor confirmation for a card commit from any page, in the
 * `StepUpConfirmationDialog` (PR #91). Only the person can satisfy it: the commit port waits on
 * the returned promise, and leaving the page declines it so no retry is sent.
 */
export function useCardCommitStepUp(props: {
	readonly verify: (factor: SecondFactorCode) => Promise<boolean>;
	/** Offered first when the browser can confirm with a passkey. */
	readonly confirmPasskey?: () => Promise<boolean>;
}): CardCommitStepUp {
	const pendingConfirmations = React.useRef<((confirmed: boolean) => void)[]>([]);
	const mounted = React.useRef(true);
	const [stepUpShown, setStepUpShown] = React.useState(false);

	React.useEffect(() => {
		mounted.current = true;
		const waiting = pendingConfirmations.current;
		return (): void => {
			mounted.current = false;
			for (const resolve of waiting.splice(0)) resolve(false);
		};
	}, []);

	const confirmSecondFactor = React.useCallback((): Promise<boolean> => {
		if (!mounted.current) return Promise.resolve(false);
		return new Promise<boolean>((resolve): void => {
			pendingConfirmations.current.push(resolve);
			setStepUpShown(true);
		});
	}, []);

	const finishConfirmation = React.useCallback((confirmed: boolean): void => {
		const toSettle = pendingConfirmations.current.splice(0);
		setStepUpShown(false);
		for (const resolve of toSettle) resolve(confirmed);
	}, []);

	const stepUpDialog = stepUpShown ? (
		<StepUpConfirmation
			presentation="dialog"
			heading="Confirm workspace creation"
			description="Confirm it’s you before Switchboard makes this change."
			verify={props.verify}
			{...(props.confirmPasskey === undefined ? {} : { confirmPasskey: props.confirmPasskey })}
			finish={finishConfirmation}
		/>
	) : null;
	return { confirmSecondFactor, stepUpDialog };
}
