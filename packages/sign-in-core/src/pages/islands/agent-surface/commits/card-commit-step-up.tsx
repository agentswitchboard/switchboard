import type { ReactElement } from 'react';

import type {
	ConfirmSecondFactor,
	SecondFactorCode,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { StepUpConfirmation } from '#sign-in-core/pages/islands/organization-admin-step-up';

/** @jsxImportSource react */
import { useConfirmationQueue } from '../../island-subscriptions';

export interface CardCommitStepUp {
	/** Handed to a commit port: asks the person to confirm, true once sign-in accepted it. */
	readonly confirmSecondFactor: ConfirmSecondFactor;
	/** The step-up dialog while a confirmation is waiting, else null; the host renders it. */
	readonly stepUpDialog: ReactElement | null;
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
	const {
		shown: stepUpShown,
		request: confirmSecondFactor,
		finish: finishConfirmation,
	} = useConfirmationQueue();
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
