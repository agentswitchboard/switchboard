import { badgeVariants, Button } from '@agent-collaboration/switchboard-ui';
import {
	WorkbenchShell,
	useWorkbenchTier,
	type WorkbenchShellProps,
} from '@agent-collaboration/switchboard-ui/shell';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { cn } from 'cn';
import {
	startTransition,
	Suspense,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ComponentType,
	type ReactElement,
	type ReactNode,
} from 'react';

import { ApprovalsWorkbenchCard, preloadApprovalCardChunks } from './approvals-workbench-card';
import {
	ApprovalsWorkbenchContextPane,
	type ApprovalWorkbenchContext,
} from './approvals-workbench-context-pane';
import {
	approvalMachineOptions,
	buildApprovalWorkbenchItems,
	emptyApprovalsQueueFilters,
	matchesApprovalWorkbenchFilters,
	type ApprovalTypeFilter,
	type ApprovalWorkbenchItem,
	type ApprovalsQueueFilters,
	type ApprovalsViewMode,
} from './approvals-workbench-model';
import { ApprovalKindPill, ApprovalsWorkbenchQueuePane } from './approvals-workbench-queue-pane';
import type { PendingMachineLoginRow } from './device-approval-cards';
import type { M2ApprovalsInboxViewProps, M2ApprovalsStatusFilter } from './m2-approvals-inbox-view';
import type {
	PortalApprovalCardRecord,
	PortalApprovalDecision,
	PortalArgumentsState,
} from './portal-approval-schema';
import type { SessionJoinApprovalCardProps } from './session-join-approval-card';
import { useDecidedApprovalGrace } from './use-decided-approval-grace';

export interface ApprovalWorkbenchLocation {
	readonly items: readonly ApprovalWorkbenchItem[];
	readonly selected: ApprovalWorkbenchItem | undefined;
	readonly visible: readonly ApprovalWorkbenchItem[];
	readonly status: M2ApprovalsStatusFilter;
	readonly type: ApprovalTypeFilter;
	readonly reveal: (id: string) => boolean;
	/** Changes the named filters and keeps the others. */
	readonly filter: (change: {
		readonly status?: M2ApprovalsStatusFilter;
		readonly type?: ApprovalTypeFilter;
	}) => void;
}

/** Reads one Portal approval's arguments while its card shows, and hands their state to the card. */
export type PortalArgumentsReader = ComponentType<{
	readonly requestId: string;
	readonly children: (state: PortalArgumentsState, onRetry: () => void) => ReactElement;
}>;

export interface ApprovalsWorkbenchPanelProps
	extends
		Pick<
			M2ApprovalsInboxViewProps,
			| 'organizationId'
			| 'organizationName'
			| 'requests'
			| 'sessionActions'
			| 'externalRequests'
			| 'nextOperationId'
			| 'onDecide'
			| 'defaultFilterStatus'
			| 'focusedRequestId'
			| 'decidedGraceMs'
			| 'collapseDelayMs'
			| 'allowAbort'
			| 'busyRequestIds'
		>,
		Pick<
			WorkbenchShellProps,
			| 'paneSplit'
			| 'onPaneSplitChange'
			| 'forcedTier'
			| 'paneSlot'
			| 'dockOverrideSlot'
			| 'dockOverrideMode'
		> {
	readonly machineLabels?: ReadonlyMap<string, string>;
	readonly pendingLogins: readonly PendingMachineLoginRow[];
	readonly deviceHref?: string;
	readonly sessionJoins?: Pick<SessionJoinApprovalCardProps, 'onApprove' | 'onDecline'> & {
		readonly requests: readonly SessionJoinApprovalCardProps['request'][];
	};
	readonly portalApprovals?: {
		readonly requests: readonly PortalApprovalCardRecord[];
		readonly busyRequestIds: ReadonlySet<string>;
		readonly ArgumentsReader: PortalArgumentsReader;
		readonly onDecide: (requestId: string, decision: PortalApprovalDecision) => void;
	};
	readonly viewMode?: ApprovalsViewMode;
	readonly deadlineMsByRequestId?: ReadonlyMap<string, number>;
	readonly nowMs?: number;
	readonly selectedRequestId?: string | null;
	readonly onSelectRequestId?: (id: string | null) => void;
	readonly queueFooter?: ReactNode;
	readonly topBanner?: ReactNode;
	readonly phoneControls?: ReactNode;
	/** Omit to reuse the reader controls, or pass null for an empty queue header. */
	readonly phoneQueueControls?: ReactNode;
	readonly agentFilterLabel?: string;
	readonly onResetAgentFilter?: () => void;
	readonly contextFor?: (item: ApprovalWorkbenchItem) => ApprovalWorkbenchContext;
	readonly renderLocation?: (location: ApprovalWorkbenchLocation) => ReactNode;
	readonly loading?: boolean;
	readonly unavailable?: boolean;
	readonly waitingCountIncomplete?: boolean;
	readonly historyCountIncomplete?: boolean;
	readonly historyUnavailable?: boolean;
	readonly historyLoading?: boolean;
	readonly onStatusChange?: (status: M2ApprovalsStatusFilter) => void;
}

