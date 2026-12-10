import {
	MachineLoginApprovalCard,
	ProviderApprovalCard,
	ProviderQuestionCard,
	SessionJoinApprovalCard,
	type OptionEffect,
	type ProviderQuestionAnswers,
} from '@agent-collaboration/switchboard-auth-ui';
import {
	ApprovalInboxFilters,
	SessionActionApprovalCard,
	type SessionActionApprovalDecision,
	useDecidedApprovalGrace,
	type M2ApprovalsStatusFilter,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import { Badge, Card } from '@agent-collaboration/switchboard-ui';
import { useMemo, useState, type ReactElement } from 'react';

import { DEMO_VIEWER, type PrototypeState } from './prototype-state';
import {
	StepUpButtonTransitionCard,
	type StepUpButtonTransitionCardProps,
} from './step-up-button-transition-card';

export interface ApprovalsInboxViewProps {
	readonly state: PrototypeState;
	readonly filterQuery: string;
	readonly decidedGraceMs?: number;
	readonly collapseDelayMs?: number;
	readonly onOpenFactorSetup: (tab: 'passkey' | 'totp') => void;
	readonly onSelectApprovalOption: (
		requestId: string,
		optionId: number,
		effect: OptionEffect,
	) => void;
	readonly onSubmitQuestion: (requestId: string, values: ProviderQuestionAnswers) => void;
	readonly onDeclineQuestion: (requestId: string) => void;
	readonly onAbortQuestion: (requestId: string) => void;
	/** `inline-card` / `dialog` styles: a decision asks for its step-up outside the card. */
	readonly onDecideSessionAction: (
		requestId: string,
		decision: SessionActionApprovalDecision,
	) => void;
	/** `button-card` / `button-dialog` styles: the card confirmed the decision itself. */
	readonly onSettleSessionAction: StepUpButtonTransitionCardProps['onSettle'];
	readonly onDecideSessionJoin: (requestId: string, decision: 'approved' | 'declined') => void;
	readonly onToggleDeviceWorkspace: (workspaceId: string, checked: boolean) => void;
	readonly onDecideDevice: (decision: 'approved' | 'denied') => void;
}

export function ApprovalsInboxView(props: ApprovalsInboxViewProps): ReactElement {
	const { state, filterQuery } = props;
	const [activeStatus, setActiveStatus] = useState<M2ApprovalsStatusFilter>('waiting');
	const [activeWorkspace, setActiveWorkspace] = useState('all');
	const sessionJoin = state.sessionJoinApproval;
	const deviceRequest = useMemo(
		() => ({
			requestId: state.deviceApproval.userCode,
			status: state.deviceApproval.status,
		}),
		[state.deviceApproval.userCode, state.deviceApproval.status],
	);
	const requests = useMemo(
		() => [sessionJoin, ...state.sessionActionApprovals, ...state.approvalRequests, deviceRequest],
		[sessionJoin, state.sessionActionApprovals, state.approvalRequests, deviceRequest],
	);
	const grace = useDecidedApprovalGrace({
		requests,
		viewingWaiting: activeStatus === 'waiting',
		...(props.decidedGraceMs === undefined ? {} : { decidedGraceMs: props.decidedGraceMs }),
	});
	const waitingCount = requests.filter(grace.isWaiting).length;
	const matchesStatus = (request: (typeof requests)[number]): boolean =>
		activeStatus === 'all' || (activeStatus === 'waiting') === grace.isWaiting(request);
	const matchesWorkspace = (workspaceId: string | undefined): boolean =>
		activeWorkspace === 'all' || activeWorkspace === workspaceId;

	const normalizedQuery = filterQuery.trim().toLowerCase();
	const filteredRequests = state.approvalRequests.filter((req) => {
		if (!matchesStatus(req) || !matchesWorkspace(req.workspaceId)) return false;
		if (normalizedQuery.length === 0) return true;
		const machineText = req.machineId ?? '';
		const haystack =
			req.kind === 'providerApproval'
				? `${req.requestId} ${req.workspace} ${machineText} ${req.offer.title} ${req.offer.description ?? ''} ${req.offer.subject ?? ''}`
				: `${req.requestId} ${req.workspace} ${machineText} ${req.offer.prompt}`;
		return haystack.toLowerCase().includes(normalizedQuery);
	});
	const sessionActions = state.sessionActionApprovals.filter(
		(request) =>
			matchesStatus(request) &&
			matchesWorkspace(request.workspaceId) &&
			[
				request.subject.kind === 'sessionAdmission' ? 'session admission' : 'session full access',
				request.requestId,
				request.workspace,
				request.machineLabel,
				JSON.stringify(request.subject),
			]
				.join(' ')
				.toLowerCase()
				.includes(normalizedQuery),
	);
	const showSessionJoin =
		matchesStatus(sessionJoin) &&
		matchesWorkspace(sessionJoin.workspaceId) &&
		`session admission direct cli join ${sessionJoin.requestId} ${sessionJoin.sessionId} ${sessionJoin.harness} ${sessionJoin.machineLabel} ${sessionJoin.workspaceName}`
			.toLowerCase()
			.includes(normalizedQuery);
	const deviceWorkspaces = state.workspaces.filter((workspace) => {
		const membership = workspace.members.find((member) => member.personId === DEMO_VIEWER.personId);
		return membership?.role === 'workspace_manager' || membership?.role === 'workspace_operator';
	});
	const selectedWorkspaceIds = state.deviceApproval.selectedWorkspaceIds.filter((id) =>
		deviceWorkspaces.some((workspace) => workspace.id === id),
	);
	const showDeviceApproval =
		matchesStatus(deviceRequest) &&
		(activeWorkspace === 'all' || selectedWorkspaceIds.includes(activeWorkspace)) &&
		(normalizedQuery.length === 0 ||
			`machine login ${state.deviceApproval.machineLabel} ${state.deviceApproval.userCode} ${deviceWorkspaces.map((ws) => ws.name).join(' ')}`
				.toLowerCase()
				.includes(normalizedQuery));
	const workspaceCounts = new Map<string, number>();
	for (const workspaceId of [
		sessionJoin.workspaceId,
		...state.sessionActionApprovals.map((request) => request.workspaceId),
		...state.approvalRequests.map((request) => request.workspaceId),
		...selectedWorkspaceIds,
	]) {
		if (workspaceId !== undefined)
			workspaceCounts.set(workspaceId, (workspaceCounts.get(workspaceId) ?? 0) + 1);
	}

	const matchingCount =
		filteredRequests.length +
		sessionActions.length +
		Number(showDeviceApproval) +
		Number(showSessionJoin);

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center gap-2.5">
				<h2 className="text-xl font-semibold tracking-tight text-foreground">Approvals</h2>
				{normalizedQuery.length > 0 ? (
					<Badge variant="neutral">{matchingCount} matching</Badge>
				) : null}
			</div>

			<ApprovalInboxFilters
				status={activeStatus}
				counts={{
					waiting: waitingCount,
					terminal: requests.length - waitingCount,
					all: requests.length,
				}}
				workspace={activeWorkspace}
				workspaces={state.workspaces.map((workspace) => ({
					value: workspace.id,
					label: workspace.name,
					count: workspaceCounts.get(workspace.id) ?? 0,
				}))}
				onStatusChange={setActiveStatus}
				onWorkspaceChange={setActiveWorkspace}
			>
				<div className="flex flex-col gap-4">
					{sessionActions.map((request) =>
						state.stepUpStyle === 'button-card' || state.stepUpStyle === 'button-dialog' ? (
							// Mounted through settlement, so its confirmation pop and collapse play.
							<StepUpButtonTransitionCard
								key={request.requestId}
								request={request}
								{...grace.detailsFor(request)}
								collapseDelayMs={props.collapseDelayMs}
								passkeyBehavior={state.passkeyBehavior}
								fallbackMode={state.stepUpStyle === 'button-dialog' ? 'dialog' : 'card'}
								onSelectWorkspace={setActiveWorkspace}
								onSettle={props.onSettleSessionAction}
							/>
						) : (
							<SessionActionApprovalCard
								key={request.requestId}
								request={request}
								{...grace.detailsFor(request)}
								collapseDelayMs={props.collapseDelayMs}
								onSelectWorkspace={setActiveWorkspace}
								onDecide={props.onDecideSessionAction}
							/>
						),
					)}
					{showSessionJoin ? (
						<SessionJoinApprovalCard
							request={sessionJoin}
							{...grace.detailsFor(sessionJoin)}
							collapseDelayMs={props.collapseDelayMs}
							onSelectWorkspace={setActiveWorkspace}
							{...(state.sessionJoinDecidedAt === undefined
								? {}
								: { decidedAt: state.sessionJoinDecidedAt })}
							onApprove={(requestId): void => props.onDecideSessionJoin(requestId, 'approved')}
							onDecline={(requestId): void => props.onDecideSessionJoin(requestId, 'declined')}
						/>
					) : null}

					{filteredRequests.map((req) => {
						if (req.kind === 'providerApproval') {
							return (
								<ProviderApprovalCard
									key={req.requestId}
									request={req}
									{...grace.detailsFor(req)}
									collapseDelayMs={props.collapseDelayMs}
									onSelectWorkspace={setActiveWorkspace}
									onSelectOption={props.onSelectApprovalOption}
								/>
							);
						}
						return (
							<ProviderQuestionCard
								key={req.requestId}
								request={req}
								{...grace.detailsFor(req)}
								collapseDelayMs={props.collapseDelayMs}
								onSelectWorkspace={setActiveWorkspace}
								onSubmit={props.onSubmitQuestion}
								onDecline={props.onDeclineQuestion}
								onAbort={props.onAbortQuestion}
							/>
						);
					})}

					{showDeviceApproval ? (
						<MachineLoginApprovalCard
							userCode={state.deviceApproval.userCode}
							{...grace.detailsFor(deviceRequest)}
							collapseDelayMs={props.collapseDelayMs}
							machineLabel={state.deviceApproval.machineLabel}
							status={state.deviceApproval.status}
							organizationName={state.organizationName}
							workspaces={deviceWorkspaces}
							selectedWorkspaceIds={selectedWorkspaceIds}
							approveDisabled={selectedWorkspaceIds.length === 0}
							factorNote={state.hasFactor ? 'Passkey verified' : '2FA required on approve'}
							onToggleWorkspace={props.onToggleDeviceWorkspace}
							onApprove={(): void => {
								if (!state.hasFactor) {
									props.onOpenFactorSetup('passkey');
									return;
								}
								props.onDecideDevice('approved');
							}}
							onDeny={(): void => {
								props.onDecideDevice('denied');
							}}
						/>
					) : null}

					{matchingCount === 0 ? (
						<Card>
							<div className="flex flex-col items-center gap-1.5 p-6 text-center">
								<div className="text-sm font-medium text-foreground">No matching approvals</div>
								<p className="text-xs text-muted-foreground">
									No approval items match the current filters.
								</p>
							</div>
						</Card>
					) : null}
				</div>
			</ApprovalInboxFilters>
		</div>
	);
}
