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
import { TopbarRefreshButton } from '@agent-collaboration/switchboard-ui/shell';
import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { AlertCircleIcon } from 'lucide-react';
import {
	lazy,
	useCallback,
	useState,
	useSyncExternalStore,
	useTransition,
	type ReactElement,
} from 'react';

import { AgentPageLocation } from './agent-surface/use-agent-location';
import { verifySecondFactor } from './browser-second-factor';
import { DeferredStepUpConfirmation } from './deferred-step-up';
import { createIslandStore, useConfirmationQueue, type IslandStore } from './island-subscriptions';
import { LiveSwitchboardShell, signedInPersonLink } from './live-switchboard-shell';
import {
	revokeOrganizationMachineEnrollment,
	type ConfirmSecondFactor,
	type OrganizationAdminLink,
} from './organization-admin-calls';
import { revokeOutcomeWords, workspaceConfirmationHeading } from './organization-admin-outcomes';
import { confirmBrowserPasskey } from './passkey-step-up';
import { centralQueryKey } from './person-link-query-factories';
import { usePersonLinkStore, type PersonLinkStore } from './person-link-store';
import {
	loadOrganizationMachinesPage,
	loadMachinesKnownWorkspaces,
	machinePageFailure,
	setMachineWorkspaceAllowanceWithStepUp,
} from './person-machines-calls';
import { RouteTransitionSkeleton } from './route-transition-skeleton';
import type { SignedInAppState } from './sign-in-island-state';

const Topology = lazy(() => import('./machines-topology-chunk'));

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

interface MachinesInventorySnapshot {
	readonly refreshing: boolean;
	readonly view: MachinesViewState;
	readonly operation: MachinesOperationState;
}

type InventoryController = Pick<
	IslandStore<MachinesInventorySnapshot>,
	'subscribe' | 'getSnapshot'
> &
	Required<
		Pick<MachinesPanelProps, 'onRefresh' | 'onLoadMore' | 'onRevoke' | 'onToggleWorkspaceAllowance'>
	>;

