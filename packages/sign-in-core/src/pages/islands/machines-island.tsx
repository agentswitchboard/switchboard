import {
	MachinesPanel,
	MachinesViewSwitch,
	machinesViewModeSchema,
	isMachinesOperationBusy,
	type MachineAllowanceChange,
	type MachineProfilePolicyChange,
	type OpenOnboardHarnessInput,
	type MachineStateFilter,
	type MachinesViewMode,
	type MachinesOperationState,
	type MachinesPanelProps,
	type MachinesViewState,
	type OrganizationMachineSummary,
	type MachinesTopologyRenderContext,
} from '@agent-collaboration/switchboard-auth-ui/machines';
import { lazyChunk, ChunkErrorBoundary } from '@agent-collaboration/switchboard-ui';
import { TopbarRefreshButton } from '@agent-collaboration/switchboard-ui/shell';
import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { useInfiniteQuery, useQuery, QueryErrorResetBoundary } from '@tanstack/react-query';
import { AlertCircleIcon } from 'lucide-react';
import {
	Suspense,
	useContext,
	useCallback,
	useState,
	useSyncExternalStore,
	useTransition,
	type ReactElement,
} from 'react';

import { loadedScopeLabel, type AgentLocalSearchItem } from './agent-surface/agent-local-search';
import { AgentPageLocation } from './agent-surface/use-agent-location';
import { verifySecondFactor } from './browser-second-factor';
import { DeferredStepUpConfirmation } from './deferred-step-up';
import { createPageClock, useMountedRef, useConfirmationQueue } from './island-subscriptions';
import { LiveSwitchboardShell, signedInPersonLink } from './live-switchboard-shell';
import {
	loadMachineHarnessSnapshots,
	setMachineProfilePolicyWithStepUp,
} from './machines-harnesses-calls';
import {
	revokeOrganizationMachineEnrollment,
	type ConfirmSecondFactor,
	type OrganizationAdminLink,
} from './organization-admin-calls';
import { revokeOutcomeWords, workspaceConfirmationHeading } from './organization-admin-outcomes';
import { confirmBrowserPasskey } from './passkey-step-up';
import { centralQueryKey, PersonLinkQueryFailure } from './person-link-query-factories';
import { usePersonLinkStore, type PersonLinkStore } from './person-link-store';
import {
	loadOrganizationMachinesPage,
	loadMachinesKnownWorkspaces,
	machinePageFailure,
	setMachineWorkspaceAllowanceWithStepUp,
} from './person-machines-calls';
import { RouteTransitionSkeleton } from './route-transition-skeleton';
import type { SignedInAppState } from './sign-in-island-state';
import { RouteSearch } from './signed-in-route-search';

const LazyOnboardHarnessDrawer = lazyChunk(() => import('./machines-onboarding-chunk'));
const Topology = lazyChunk(() => import('./machines-topology-chunk'));

function distinctEnrollments(
	machines: readonly OrganizationMachineSummary[],
): OrganizationMachineSummary[] {
	const seen = new Set<string>();
	return machines.filter(({ enrollmentId }) => {
		if (seen.has(enrollmentId)) return false;
		seen.add(enrollmentId);
		return true;
	});
}

/** Published to the agent under the enrollment ID, the one key rows, map and focus share. */
function machineItem(machine: OrganizationMachineSummary): {
	readonly itemKind: 'machine';
	readonly itemId: string;
	readonly title: string;
} {
	return { itemKind: 'machine', itemId: machine.enrollmentId, title: machine.label };
}

function machineSearchItem(machine: OrganizationMachineSummary): AgentLocalSearchItem {
	const workspaces = [
		...new Set(
			machine.allowedWorkspaces
				.filter((allowance) => allowance.state === 'active')
				.map(({ workspaceId, workspaceName }) => workspaceName ?? workspaceId),
		),
	];
	return {
		label: machine.label,
		detail: machine.state === 'revoked' ? 'Revoked' : workspaces.join(', ') || 'No workspaces',
		searchText: [
			machine.label,
			machine.machineId,
			machine.enrollmentId,
			...machine.allowedWorkspaces.flatMap(({ workspaceId, workspaceName }) => [
				workspaceId,
				workspaceName ?? '',
			]),
		].join('\n'),
		target: { kind: 'select-item', itemKind: 'machine', itemId: machine.enrollmentId },
	};
}

