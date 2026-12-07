import {
	MachineLoginApprovalCard,
	ProviderApprovalCard,
	ProviderQuestionCard,
	SessionJoinApprovalCard,
	type OptionEffect,
	type ProviderQuestionAnswers,
} from '@agent-collaboration/switchboard-auth-ui';
import { Badge, Button, Card } from '@agent-collaboration/switchboard-ui';
import { PlusIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { DEMO_VIEWER, type PrototypeState } from './prototype-state';

export interface ApprovalsInboxViewProps {
	readonly state: PrototypeState;
	readonly filterQuery: string;
	readonly onConnectMac: () => void;
	readonly onOpenFactorSetup: (tab: 'passkey' | 'totp') => void;
	readonly onSelectApprovalOption: (
		requestId: string,
		optionId: number,
		effect: OptionEffect,
	) => void;
	readonly onSubmitQuestion: (requestId: string, values: ProviderQuestionAnswers) => void;
	readonly onDeclineQuestion: (requestId: string) => void;
	readonly onAbortQuestion: (requestId: string) => void;
	readonly onDecideSessionJoin: (requestId: string, decision: 'approved' | 'declined') => void;
	readonly onToggleDeviceWorkspace: (workspaceId: string, checked: boolean) => void;
	readonly onDecideDevice: (decision: 'approved' | 'denied') => void;
}

export function ApprovalsInboxView(props: ApprovalsInboxViewProps): ReactElement {
	const { state, filterQuery } = props;
	const normalizedQuery = filterQuery.trim().toLowerCase();
	const filteredRequests = state.approvalRequests.filter((req) => {
		if (normalizedQuery.length === 0) return true;
		const machineText = req.machineId ?? '';
		const haystack =
			req.kind === 'providerApproval'
				? `${req.requestId} ${req.workspace} ${machineText} ${req.offer.title} ${req.offer.description ?? ''} ${req.offer.subject ?? ''}`
				: `${req.requestId} ${req.workspace} ${machineText} ${req.offer.prompt}`;
		return haystack.toLowerCase().includes(normalizedQuery);
	});
	const sessionJoin = state.sessionJoinApproval;
	const showSessionJoin =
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
		normalizedQuery.length === 0 ||
		`machine login ${state.deviceApproval.machineLabel} ${state.deviceApproval.userCode} ${deviceWorkspaces.map((ws) => ws.name).join(' ')}`
			.toLowerCase()
			.includes(normalizedQuery);

	const matchingCount =
		filteredRequests.length + Number(showDeviceApproval) + Number(showSessionJoin);

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-2.5">
					<h2 className="text-xl font-semibold tracking-tight text-foreground">Approvals</h2>
					{normalizedQuery.length > 0 ? (
						<Badge variant="neutral">{matchingCount} matching</Badge>
					) : null}
				</div>
				<Button type="button" variant="secondary" size="sm" onClick={props.onConnectMac}>
					<PlusIcon className="size-3.5" />
					<span>Connect a Mac</span>
				</Button>
			</div>

			{showSessionJoin ? (
				<SessionJoinApprovalCard
					request={sessionJoin}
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
							onSelectOption={props.onSelectApprovalOption}
						/>
					);
				}
				return (
					<ProviderQuestionCard
						key={req.requestId}
						request={req}
						onSubmit={props.onSubmitQuestion}
						onDecline={props.onDeclineQuestion}
						onAbort={props.onAbortQuestion}
					/>
				);
			})}

			{showDeviceApproval ? (
				<MachineLoginApprovalCard
					userCode={state.deviceApproval.userCode}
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
							Press Enter in the bar above to ask Switchboard, or clear the filter.
						</p>
					</div>
				</Card>
			) : null}
		</div>
	);
}
