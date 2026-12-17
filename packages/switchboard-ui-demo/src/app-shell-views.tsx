import type {
	OptionEffect,
	ProviderQuestionAnswers,
} from '@agent-collaboration/switchboard-auth-ui';
import {
	Button,
	IconTooltip,
	Spinner,
	SwitchboardShell,
	toast,
	useWorkbenchTier,
	type AgentSurfaceLocation,
	type SwitchboardDestination,
} from '@agent-collaboration/switchboard-ui';
import type { SwitchboardGraphNode } from '@agent-collaboration/switchboard-ui/topology';
import type { Edge } from '@xyflow/react';
import { cn } from 'cn';
import { CpuIcon, PlusIcon } from 'lucide-react';
import { lazy, Suspense, useMemo, useState, type ReactElement, type ReactNode } from 'react';

import {
	PeopleSectionView,
	SecuritySectionView,
	WorkspacesSectionView,
	type UpdateDemoWorkspace,
} from './admin-sections-view';
import { approvalToPrepare } from './approval-queue';
import { ApprovalsInboxView, type ApprovalsInboxViewProps } from './approvals-inbox-view';
import { BoardsWorkbenchDemo, STAGING_THREAD } from './boards-workbench-demo';
import { useDemoAgentSurface } from './demo-agent-surface';
import {
	browserPrototypeQuery,
	type ApprovalsDeepLinkRequest,
	type ApprovalsViewMode,
	type WorkspacesTab,
} from './prototype-query';
import {
	DEMO_VIEWER,
	type MachineFixture,
	type PasskeyFixture,
	type PrototypeFlow,
	type PrototypeState,
	type ViewportMode,
} from './prototype-state';

function PageViewSwitch<View extends string>(props: {
	readonly label: string;
	readonly options: readonly (readonly [View, string])[];
	readonly view: View;
	readonly onViewChange: (view: View) => void;
}): ReactElement {
	return (
		<div
			role="group"
			aria-label={props.label}
			className="flex gap-0.5 rounded-lg border border-wb-border bg-input p-0.5 text-xs"
		>
			{props.options.map(([view, label]): ReactElement => (
				<button
					key={view}
					type="button"
					aria-pressed={props.view === view}
					className={cn(
						'cursor-pointer rounded-md px-2.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring',
						props.view === view
							? 'bg-elevated font-semibold text-foreground'
							: 'text-faint-foreground hover:text-foreground',
					)}
					onClick={(): void => {
						props.onViewChange(view);
					}}
				>
					{label}
				</button>
			))}
		</div>
	);
}

const LazyGraphCanvas = lazy(async () => {
	const mod = await import('@agent-collaboration/switchboard-ui/topology');
	return { default: mod.SwitchboardGraphCanvas };
});

