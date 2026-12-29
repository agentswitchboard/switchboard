import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@agent-collaboration/switchboard-ui/ui/tabs';
import {
	CheckCircle2Icon,
	ChevronDownIcon,
	CpuIcon,
	KeyRoundIcon,
	ListIcon,
	NetworkIcon,
	PlusIcon,
	RefreshCwIcon,
	RotateCcwIcon,
	ShieldOffIcon,
	XIcon,
} from 'lucide-react';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';

import {
	assertNever,
	countMachinesByState,
	evaluateMachineRevokeEligibility,
	evaluateWorkspaceAllowanceEligibility,
	filterAndSortMachines,
	idleMachinesOperation,
	isMachinesOperationBusy,
	resolveMachineWorkspaceAllowances,
	type MachinesViewState,
	type MachineWorkspaceOption,
} from './machine-list-model';
import {
	machineStateFilterSchema,
	machinesViewModeSchema,
	type MachinesViewMode,
	type MachineStateFilter,
	type OrganizationMachineSummary,
} from './machine-list-schema';
import { MachineRevokeDialog } from './machine-revoke-picker';
import { MachineRow, RevokeButton, type MachineRowProps } from './machine-row';

export interface MachinesTopologyRenderContext {
	readonly machines: readonly OrganizationMachineSummary[];
	readonly knownWorkspaces?: readonly MachineWorkspaceOption[] | undefined;
	readonly includeUnmatchedCatalogWorkspaces: boolean;
	readonly selectedEnrollmentId: string | null;
	readonly onSelectMachine: (enrollmentId: string) => void;
}

export interface MachinesPanelProps extends Pick<
	MachineRowProps,
	| 'authority'
	| 'operation'
	| 'armDelayMs'
	| 'onCopyId'
	| 'onToggleWorkspaceAllowance'
	| 'nowMs'
	| 'canManageHarnesses'
	| 'harnessesLoading'
	| 'harnessesUnavailableMessage'
	| 'policyBusyProfileIds'
	| 'onSetProfilePolicy'
	| 'onOpenOnboardHarness'
> {
	readonly title?: string;
	readonly harnessSnapshotsByMachineId?:
		| Readonly<Record<string, NonNullable<MachineRowProps['harnessSnapshots']>>>
		| undefined;
	readonly onboardDrawerSlot?: ReactNode;
	readonly viewMode?: MachinesViewMode | undefined;
	readonly onViewModeChange?: ((next: MachinesViewMode) => void) | undefined;
	readonly renderTopologyMap?: ((context: MachinesTopologyRenderContext) => ReactNode) | undefined;
	readonly pageTitleFromHost?: boolean;
	readonly controlsFromHost?: boolean;
	readonly view: MachinesViewState;
	readonly stepUpSlot?: ReactNode;
	readonly stateFilter?: MachineStateFilter;
	readonly onStateFilterChange?: (next: MachineStateFilter) => void;
	/** Shows this one machine, under a chip that clears it. */
	readonly focusedEnrollmentId?: string | null;
	readonly onClearFocus?: () => void;
	/** The machine picked on the map; without it the panel keeps its own. */
	readonly selectedEnrollmentId?: string | null;
	readonly onSelectMachine?: (enrollmentId: string) => void;
	readonly onRefresh?: () => void;
	readonly onEnrollMachine?: () => void;
	readonly onLoadMore?: () => void;
	readonly onRequestStepUp?: () => void;
	readonly onRevoke?: (enrollmentId: string) => void;
}

