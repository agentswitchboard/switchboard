import type { Spec } from '@json-render/core';
import type { Edge } from '@xyflow/react';
import { cn } from 'cn';
import {
	CheckCircle2Icon,
	ChevronDownIcon,
	ChevronsUpDownIcon,
	CpuIcon,
	LayersIcon,
	LogOutIcon,
	MenuIcon,
	PlusIcon,
	ShieldCheckIcon,
	UsersIcon,
} from 'lucide-react';
import { lazy, Suspense, useMemo, type ReactElement } from 'react';
import { toast } from 'sonner';

import type { OptionEffect } from '../approvals/approval-schema';
import type { SwitchboardDestination } from '../catalog/switchboard-catalog';
import { RequestBar } from '../composer/request-bar';
import type { SwitchboardGraphNode } from '../topology/switchboard-graph-canvas';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Spinner } from '../ui/spinner';
import {
	PeopleSectionView,
	SecuritySectionView,
	WorkspacesSectionView,
} from './admin-sections-view';
import { ApprovalsInboxView } from './approvals-inbox-view';
import type {
	MachineFixture,
	PasskeyFixture,
	PrototypeFlow,
	PrototypeState,
} from './prototype-state';

const LazyGraphCanvas = lazy(async () => {
	const mod = await import('../topology/switchboard-graph-canvas');
	return { default: mod.SwitchboardGraphCanvas };
});

export interface AppShellViewsProps {
	readonly state: PrototypeState;
	readonly onRouteChange: (route: SwitchboardDestination) => void;
	readonly onNavigateFlow: (flow: PrototypeFlow) => void;
	readonly onOpenMobileNav: () => void;
	readonly onSpecChange: (spec: Spec | null) => void;
	readonly onCreateWorkspaceFromProposal: (input: {
		readonly proposalId: string;
		readonly name: string;
		readonly description: string;
	}) => void;
	readonly onOpenCreateWorkspaceSheet: () => void;
	readonly onOpenMachinesDrawer: () => void;
	readonly onInspectMachine: (machineId: string) => void;
	readonly onRequestRevokeMachine: (machine: MachineFixture) => void;
	readonly onRequestRemovePasskey: (passkey: PasskeyFixture) => void;
	readonly onSelectApprovalOption: (
		requestId: string,
		optionId: number,
		effect: OptionEffect,
	) => void;
	readonly onDecideUnprovenCall: (requestId: string, decision: 'allow' | 'decline') => void;
	readonly onSelectDeviceWorkspace: (workspaceId: string) => void;
	readonly onDecideDevice: (decision: 'approved' | 'denied') => void;
	readonly onOpenFactorSetup: (tab: 'passkey' | 'totp') => void;
}

const NAV_ITEMS: readonly {
	readonly id: SwitchboardDestination;
	readonly label: string;
	readonly icon: typeof CheckCircle2Icon;
}[] = [
	{ id: 'approvals', label: 'Approvals', icon: CheckCircle2Icon },
	{ id: 'workspaces', label: 'Workspaces', icon: LayersIcon },
	{ id: 'machines', label: 'Machines', icon: CpuIcon },
	{ id: 'people', label: 'People', icon: UsersIcon },
	{ id: 'security', label: 'Security', icon: ShieldCheckIcon },
];