export interface AppShellViewsProps {
	readonly state: PrototypeState;
	/**
	 * The frame-capture mode (`?clean=1`): no simulated phone frame, so the shell answers the real
	 * viewport (phone chrome only when the viewport was chosen as `phone`).
	 */
	readonly clean: boolean;
	/**
	 * The viewport the URL asked for (`viewport=`), or null. In frame-capture mode only an explicit
	 * `phone` forces phone chrome; otherwise the shell follows the window as it resizes.
	 */
	readonly explicitViewport: ViewportMode | null;
	readonly initialWorkspacesTab: WorkspacesTab;
	readonly initialAgentLocation: AgentSurfaceLocation;
	readonly initialAgentOpen: boolean;
	readonly approvalsLink: ApprovalsDeepLinkRequest | null;
	readonly onOpenApprovals: (target: Omit<ApprovalsDeepLinkRequest, 'version'>) => void;
	readonly onRouteChange: (route: SwitchboardDestination) => void;
	readonly onNavigateFlow: (flow: PrototypeFlow) => void;
	readonly onOpenMobileNav: () => void;
	readonly onCreateWorkspaceFromProposal: (input: {
		readonly proposalId: string;
		readonly name: string;
		readonly description: string;
	}) => void;
	readonly onOpenCreateWorkspaceSheet: () => void;
	readonly onUpdateWorkspace: UpdateDemoWorkspace;
	readonly onOpenMachinesDrawer: () => void;
	readonly onInspectMachine: (machineId: string) => void;
	readonly onRequestRevokeMachine: (machine: MachineFixture) => void;
	readonly onRequestRemovePasskey: (passkey: PasskeyFixture) => void;
	readonly onSelectApprovalOption: (
		requestId: string,
		optionId: number,
		effect: OptionEffect,
	) => void;
	readonly onSubmitQuestion: (requestId: string, values: ProviderQuestionAnswers) => void;
	readonly onDeclineQuestion: (requestId: string) => void;
	readonly onAbortQuestion: (requestId: string) => void;
	readonly onDecideSessionAction: ApprovalsInboxViewProps['onDecideSessionAction'];
	readonly onSettleSessionAction: ApprovalsInboxViewProps['onSettleSessionAction'];
	/**
	 * The step-up a session decision is waiting on, unfolding above the Approvals inbox. It stays
	 * rendered while `sessionStepUpOpen` is false, so the shelf animates closed.
	 */
	readonly sessionStepUp?: ReactNode;
	readonly sessionStepUpRequestId: string | null;
	readonly sessionStepUpOpen?: boolean;
	readonly onDecideSessionJoin: (requestId: string, decision: 'approved' | 'declined') => void;
	readonly onToggleDeviceWorkspace: (workspaceId: string, checked: boolean) => void;
	readonly onDecideDevice: (decision: 'approved' | 'denied') => void;
	readonly onOpenFactorSetup: (tab: 'passkey' | 'totp') => void;
}