function AuthorityNotice({
	canManageHarnesses,
	authority,
	stepUpSlot,
	onRequestStepUp,
}: MachinesPanelProps): ReactElement {
	switch (authority.kind) {
		case 'can_manage':
			return <>{stepUpSlot}</>;
		case 'read_only':
			return (
				<>
					<Alert variant="info">
						<div>
							<AlertTitle>
								{canManageHarnesses
									? 'Read-only enrollment and workspace access'
									: 'Read-only access'}
							</AlertTitle>
							<AlertDescription>{authority.reason}</AlertDescription>
						</div>
					</Alert>
					{canManageHarnesses ? stepUpSlot : null}
				</>
			);
		case 'step_up_required':
			return (
				<>
					<Alert variant="warning">
						<div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
							<div>
								<AlertTitle>Verification required</AlertTitle>
								<AlertDescription>{authority.reason}</AlertDescription>
							</div>
							{onRequestStepUp ? (
								<Button type="button" size="sm" onClick={onRequestStepUp}>
									<KeyRoundIcon className="size-3.5" aria-hidden="true" />
									{authority.actionLabel ?? 'Verify with passkey'}
								</Button>
							) : null}
						</div>
					</Alert>
					{stepUpSlot}
				</>
			);
		default:
			return assertNever(authority);
	}
}

type PanelActions = MachinesPanelProps & Pick<MachineRowProps, 'onRequestRevoke'>;

function RetryAction({
	view,
	authority,
	operation,
	armDelayMs,
	onToggleWorkspaceAllowance,
	onRequestRevoke,
}: PanelActions): ReactElement | null {
	if (
		view.kind !== 'ready' ||
		operation?.kind !== 'failed' ||
		!operation.retryAction ||
		authority.kind !== 'can_manage'
	)
		return null;
	const action = operation.retryAction;
	const machine = view.machines.find((item) => item.enrollmentId === action.enrollmentId);
	if (!machine) return null;
	switch (action.kind) {
		case 'revoke':
			if (
				!onRequestRevoke ||
				!evaluateMachineRevokeEligibility(machine, authority, operation).allowed
			)
				return null;
			return (
				<RevokeButton
					machine={machine}
					authority={authority}
					label="Retry"
					{...(armDelayMs === undefined ? {} : { armDelayMs })}
					onRequestRevoke={onRequestRevoke}
				/>
			);
		case 'allowance': {
			if (
				!onToggleWorkspaceAllowance ||
				!evaluateWorkspaceAllowanceEligibility(machine, authority, operation).allowed
			)
				return null;
			const { enrollmentId, workspaceId, nextState } = action;
			const workspace = resolveMachineWorkspaceAllowances(machine, view.knownWorkspaces).find(
				(row) => row.workspaceId === workspaceId,
			);
			if (!workspace || workspace.state === nextState) return null;
			return (
				<Button
					type="button"
					variant="secondary"
					size="sm"
					onClick={(): void => onToggleWorkspaceAllowance({ enrollmentId, workspaceId, nextState })}
				>
					<RefreshCwIcon className="size-3.5" aria-hidden="true" />
					Retry
				</Button>
			);
		}
		default:
			return assertNever(action);
	}
}

function OperationFeedback(props: PanelActions): ReactElement | null {
	const { operation = idleMachinesOperation } = props;
	switch (operation.kind) {
		case 'succeeded':
			return (
				<Alert role="status" variant="positive">
					<CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-positive" aria-hidden="true" />
					{operation.summary}
				</Alert>
			);
		case 'failed':
			return (
				<Alert variant="destructive">
					<div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
						<div>
							<AlertTitle>Machine action failed</AlertTitle>
							<AlertDescription>{operation.message}</AlertDescription>
						</div>
						<RetryAction {...props} />
					</div>
				</Alert>
			);
		case 'idle':
		case 'revoking':
		case 'updating_allowance':
			return null;
		default:
			return assertNever(operation);
	}
}

function EnrollButton({
	onEnrollMachine,
	operation = idleMachinesOperation,
	authority,
}: MachinesPanelProps): ReactElement | null {
	if (!onEnrollMachine) return null;
	return (
		<Button
			type="button"
			size="sm"
			onClick={onEnrollMachine}
			disabled={authority.kind !== 'can_manage' || isMachinesOperationBusy(operation)}
		>
			<PlusIcon aria-hidden="true" />
			Enroll machine
		</Button>
	);
}