function initialCursor(): string | null {
	return null;
}
function useInventory(
	store: PersonLinkStore,
	confirmSecondFactor: ConfirmSecondFactor,
): {
	readonly operation: MachinesOperationState;
	readonly refreshing: boolean;
	readonly harnessesStale: boolean;
	readonly harnesses: Pick<
		MachinesPanelProps,
		| 'nowMs'
		| 'harnessSnapshotsByMachineId'
		| 'harnessesLoading'
		| 'harnessesUnavailableMessage'
		| 'policyBusyProfileIds'
		| 'onSetProfilePolicy'
		| 'onOpenOnboardHarness'
		| 'onboardDrawerSlot'
	>;
	readonly view: MachinesViewState;
} & Required<
	Pick<MachinesPanelProps, 'onRefresh' | 'onLoadMore' | 'onRevoke' | 'onToggleWorkspaceAllowance'>
> {
	const mounted = useMountedRef();
	const [clock] = useState(() => createPageClock(Date.now, 60_000));
	const nowMs = useSyncExternalStore(clock.subscribe, clock.getSnapshot, clock.getSnapshot);
	const current = (): boolean => mounted.current && store.isActive();
	const link: OrganizationAdminLink = {
		...store.link,
		call: (request, confirm, proceed) =>
			store.call(request, confirm, () => current() && proceed?.() !== false),
	};
	const client = { link, nextId: signedInPersonLink.nextId };
	const readClient = { link: store.checked, nextId: client.nextId };
	const { organizationId, sessionGeneration } = store.getSnapshot();
	const key = centralQueryKey(sessionGeneration, organizationId, 'listOrganizationMachines', {
		shape: 'infinite',
		limit: 50,
		stateFilter: 'all',
	});
	const inventory = useInfiniteQuery(
		{
			queryKey: key,
			initialPageParam: initialCursor(),
			staleTime: 15_000,
			queryFn: async ({ pageParam }) => {
				const page = await loadOrganizationMachinesPage({
					...readClient,
					...(pageParam === null ? {} : { after: pageParam }),
				});
				if (page.kind !== 'loaded') throw new Error(machinePageFailure(page).message);
				return page;
			},
			getNextPageParam: (page) => page.next,
		},
		store.queryClient,
	);
	const workspaces = useQuery(
		{
			queryKey: centralQueryKey(sessionGeneration, organizationId, 'listOrganizationWorkspaces', {
				shape: 'options',
				limit: 100,
			}),
			staleTime: 15_000,
			queryFn: () => loadMachinesKnownWorkspaces(readClient),
		},
		store.queryClient,
	);
	const harnesses = useQuery(
		{
			queryKey: centralQueryKey(sessionGeneration, organizationId, 'listMachineHarnessSnapshots', {
				shape: 'all',
			}),
			enabled: inventory.isSuccess,
			staleTime: 15_000,
			queryFn: async ({ signal }) => {
				const data = await loadMachineHarnessSnapshots({
					...readClient,
					shouldContinue: () => !signal.aborted,
				});
				signal.throwIfAborted();
				if (data.kind === 'unavailable') throw new Error(data.message);
				return data;
			},
		},
		store.queryClient,
	);
	const [busyProfileIds, setBusyProfileIds] = useState<ReadonlySet<string>>(new Set());
	const [onboardingTarget, setOnboardingTarget] = useState<OpenOnboardHarnessInput | null>(null);
	const [operation, setOperation] = useState<MachinesOperationState>({ kind: 'idle' });
	const refreshing =
		(inventory.isFetching && !inventory.isFetchingNextPage) ||
		workspaces.isFetching ||
		harnesses.isFetching;
	const failure =
		inventory.error instanceof PersonLinkQueryFailure &&
		inventory.error.detail.kind === 'link-refused' &&
		inventory.error.detail.reason.kind === 'notPermitted'
			? 'You do not have permission to view machines.'
			: 'Machines could not be loaded right now. Try again.';
	const view: MachinesViewState =
		inventory.isError && (!inventory.isFetchNextPageError || !inventory.data)
			? { kind: 'unavailable', message: failure }
			: inventory.data
				? {
						kind: 'ready',
						machines: distinctEnrollments(inventory.data.pages.flatMap((page) => page.machines)),
						knownWorkspaces: workspaces.isError ? [] : (workspaces.data ?? []),
						hasMore: inventory.hasNextPage,
						loadingMore: inventory.isFetching,
					}
				: { kind: 'loading' };
	function refresh(): void {
		if (!current() || refreshing || isMachinesOperationBusy(operation)) return;
		setOperation({ kind: 'idle' });
		store.queryClient.setQueryData<typeof inventory.data>(
			key,
			(previous) =>
				previous && {
					pages: previous.pages.slice(0, 1),
					pageParams: previous.pageParams.slice(0, 1),
				},
		);
		void inventory.refetch({ cancelRefetch: true }).then((result) => {
			if (current() && result.isSuccess) void harnesses.refetch();
		});
		void workspaces.refetch();
	}
	async function loadMore(): Promise<void> {
		if (!current() || !inventory.hasNextPage || inventory.isFetching || refreshing) return;
		const result = await inventory.fetchNextPage({ cancelRefetch: false });
		if (current() && result.isFetchNextPageError)
			setOperation((previous) =>
				isMachinesOperationBusy(previous) ? previous : { kind: 'failed', message: failure },
			);
	}
	function finishWrite(
		next: MachinesOperationState,
		update?: (machine: OrganizationMachineSummary) => OrganizationMachineSummary,
	): void {
		if (!current()) return;
		if (update)
			store.queryClient.setQueryData<typeof inventory.data>(
				key,
				(previous) =>
					previous && {
						...previous,
						pages: previous.pages.map((page) => ({ ...page, machines: page.machines.map(update) })),
					},
			);
		setOperation(next);
	}
	function writableEnrollment(enrollmentId: string): OrganizationMachineSummary | undefined {
		if (!current() || refreshing || view.kind !== 'ready' || isMachinesOperationBusy(operation))
			return undefined;
		return view.machines.find(
			(machine) => machine.enrollmentId === enrollmentId && machine.state === 'active',
		);
	}

	async function toggle(change: MachineAllowanceChange): Promise<void> {
		const machine = writableEnrollment(change.enrollmentId);
		if (!machine) return;
		setOperation({ kind: 'updating_allowance', ...change });
		const result = await setMachineWorkspaceAllowanceWithStepUp({
			...client,
			confirmSecondFactor,
			machineId: machine.machineId,
			workspaceId: change.workspaceId,
			state: change.nextState,
		});
		if (result.kind === 'failed') return finishWrite(result);
		finishWrite(
			{
				kind: 'succeeded',
				summary:
					result.allowance.state === 'active'
						? 'Workspace access granted.'
						: 'Workspace access withdrawn.',
			},
			(row) =>
				row.enrollmentId === change.enrollmentId
					? { ...row, allowedWorkspaces: [...row.allowedWorkspaces, result.allowance] }
					: row,
		);
	}

	async function revoke(enrollmentId: string): Promise<void> {
		if (!writableEnrollment(enrollmentId)) return;
		setOperation({ kind: 'revoking', enrollmentId });
		const result = await revokeOrganizationMachineEnrollment({
			link,
			confirmSecondFactor,
			body: { operationId: client.nextId(), enrollmentId },
		});
		if (result.kind !== 'revoked' && result.kind !== 'already-ended')
			return finishWrite({ kind: 'failed', message: revokeOutcomeWords(result) });
		finishWrite({ kind: 'succeeded', summary: 'Machine enrollment revoked.' }, (row) =>
			row.enrollmentId === enrollmentId ? { ...row, state: 'revoked' } : row,
		);
	}
	async function changePolicy(change: MachineProfilePolicyChange): Promise<void> {
		if (
			busyProfileIds.has(change.profileId) ||
			writableEnrollment(change.enrollmentId)?.machineId !== change.machineId
		)
			return;
		setBusyProfileIds((previous) => new Set(previous).add(change.profileId));
		const result = await setMachineProfilePolicyWithStepUp({
			...client,
			...change,
			confirmSecondFactor,
		});
		if (!current()) return;
		if (result.kind === 'applied') {
			finishWrite({ kind: 'succeeded', summary: 'Account setting saved.' });
			await harnesses.refetch();
		} else finishWrite(result);
		if (current())
			setBusyProfileIds((previous) => {
				const next = new Set(previous);
				next.delete(change.profileId);
				return next;
			});
	}
	// Query retains the last successful snapshot on a transient refetch error.
	const data = harnesses.data;
	const target =
		onboardingTarget &&
		view.kind === 'ready' &&
		view.machines.some(
			(machine) =>
				machine.state === 'active' &&
				machine.enrollmentId === onboardingTarget.enrollmentId &&
				machine.machineId === onboardingTarget.machineId,
		)
			? onboardingTarget
			: null;

	return {
		harnessesStale: harnesses.isRefetchError && data !== undefined,
		harnesses: {
			nowMs,
			harnessSnapshotsByMachineId: data?.snapshotsByMachineId,
			harnessesLoading: harnesses.isPending,
			harnessesUnavailableMessage:
				harnesses.isError && !data
					? 'Harness accounts could not be loaded. Refresh to try again.'
					: null,
			policyBusyProfileIds: busyProfileIds,
			onSetProfilePolicy: (change): void => {
				void changePolicy(change);
			},
			onOpenOnboardHarness: setOnboardingTarget,
			onboardDrawerSlot: target ? (
				<ChunkErrorBoundary onRetry={LazyOnboardHarnessDrawer.retry}>
					<Suspense fallback={<RouteTransitionSkeleton label="Loading onboarding…" />}>
						<LazyOnboardHarnessDrawer
							key={target.enrollmentId}
							{...target}
							{...client}
							readLink={store.checked}
							now={Date.now}
							handoffKey={data?.handoffKeyByMachineId[target.machineId] ?? null}
							confirmSecondFactor={confirmSecondFactor}
							onClose={() => setOnboardingTarget(null)}
							onCompleted={() => {
								void harnesses.refetch();
							}}
						/>
					</Suspense>
				</ChunkErrorBoundary>
			) : null,
		},
		view,
		operation,
		refreshing,
		onRefresh: refresh,
		onLoadMore: (): void => {
			void loadMore();
		},
		onToggleWorkspaceAllowance: (change: MachineAllowanceChange): void => {
			void toggle(change);
		},
		onRevoke: (enrollmentId: string): void => {
			void revoke(enrollmentId);
		},
	};
}