export function AppShellViews(props: AppShellViewsProps): ReactElement {
	const { state, onRouteChange, onCreateWorkspaceFromProposal } = props;
	const isPhone = state.viewport === 'phone';
	// Simulated (in the phone frame) the shell is forced; in frame-capture mode it follows the
	// real viewport as it resizes, forced to phone chrome only when the URL asked for the phone
	// viewport (a phone the demo merely started on, because the window was narrow, is not forced).
	const shellIsPhone = props.clean
		? props.explicitViewport === 'phone'
			? true
			: undefined
		: isPhone;
	// Forced phone chrome keeps the agent surface and the Workbench on the phone tier too.
	const forcedPhone = shellIsPhone === true;
	const [workspacesTab, setWorkspacesTab] = useState<WorkspacesTab>(props.initialWorkspacesTab);
	const [approvalsView, setApprovalsView] = useState<ApprovalsViewMode>(
		() => browserPrototypeQuery().approvalsView,
	);
	const [agentFilterLabel, setAgentFilterLabel] = useState<string | null>(null);
	const [preparedApprovalId, setPreparedApprovalId] = useState<string | null>(null);
	const [boardThreadId, setBoardThreadId] = useState<string | null>(null);
	if (state.appRoute !== 'approvals' && preparedApprovalId !== null) setPreparedApprovalId(null);
	const agent = useDemoAgentSurface({
		activeRoute: state.appRoute,
		initialLocation: props.initialAgentLocation,
		initialOpen: props.initialAgentOpen,
		...(forcedPhone ? { forcedTier: 'phone' as const } : {}),
		onCreateWorkspace: (input): void => {
			onCreateWorkspaceFromProposal({ proposalId: 'demo-agent-draft', ...input });
			setWorkspacesTab('manage');
		},
		onShowNeedsYou: (): void => {
			setAgentFilterLabel('Needs you');
			setWorkspacesTab('boards');
			onRouteChange('workspaces');
		},
		onPrepareApproval: (prompt: string): boolean => {
			const requestId = approvalToPrepare(state, prompt);
			setPreparedApprovalId(requestId);
			if (requestId === null) return false;
			onRouteChange('approvals');
			return true;
		},
		onGoToApprovals: (): void => {
			onRouteChange('approvals');
		},
	});
	const onWorkbench =
		(state.appRoute === 'workspaces' && workspacesTab === 'boards') ||
		state.appRoute === 'approvals';
	// As the live host does (agent-surface-slots.tsx): the island drops into the Workbench's reader
	// column, except on a phone, which keeps the shell's slot since its Workbench may show the list.
	const workbenchTier = useWorkbenchTier(forcedPhone ? 'phone' : undefined);
	const placesAgentInWorkbenchPane = onWorkbench && workbenchTier !== 'phone';
	// The chrome actually in use: forced phone, or responsive and narrower than 640px (where the
	// shell's CSS swaps to the phone top bar). Forced desktop never shows phone chrome.
	const showsPhoneChrome =
		shellIsPhone === true || (shellIsPhone === undefined && workbenchTier === 'phone');
	const viewSwitch =
		state.appRoute === 'workspaces' ? (
			<PageViewSwitch<WorkspacesTab>
				label="Workspaces view"
				options={[
					['boards', 'Boards & Inbox'],
					['manage', 'Manage'],
				]}
				view={workspacesTab}
				onViewChange={setWorkspacesTab}
			/>
		) : state.appRoute === 'approvals' ? (
			<PageViewSwitch<ApprovalsViewMode>
				label="Approvals view"
				options={[
					['all', 'View all'],
					['single', 'Single'],
				]}
				view={approvalsView}
				onViewChange={setApprovalsView}
			/>
		) : null;
	const phoneViewBar =
		showsPhoneChrome && viewSwitch !== null ? (
			<div
				data-demo-phone-workspaces-bar={state.appRoute === 'workspaces' ? '' : undefined}
				data-demo-phone-approvals-bar={state.appRoute === 'approvals' ? '' : undefined}
				className="flex shrink-0 items-center justify-end border-b border-wb-border bg-rail px-3 py-2"
			>
				{viewSwitch}
			</div>
		) : null;
	const boardsWorkbench = (
		<BoardsWorkbenchDemo
			initialThreadId={boardThreadId}
			paneSlot={placesAgentInWorkbenchPane ? agent.paneSlot : null}
			agentFilterLabel={agentFilterLabel}
			onResetAgentFilter={(): void => {
				setAgentFilterLabel(null);
			}}
			linkedApprovals={state.sessionActionApprovals
				.filter(
					(request) =>
						request.subject.kind === 'sessionAdmission' &&
						request.workspace === STAGING_THREAD.workspaceName &&
						request.status === 'waiting',
				)
				.map((request) => ({
					id: request.requestId,
					question: 'Admit local chat session to workspace?',
					workspace: request.workspace,
					expiresLabel: request.expiresLabel,
					onReview: (): void => props.onOpenApprovals({ selectedId: request.requestId }),
				}))}
			{...(forcedPhone ? { forcedTier: 'phone' as const } : {})}
		/>
	);
	const pendingCount =
		state.approvalRequests.filter((request) => request.status === 'waiting').length +
		(state.sessionJoinApproval.status === 'waiting' ? 1 : 0) +
		state.sessionActionApprovals.filter((request) => request.status === 'waiting').length +
		(state.deviceApproval.status === 'waiting' ? 1 : 0);

	const graphNodes = useMemo<readonly SwitchboardGraphNode[]>(() => {
		const orgNode: SwitchboardGraphNode = {
			id: 'org-root',
			type: 'switchboardCard',
			position: { x: 16, y: 40 + (state.workspaces.length - 1) * 49 },
			data: {
				kindLabel: 'Organization',
				title: state.organizationName,
				subtitle: `${String(state.workspaces.length)} workspaces`,
			},
		};
		const wsNodes: SwitchboardGraphNode[] = state.workspaces.map((ws, index) => ({
			id: ws.id,
			type: 'switchboardCard',
			position: { x: 250, y: 40 + index * 98 },
			data: {
				kindLabel: 'Workspace',
				title: ws.name,
				subtitle: 'Active workspace',
			},
		}));
		const machineNodes: SwitchboardGraphNode[] = state.machines.map((machine, index) => ({
			id: machine.id,
			type: 'switchboardCard',
			position: { x: 495, y: index === 0 ? 32 : 178 },
			data: {
				kindLabel: 'Machine',
				title: machine.id,
				subtitle:
					machine.pendingCount > 0 ? `${String(machine.pendingCount)} pending approval` : 'Idle',
				statusLabel: machine.state,
				statusTone: machine.state === 'connected' ? 'positive' : 'destructive',
				interactive: true,
			},
		}));
		return [orgNode, ...wsNodes, ...machineNodes];
	}, [state.machines, state.organizationName, state.workspaces]);

	const graphEdges = useMemo<readonly Edge[]>(() => {
		const edges: Edge[] = [];
		for (const ws of state.workspaces) {
			edges.push({ id: `org-${ws.id}`, source: 'org-root', target: ws.id });
			for (const machine of state.machines) {
				if (machine.workspaces.includes(ws.name)) {
					edges.push({
						id: `${ws.id}-${machine.id}`,
						source: ws.id,
						target: machine.id,
						animated: machine.pendingCount > 0,
					});
				}
			}
		}
		return edges;
	}, [state.machines, state.workspaces]);

	const handleEnrollMac = (): void => {
		if (!state.hasFactor) {
			props.onOpenFactorSetup('passkey');
			return;
		}
		toast.success('Run `codex-router login` on your Mac to pair it');
	};

	const compactActions = !showsPhoneChrome && workbenchTier === 'medium';
	const enrolledLabel = `Enrolled Machines (${String(state.machines.length)})`;
	const machineActions = (
		<div className="flex flex-wrap items-center gap-2">
			<IconTooltip label={enrolledLabel} side="bottom">
				<Button
					type="button"
					aria-label={enrolledLabel}
					variant="secondary"
					size={compactActions ? 'icon' : 'sm'}
					onClick={props.onOpenMachinesDrawer}
				>
					<CpuIcon className="size-3.5" aria-hidden="true" />
					{compactActions ? null : <span>{enrolledLabel}</span>}
				</Button>
			</IconTooltip>
			<IconTooltip label="Enroll Mac" side="bottom">
				<Button
					type="button"
					aria-label="Enroll Mac"
					size={compactActions ? 'icon' : 'sm'}
					onClick={handleEnrollMac}
				>
					<PlusIcon className="size-3.5" aria-hidden="true" />
					{compactActions ? null : <span>Enroll Mac</span>}
				</Button>
			</IconTooltip>
		</div>
	);

	return (
		<SwitchboardShell
			organizationName={state.organizationName}
			activeRoute={state.appRoute}
			pendingApprovalCount={pendingCount}
			account={{ name: DEMO_VIEWER.displayName, email: DEMO_VIEWER.email, roleLabel: 'Owner' }}
			{...(shellIsPhone === undefined ? {} : { isPhone: shellIsPhone })}
			fullBleed={
				onWorkbench ||
				state.appRoute === 'machines' ||
				(showsPhoneChrome && state.appRoute === 'workspaces')
			}
			onSelectRoute={props.onRouteChange}
			onOpenMobileNav={props.onOpenMobileNav}
			onSignOut={(): void => {
				props.onNavigateFlow('signin');
			}}
			topbarTitleSlot={showsPhoneChrome ? null : viewSwitch}
			topbarRightSlot={state.appRoute === 'machines' && !showsPhoneChrome ? machineActions : null}
			agentOpen={agent.agentOpen}
			{...(agent.agentDraftLabel === null ? {} : { agentDraftLabel: agent.agentDraftLabel })}
			onReopenAgentDraft={agent.onReopenAgentDraft}
			onOpenCommandBar={agent.onOpenCommandBar}
			commandTriggerRef={agent.commandTriggerRef}
			// On the Workbench (wider than a phone) the island drops into the reader column instead.
			agentPaneSlot={placesAgentInWorkbenchPane ? null : agent.paneSlot}
			agentDockSlot={agent.dockSlot}
			agentDockFolded={agent.dockFolded}
			agentFloatingSlot={agent.floatingSlot}
		>
			{agent.portal}

			{state.appRoute === 'approvals' ? (
				<>
					{phoneViewBar}
					<ApprovalsInboxView
						viewMode={approvalsView}
						state={state}
						syncUrl
						deepLinkRequest={props.approvalsLink}
						paneSlot={placesAgentInWorkbenchPane ? agent.paneSlot : null}
						forcedTier={workbenchTier}
						preparedApprovalId={preparedApprovalId}
						onClearPreparation={(): void => setPreparedApprovalId(null)}
						sessionStepUp={props.sessionStepUp}
						sessionStepUpRequestId={props.sessionStepUpRequestId}
						sessionStepUpOpen={props.sessionStepUpOpen === true}
						onOpenBoardThread={(threadId: string): void => {
							setBoardThreadId(threadId);
							setAgentFilterLabel(null);
							setWorkspacesTab('boards');
							onRouteChange('workspaces');
						}}
						onOpenFactorSetup={props.onOpenFactorSetup}
						onSelectApprovalOption={props.onSelectApprovalOption}
						onSubmitQuestion={props.onSubmitQuestion}
						onDeclineQuestion={props.onDeclineQuestion}
						onAbortQuestion={props.onAbortQuestion}
						onDecideSessionAction={props.onDecideSessionAction}
						onSettleSessionAction={props.onSettleSessionAction}
						onDecideSessionJoin={props.onDecideSessionJoin}
						onToggleDeviceWorkspace={props.onToggleDeviceWorkspace}
						onDecideDevice={props.onDecideDevice}
					/>
				</>
			) : null}

			{state.appRoute === 'workspaces' && workspacesTab === 'boards' ? (
				// Always this one flex column, so the Workbench keeps its place in the tree (and its
				// selection and filter) across widths, and fills the height left under the phone bar.
				<div className="flex min-h-0 flex-1 flex-col">
					{phoneViewBar}
					{boardsWorkbench}
				</div>
			) : null}
			{state.appRoute === 'workspaces' && workspacesTab === 'manage' ? (
				<>
					{phoneViewBar}
					<div className={showsPhoneChrome ? 'px-3.5 pt-3.5' : undefined}>
						<WorkspacesSectionView
							state={state}
							onOpenCreateWorkspaceSheet={props.onOpenCreateWorkspaceSheet}
							onUpdateWorkspace={props.onUpdateWorkspace}
						/>
					</div>
				</>
			) : null}

			{state.appRoute === 'machines' ? (
				<div className="flex min-h-0 flex-1 flex-col gap-wb-gap p-wb-gap">
					{showsPhoneChrome ? machineActions : null}

					<Suspense
						fallback={
							<div className="flex min-h-96 flex-1 items-center justify-center gap-2 rounded-lg border border-border-subtle bg-input text-sm text-muted-foreground">
								<Spinner />
								<span>Loading topology canvas…</span>
							</div>
						}
					>
						<LazyGraphCanvas
							nodes={graphNodes}
							edges={graphEdges}
							onSelectNode={props.onInspectMachine}
							className={showsPhoneChrome ? 'min-h-80 flex-1' : 'min-h-0 flex-1'}
						/>
					</Suspense>
				</div>
			) : null}

			{state.appRoute === 'people' ? (
				<PeopleSectionView passkeyCount={state.passkeys.length} />
			) : null}

			{state.appRoute === 'security' ? (
				<SecuritySectionView
					isPhone={isPhone}
					passkeys={state.passkeys}
					onOpenFactorSetup={props.onOpenFactorSetup}
					onRequestRemovePasskey={props.onRequestRemovePasskey}
				/>
			) : null}
		</SwitchboardShell>
	);
}
