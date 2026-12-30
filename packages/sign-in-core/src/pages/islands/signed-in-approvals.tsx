import { type ApprovalsViewMode } from '@agent-collaboration/switchboard-auth-ui/approvals';
import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import { Tabs, TabsList, TabsTrigger } from '@agent-collaboration/switchboard-ui/ui/tabs';
import { ListIcon, SquareIcon } from 'lucide-react';
import { Suspense, useContext, useMemo, useState, type ReactElement } from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { AgentPageLocation } from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import type { SessionJoinApprovalPort } from '#sign-in-core/pages/islands/focused-approval-panel';
import { LiveApprovalsView } from '#sign-in-core/pages/islands/live-approvals-view';
import type { SessionApprovalFactors } from '#sign-in-core/pages/islands/live-session-approvals';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/live-switchboard-shell';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';

import type { PendingMachineLoginReader } from './approval-list-queries';
import { RouteTransitionSkeleton } from './route-transition-skeleton';
import { SessionContext } from './signed-in-session';

const ApprovalsHomeView = lazyChunk(async () => ({
	default: (await import('@agent-collaboration/switchboard-auth-ui/approvals')).ApprovalsHomeView,
}));
export function SignedInApprovals(props: {
	readonly initialStepUpAnchorMs?: number;
	readonly authOrigin?: string;
	readonly navigation: SignedInNavigationState;
	readonly personLink?: PersonLinkCallPorts;
	readonly readPendingLogins?: PendingMachineLoginReader;
	readonly sessionApprovalFactors?: SessionApprovalFactors;
	readonly sessionJoinApprovalPort?: SessionJoinApprovalPort;
}): ReactElement {
	const { navigation } = props;
	const session = useContext(SessionContext);
	const readPendingLogins =
		props.readPendingLogins ??
		(navigation.showMachines === true ? session?.readPendingLogins : undefined);
	const [viewMode, setViewMode] = useState<ApprovalsViewMode>('all');
	const [refreshSlot, setRefreshSlot] = useState<HTMLDivElement | null>(null);
	const [phoneRefreshSlot, setPhoneRefreshSlot] = useState<HTMLDivElement | null>(null);
	const phoneRefreshSlotHost = useMemo(
		() => <div ref={setPhoneRefreshSlot} className="contents" />,
		[],
	);
	const refreshSlotHost = useMemo(() => <div ref={setRefreshSlot} />, []);
	const { accountEmail, personId } = navigation;
	const viewer = useMemo(
		() =>
			personId === undefined || accountEmail === undefined
				? undefined
				: { personId, displayName: accountEmail.split('@')[0] || accountEmail },
		[personId, accountEmail],
	);
	const switcher = useMemo(
		() => (
			<Tabs
				value={viewMode}
				onValueChange={(value): void => {
					if (value === 'all' || value === 'focus') setViewMode(value);
				}}
			>
				<TabsList aria-label="Approvals view" layout="fit">
					<TabsTrigger phoneHitbox size="sm" value="all">
						<ListIcon className="size-3.5" aria-hidden="true" />
						<span>View all</span>
					</TabsTrigger>
					<TabsTrigger phoneHitbox size="sm" value="focus">
						<SquareIcon className="size-3.5" aria-hidden="true" />
						<span>Single card</span>
					</TabsTrigger>
				</TabsList>
			</Tabs>
		),
		[viewMode],
	);
	return (
		<LiveSwitchboardShell
			navigation={navigation}
			fullBleed={props.personLink !== undefined}
			topbarTitleSlot={props.personLink ? switcher : null}
			phoneTopbarRightSlot={props.personLink ? phoneRefreshSlotHost : null}
			topbarRightSlot={props.personLink ? refreshSlotHost : null}
			{...(props.personLink === undefined ? {} : { personLink: props.personLink })}
		>
			{props.personLink !== undefined ? (
				<LiveApprovalsView
					{...(props.initialStepUpAnchorMs === undefined
						? {}
						: { initialStepUpAnchorMs: props.initialStepUpAnchorMs })}
					{...(navigation.approvalStepUpRemainingMs === undefined
						? {}
						: { initialStepUpRemainingMs: navigation.approvalStepUpRemainingMs })}
					viewMode={viewMode}
					phoneViewSwitch={switcher}
					refreshSlot={refreshSlot}
					phoneRefreshSlot={phoneRefreshSlot}
					canCreateWorkspace={navigation.showOrganizationAdmin}
					organizationId={navigation.activeOrganization.organizationId}
					organizationName={navigation.activeOrganization.organizationName}
					personLink={props.personLink}
					{...(viewer === undefined ? {} : { viewer })}
					{...(props.sessionApprovalFactors === undefined
						? {}
						: { sessionApprovalFactors: props.sessionApprovalFactors })}
					pendingLogins={navigation.pendingDevices ?? []}
					{...(readPendingLogins === undefined ? {} : { readPendingLogins })}
					{...(props.authOrigin === undefined ? {} : { deviceHref: props.authOrigin + '/device' })}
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
					<ChunkErrorBoundary onRetry={ApprovalsHomeView.retry}>
						<Suspense fallback={<RouteTransitionSkeleton label="Loading approvals…" />}>
							<ApprovalsHomeView
								organizationName={navigation.activeOrganization.organizationName}
								canApproveMachines={navigation.showMachines === true}
								pendingLogins={navigation.pendingDevices ?? []}
								{...(props.authOrigin === undefined
									? {}
									: { deviceHref: props.authOrigin + '/device' })}
								showCodeEntry={false}
							/>
						</Suspense>
					</ChunkErrorBoundary>
				</>
			)}
		</LiveSwitchboardShell>
	);
}
