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
	useTransition,
	type ReactElement,
} from 'react';

import { AgentPageLocation } from './agent-surface/use-agent-location';
import { verifySecondFactor } from './browser-second-factor';
import { usableLocalStorage } from './browser-storage';
import { DeferredStepUpConfirmation } from './deferred-step-up';
import { useMountedRef, useConfirmationQueue } from './island-subscriptions';
import { LiveSwitchboardShell, signedInPersonLink } from './live-switchboard-shell';
import {
	reconcileMachineHandoffKeyPin,
	type MachineHandoffKeyPinState,
} from './machine-handoff-key-pin';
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

async function loadPinnedHarnesses(
	client: Parameters<typeof loadMachineHarnessSnapshots>[0],
	organizationId: string,
	signal: AbortSignal,
	now: () => number,
): Promise<{
	readonly snapshotsByMachineId: NonNullable<MachinesPanelProps['harnessSnapshotsByMachineId']>;
	readonly pins: Readonly<Record<string, MachineHandoffKeyPinState>>;
}> {
	const data = await loadMachineHarnessSnapshots({
		...client,
		shouldContinue: () => !signal.aborted,
	});
	if (data.kind === 'unavailable') throw new Error(data.message);
	signal.throwIfAborted();
	const storage = usableLocalStorage();
	const nowMs = now();
	const pins: Record<string, MachineHandoffKeyPinState> = {};
	for (const [machineId, observedKey] of Object.entries(data.handoffKeyByMachineId)) {
		if (!observedKey) continue;
		const { enrollmentId } = observedKey;
		pins[machineId + ':' + enrollmentId] = reconcileMachineHandoffKeyPin({
			storage,
			organizationId,
			machineId,
			enrollmentId,
			observedKey,
			nowMs,
		});
	}
	return { snapshotsByMachineId: data.snapshotsByMachineId, pins };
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
				return loadPinnedHarnesses(readClient, organizationId, signal, Date.now);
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
			finishWrite({ kind: 'succeeded', summary: 'Harness policy updated.' });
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
							handoffKeyState={
								data?.pins[target.machineId + ':' + target.enrollmentId] ?? { kind: 'missing' }
							}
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
	const [searchQuery, setSearchQuery] = useState('');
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
	const refreshProps = {
		refreshing,
		disabled: refreshing || isMachinesOperationBusy(operation),
		onRefresh: inventory.onRefresh,
	};
	return (
		<LiveSwitchboardShell
			navigation={state.navigation}
			personLink={signedInPersonLink}
			topbarTitleSlot={
				<MachinesViewSwitch
					value={viewMode}
					onChange={changeView}
					disabled={view.kind !== 'ready' || view.machines.length === 0}
				/>
			}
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
					selection={null}
					listFilter={{ filterId: 'machines-view', label: viewMode }}
					visibleItems={
						view.kind === 'ready'
							? view.machines
									.filter((machine) => machine.state === 'active')
									.slice(0, 50)
									.map((machine) => ({
										itemKind: 'machine',
										itemId: machine.machineId,
										title: machine.label,
									}))
							: []
					}
					availableCardKinds={state.navigation.showOrganizationAdmin ? ['createWorkspace'] : []}
					onViewAction={(action) => {
						if (
							action.kind === 'set-filter' &&
							action.filterId === 'machines-view' &&
							(action.value === 'list' || action.value === 'map')
						)
							changeView(action.value);
						if ('itemId' in action && action.itemKind === 'machine') {
							if (viewMode !== 'list') changeView('list');
							setStateFilter('active');
							setSearchQuery(action.itemId);
						}
					}}
				/>
				<ChunkErrorBoundary onRetry={Topology.retry}>
					<Suspense fallback={<RouteTransitionSkeleton label="Loading map…" />}>
						<MachinesPanel
							{...inventory.harnesses}
							canManageHarnesses
							searchQuery={searchQuery}
							onSearchQueryChange={setSearchQuery}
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