function createInventory(
	store: PersonLinkStore,
	confirmSecondFactor: ConfirmSecondFactor,
): InventoryController {
	let active = false;
	let loadGeneration = 0;
	let cursorGeneration = 0;
	let cursor: string | null = null;
	let refreshing = false;
	const current = (): boolean => active && store.isActive();
	const link: OrganizationAdminLink = {
		...store.link,
		call: (request, confirm) => store.call(request, confirm, current),
	};
	const client = { link, nextId: signedInPersonLink.nextId };
	const inventory = createIslandStore<MachinesInventorySnapshot>(
		{ refreshing: true, view: { kind: 'loading' }, operation: { kind: 'idle' } },
		() => {
			active = true;
			void loadFirstPage();
			return (): void => {
				active = false;
				loadGeneration++;
				refreshing = false;
			};
		},
	);
	const { getSnapshot, publish } = inventory;

	async function loadFirstPage(force = false): Promise<void> {
		const { view, operation } = getSnapshot();
		if (!current() || refreshing || isMachinesOperationBusy(operation)) return;
		const generation = ++loadGeneration;
		refreshing = true;
		publish({
			refreshing,
			view: view.kind === 'ready' ? { ...view, loadingMore: true } : { kind: 'loading' },
			operation: { kind: 'idle' },
		});
		if (force) {
			const { organizationId, sessionGeneration } = store.getSnapshot();
			// An old page may finish after invalidation and repopulate a cursor the new list reuses.
			store.queryClient.removeQueries({
				queryKey: centralQueryKey(
					sessionGeneration,
					organizationId,
					'listOrganizationMachines',
					{},
				),
			});
			await store.queryClient.invalidateQueries({
				queryKey: centralQueryKey(sessionGeneration, organizationId, 'listOrganizationWorkspaces', {
					limit: 100,
				}),
				refetchType: 'none',
			});
		}
		if (!current() || generation !== loadGeneration) return;
		const [page, workspacesResult] = await Promise.all([
			loadOrganizationMachinesPage(client),
			loadMachinesKnownWorkspaces(client).catch(() => []),
		]);
		const knownWorkspaces = page.kind === 'loaded' ? workspacesResult : [];
		if (!current() || generation !== loadGeneration) return;
		refreshing = false;
		cursorGeneration = generation;
		cursor = page.kind === 'loaded' ? page.next : null;
		publish({
			refreshing,
			view:
				page.kind === 'loaded'
					? {
							kind: 'ready',
							machines: distinctEnrollments(page.machines),
							hasMore: cursor !== null,
							knownWorkspaces,
						}
					: machinePageFailure(page),
			operation: { kind: 'idle' },
		});
	}

	async function loadMore(): Promise<void> {
		const { view, operation } = getSnapshot();
		if (
			!current() ||
			view.kind !== 'ready' ||
			view.loadingMore ||
			refreshing ||
			cursor === null ||
			cursorGeneration !== loadGeneration
		)
			return;
		const generation = loadGeneration;
		publish({ refreshing, view: { ...view, loadingMore: true }, operation });
		const page = await loadOrganizationMachinesPage({ ...client, after: cursor });
		if (!current() || generation !== loadGeneration) return;
		const latest = getSnapshot();
		if (latest.view.kind !== 'ready') return;
		if (page.kind !== 'loaded') {
			publish({
				...latest,
				view: { ...latest.view, loadingMore: false },
				operation: isMachinesOperationBusy(latest.operation)
					? latest.operation
					: { kind: 'failed', message: machinePageFailure(page).message },
			});
			return;
		}
		cursor = page.next;
		publish({
			...latest,
			view: {
				...latest.view,
				machines: distinctEnrollments([...latest.view.machines, ...page.machines]),
				hasMore: cursor !== null,
				loadingMore: false,
			},
		});
	}

	function finishWrite(
		operation: MachinesOperationState,
		update?: (machine: OrganizationMachineSummary) => OrganizationMachineSummary,
	): void {
		const { view } = getSnapshot();
		if (!current() || view.kind !== 'ready') return;
		publish({
			refreshing,
			view: update ? { ...view, machines: view.machines.map(update) } : view,
			operation,
		});
	}

	function writableEnrollment(enrollmentId: string): OrganizationMachineSummary | undefined {
		const { view, operation } = getSnapshot();
		if (!current() || refreshing || view.kind !== 'ready' || isMachinesOperationBusy(operation))
			return undefined;
		return view.machines.find(
			(machine) => machine.enrollmentId === enrollmentId && machine.state === 'active',
		);
	}

	async function toggle(change: MachineAllowanceChange): Promise<void> {
		const machine = writableEnrollment(change.enrollmentId);
		if (!machine) return;
		publish({ ...getSnapshot(), operation: { kind: 'updating_allowance', ...change } });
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
		publish({ ...getSnapshot(), operation: { kind: 'revoking', enrollmentId } });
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
		subscribe: inventory.subscribe,
		getSnapshot,
		onRefresh: (): void => {
			void loadFirstPage(true);
		},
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
	const [inventory] = useState(() =>
		createInventory(store, (action = '') => {
			setHeading(workspaceConfirmationHeading(action));
			return pendingConfirmations.request();
		}),
	);
	const { view, operation, refreshing } = useSyncExternalStore(
		inventory.subscribe,
		inventory.getSnapshot,
		inventory.getSnapshot,
	);
	const [searchQuery, setSearchQuery] = useState('');
	const [stateFilter, setStateFilter] = useState<MachineStateFilter>('active');
	const [viewMode, setViewMode] = useState<MachinesViewMode>(
		() =>
			machinesViewModeSchema.safeParse(new URLSearchParams(window.location.search).get('view'))
				.data ?? 'list',
	);
	const [isViewTransitionPending, startViewTransition] = useTransition();
	const changeView = useCallback((next: MachinesViewMode): void => {
		const url = new URL(window.location.href);
		if (next === 'map') url.searchParams.set('view', next);
		else url.searchParams.delete('view');
		window.history.replaceState(window.history.state, '', url);
		startViewTransition(() => setViewMode(next));
	}, []);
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
				<MachinesPanel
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
	return <MachinesRoute key={organizationId} state={state} store={store} />;
}

export function renderMachinesIsland(state: SignedInAppState): ReactElement {
	return <MachinesIsland state={state} />;
}
