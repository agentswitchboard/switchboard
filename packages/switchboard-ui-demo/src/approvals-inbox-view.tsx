import {
	MachineLoginApprovalCard,
	ProviderApprovalCard,
	ProviderQuestionCard,
	SessionJoinApprovalCard,
	type OptionEffect,
	type ProviderQuestionAnswers,
} from '@agent-collaboration/switchboard-auth-ui';
import {
	type ApprovalDetailsInteraction,
	SessionActionApprovalCard,
	type SessionActionApprovalDecision,
	useDecidedApprovalGrace,
	type M2ApprovalsStatusFilter,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import {
	Button,
	WorkbenchShell,
	useWorkbenchTier,
	type WorkbenchTier,
	type WorkbenchReaderControls,
} from '@agent-collaboration/switchboard-ui';
import { cn } from 'cn';
import { SparklesIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';

import { ApprovalContext } from './approval-context';
import {
	buildApprovalQueue,
	emptyQueueFilters,
	matchesQueueFilters,
	unhandledApprovalSource,
	type ApprovalQueueItem,
	type QueueFilters,
} from './approval-queue';
import { ApprovalQueueList } from './approval-queue-list';
import {
	approvalsStateFromQuery,
	browserPrototypeQuery,
	buildApprovalsUrlSearch,
	type ApprovalsDeepLinkRequest,
	type ApprovalsViewMode,
} from './prototype-query';
import type { PrototypeState } from './prototype-state';
import {
	StepUpButtonTransitionCard,
	type StepUpButtonTransitionCardProps,
} from './step-up-button-transition-card';

export interface ApprovalsInboxViewProps {
	readonly state: PrototypeState;
	readonly viewMode?: ApprovalsViewMode;
	readonly initialStatus?: M2ApprovalsStatusFilter;
	readonly initialFilters?: QueueFilters;
	readonly initialSelectedId?: string | null;
	readonly deepLinkRequest?: ApprovalsDeepLinkRequest | null;
	readonly syncUrl?: boolean;
	readonly paneSlot: ReactNode;
	readonly forcedTier?: WorkbenchTier;
	readonly preparedApprovalId: string | null;
	readonly onClearPreparation: () => void;
	readonly onOpenBoardThread: (threadId: string) => void;
	readonly sessionStepUp?: ReactNode;
	readonly sessionStepUpRequestId?: string | null;
	readonly sessionStepUpOpen?: boolean;
	readonly decidedGraceMs?: number;
	readonly collapseDelayMs?: number;
	readonly onOpenFactorSetup: (tab: 'passkey' | 'totp') => void;
	readonly onSelectApprovalOption: (
		requestId: string,
		optionId: number,
		effect: OptionEffect,
	) => void;
	readonly onSubmitQuestion: (requestId: string, values: ProviderQuestionAnswers) => void;
	readonly onDeclineQuestion: (requestId: string) => void;
	readonly onAbortQuestion: (requestId: string) => void;
	/** `inline-card` / `dialog` styles: a decision asks for its step-up outside the card. */
	readonly onDecideSessionAction: (
		requestId: string,
		decision: SessionActionApprovalDecision,
	) => void;
	/** `button-card` / `button-dialog` styles: the card confirmed the decision itself. */
	readonly onSettleSessionAction: StepUpButtonTransitionCardProps['onSettle'];
	readonly onDecideSessionJoin: (requestId: string, decision: 'approved' | 'declined') => void;
	readonly onToggleDeviceWorkspace: (workspaceId: string, checked: boolean) => void;
	readonly onDecideDevice: (decision: 'approved' | 'denied') => void;
}

function SelectedApprovalCard({
	item,
	details,
	inbox,
	onSelectWorkspace,
}: {
	readonly item: ApprovalQueueItem;
	readonly details: ApprovalDetailsInteraction;
	readonly inbox: ApprovalsInboxViewProps;
	readonly onSelectWorkspace: (workspaceId: string) => void;
}): ReactElement {
	const { state, collapseDelayMs } = inbox;
	const shared = { ...details, collapseDelayMs, onSelectWorkspace };
	switch (item.kind) {
		case 'sessionAction':
			return state.stepUpStyle === 'button-card' || state.stepUpStyle === 'button-dialog' ? (
				<StepUpButtonTransitionCard
					request={item.request}
					{...shared}
					passkeyBehavior={state.passkeyBehavior}
					fallbackMode={state.stepUpStyle === 'button-dialog' ? 'dialog' : 'card'}
					onSettle={inbox.onSettleSessionAction}
				/>
			) : (
				<SessionActionApprovalCard
					request={item.request}
					{...shared}
					onDecide={inbox.onDecideSessionAction}
				/>
			);
		case 'sessionJoin':
			return (
				<SessionJoinApprovalCard
					request={item.request}
					{...shared}
					{...(state.sessionJoinDecidedAt === undefined
						? {}
						: { decidedAt: state.sessionJoinDecidedAt })}
					onApprove={(id: string): void => inbox.onDecideSessionJoin(id, 'approved')}
					onDecline={(id: string): void => inbox.onDecideSessionJoin(id, 'declined')}
				/>
			);
		case 'providerApproval':
			return (
				<ProviderApprovalCard
					request={item.request}
					{...shared}
					onSelectOption={inbox.onSelectApprovalOption}
				/>
			);
		case 'providerQuestion':
			return (
				<ProviderQuestionCard
					request={item.request}
					{...shared}
					onSubmit={inbox.onSubmitQuestion}
					onDecline={inbox.onDeclineQuestion}
					onAbort={inbox.onAbortQuestion}
				/>
			);
		case 'machineLogin':
			return (
				<MachineLoginApprovalCard
					userCode={item.request.userCode}
					{...details}
					collapseDelayMs={collapseDelayMs}
					machineLabel={item.request.machineLabel}
					status={item.request.status}
					organizationName={state.organizationName}
					workspaces={item.eligibleWorkspaces}
					selectedWorkspaceIds={item.workspaces.map(({ id }) => id)}
					approveDisabled={item.workspaces.length === 0}
					factorNote={state.hasFactor ? '' : 'Set up a second factor to approve.'}
					onToggleWorkspace={inbox.onToggleDeviceWorkspace}
					onApprove={(): void => {
						if (!state.hasFactor) {
							inbox.onOpenFactorSetup('passkey');
							return;
						}
						inbox.onDecideDevice('approved');
					}}
					onDeny={(): void => inbox.onDecideDevice('denied')}
				/>
			);
		default:
			return unhandledApprovalSource(item);
	}
}

function ApprovalReader(props: {
	readonly controls: WorkbenchReaderControls;
	readonly children: ReactNode;
}): ReactElement {
	const { backButton, inspectorToggle } = props.controls;
	return (
		<>
			{backButton !== null || inspectorToggle !== null ? (
				<div
					data-approvals-reader-header=""
					className="sticky top-0 z-10 flex min-w-0 shrink-0 items-center gap-2 border-b border-wb-border bg-wb-pane px-4 py-3"
				>
					{backButton}
					{inspectorToggle !== null ? <div className="ml-auto">{inspectorToggle}</div> : null}
				</div>
			) : null}
			<div data-approvals-stack="" className="min-h-0 min-w-0 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-2xl min-w-0 flex-col gap-4 p-3 sm:p-5">
					{props.children}
				</div>
			</div>
		</>
	);
}

export function ApprovalsInboxView(props: ApprovalsInboxViewProps): ReactElement {
	const { state, preparedApprovalId, deepLinkRequest, syncUrl = false } = props;
	const tier = useWorkbenchTier(props.forcedTier);
	const items = useMemo(() => buildApprovalQueue(state), [state]);
	const [initial] = useState(() =>
		syncUrl ? approvalsStateFromQuery(browserPrototypeQuery()) : null,
	);
	const viewMode = props.viewMode ?? initial?.viewMode ?? 'all';
	const [activeStatus, setActiveStatus] = useState<M2ApprovalsStatusFilter>(
		props.initialStatus ?? initial?.status ?? 'waiting',
	);
	const [filters, setFilters] = useState<QueueFilters>(
		props.initialFilters ?? initial?.filters ?? emptyQueueFilters,
	);
	const [selectedId, setSelectedId] = useState<string | null>(
		props.initialSelectedId === undefined ? (initial?.selectedId ?? null) : props.initialSelectedId,
	);
	const cardRefs = useRef(new Map<string, HTMLDivElement>());
	const [scrollRequest, setScrollRequest] = useState(selectedId === null ? 0 : 1);
	const lastNavigation = useRef({ viewMode, scrollRequest: 0 });
	const [previousPreparation, setPreviousPreparation] = useState<string | null>(null);
	const [appliedLinkVersion, setAppliedLinkVersion] = useState<number | null>(null);

	function requestCardScroll(): void {
		setScrollRequest((sequence: number): number => sequence + 1);
	}

	// Consume each navigation once so a later render cannot undo a cleared filter.
	if (deepLinkRequest && deepLinkRequest.version !== appliedLinkVersion) {
		setAppliedLinkVersion(deepLinkRequest.version);
		setActiveStatus('waiting');
		setFilters({ ...emptyQueueFilters, machine: deepLinkRequest.machine ?? '' });
		setSelectedId(deepLinkRequest.selectedId ?? null);
		if (deepLinkRequest.selectedId !== undefined) requestCardScroll();
	}

	// A new preparation must reveal its request even if the person was filtering Decided.
	if (previousPreparation !== preparedApprovalId) {
		setPreviousPreparation(preparedApprovalId);
		if (preparedApprovalId !== null) {
			setActiveStatus('waiting');
			setFilters(emptyQueueFilters);
			setSelectedId(preparedApprovalId);
			requestCardScroll();
		}
	}

	const realWaitingCount = items.filter((item) => item.status === 'waiting').length;
	const grace = useDecidedApprovalGrace({
		requests: items,
		viewingWaiting: activeStatus === 'waiting',
		...(props.decidedGraceMs === undefined ? {} : { decidedGraceMs: props.decidedGraceMs }),
	});
	const poolCount =
		activeStatus === 'waiting'
			? realWaitingCount
			: activeStatus === 'terminal'
				? items.length - realWaitingCount
				: items.length;
	const hasActiveFilter =
		filters.query.trim().length > 0 ||
		filters.kind !== '' ||
		filters.machine !== '' ||
		filters.workspace !== '';
	const matching = items.filter((item) => matchesQueueFilters(item, filters));
	const queueVisible = matching.filter(
		(item) =>
			activeStatus === 'all' || (activeStatus === 'waiting') === (item.status === 'waiting'),
	);
	const readerVisible =
		activeStatus === 'waiting' ? matching.filter(grace.isWaiting) : queueVisible;
	// The queue sorts decisions behind pending requests. Keep the implicit first card
	// in place while its receipt is still in the Waiting reader.
	const [firstReaderId, setFirstReaderId] = useState(readerVisible[0]?.requestId);
	if (activeStatus === 'waiting') {
		const index = readerVisible.findIndex(
			(item) => item.requestId === firstReaderId && item.status !== 'waiting',
		);
		if (index > 0) readerVisible.unshift(...readerVisible.splice(index, 1));
	}
	if (firstReaderId !== readerVisible[0]?.requestId) setFirstReaderId(readerVisible[0]?.requestId);
	const selected =
		readerVisible.find((item: ApprovalQueueItem): boolean => item.requestId === selectedId) ??
		(tier === 'phone' ? undefined : readerVisible[0]);
	const visibleSelection = selected?.requestId ?? null;
	useEffect((): void => {
		if (!syncUrl || typeof window === 'undefined') return;
		const nextUrl = new URL(window.location.href);
		nextUrl.searchParams.set('route', 'approvals');
		nextUrl.search = buildApprovalsUrlSearch(nextUrl.search, {
			status: activeStatus,
			viewMode,
			filters,
			selectedId: visibleSelection,
		});
		if (nextUrl.href !== window.location.href) window.history.replaceState(null, '', nextUrl);
	}, [activeStatus, filters, visibleSelection, syncUrl, viewMode]);

	// Card focus and clicks change the selection in place. Queue presses (even repeats)
	// and returning to the stack reveal whichever request is currently selected.
	useEffect((): void => {
		const previous = lastNavigation.current;
		if (previous.scrollRequest === scrollRequest && previous.viewMode === viewMode) return;
		lastNavigation.current = { viewMode, scrollRequest };
		if (visibleSelection === null || viewMode !== 'all') return;
		const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
		cardRefs.current.get(visibleSelection)?.scrollIntoView?.({
			behavior: reducedMotion ? 'auto' : 'smooth',
			block: 'start',
		});
	}, [scrollRequest, viewMode, visibleSelection]);

	function selectApproval(id: string | null): void {
		if (id !== preparedApprovalId) props.onClearPreparation();
		setSelectedId(id);
	}

	function filterQueue(next: QueueFilters): void {
		props.onClearPreparation();
		setFilters(next);
	}

	function filterWorkspace(workspace: string): void {
		filterQueue({ ...filters, workspace });
	}

	function renderApprovalItem(item: ApprovalQueueItem): ReactElement {
		const isSelected = item.requestId === visibleSelection;
		const selectCard = (): void => {
			if (!isSelected) selectApproval(item.requestId);
		};
		const stepUpOpen = props.sessionStepUpOpen === true;
		return (
			<div
				key={item.requestId}
				ref={(element: HTMLDivElement | null): void => {
					if (element === null) cardRefs.current.delete(item.requestId);
					else cardRefs.current.set(item.requestId, element);
				}}
				data-approvals-card-item={item.requestId}
				data-approvals-card-selected={isSelected ? 'true' : 'false'}
				className={cn(
					'rounded-xl scroll-mt-4 transition-shadow',
					viewMode === 'all' && isSelected && 'ring-1 ring-wb-border-selected',
				)}
				onClick={selectCard}
				onFocus={selectCard}
			>
				{item.status === 'waiting' && item.requestId === preparedApprovalId ? (
					<p
						role="status"
						className="mb-3 flex items-center gap-2 rounded-md border border-wb-border-selected bg-primary-tint px-3 py-2 text-sm text-primary-text ring-1 ring-primary/40"
					>
						<SparklesIcon
							className="size-4 shrink-0 motion-safe:animate-pulse"
							aria-hidden="true"
						/>
						Prepared by the agent. Press to confirm.
					</p>
				) : null}
				{state.stepUpStyle === 'inline-card' && item.requestId === props.sessionStepUpRequestId ? (
					<div
						className="sb-step-up-shelf"
						data-open={stepUpOpen ? 'true' : 'false'}
						aria-hidden={!stepUpOpen}
						inert={!stepUpOpen}
					>
						<div className="sb-step-up-shelf-inner">
							<div className="pb-3">{props.sessionStepUp}</div>
						</div>
					</div>
				) : null}
				<SelectedApprovalCard
					item={item}
					details={{
						...grace.detailsFor(item),
						surface: 'card',
						keepDecidedExpanded: true,
						outcomeDetail: item.outcomeDetail,
						metaLine: (
							<div className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
								{[item.requester, item.harness, item.shortMachineLabel, item.requestedLabel].join(
									' · ',
								)}
							</div>
						),
					}}
					inbox={props}
					onSelectWorkspace={filterWorkspace}
				/>
			</div>
		);
	}

	return (
		<WorkbenchShell
			forcedTier={tier}
			listLabel="Queue"
			inspectorLabel="Context"
			paneSlot={props.paneSlot}
			hasSelection={selected !== undefined}
			onBackToList={(): void => {
				grace.clear();
				selectApproval(null);
			}}
			list={
				<ApprovalQueueList
					items={items}
					visible={queueVisible}
					selectedId={visibleSelection}
					waitingCount={realWaitingCount}
					status={activeStatus}
					filters={filters}
					onStatusChange={(status: M2ApprovalsStatusFilter): void => {
						props.onClearPreparation();
						setActiveStatus(status);
					}}
					onFilter={filterQueue}
					onSelect={(id: string): void => {
						selectApproval(id);
						requestCardScroll();
					}}
				/>
			}
			renderReader={(controls: WorkbenchReaderControls): ReactNode =>
				selected === undefined ? (
					<div className="m-auto flex flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
						{poolCount > 0 && hasActiveFilter ? (
							<>
								<p>No approvals match your current filters.</p>
								<Button
									type="button"
									size="sm"
									variant="secondary"
									onClick={(): void => filterQueue(emptyQueueFilters)}
								>
									Clear search and filters
								</Button>
							</>
						) : (
							<p>
								{activeStatus === 'terminal'
									? 'No decided approvals yet.'
									: 'Nothing is waiting on you.'}
							</p>
						)}
					</div>
				) : (
					<ApprovalReader controls={controls}>
						{(viewMode === 'all' ? readerVisible : [selected]).map(renderApprovalItem)}
					</ApprovalReader>
				)
			}
			inspector={
				selected === undefined ? (
					<div />
				) : (
					<ApprovalContext
						item={selected}
						items={items}
						onOpenBoardThread={props.onOpenBoardThread}
					/>
				)
			}
		/>
	);
}