const EMPTY_MACHINES: readonly OrganizationMachineSummary[] = [];
function MachineList(props: PanelActions): ReactElement {
	const {
		view,
		authority,
		operation = idleMachinesOperation,
		armDelayMs,
		onRefresh,
		onLoadMore,
	} = props;
	const [localFilter, setLocalFilter] = useState<MachineStateFilter>('active');
	const state = props.stateFilter ?? localFilter;
	const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
	const selectedId = props.selectedEnrollmentId ?? localSelectedId;
	const selectMachine = (enrollmentId: string): void => {
		setLocalSelectedId(enrollmentId);
		props.onSelectMachine?.(enrollmentId);
	};
	const readyMachines = view.kind === 'ready' ? view.machines : EMPTY_MACHINES;
	const counts = useMemo(() => countMachinesByState(readyMachines), [readyMachines]);
	const inState = useMemo(
		() => filterAndSortMachines(readyMachines, { state, query: '' }),
		[readyMachines, state],
	);
	const { focusedEnrollmentId } = props;
	const focused = inState.find((machine) => machine.enrollmentId === focusedEnrollmentId);
	const filtered = useMemo(() => (focused === undefined ? inState : [focused]), [focused, inState]);
	const changeFilter = (next: MachineStateFilter): void => {
		props.onClearFocus?.();
		if (props.stateFilter === undefined) setLocalFilter(next);
		props.onStateFilterChange?.(next);
	};
	switch (view.kind) {
		case 'loading':
			return (
				<div role="status" aria-label="Loading machines" className="flex flex-col gap-4">
					<Card padding="md">
						<Skeleton size="block" />
					</Card>
					<Card padding="md">
						<Skeleton size="block" />
					</Card>
				</div>
			);
		case 'unavailable':
			return (
				<Alert variant="destructive">
					<div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
						<AlertDescription>{view.message}</AlertDescription>
						{onRefresh ? (
							<Button type="button" size="sm" variant="secondary" onClick={onRefresh}>
								<RefreshCwIcon className="size-3.5" aria-hidden="true" />
								Retry
							</Button>
						) : null}
					</div>
				</Alert>
			);
		case 'ready': {
			if (!view.machines.length)
				return (
					<Card data-sb-first-content="" padding="md">
						<div className="flex flex-col items-center gap-3 text-center">
							<CpuIcon className="size-6 text-muted-foreground" aria-hidden="true" />
							<div className="flex flex-col gap-1">
								<p className="text-sm font-semibold">No machines enrolled yet.</p>
								<p className="text-sm text-muted-foreground">
									Enroll a machine to give it workspace access.
								</p>
							</div>
							<EnrollButton {...props} />
						</div>
					</Card>
				);
			const selectedMachine =
				filtered.find((machine) => machine.enrollmentId === selectedId) ?? filtered[0];
			const renderRow = (machine: OrganizationMachineSummary): ReactElement => (
				<MachineRow
					key={machine.enrollmentId}
					machine={machine}
					knownWorkspaces={view.knownWorkspaces}
					operation={operation}
					authority={authority}
					{...(armDelayMs === undefined ? {} : { armDelayMs })}
					onRequestRevoke={props.onRequestRevoke}
					onToggleWorkspaceAllowance={props.onToggleWorkspaceAllowance}
					onCopyId={props.onCopyId}
					nowMs={props.nowMs}
					canManageHarnesses={props.canManageHarnesses}
					harnessSnapshots={
						props.harnessSnapshotsByMachineId?.[machine.machineId] ??
						(props.harnessSnapshotsByMachineId !== undefined ||
						props.harnessesLoading ||
						props.harnessesUnavailableMessage != null
							? []
							: undefined)
					}
					harnessesLoading={props.harnessesLoading}
					harnessesUnavailableMessage={props.harnessesUnavailableMessage}
					policyBusyProfileIds={props.policyBusyProfileIds}
					onSetProfilePolicy={props.onSetProfilePolicy}
					onOpenOnboardHarness={props.onOpenOnboardHarness}
				/>
			);
			return (
				<>
					<div className="flex min-w-0 flex-wrap items-center gap-3">
						<div className="min-w-0 flex-1 basis-80">
							<Tabs
								value={state}
								onValueChange={(value: unknown): void => {
									const next = machineStateFilterSchema.safeParse(value);
									if (next.success) changeFilter(next.data);
								}}
							>
								<TabsList layout="workbench" aria-label="Machine state">
									<TabsTrigger size="sm" value="active">
										<CheckCircle2Icon className="size-3.5" aria-hidden="true" />
										Active ({counts.active})
									</TabsTrigger>
									<TabsTrigger size="sm" value="revoked">
										<ShieldOffIcon className="size-3.5" aria-hidden="true" />
										Revoked ({counts.revoked})
									</TabsTrigger>
									<TabsTrigger size="sm" value="all">
										<CpuIcon className="size-3.5" aria-hidden="true" />
										All ({counts.all})
									</TabsTrigger>
								</TabsList>
							</Tabs>
						</div>
						{focused === undefined || props.onClearFocus === undefined ? null : (
							<div
								data-machines-focus-chip=""
								className="inline-flex h-phone-control min-w-0 max-w-full items-center rounded-md border border-wb-border-selected bg-primary-tint pl-2.5 text-xs text-primary-text"
							>
								<span className="truncate">Filtered: {focused.label}</span>
								<button
									type="button"
									aria-label={`Clear filter: ${focused.label}`}
									className="sb-phone-hitbox grid size-7 shrink-0 cursor-pointer place-items-center rounded-md outline-none hover:bg-primary-tint focus-visible:ring-2 focus-visible:ring-ring"
									onClick={props.onClearFocus}
								>
									<XIcon className="size-3.5" aria-hidden="true" />
								</button>
							</div>
						)}
					</div>
					{filtered.length ? (
						props.viewMode === 'map' && props.renderTopologyMap !== undefined ? (
							<>
								<div
									data-machines-topology-region=""
									role="region"
									aria-label="Machines topology map"
									className="flex min-h-80 flex-col sm:min-h-96"
								>
									{props.renderTopologyMap({
										machines: filtered,
										knownWorkspaces: view.knownWorkspaces,
										includeUnmatchedCatalogWorkspaces: state === 'all' && focused === undefined,
										selectedEnrollmentId: selectedMachine?.enrollmentId ?? null,
										onSelectMachine: selectMachine,
									})}
								</div>
								{selectedMachine ? (
									<Card padding="flush">
										<div className="border-b border-border-subtle px-4 py-2.5 text-xs font-medium text-muted-foreground">
											Selected machine
										</div>
										<ul aria-label="Selected machine">{renderRow(selectedMachine)}</ul>
									</Card>
								) : null}
							</>
						) : (
							<Card padding="flush">
								<ul
									data-sb-first-content=""
									aria-label="Machines"
									className="divide-y divide-border-subtle"
								>
									{filtered.map(renderRow)}
								</ul>
							</Card>
						)
					) : (
						<Card padding="md">
							<div className="flex flex-col items-center gap-3">
								<p className="text-sm text-muted-foreground">No machines match your filter.</p>
								{state !== 'all' ? (
									<Button
										type="button"
										size="sm"
										variant="secondary"
										onClick={(): void => {
											changeFilter('all');
										}}
									>
										<RotateCcwIcon className="size-3.5" aria-hidden="true" />
										Clear filters
									</Button>
								) : null}
							</div>
						</Card>
					)}
					{view.hasMore && onLoadMore ? (
						<div className="flex justify-center">
							<Button
								type="button"
								variant="secondary"
								size="sm"
								aria-label={view.loadingMore ? 'Loading…' : 'Load more'}
								disabled={view.loadingMore === true}
								onClick={onLoadMore}
							>
								{view.loadingMore ? (
									<>
										<Spinner />
										Loading…
									</>
								) : (
									<>
										<ChevronDownIcon className="size-3.5" aria-hidden="true" />
										Load more
									</>
								)}
							</Button>
						</div>
					) : null}
				</>
			);
		}
		default:
			return assertNever(view);
	}
}

