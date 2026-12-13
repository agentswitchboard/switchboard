import {
	ApprovalsHomeView,
	type ApprovalsViewMode,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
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
	const [viewMode, setViewMode] = React.useState<ApprovalsViewMode>('all');
	const [refreshSlot, setRefreshSlot] = React.useState<HTMLDivElement | null>(null);
	const switcher = (
		<div
			role="group"
			aria-label="Approvals view"
			className="flex gap-0.5 rounded-lg border border-wb-border bg-input p-0.5 text-xs"
		>
			{(['all', 'focus'] as const).map((mode) => (
				<button
					key={mode}
					type="button"
					aria-pressed={viewMode === mode}
					className={
						viewMode === mode
							? 'cursor-pointer rounded-md bg-elevated px-2.5 py-1 font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring'
							: 'cursor-pointer rounded-md px-2.5 py-1 text-faint-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'
					}
					onClick={() => setViewMode(mode)}
				>
					{mode === 'all' ? 'View all' : 'Focus'}
				</button>
			))}
		</div>
	);
	return (
		<LiveSwitchboardShell
			navigation={navigation}
			centralWaitingCount={centralWaitingCount}
			fullBleed={props.personLink !== undefined}
			topbarTitleSlot={props.personLink ? switcher : null}
			topbarRightSlot={props.personLink ? <div ref={setRefreshSlot} /> : null}
			{...(props.personLink === undefined ? {} : { personLink: props.personLink })}
		>
			{props.personLink !== undefined ? (
				<LiveApprovalsView
					viewMode={viewMode}
					phoneViewSwitch={switcher}
					refreshSlot={refreshSlot}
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