const readerHeaderClassName =
	'sticky sb-sticky-under-phone-topbar z-10 flex min-h-phone-reader-header min-w-0 shrink-0 flex-nowrap items-center gap-1.5 border-b border-wb-border bg-wb-pane px-2 py-1.5 sm:flex-wrap sm:gap-2 sm:px-4 sm:py-3';

/** `aria-busy` keeps a jump to a card waiting until the card itself shows. */
const readerLoadingSkeleton = (
	<div role="status" aria-busy="true" className="flex flex-col gap-3 py-6">
		<span className="sr-only">Loading approvals…</span>
		<Skeleton size="md" />
		<Skeleton size="block" />
	</div>
);

export function ApprovalsWorkbenchPanel(props: ApprovalsWorkbenchPanelProps): ReactElement {
	const {
		requests,
		machineLabels,
		sessionActions,
		sessionJoins,
		portalApprovals,
		pendingLogins,
		externalRequests,
		focusedRequestId,
		deadlineMsByRequestId,
		nowMs,
		viewMode = 'all',
		loading = false,
		unavailable = false,
		waitingCountIncomplete = false,
		historyCountIncomplete = false,
		historyUnavailable = false,
		historyLoading = false,
		topBanner,
		onResetAgentFilter,
		agentFilterLabel,
		selectedRequestId,
		decidedGraceMs,
		dockOverrideMode,
		paneSplit,
		onPaneSplitChange,
	} = props;
	const tier = useWorkbenchTier(props.forcedTier);
	const phone = tier === 'phone';
	const items = useMemo(
		() =>
			buildApprovalWorkbenchItems({
				...(machineLabels === undefined ? {} : { machineLabels }),
				requests,
				pendingLogins,
				sessionActions: sessionActions?.requests ?? [],
				sessionJoins: sessionJoins?.requests ?? [],
				portalApprovals: portalApprovals?.requests ?? [],
				externalRequests: externalRequests ?? [],
				...(focusedRequestId === undefined ? {} : { focusedRequestId }),
				...(deadlineMsByRequestId === undefined ? {} : { deadlineMsByRequestId }),
				...(nowMs === undefined ? {} : { nowMs }),
			}),
		[
			requests,
			machineLabels,
			pendingLogins,
			sessionActions?.requests,
			sessionJoins?.requests,
			portalApprovals?.requests,
			externalRequests,
			focusedRequestId,
			deadlineMsByRequestId,
			nowMs,
		],
	);
	const [status, setStatus] = useState<M2ApprovalsStatusFilter>(
		props.defaultFilterStatus ?? (focusedRequestId ? 'all' : 'waiting'),
	);
	const [filters, setFilters] = useState(emptyApprovalsQueueFilters);
	const [internalId, setInternalId] = useState<string | null>(focusedRequestId ?? null);
	const selectedId = selectedRequestId === undefined ? internalId : selectedRequestId;
	const realWaitingCount = items.filter((item) => item.status === 'waiting').length;
	const grace = useDecidedApprovalGrace({
		requests: items,
		viewingWaiting: status === 'waiting',
		...(decidedGraceMs === undefined ? {} : { decidedGraceMs }),
	});
	const machines = useMemo(() => approvalMachineOptions(items), [items]);
	const matching = items.filter((item) => matchesApprovalWorkbenchFilters(item, filters, machines));
	const hasStatus = (item: ApprovalWorkbenchItem): boolean =>
		status === 'all' || (status === 'waiting') === (item.status === 'waiting');
	const queueVisible = matching.filter(hasStatus);
	const readerVisible = status === 'waiting' ? matching.filter(grace.isWaiting) : queueVisible;
	// The queue sorts decisions behind pending requests. Keep the implicit first card
	// in place while its receipt is still in the Waiting reader.
	const [firstReaderId, setFirstReaderId] = useState(readerVisible[0]?.requestId);
	if (status === 'waiting') {
		const index = readerVisible.findIndex(
			(item) => item.requestId === firstReaderId && item.status !== 'waiting',
		);
		if (index > 0) readerVisible.unshift(...readerVisible.splice(index, 1));
	}
	if (firstReaderId !== readerVisible[0]?.requestId) setFirstReaderId(readerVisible[0]?.requestId);
	const selected =
		readerVisible.find((item) => item.requestId === selectedId) ??
		(phone ? undefined : readerVisible[0]);
	const readerCards = viewMode === 'all' ? readerVisible : selected ? [selected] : [];
	// A deep link must mount its direct read immediately, including when the list has no match.
	const showReader =
		!phone ||
		selected !== undefined ||
		(focusedRequestId !== undefined && selectedId === focusedRequestId);
	const savedQueueScrollYRef = useRef<number | null>(null);
	const cardRefs = useRef(new Map<string, HTMLDivElement>());
	const stackRef = useRef<HTMLDivElement>(null);
	const jumpTarget = useRef<string | null>(null);
	/** Brings the card jumped to under the bars, until no card above it can still change height. */
	const alignJump = useCallback((behavior: ScrollBehavior): void => {
		// Cards that just mounted settle their height once they know whether their end is in view.
		requestAnimationFrame((): void => {
			if (jumpTarget.current === null) return;
			cardRefs.current.get(jumpTarget.current)?.scrollIntoView?.({ block: 'start', behavior });
			if (!stackRef.current?.querySelector('[aria-busy="true"]')) jumpTarget.current = null;
		});
	}, []);
	const [stackShown, setStackShown] = useState(false);
	const markStackShown = useCallback((marker: HTMLElement | null): void => {
		if (marker !== null) setStackShown(true);
	}, []);
	// The first cards appear together, so none of their code waits for another card's.
	if (!phone && !stackShown && readerCards.length > 0) preloadApprovalCardChunks(readerCards);
	const alignAfterReveal = useCallback((): void => alignJump('instant'), [alignJump]);
	const [scrollRequest, setScrollRequest] = useState(0);
	const lastNavigation = useRef({ scrollRequest, viewMode, selectedId });
	const current = selected?.requestId;
	useEffect(() => {
		const previous = lastNavigation.current;
		lastNavigation.current = { scrollRequest, viewMode, selectedId };
		if (viewMode !== 'all' || !current) return;
		if (
			previous.scrollRequest === scrollRequest &&
			previous.viewMode === viewMode &&
			(selectedRequestId === undefined || previous.selectedId === selectedId)
		)
			return;
		jumpTarget.current = current;
		alignJump(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
	}, [current, scrollRequest, viewMode, selectedId, selectedRequestId, lastNavigation, alignJump]);

	function select(id: string | null): void {
		setInternalId(id);
		props.onSelectRequestId?.(id);
	}
	function jump(id: string): void {
		select(id);
		setScrollRequest((sequence) => sequence + 1);
	}
	function openFromQueue(id: string): void {
		if (!showReader) savedQueueScrollYRef.current = window.scrollY;
		// One card at a time shares this scroll area: the next request is read from its start, so its
		// end never counts as seen because the last one was scrolled down.
		if (viewMode === 'focus') stackRef.current?.scrollTo?.(0, 0);
		jump(id);
		if (!showReader && viewMode === 'focus') {
			requestAnimationFrame((): void => window.scrollTo(0, 0));
		}
	}
	function changeStatus(next: M2ApprovalsStatusFilter): void {
		startTransition(() => {
			setStatus(next);
			props.onStatusChange?.(next);
		});
	}
	const filter: ApprovalWorkbenchLocation['filter'] = (change) => {
		const { status: nextStatus, type } = change;
		if (nextStatus !== undefined) changeStatus(nextStatus);
		if (type !== undefined) setFilters((current) => ({ ...current, type }));
		select(null);
	};
	function resetFilters(): void {
		onResetAgentFilter?.();
		changeStatus('waiting');
		setFilters(emptyApprovalsQueueFilters);
		select(null);
	}
	function reveal(id: string): boolean {
		if (!items.some((item) => item.requestId === id)) return false;
		if (!readerVisible.some((item) => item.requestId === id)) {
			onResetAgentFilter?.();
			changeStatus('all');
			setFilters(emptyApprovalsQueueFilters);
		}
		jump(id);
		return true;
	}
	function changeFilters(next: ApprovalsQueueFilters): void {
		onResetAgentFilter?.();
		setFilters(next);
	}
	function selectWorkspace(workspace: string): void {
		changeFilters({ ...filters, workspace });
	}
	const reset = agentFilterLabel ? (
		<div className="mb-2 flex items-center justify-between rounded-md bg-primary-tint px-2 py-1 text-xs text-primary-text">
			{agentFilterLabel}
			<Button type="button" size="xs" variant="ghost" onClick={resetFilters}>
				Reset
			</Button>
		</div>
	) : null;
	const phoneReaderBar = phone ? props.phoneControls : null;
	const phoneQueueBar = phone
		? props.phoneQueueControls === undefined
			? props.phoneControls
			: props.phoneQueueControls
		: null;
	return (
		<div
			data-sb-view="m2-approvals-inbox"
			data-surface="workbench"
			data-sb-organization-id={props.organizationId}
			className={cn('flex h-full min-h-0 min-w-0 flex-1 flex-col', !showReader && '*:*:grow')}
		>
			<h1 className="sr-only">Approvals</h1>
			{props.renderLocation?.({
				items,
				selected,
				visible: queueVisible,
				status,
				type: filters.type,
				reveal,
				filter,
			})}
			<WorkbenchShell
				listLabel="Queue"
				inspectorLabel="Context"
				forcedTier={tier}
				hasSelection={showReader}
				{...(phone && topBanner !== undefined ? { phoneBanner: topBanner } : {})}
				onBackToList={(): void => {
					grace.clear();
					select(null);
					const restoreY = savedQueueScrollYRef.current ?? 0;
					savedQueueScrollYRef.current = null;
					requestAnimationFrame((): void => window.scrollTo(0, restoreY));
				}}
				paneSlot={props.paneSlot}
				dockOverrideSlot={props.dockOverrideSlot}
				{...(dockOverrideMode === undefined ? {} : { dockOverrideMode })}
				{...(paneSplit === undefined ? {} : { paneSplit })}
				{...(onPaneSplitChange === undefined ? {} : { onPaneSplitChange })}
				list={
					<ApprovalsWorkbenchQueuePane
						items={items}
						statusItems={items.filter(hasStatus)}
						machines={machines}
						visible={queueVisible}
						loading={loading}
						unavailable={unavailable}
						historyUnavailable={historyUnavailable}
						selectedId={current ?? null}
						waitingCountIncomplete={waitingCountIncomplete}
						historyCountIncomplete={historyCountIncomplete}
						waitingCount={realWaitingCount}
						status={status}
						filters={filters}
						onSelect={openFromQueue}
						onFilter={changeFilters}
						onReset={resetFilters}
						onStatusChange={(next) => {
							onResetAgentFilter?.();
							changeStatus(next);
						}}
						header={
							<>
								{phoneQueueBar ? (
									<div
										className={cn(
											'mb-3 flex flex-wrap items-center gap-2',
											props.phoneQueueControls === undefined ? 'justify-between' : 'justify-end',
										)}
									>
										{phoneQueueBar}
									</div>
								) : null}
								{reset}
							</>
						}
						footer={props.queueFooter}
					/>
				}
				renderReader={({ backButton, inspectorToggle }) => {
					const toggle = selected ? inspectorToggle : null;
					const showHeader = phone
						? backButton !== null || toggle !== null
						: selected !== undefined;
					const showLoadingHeader = !phone && !showHeader && loading;
					return (
						<>
							{showHeader ? (
								<div data-approvals-reader-header="" className={readerHeaderClassName}>
									{!phone && selected !== undefined ? (
										<div className="flex min-w-0 flex-1 items-center gap-2">
											<ApprovalKindPill item={selected} />
											<span className="min-w-0 truncate text-sm font-semibold text-foreground">
												{selected.question}
											</span>
										</div>
									) : null}
									{backButton}
									{phoneReaderBar}
									{toggle !== null ? <div className="ml-auto">{toggle}</div> : null}
								</div>
							) : null}
							{showLoadingHeader ? (
								// Holds the header's place, exactly as tall, until an approval arrives.
								<div aria-hidden="true" className={readerHeaderClassName}>
									<div className="flex min-w-0 flex-1 items-center gap-2">
										<span className="min-w-0">
											<span
												className={cn(
													badgeVariants({ variant: 'neutral' }),
													'w-20 animate-pulse border-transparent bg-accent/60 text-transparent select-none motion-reduce:animate-none',
												)}
											>
												&nbsp;
											</span>
										</span>
										<Skeleton size="md" />
									</div>
									{inspectorToggle === null ? null : <span className="ml-auto size-8 shrink-0" />}
								</div>
							) : null}
							<div
								ref={stackRef}
								data-approvals-stack=""
								className="min-h-0 min-w-0 sm:overflow-y-auto scrollbar-thin"
							>
								<div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-3 p-2.5 sm:gap-4 sm:p-5">
									{phone ? null : topBanner}
									{!phone && loading && selected === undefined ? readerLoadingSkeleton : null}
									{items.length === 0 && !loading && !unavailable ? (
										<p className="text-sm text-muted-foreground">
											Agent tool requests and questions in {props.organizationName} will appear
											here.
										</p>
									) : null}
									<Suspense fallback={readerLoadingSkeleton}>
										{readerCards.map((item) => {
											const active = item === selected;
											const { requestId } = item;
											const selectCard = (): void => {
												if (!active) select(requestId);
											};
											return (
												<div
													key={requestId}
													data-approvals-card-item={requestId}
													data-approvals-card-selected={String(active)}
													ref={(node): void => {
														if (node) cardRefs.current.set(requestId, node);
														else cardRefs.current.delete(requestId);
													}}
													className={cn(
														'min-w-0 sb-scroll-margin-under-phone-bars rounded-lg transition-shadow',
														active && viewMode === 'all' && 'ring-1 ring-wb-border-selected',
													)}
													onClick={selectCard}
													onFocus={selectCard}
												>
													<ApprovalsWorkbenchCard
														item={item}
														inbox={props}
														details={grace.detailsFor(item)}
														selectWorkspace={selectWorkspace}
														selected={active}
														phone={phone}
														// A phone shows one card, and a tap jumps to its place at once.
														stackShown={phone || stackShown}
														onReveal={alignAfterReveal}
													/>
												</div>
											);
										})}
										{readerCards.length > 0 ? <span hidden ref={markStackShown} /> : null}
									</Suspense>
								</div>
							</div>
						</>
					);
				}}
				inspector={
					selected ? (
						<ApprovalsWorkbenchContextPane
							item={selected}
							items={items}
							nowMs={nowMs}
							onSelectDecision={reveal}
							onSelectWorkspace={selectWorkspace}
							{...props.contextFor?.(selected)}
							historyLoading={historyLoading}
							historyUnavailable={historyUnavailable}
						/>
					) : (
						<div />
					)
				}
			/>
		</div>
	);
}