export function AppShellViews(props: AppShellViewsProps): ReactElement {
	const { state } = props;
	const isPhone = state.viewport === 'phone';
	const pendingCount =
		state.inboxMode === 'empty'
			? 0
			: state.approvalRequests.filter((req) => req.status === 'waiting').length +
				(state.deviceApproval.status === 'waiting' ? 1 : 0);

	const activeLabel = NAV_ITEMS.find((item) => item.id === state.appRoute)?.label ?? 'Approvals';

	const graphNodes = useMemo<readonly SwitchboardGraphNode[]>(() => {
		const orgNode: SwitchboardGraphNode = {
			id: 'org-root',
			type: 'switchboardCard',
			position: { x: 16, y: 112 },
			data: {
				kindLabel: 'Organization',
				title: state.organizationName,
				subtitle: `${String(state.workspaces.length)} workspaces`,
			},
		};
		const wsNodes: SwitchboardGraphNode[] = state.workspaces.slice(0, 2).map((ws, index) => ({
			id: ws.id,
			type: 'switchboardCard',
			position: { x: 250, y: index === 0 ? 40 : 180 },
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
		for (const ws of state.workspaces.slice(0, 2)) {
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

	const handleConnectMac = (): void => {
		if (!state.hasFactor) {
			props.onOpenFactorSetup('passkey');
			return;
		}
		toast.success('Run `codex-router login` on your Mac to pair it');
	};

	const handleClarifyChoice = (choiceId: string): void => {
		if (choiceId === 'enroll') {
			handleConnectMac();
			return;
		}
		if (choiceId === 'topology') {
			props.onSpecChange(null);
			props.onRouteChange('machines');
			return;
		}
		if (choiceId === 'revoke') {
			const target = state.machines[0];
			if (target !== undefined) {
				props.onRequestRevokeMachine(target);
			}
		}
	};

	return (
		<div className={cn('flex min-h-full flex-1 bg-background', isPhone ? 'flex-col' : 'flex-row')}>
			{!isPhone ? (
				<aside
					aria-label="Primary navigation"
					className="flex w-56 shrink-0 flex-col gap-4 border-r border-border-subtle bg-rail px-2.5 py-3"
				>
					<button
						type="button"
						className="flex items-center justify-between gap-2 rounded-md border border-border-subtle bg-card/40 px-2.5 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent/50"
					>
						<span className="flex items-center gap-2">
							<span className="sb-brand-mark grid size-5 place-items-center rounded text-xs font-extrabold text-primary-foreground">
								S
							</span>
							<span>{state.organizationName}</span>
						</span>
						<ChevronDownIcon className="size-3.5 text-faint-foreground" />
					</button>

					<div className="flex flex-col gap-1">
						<span className="px-2.5 text-xs font-semibold uppercase tracking-wider text-faint-foreground">
							Workspace
						</span>
						<nav className="flex flex-col gap-0.5">
							{NAV_ITEMS.map((item) => {
								const Icon = item.icon;
								return (
									<button
										key={item.id}
										type="button"
										onClick={(): void => {
											props.onRouteChange(item.id);
										}}
										className={cn(
											'flex items-center justify-between rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors',
											state.appRoute === item.id
												? 'bg-accent text-foreground'
												: 'text-muted-foreground hover:bg-accent/45 hover:text-foreground',
										)}
									>
										<span className="flex items-center gap-2">
											<Icon className="size-4" />
											<span>{item.label}</span>
										</span>
										{item.id === 'approvals' && pendingCount > 0 ? (
											<Badge variant="warning">{pendingCount}</Badge>
										) : null}
									</button>
								);
							})}
						</nav>
					</div>

					<div className="mt-auto border-t border-border-subtle pt-2.5">
						<DropdownMenu>
							<DropdownMenuTrigger
								aria-label="Account menu"
								className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors outline-none hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-ring"
							>
								<span className="flex min-w-0 items-center gap-2">
									<span className="grid size-6 shrink-0 place-items-center rounded-full border border-border bg-elevated text-xs font-semibold text-foreground">
										S
									</span>
									<span className="flex min-w-0 flex-col">
										<span className="truncate text-xs font-medium text-foreground">shravan</span>
										<span className="text-xs text-faint-foreground">Owner</span>
									</span>
								</span>
								<ChevronsUpDownIcon className="size-3.5 shrink-0 text-faint-foreground" />
							</DropdownMenuTrigger>
							<DropdownMenuContent side="top" align="start">
								<div className="px-2.5 py-1.5">
									<div className="text-xs font-semibold text-foreground">Shravan</div>
									<div className="font-mono text-xs text-faint-foreground">
										shravan@agentswitchboard.dev
									</div>
								</div>
								<DropdownMenuSeparator />
								<DropdownMenuItem
									onClick={(): void => {
										props.onRouteChange('security');
									}}
								>
									<ShieldCheckIcon className="size-3.5 text-muted-foreground" />
									<span>Security &amp; Passkeys</span>
								</DropdownMenuItem>
								<DropdownMenuSeparator />
								<DropdownMenuItem
									variant="destructive"
									onClick={(): void => {
										props.onNavigateFlow('signin');
									}}
								>
									<LogOutIcon className="size-3.5" />
									<span>Sign out</span>
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</aside>
			) : null}

			<div className="flex min-w-0 flex-1 flex-col">
				<header className="flex h-13 items-center justify-between gap-3 border-b border-border-subtle bg-rail px-5">
					<div className="flex items-center gap-2.5">
						{isPhone ? (
							<Button type="button" variant="secondary" size="sm" onClick={props.onOpenMobileNav}>
								<MenuIcon className="size-4" />
								<span>Menu</span>
							</Button>
						) : null}
						<span className="text-sm font-semibold text-foreground">{activeLabel}</span>
					</div>
					<span className="text-xs text-faint-foreground">{state.organizationName}</span>
				</header>

				<div
					className={cn(
						'mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5',
						isPhone ? 'p-3.5' : 'px-7 py-6',
					)}
				>
					<RequestBar
						organizationName={state.organizationName}
						pendingApprovalCount={pendingCount}
						activeSpec={state.activeSpec}
						onSpecChange={props.onSpecChange}
						onIntentTriggered={(intent): void => {
							if (intent === 'show-approvals') {
								props.onRouteChange('approvals');
							}
						}}
						onClarify={handleClarifyChoice}
						onDiscardProposal={(): void => {
							props.onSpecChange(null);
						}}
						onSubmitWorkspace={props.onCreateWorkspaceFromProposal}
					/>

					{state.appRoute === 'approvals' ? (
						<ApprovalsInboxView
							state={state}
							isPhone={isPhone}
							onConnectMac={handleConnectMac}
							onOpenCreateWorkspaceSheet={props.onOpenCreateWorkspaceSheet}
							onOpenFactorSetup={props.onOpenFactorSetup}
							onSelectApprovalOption={props.onSelectApprovalOption}
							onDecideUnprovenCall={props.onDecideUnprovenCall}
							onSelectDeviceWorkspace={props.onSelectDeviceWorkspace}
							onDecideDevice={props.onDecideDevice}
						/>
					) : null}

					{state.appRoute === 'workspaces' ? (
						<WorkspacesSectionView
							state={state}
							onOpenCreateWorkspaceSheet={props.onOpenCreateWorkspaceSheet}
						/>
					) : null}

					{state.appRoute === 'machines' ? (
						<div className="flex flex-col gap-4">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<h2 className="text-base font-semibold tracking-tight text-foreground">Machines</h2>
								<div className="flex items-center gap-2">
									<Button
										type="button"
										variant="secondary"
										size="sm"
										onClick={props.onOpenMachinesDrawer}
									>
										<CpuIcon className="size-3.5" />
										<span>Enrolled Machines ({state.machines.length})</span>
									</Button>
									<Button type="button" size="sm" onClick={handleConnectMac}>
										<PlusIcon className="size-3.5" />
										<span>Enroll Mac</span>
									</Button>
								</div>
							</div>

							<Suspense
								fallback={
									<div className="flex h-80 items-center justify-center gap-2 rounded-lg border border-border-subtle bg-input text-sm text-muted-foreground">
										<Spinner />
										<span>Loading topology canvas…</span>
									</div>
								}
							>
								<LazyGraphCanvas
									nodes={graphNodes}
									edges={graphEdges}
									onSelectNode={props.onInspectMachine}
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
				</div>
			</div>
		</div>
	);
}
