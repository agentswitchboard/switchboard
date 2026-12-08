// Disable Zod's JIT before constructing any browser schema.
import '#sign-in-core/pages/islands/zod-without-jit';
import type { ReactElement } from 'react';

import { personLinkCallPorts } from '#sign-in-core/pages/islands/browser-person-link-ports';
import { verifySecondFactor } from '#sign-in-core/pages/islands/browser-second-factor';
import { mountPageIslands } from '#sign-in-core/pages/islands/mount-page-islands';
import { confirmBrowserPasskey } from '#sign-in-core/pages/islands/passkey-step-up';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';
import { SignedInApprovals } from '#sign-in-core/pages/islands/signed-in-approvals';

const sessionApprovalFactors = { verifySecondFactor, confirmPasskey: confirmBrowserPasskey };

export function renderApprovalsIsland(state: SignInIslandState): ReactElement | null {
	if (state.kind !== 'signed-in-navigation' || state.navigation.page !== '/approvals') return null;
	return (
		<SignedInApprovals
			navigation={state.navigation}
			personLink={personLinkCallPorts}
			sessionApprovalFactors={sessionApprovalFactors}
		/>
	);
}

export { unmountPageIslands as unmountSignInIslands } from '#sign-in-core/pages/islands/mount-page-islands';

export function mountSignInIslands(page: Document): void {
	mountPageIslands(page, renderApprovalsIsland);
}
