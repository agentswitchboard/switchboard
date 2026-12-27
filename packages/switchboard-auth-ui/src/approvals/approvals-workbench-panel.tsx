import {
	Badge,
	Button,
	buttonVariants,
	Card,
	ChunkErrorBoundary,
	lazyChunk,
} from '@agent-collaboration/switchboard-ui';
import {
	WorkbenchShell,
	useWorkbenchTier,
	type WorkbenchShellProps,
} from '@agent-collaboration/switchboard-ui/shell';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { cn } from 'cn';
import { ArrowRightIcon, CpuIcon } from 'lucide-react';
import {
	Suspense,
	startTransition,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactElement,
	type ReactNode,
} from 'react';

import type { ApprovalDetailsInteraction } from './approval-card-details';
import { ProviderApprovalCard } from './approval-cards';
import { formatDisplayIdentifier } from './approval-identifier';
import { m2DecideCallRequestSchema, type M2DecideAnswer } from './approval-schema';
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
import { buildDeviceCodeHref } from './device-code-href';
import type { M2ApprovalsInboxViewProps, M2ApprovalsStatusFilter } from './m2-approvals-inbox-view';
import { SessionActionApprovalCard } from './session-action-approval-card';
import type { SessionJoinApprovalCardProps } from './session-join-approval-card';
import { useDecidedApprovalGrace } from './use-decided-approval-grace';

const ProviderQuestionCard = lazyChunk(async () => ({
	default: (await import('./provider-question-card')).ProviderQuestionCard,
}));
const SessionJoinApprovalCard = lazyChunk(async () => ({
	default: (await import('./session-join-approval-card')).SessionJoinApprovalCard,
}));
function LoadingApprovalCard(): ReactElement {
	return (
		<Card padding="md" aria-busy="true" role="status">
			<span className="sr-only">Loading request…</span>
			<Skeleton size="md" />
			<Skeleton size="block" />
			<Skeleton size="row" />
		</Card>
	);
}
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
	readonly onStatusChange?: (status: M2ApprovalsStatusFilter) => void;
}

function WorkbenchCard({
	item,
	inbox,
	details,
	selectWorkspace,
	selected,
	phone,
}: {
	readonly item: ApprovalWorkbenchItem;
	readonly inbox: ApprovalsWorkbenchPanelProps;
	readonly details: ApprovalDetailsInteraction;
	readonly selectWorkspace: (id: string) => void;
	readonly selected: boolean;
	readonly phone: boolean;
}): ReactElement | null {
	const { requestId } = item;
	const busy = inbox.busyRequestIds?.has(requestId) === true;
	function decide(answer: M2DecideAnswer): void {
		if (item.status !== 'waiting' || busy) return;
		inbox.onDecide(
			m2DecideCallRequestSchema.parse({
				organizationId: inbox.organizationId,
				requestId,
				operationId: inbox.nextOperationId(),
				answer,
			}),
		);
	}
	const displayMachine =
		item.machineLabel === null ? null : formatDisplayIdentifier(item.machineLabel);
	const providerMetaParts = [
		item.requester ? formatDisplayIdentifier(item.requester) : null,
		item.harness,
		displayMachine,
	].filter(Boolean);
	const providerMetaLine =
		providerMetaParts.length > 0 ? (
			<div className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
				{providerMetaParts.join(' · ')}
			</div>
		) : null;
	const shared = {
		...details,
		surface: 'card',
		keepDecidedExpanded: true,
		collapseDelayMs: inbox.collapseDelayMs,
		onSelectWorkspace: selectWorkspace,
	} satisfies ApprovalDetailsInteraction & { onSelectWorkspace: (id: string) => void };
	switch (item.kind) {
		case 'machineLogin':
			return (
				<Card
					padding="md"
					emphasis="strong"
					data-sb-approval-card={requestId}
					data-sb-approval-kind="machineLogin"
					data-sb-approval-status="waiting"
				>
					<div className="flex flex-col items-start gap-4">
						<div className="flex min-w-0 max-w-full flex-wrap gap-2">
							<Badge variant="neutral">Machine login</Badge>
							{displayMachine === null ? null : (
								<Badge variant="neutral" mono title={item.machineLabel ?? undefined}>
									<CpuIcon className="size-3.5 shrink-0 text-faint-foreground" aria-hidden="true" />
									<span className="truncate">{displayMachine}</span>
								</Badge>
							)}
							<Badge variant="warning" dot>
								Waiting for approval
							</Badge>
						</div>
						<h2 className="text-base font-semibold text-foreground">{item.question}</h2>
						<code className="font-mono text-2xl font-semibold tracking-wider break-all">
							{requestId}
						</code>
						<a
							href={buildDeviceCodeHref(inbox.deviceHref ?? '/device', requestId)}
							className={buttonVariants({ variant: 'default', size: 'sm' })}
						>
							<ArrowRightIcon className="size-3.5" aria-hidden="true" />
							Review
						</a>
					</div>
				</Card>
			);
		case 'providerApproval':
			return (
				<ProviderApprovalCard
					{...shared}
					metaLine={providerMetaLine}
					request={item.request}
					busy={busy}
					onSelectOption={(_id, optionId, effect) =>
						decide({ kind: 'providerApproval', optionId, effect })
					}
				/>
			);
		case 'providerQuestion':
			return (
				<ChunkErrorBoundary resetKey={requestId} onRetry={ProviderQuestionCard.retry}>
					<Suspense fallback={<LoadingApprovalCard />}>
						<ProviderQuestionCard
							{...shared}
							metaLine={providerMetaLine}
							request={item.request}
							busy={busy}
							onSubmit={(_id, values) =>
								decide({ kind: 'providerQuestion', decision: 'submit', values })
							}
							onDecline={() => decide({ kind: 'providerQuestion', decision: 'decline' })}
							{...(inbox.allowAbort === false
								? {}
								: { onAbort: (): void => decide({ kind: 'providerQuestion', decision: 'abort' }) })}
						/>
					</Suspense>
				</ChunkErrorBoundary>
			);
		case 'sessionAction': {
			const actions = inbox.sessionActions;
			return actions === undefined ? null : (
				<SessionActionApprovalCard
					{...shared}
					request={item.request}
					busy={actions.busyRequestIds.has(requestId)}
					onDecide={actions.onDecide}
					{...(actions.stepUpMode === undefined ? {} : { stepUpMode: actions.stepUpMode })}
					pendingDecision={
						actions.pendingDecision?.requestId === requestId
							? actions.pendingDecision.decision
							: null
					}
				/>
			);
		}
		case 'sessionJoin':
			return inbox.sessionJoins === undefined ? null : (
				<ChunkErrorBoundary resetKey={requestId} onRetry={SessionJoinApprovalCard.retry}>
					<Suspense fallback={<LoadingApprovalCard />}>
						<SessionJoinApprovalCard
							{...shared}
							request={item.request}
							busy={busy}
							onApprove={inbox.sessionJoins.onApprove}
							onDecline={inbox.sessionJoins.onDecline}
						/>
					</Suspense>
				</ChunkErrorBoundary>
			);
		case 'external':
			return item.request.renderCard({ focused: selected, isPhone: phone });
		default:
			return item satisfies never;
	}
}

