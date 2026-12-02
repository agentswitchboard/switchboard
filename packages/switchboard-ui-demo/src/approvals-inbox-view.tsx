import {
	MachineLoginApprovalCard,
	ProviderApprovalCard,
	ProviderQuestionCard,
	UnprovenCallCard,
	type OptionEffect,
	type ProviderQuestionAnswers,
	type UnprovenCallDecision,
} from '@agent-collaboration/switchboard-auth-ui';
import { Badge, Button, Card } from '@agent-collaboration/switchboard-ui';
import { cn } from 'cn';
import { PlusIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import type { PrototypeState } from './prototype-state';

export interface ApprovalsInboxViewProps {
	readonly state: PrototypeState;
	readonly isPhone: boolean;
	readonly filterQuery: string;
	readonly onConnectMac: () => void;
	readonly onOpenCreateWorkspaceSheet: () => void;
	readonly onOpenFactorSetup: (tab: 'passkey' | 'totp') => void;
	readonly onSelectApprovalOption: (
		requestId: string,
		optionId: number,
		effect: OptionEffect,
	) => void;
	readonly onSubmitQuestion: (requestId: string, values: ProviderQuestionAnswers) => void;
	readonly onDeclineQuestion: (requestId: string) => void;
	readonly onAbortQuestion: (requestId: string) => void;
	readonly onDecideUnprovenCall: (requestId: string, decision: UnprovenCallDecision) => void;
	readonly onSelectDeviceWorkspace: (workspaceId: string) => void;
	readonly onDecideDevice: (decision: 'approved' | 'denied') => void;
}

export function ApprovalsInboxView(props: ApprovalsInboxViewProps): ReactElement {
	const { state, isPhone, filterQuery } = props;
	const normalizedQuery = filterQuery.trim().toLowerCase();
	const filteredRequests = state.approvalRequests.filter((req) => {
		if (normalizedQuery.length === 0) return true;
		const machineText = req.machineId ?? '';
		const haystack =
			req.kind === 'providerApproval'
				? `${req.requestId} ${req.workspace} ${machineText} ${req.offer.title} ${req.offer.description ?? ''} ${req.offer.subject ?? ''}`
				: req.kind === 'unprovenCall'
					? `${req.requestId} ${req.workspace} ${machineText} unproven call ${req.offer.operation.kind === 'startSession' ? `${req.offer.operation.agentProgram} ${req.offer.operation.workingFolder}` : req.offer.operation.sessionId}`
					: `${req.requestId} ${req.workspace} ${machineText} ${req.offer.prompt}`;
		return haystack.toLowerCase().includes(normalizedQuery);
	});
	const showDeviceApproval =
		normalizedQuery.length === 0 ||
		`machine login ${state.deviceApproval.machineLabel} ${state.deviceApproval.userCode} ${state.workspaces.map((ws) => ws.name).join(' ')}`
			.toLowerCase()
			.includes(normalizedQuery);

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-2.5">
					<h2 className="text-xl font-semibold tracking-tight text-foreground">Approvals</h2>
					{normalizedQuery.length > 0 ? (
						<Badge variant="neutral">
							{filteredRequests.length + (showDeviceApproval ? 1 : 0)} matching
						</Badge>
					) : null}
				</div>
				<Button type="button" variant="secondary" size="sm" onClick={props.onConnectMac}>
					<PlusIcon className="size-3.5" />
					<span>Connect a Mac</span>
				</Button>
			</div>

			{state.inboxMode === 'empty' ? (
				<Card>
					<div className="flex flex-col items-center gap-2 p-7 text-center">
						<Badge variant="positive" dot>
							All clear
						</Badge>
						<h3 className="mt-1 text-base font-semibold text-foreground">
							Nothing waiting for your approval
						</h3>
						<p className="max-w-md text-sm text-muted-foreground">
							Machine login requests and agent permissions appear here in real time across your
							devices.
						</p>
						<div
							className={cn(
								'mt-3 grid w-full max-w-2xl gap-3 text-left',
								isPhone ? 'grid-cols-1' : 'grid-cols-3',
							)}
						>
							<button
								type="button"
								onClick={props.onOpenCreateWorkspaceSheet}
								className="rounded-lg border border-border-subtle bg-input p-3.5 text-left transition-colors hover:border-border"
							>
								<div className="text-sm font-semibold text-foreground">Create workspace</div>
								<div className="mt-0.5 text-xs text-faint-foreground">
									Organize machines &amp; approvals
								</div>
							</button>
							<button
								type="button"
								onClick={props.onConnectMac}
								className="rounded-lg border border-border-subtle bg-input p-3.5 text-left transition-colors hover:border-border"
							>
								<div className="text-sm font-semibold text-foreground">Connect a Mac</div>
								<div className="mt-0.5 text-xs text-faint-foreground">Enroll your first router</div>
							</button>
							<button
								type="button"
								onClick={(): void => {
									props.onOpenFactorSetup('passkey');
								}}
								className="rounded-lg border border-border-subtle bg-input p-3.5 text-left transition-colors hover:border-border"
							>
								<div className="text-sm font-semibold text-foreground">Add a Passkey</div>
								<div className="mt-0.5 text-xs text-faint-foreground">
									Enable 1Password or Touch ID
								</div>
							</button>
						</div>
					</div>
				</Card>
			) : (
				<>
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
						if (req.kind === 'providerQuestion') {
							return (
								<ProviderQuestionCard
									key={req.requestId}
									request={req}
									onSubmit={props.onSubmitQuestion}
									onDecline={props.onDeclineQuestion}
									onAbort={props.onAbortQuestion}
								/>
							);
						}
						if (req.kind === 'unprovenCall') {
							return (
								<UnprovenCallCard
									key={req.requestId}
									request={req}
									onDecide={props.onDecideUnprovenCall}
								/>
							);
						}
						return null;
					})}

					{showDeviceApproval ? (
						<MachineLoginApprovalCard
							userCode={state.deviceApproval.userCode}
							machineLabel={state.deviceApproval.machineLabel}
							status={state.deviceApproval.status}
							workspaces={state.workspaces}
							selectedWorkspaceId={state.deviceApproval.selectedWorkspaceId}
							factorNote={state.hasFactor ? 'Passkey verified' : '2FA required on approve'}
							onSelectWorkspace={props.onSelectDeviceWorkspace}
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

					{filteredRequests.length === 0 && !showDeviceApproval ? (
						<Card>
							<div className="flex flex-col items-center gap-1.5 p-6 text-center">
								<div className="text-sm font-medium text-foreground">No matching approvals</div>
								<p className="text-xs text-muted-foreground">
									Press Enter in the bar above to ask Switchboard, or clear the filter.
								</p>
							</div>
						</Card>
					) : null}
				</>
			)}
		</div>
	);
}