function MachinesRoute({
	state,
	store,
}: {
	readonly state: SignedInAppState;
	readonly store: PersonLinkStore;
}): ReactElement {
	const { organizationName, role } = state.navigation.activeOrganization;
	const pendingConfirmations = useConfirmationQueue();
	const [heading, setHeading] = useState('');
	const inventory = useInventory(store, (action = '') => {
		setHeading(workspaceConfirmationHeading(action));
		return pendingConfirmations.request();
	});
	const { view, operation, refreshing } = inventory;
	const routeSearch = useContext(RouteSearch);
	const [focusedEnrollmentId, setFocusedEnrollmentId] = useState<string | null>(null);
	const [mapEnrollmentId, setMapEnrollmentId] = useState<string | null>(null);
	const [stateFilter, setStateFilter] = useState<MachineStateFilter>('active');
	const [localMode, setViewMode] = useState<MachinesViewMode>(
		() =>
			machinesViewModeSchema.safeParse(new URLSearchParams(window.location.search).get('view'))
				.data ?? 'list',
	);
	const viewMode = routeSearch ? (routeSearch.view ?? 'list') : localMode;
	const [isViewTransitionPending, startViewTransition] = useTransition();
	const changeView = useCallback(
		(next: MachinesViewMode): void => {
			if (routeSearch) {
				startViewTransition(() => routeSearch.replace({ view: next === 'map' ? next : undefined }));
				return;
			}
			const url = new URL(window.location.href);
			if (next === 'map') url.searchParams.set('view', next);
			else url.searchParams.delete('view');
			window.history.replaceState(window.history.state, '', url);
			startViewTransition(() => setViewMode(next));
		},
		[routeSearch],
	);
	const renderMap = useCallback(
		(context: MachinesTopologyRenderContext): ReactElement => (
			<Topology organizationName={organizationName} {...context} />
		),
		[organizationName],
	);
	const machines = view.kind === 'ready' ? view.machines : [];
	const selectedMachine = machines.find(
		({ enrollmentId }) =>
			enrollmentId === (focusedEnrollmentId ?? (viewMode === 'map' ? mapEnrollmentId : null)),
	);
	function focusMachine(enrollmentId: string): void {
		const machine = machines.find((candidate) => candidate.enrollmentId === enrollmentId);
		if (machine === undefined) return;
		if (viewMode !== 'list') changeView('list');
		setStateFilter((current) =>
			current === 'all' || current === machine.state ? current : machine.state,
		);
		setFocusedEnrollmentId(enrollmentId);
	}
	const viewSwitch = (
		<MachinesViewSwitch
			value={viewMode}
			onChange={changeView}
			disabled={view.kind !== 'ready' || view.machines.length === 0}
		/>
	);
	const refreshProps = {
		refreshing,
		disabled: refreshing || isMachinesOperationBusy(operation),
		onRefresh: inventory.onRefresh,
	};
	return (
		<LiveSwitchboardShell
			navigation={state.navigation}
			personLink={signedInPersonLink}
			topbarTitleSlot={viewSwitch}
			phoneTopbarViewSlot={viewSwitch}
			topbarRightSlot={<TopbarRefreshButton {...refreshProps} />}
			phoneTopbarRightSlot={<TopbarRefreshButton {...refreshProps} iconOnly />}
		>
			<div aria-busy={isViewTransitionPending}>
				{inventory.harnessesStale ? (
					<Alert variant="warning">
						Harness refresh failed. Showing the last loaded snapshots.
					</Alert>
				) : null}
				{isViewTransitionPending ? <RouteTransitionSkeleton label="Loading map…" /> : null}
				<AgentPageLocation
					page="machines"
					selection={selectedMachine === undefined ? null : machineItem(selectedMachine)}
					listFilter={{ filterId: 'machines-view', label: viewMode }}
					visibleItems={machines
						.filter((machine) => machine.state === 'active')
						.slice(0, 50)
						.map(machineItem)}
					{...(view.kind === 'ready'
						? {
								localSearch: {
									items: machines.map(machineSearchItem),
									scopeLabel: loadedScopeLabel(machines.length, 'machine', 'machines'),
									...(view.hasMore === true
										? {
												loadMore: {
													label: 'Load more',
													pending: view.loadingMore === true,
													onLoad: inventory.onLoadMore,
												},
											}
										: {}),
									onSelectItem: (_itemKind: string, itemId: string): void => focusMachine(itemId),
								},
							}
						: {})}
					availableCardKinds={state.navigation.showOrganizationAdmin ? ['createWorkspace'] : []}
					onViewAction={(action) => {
						if (
							action.kind === 'set-filter' &&
							action.filterId === 'machines-view' &&
							(action.value === 'list' || action.value === 'map')
						)
							changeView(action.value);
						if ('itemId' in action && action.itemKind === 'machine') focusMachine(action.itemId);
					}}
				/>
				<ChunkErrorBoundary onRetry={Topology.retry}>
					<Suspense fallback={<RouteTransitionSkeleton label="Loading map…" />}>
						<MachinesPanel
							{...inventory.harnesses}
							canManageHarnesses
							focusedEnrollmentId={focusedEnrollmentId}
							onClearFocus={() => setFocusedEnrollmentId(null)}
							selectedEnrollmentId={mapEnrollmentId}
							onSelectMachine={setMapEnrollmentId}
							stateFilter={stateFilter}
							onStateFilterChange={setStateFilter}
							pageTitleFromHost
							controlsFromHost
							view={view}
							operation={operation}
							authority={
								role === 'owner'
									? { kind: 'can_manage' }
									: {
											kind: 'read_only',
											reason:
												'Only organization owners can manage machine enrollments or workspace access.',
										}
							}
							viewMode={viewMode}
							onViewModeChange={changeView}
							renderTopologyMap={renderMap}
							onRefresh={inventory.onRefresh}
							onLoadMore={inventory.onLoadMore}
							onToggleWorkspaceAllowance={inventory.onToggleWorkspaceAllowance}
							onRevoke={inventory.onRevoke}
							stepUpSlot={
								pendingConfirmations.shown ? (
									<DeferredStepUpConfirmation
										presentation="dialog"
										heading={heading}
										verify={verifySecondFactor}
										confirmPasskey={confirmBrowserPasskey}
										finish={pendingConfirmations.finish}
									/>
								) : null
							}
						/>
					</Suspense>
				</ChunkErrorBoundary>
			</div>
		</LiveSwitchboardShell>
	);
}

function MachinesIsland({ state }: { readonly state: SignedInAppState }): ReactElement {
	const store = usePersonLinkStore();
	const { organizationId } = state.navigation.activeOrganization;
	if (!store || store.getSnapshot().organizationId !== organizationId)
		return (
			<Alert variant="destructive">
				<AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
				<AlertDescription>Machines are unavailable. Reload the page to try again.</AlertDescription>
			</Alert>
		);
	return (
		<QueryErrorResetBoundary>
			{({ reset }) => (
				<ChunkErrorBoundary resetKey={organizationId} onRetry={reset}>
					<MachinesRoute key={organizationId} state={state} store={store} />
				</ChunkErrorBoundary>
			)}
		</QueryErrorResetBoundary>
	);
}

export function renderMachinesIsland(state: SignedInAppState): ReactElement {
	return <MachinesIsland state={state} />;
}
