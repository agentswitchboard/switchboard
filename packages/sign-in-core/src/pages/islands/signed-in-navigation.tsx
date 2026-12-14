import type { ReactNode, ReactElement } from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import type { SessionJoinApprovalPort } from '#sign-in-core/pages/islands/focused-approval-panel';
import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import type { PasskeyManagementPorts } from '#sign-in-core/pages/islands/live-security-view';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/live-switchboard-shell';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import { SignedInApprovals } from '#sign-in-core/pages/islands/signed-in-approvals';
import { SignedInSecurity } from '#sign-in-core/pages/islands/signed-in-security';

export {
	LiveSecurityView,
	type PasskeyManagementPorts,
	type PasskeyMutationResult,
} from '#sign-in-core/pages/islands/live-security-view';
export { LiveSwitchboardShell };

export function SignedInNavigation(props: {
	readonly navigation: SignedInNavigationState;
	readonly passkeyPorts: PasskeyManagementPorts;
	readonly people: ReactNode;
	readonly linkedAccountsPorts: LinkedAccountsPorts;
	/** Central's person link; `/approvals` lists and decides central's approvals over it. */
	readonly personLink?: PersonLinkCallPorts;
	/** Central's durable `session_join` approvals (D118), once migration 0028's transport is wired. */
	readonly sessionJoinApprovalPort?: SessionJoinApprovalPort;
}): ReactElement {
	if (props.navigation.page === '/approvals') return <SignedInApprovals {...props} />;
	if (props.navigation.page === '/me') return <SignedInSecurity {...props} />;
	return <LiveSwitchboardShell navigation={props.navigation}>{props.people}</LiveSwitchboardShell>;
}
