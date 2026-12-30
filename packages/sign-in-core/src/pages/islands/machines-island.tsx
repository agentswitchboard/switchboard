import {
	MachinesPanel,
	MachinesViewSwitch,
	machinesViewModeSchema,
	isMachinesOperationBusy,
	type MachineAllowanceChange,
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
import {
	useSuspenseInfiniteQuery,
	useInfiniteQuery,
	useQuery,
	type InfiniteData,
	type UseInfiniteQueryResult,
} from '@tanstack/react-query';
import { AlertCircleIcon } from 'lucide-react';
import {
	Suspense,
	useContext,
	useCallback,
	useState,
	useTransition,
	type ReactElement,
} from 'react';

import { loadedScopeLabel, type AgentLocalSearchItem } from './agent-surface/agent-local-search';
import { AgentPageLocation } from './agent-surface/use-agent-location';
import { verifySecondFactor } from './browser-second-factor';
import { DeferredStepUpConfirmation } from './deferred-step-up';
import { useMountedRef, useConfirmationQueue } from './island-subscriptions';
import { machinesKnownWorkspacesQuery } from './known-workspaces-query';
import { LiveSwitchboardShell, signedInPersonLink } from './live-switchboard-shell';
import { machinesInventoryQuery } from './machine-directory-queries';
import {
	revokeOrganizationMachineEnrollment,
	type ConfirmSecondFactor,
	type OrganizationAdminLink,
} from './organization-admin-calls';
import { revokeOutcomeWords, workspaceConfirmationHeading } from './organization-admin-outcomes';
import { confirmBrowserPasskey } from './passkey-step-up';
import { PersonLinkQueryFailure } from './person-link-query-factories';
import { usePersonLinkStore, type PersonLinkStore } from './person-link-store';
import { setMachineWorkspaceAllowanceWithStepUp, type MachinesPage } from './person-machines-calls';
import { RouteDataBoundary } from './route-data-boundary';
import { RouteTransitionSkeleton } from './route-transition-skeleton';
import type { SignedInAppState } from './sign-in-island-state';
import { RouteSearch } from './signed-in-route-search';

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

function useWorkspaceCatalog(
	store: PersonLinkStore,
): import('@tanstack/react-query').UseQueryResult<
	Awaited<ReturnType<typeof import('./person-machines-calls').loadMachinesKnownWorkspaces>>
> {
	return useQuery(
		machinesKnownWorkspacesQuery(store, signedInPersonLink.nextId),
		store.queryClient,
	);
}
interface MachinesRouteProps {
	readonly state: SignedInAppState;
	readonly workspaces: ReturnType<typeof useWorkspaceCatalog>;
	readonly store: PersonLinkStore;
}

interface MachinesContentProps extends MachinesRouteProps {
	readonly inventory: Pick<
		UseInfiniteQueryResult<InfiniteData<MachinesPage>>,
		| 'data'
		| 'error'
		| 'isFetching'
		| 'isFetchingNextPage'
		| 'isError'
		| 'isSuccess'
		| 'isFetchNextPageError'
		| 'hasNextPage'
		| 'refetch'
		| 'fetchNextPage'
	>;
	readonly fallbackError?: unknown;
	readonly onErrorRetry?: () => void;
}

function machinesFailureMessage(error: unknown): string {
	return error instanceof PersonLinkQueryFailure &&
		error.detail.kind === 'link-refused' &&
		error.detail.reason.kind === 'notPermitted'
		? 'You do not have permission to view machines.'
		: 'Machines could not be loaded right now. Try again.';
}

function useInventory(
	{ store, workspaces, inventory, fallbackError, onErrorRetry }: MachinesContentProps,
	confirmSecondFactor: ConfirmSecondFactor,
): {
	readonly operation: MachinesOperationState;
	readonly refreshing: boolean;
	readonly view: MachinesViewState;
} & Required<
	Pick<MachinesPanelProps, 'onRefresh' | 'onLoadMore' | 'onRevoke' | 'onToggleWorkspaceAllowance'>
> {
	const mounted = useMountedRef();
	const current = (): boolean => mounted.current && store.isActive();
	const link: OrganizationAdminLink = {
		...store.link,
		call: (request, confirm) => store.call(request, confirm, current),
	};
	const client = { link, nextId: signedInPersonLink.nextId };
	const key = machinesInventoryQuery(store, client.nextId).queryKey;
	const [explicitWorkspaceRefreshFailed, setExplicitWorkspaceRefreshFailed] = useState(false);
	if (workspaces.isSuccess && explicitWorkspaceRefreshFailed)
		setExplicitWorkspaceRefreshFailed(false);
	const [explicitRefreshFailed, setExplicitRefreshFailed] = useState(false);
	if (inventory.isSuccess && explicitRefreshFailed) setExplicitRefreshFailed(false);
	const [operation, setOperation] = useState<MachinesOperationState>({ kind: 'idle' });
	const refreshing =
		(inventory.isFetching && !inventory.isFetchingNextPage) || workspaces.isFetching;
	const failure = machinesFailureMessage(inventory.error ?? fallbackError);
	const pages = inventory.data?.pages;
	const firstPage = pages?.[0];
	const view: MachinesViewState =
		!pages || firstPage?.kind !== 'loaded'
			? {
					kind: 'unavailable',
					message:
						firstPage?.kind === 'not-permitted'
							? 'You do not have permission to view machines.'
							: failure,
				}
			: inventory.isError && explicitRefreshFailed && !inventory.isFetchNextPageError
				? { kind: 'unavailable', message: failure }
				: {
						kind: 'ready',
						machines: distinctEnrollments(
							pages.flatMap((page) => (page.kind === 'loaded' ? page.machines : [])),
						),
						knownWorkspaces: explicitWorkspaceRefreshFailed ? [] : (workspaces.data ?? []),
						hasMore: inventory.hasNextPage,
						loadingMore: inventory.isFetching,
					};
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
		setExplicitRefreshFailed(false);
		void inventory.refetch({ cancelRefetch: true }).then((result) => {
			if (!current()) return;
			if (result.isError) setExplicitRefreshFailed(true);
			else if (view.kind === 'unavailable') onErrorRetry?.();
		});
		setExplicitWorkspaceRefreshFailed(false);
		void workspaces.refetch().then((result) => {
			if (current() && result.isError) setExplicitWorkspaceRefreshFailed(true);
		});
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
						pages: previous.pages.map((page) =>
							page.kind === 'loaded' ? { ...page, machines: page.machines.map(update) } : page,
						),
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
	return {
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

function MachinesRoute(props: MachinesRouteProps): ReactElement {
	const inventory = useSuspenseInfiniteQuery(
		machinesInventoryQuery(props.store, signedInPersonLink.nextId),
		props.store.queryClient,
	);
	return <MachinesRouteContent {...props} inventory={inventory} />;
}

function MachinesRecoveryFallback({
	caughtError,
	retry,
	...props
}: MachinesRouteProps & {
	readonly caughtError: unknown;
	readonly retry: () => void;
}): ReactElement {
	const inventory = useInfiniteQuery(
		{
			...machinesInventoryQuery(props.store, signedInPersonLink.nextId),
			refetchOnMount: false,
			retryOnMount: false,
		},
		props.store.queryClient,
	);
	return (
		<MachinesRouteContent
			{...props}
			inventory={inventory}
			fallbackError={caughtError}
			onErrorRetry={retry}
		/>
	);
}

function MachinesRouteContent(props: MachinesContentProps): ReactElement {
	const { state } = props;
	const { organizationName, role } = state.navigation.activeOrganization;
	const pendingConfirmations = useConfirmationQueue();
	const [heading, setHeading] = useState('');
	const inventory = useInventory(props, (action = '') => {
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
			fullBleed={viewMode === 'map'}
			topbarTitleSlot={viewSwitch}
			phoneTopbarViewSlot={viewSwitch}
			topbarRightSlot={<TopbarRefreshButton {...refreshProps} />}
			phoneTopbarRightSlot={<TopbarRefreshButton {...refreshProps} iconOnly />}
		>
			<div
				aria-busy={isViewTransitionPending}
				className={
					viewMode === 'map'
						? 'flex min-h-0 flex-1 flex-col gap-4 px-4 pt-4 sm:overflow-y-auto sm:px-6 sm:py-5'
						: undefined
				}
			>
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
	return <MachinesData state={state} store={store} />;
}
function MachinesData({
	state,
	store,
}: {
	readonly state: SignedInAppState;
	readonly store: PersonLinkStore;
}): ReactElement {
	const { organizationId } = state.navigation.activeOrganization;
	const workspaces = useWorkspaceCatalog(store);
	return (
		<RouteDataBoundary
			key={organizationId}
			pending={<RouteTransitionSkeleton label="Loading machines…" />}
			renderFailure={(error, retry) => (
				<MachinesRecoveryFallback
					state={state}
					store={store}
					workspaces={workspaces}
					caughtError={error}
					retry={retry}
				/>
			)}
		>
			<MachinesRoute workspaces={workspaces} state={state} store={store} />
		</RouteDataBoundary>
	);
}

export function renderMachinesIsland(state: SignedInAppState): ReactElement {
	return <MachinesIsland state={state} />;
}
