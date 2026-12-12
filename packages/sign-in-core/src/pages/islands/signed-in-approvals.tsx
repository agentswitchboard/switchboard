import { ApprovalsHomeView } from '@agent-collaboration/switchboard-auth-ui/approvals';
import * as React from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { AgentPageLocation } from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import type { SessionJoinApprovalPort } from '#sign-in-core/pages/islands/focused-approval-panel';
import { LiveApprovalsView } from '#sign-in-core/pages/islands/live-approvals-view';
import type { SessionApprovalFactors } from '#sign-in-core/pages/islands/live-session-approvals';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/live-switchboard-shell';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';

export function SignedInApprovals(props: {
	readonly navigation: SignedInNavigationState;
	readonly personLink?: PersonLinkCallPorts;
	readonly sessionApprovalFactors?: SessionApprovalFactors;
	readonly sessionJoinApprovalPort?: SessionJoinApprovalPort;
}): React.ReactElement {
	const { navigation } = props;
	const [centralWaitingCount, setCentralWaitingCount] = React.useState(0);
	return (
		<LiveSwitchboardShell
			navigation={navigation}
			centralWaitingCount={centralWaitingCount}
			{...(props.personLink === undefined ? {} : { personLink: props.personLink })}
		>
			{props.personLink !== undefined ? (
				<LiveApprovalsView
					canCreateWorkspace={navigation.showOrganizationAdmin}
					organizationId={navigation.activeOrganization.organizationId}
					organizationName={navigation.activeOrganization.organizationName}
					personLink={props.personLink}
					{...(props.sessionApprovalFactors === undefined
						? {}
						: { sessionApprovalFactors: props.sessionApprovalFactors })}
					pendingLogins={navigation.pendingDevices ?? []}
					onWaitingCountChange={setCentralWaitingCount}
					{...(navigation.focusedApprovalId === undefined
						? {}
						: { focusedApprovalId: navigation.focusedApprovalId })}
					{...(props.sessionJoinApprovalPort === undefined
						? {}
						: { sessionJoinApprovalPort: props.sessionJoinApprovalPort })}
				/>
			) : (
				<>
					<AgentPageLocation
						page="approvals"
						selection={null}
						listFilter={null}
						visibleItems={[]}
						availableCardKinds={
							navigation.showOrganizationAdmin
								? ['approvalDecision', 'createWorkspace']
								: ['approvalDecision']
						}
					/>
					<ApprovalsHomeView
						organizationName={navigation.activeOrganization.organizationName}
						canApproveMachines={navigation.showMachines === true}
						pendingLogins={navigation.pendingDevices ?? []}
						showCodeEntry={false}
					/>
				</>
			)}
		</LiveSwitchboardShell>
	);
}