export function ApprovalsWorkbenchPanel(props: ApprovalsWorkbenchPanelProps): ReactElement {
	const {
		requests,
		machineLabels,
		sessionActions,
		sessionJoins,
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
	// A deep link must mount its direct read immediately, including when the list has no match.
	const showReader =
		!phone ||
		selected !== undefined ||
		(focusedRequestId !== undefined && selectedId === focusedRequestId);
	const savedQueueScrollYRef = useRef<number | null>(null);
	const cardRefs = useRef(new Map<string, HTMLDivElement>());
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
		cardRefs.current.get(current)?.scrollIntoView?.({
			block: 'start',
			behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
		});
	}, [current, scrollRequest, viewMode, selectedId, selectedRequestId, lastNavigation, cardRefs]);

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
					return (
						<>
							{showHeader ? (
								<div
									data-approvals-reader-header=""
									className="sticky sb-sticky-under-phone-topbar z-10 flex min-h-phone-reader-header min-w-0 shrink-0 flex-nowrap items-center gap-1.5 border-b border-wb-border bg-wb-pane px-2 py-1.5 sm:flex-wrap sm:gap-2 sm:px-4 sm:py-3"
								>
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
							<div data-approvals-stack="" className="min-h-0 min-w-0 sm:overflow-y-auto">
								<div className="mx-auto flex w-full max-w-2xl min-w-0 flex-col gap-4 p-3 sm:p-5">
									{phone ? null : topBanner}
									{!phone && loading && selected === undefined ? (
										<div role="status" className="flex flex-col gap-3 py-6">
											<span className="sr-only">Loading approvals…</span>
											<Skeleton size="md" />
											<Skeleton size="block" />
										</div>
									) : null}
									{items.length === 0 && !loading && !unavailable ? (
										<p className="text-sm text-muted-foreground">
											Agent tool requests and questions in {props.organizationName} will appear
											here.
										</p>
									) : null}
									{(viewMode === 'all' ? readerVisible : selected ? [selected] : []).map((item) => {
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
													'min-w-0 sb-scroll-margin-under-phone-bars rounded-xl transition-shadow',
													active && viewMode === 'all' && 'ring-1 ring-wb-border-selected',
												)}
												onClick={selectCard}
												onFocus={selectCard}
											>
												<WorkbenchCard
													item={item}
													inbox={props}
													details={grace.detailsFor(item)}
													selectWorkspace={selectWorkspace}
													selected={active}
													phone={phone}
												/>
											</div>
										);
									})}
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
							onSelectWorkspace={selectWorkspace}
							{...props.contextFor?.(selected)}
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