export function MachinesPanel(props: MachinesPanelProps): ReactElement {
	const {
		title = 'Machines',
		pageTitleFromHost,
		view,
		authority,
		operation = idleMachinesOperation,
		onRefresh,
		onRevoke,
	} = props;
	const [localViewMode, setLocalViewMode] = useState<MachinesViewMode>('list');
	const activeViewMode = props.viewMode ?? localViewMode;
	const changeViewMode = (value: unknown): void => {
		const next = machinesViewModeSchema.safeParse(value);
		if (!next.success) return;
		if (props.viewMode === undefined) setLocalViewMode(next.data);
		props.onViewModeChange?.(next.data);
	};
	const [confirmId, setConfirmId] = useState<string | null>(null);
	const requestRevoke = (machine: OrganizationMachineSummary): void =>
		setConfirmId(machine.enrollmentId);
	const target =
		confirmId !== null && view.kind === 'ready' && onRevoke
			? view.machines.find(
					(machine) =>
						machine.enrollmentId === confirmId &&
						evaluateMachineRevokeEligibility(machine, authority, operation).allowed,
				)
			: undefined;
	if (confirmId !== null && !target) setConfirmId(null);
	const showsViewSwitch =
		!props.controlsFromHost &&
		props.renderTopologyMap !== undefined &&
		view.kind === 'ready' &&
		view.machines.length > 0;
	const showsRefresh = onRefresh !== undefined && !props.controlsFromHost;
	const showsEnroll =
		props.onEnrollMachine !== undefined && !(view.kind === 'ready' && view.machines.length === 0);
	const showsPanelControls = showsViewSwitch || showsRefresh || showsEnroll;
	return (
		<section className="flex min-w-0 flex-col gap-4 wrap-anywhere">
			{pageTitleFromHost && !showsPanelControls ? null : (
				<div className="flex flex-wrap items-center justify-between gap-3">
					{pageTitleFromHost ? null : (
						<h2 className="text-xl font-semibold tracking-tight text-foreground">{title}</h2>
					)}
					<div className="ml-auto flex flex-wrap items-center gap-2">
						{showsViewSwitch ? (
							<MachinesViewSwitch value={activeViewMode} onChange={changeViewMode} />
						) : null}
						{showsRefresh ? (
							<Button type="button" variant="secondary" size="sm" onClick={onRefresh}>
								<RefreshCwIcon aria-hidden="true" />
								Refresh
							</Button>
						) : null}
						{showsEnroll ? <EnrollButton {...props} /> : null}
					</div>
				</div>
			)}
			<AuthorityNotice {...props} />
			<OperationFeedback {...props} onRequestRevoke={onRevoke ? requestRevoke : undefined} />
			<MachineList
				{...props}
				viewMode={activeViewMode}
				onRequestRevoke={onRevoke ? requestRevoke : undefined}
			/>
			{props.onboardDrawerSlot}
			{target && onRevoke && view.kind === 'ready' ? (
				<MachineRevokeDialog
					target={target}
					knownWorkspaces={view.knownWorkspaces}
					onCancel={(): void => setConfirmId(null)}
					onRevoke={onRevoke}
				/>
			) : null}
		</section>
	);
}

export function MachinesViewSwitch(props: {
	readonly value: MachinesViewMode;
	readonly onChange: (value: MachinesViewMode) => void;
	readonly disabled?: boolean;
}): ReactElement {
	return (
		<Tabs
			value={props.value}
			onValueChange={(value) => {
				if (value === 'list' || value === 'map') props.onChange(value);
			}}
		>
			<TabsList layout="fit" aria-label="Machines view">
				<TabsTrigger phoneHitbox disabled={Boolean(props.disabled)} size="sm" value="list">
					<ListIcon className="size-3.5" aria-hidden="true" />
					List
				</TabsTrigger>
				<TabsTrigger phoneHitbox disabled={Boolean(props.disabled)} size="sm" value="map">
					<NetworkIcon className="size-3.5" aria-hidden="true" />
					Map
				</TabsTrigger>
			</TabsList>
		</Tabs>
	);
}
