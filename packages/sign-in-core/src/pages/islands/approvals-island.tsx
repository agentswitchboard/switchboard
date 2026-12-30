// Disable Zod's JIT before constructing any browser schema.
import '#sign-in-core/pages/islands/zod-without-jit';
import type { ReactElement } from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { verifySecondFactor } from '#sign-in-core/pages/islands/browser-second-factor';
import type { SessionApprovalFactors } from '#sign-in-core/pages/islands/live-session-approvals';
import { signedInPersonLink } from '#sign-in-core/pages/islands/live-switchboard-shell';
import {
	browserHasWebAuthn,
	confirmBrowserPasskey,
} from '#sign-in-core/pages/islands/passkey-step-up';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';
import { SignedInApprovals } from '#sign-in-core/pages/islands/signed-in-approvals';

import type { PendingMachineLoginReader } from './approval-list-queries';

// Module-level constants, so the factors the island hands down keep their identity.
const passkeyAndCodeFactors: SessionApprovalFactors = {
	verifySecondFactor,
	confirmPasskey: confirmBrowserPasskey,
};
const codeOnlyFactors: SessionApprovalFactors = { verifySecondFactor };

/**
 * The second factors `/approvals` offers its session decisions: a passkey only when the person has
 * one enrolled and this browser can use it; otherwise the app or recovery code alone, so the
 * decision goes straight to the code with no passkey attempt that can only fail.
 */
export function approvalsSessionFactors(
	navigation: SignedInNavigationState,
	webAuthnAvailable: boolean = browserHasWebAuthn(),
): SessionApprovalFactors {
	return navigation.hasEnrolledPasskey === true && webAuthnAvailable
		? passkeyAndCodeFactors
		: codeOnlyFactors;
}

export function renderApprovalsIsland(
	state: SignInIslandState,
	_documentEntry?: boolean,
	initialStepUpAnchorMs?: number,
	readPendingLogins?: PendingMachineLoginReader,
): ReactElement | null {
	if (state.kind !== 'signed-in-app' || state.navigation.page !== '/approvals') return null;
	return (
		<SignedInApprovals
			{...(initialStepUpAnchorMs === undefined ? {} : { initialStepUpAnchorMs })}
			navigation={state.navigation}
			{...(state.authOrigin === undefined ? {} : { authOrigin: state.authOrigin })}
			personLink={signedInPersonLink}
			sessionApprovalFactors={approvalsSessionFactors(state.navigation)}
			{...(readPendingLogins === undefined ? {} : { readPendingLogins })}
		/>
	);
}
