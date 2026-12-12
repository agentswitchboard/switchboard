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
import { SparklesIcon } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';

import { ApprovalContext } from './approval-context';
import {
	buildApprovalQueue,
	emptyQueueFilters,
	matchesQueueFilters,
	unhandledApprovalSource,
	type ApprovalQueueItem,
	type QueueFilters,
} from './approval-queue';
import { ApprovalKindPill, ApprovalQueueList, ApprovalWorkspaces } from './approval-queue-list';
import {
	approvalsStateFromQuery,
	browserPrototypeQuery,
	buildApprovalsUrlSearch,
	type ApprovalsDeepLinkRequest,
} from './prototype-query';
import type { PrototypeState } from './prototype-state';
import {
	StepUpButtonTransitionCard,
	type StepUpButtonTransitionCardProps,
} from './step-up-button-transition-card';

export interface ApprovalsInboxViewProps {
	readonly state: PrototypeState;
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
					{...(state.hasFactor ? {} : { factorNote: 'Set up a second factor to approve.' })}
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
	readonly item: ApprovalQueueItem;
	readonly controls: WorkbenchReaderControls;
	readonly onSelectWorkspace: (workspaceId: string) => void;
	readonly prepared: boolean;
	readonly children: ReactNode;
}): ReactElement {
	const { item, controls } = props;
	const phone = controls.backButton !== null;
	const waiting = item.status === 'waiting';
	const readerStatus = waiting ? item.expiresLabel : item.outcomeLabel;
	return (
		<div className="flex min-w-0 flex-col">
			<div
				data-approvals-reader-header=""
				className="sticky top-0 z-10 flex min-w-0 flex-nowrap items-center gap-2 border-b border-wb-border bg-wb-pane px-4 py-3"
			>
				{controls.backButton}
				<ApprovalKindPill item={item} />
				{phone ? null : (
					<span className="hidden min-w-0 sm:inline-flex">
						<ApprovalWorkspaces item={item} onSelect={props.onSelectWorkspace} />
					</span>
				)}
				<div className="ml-auto flex shrink-0 items-center gap-2">
					{readerStatus === '' ? null : (
						<span className="font-mono text-xs whitespace-nowrap text-faint-foreground">
							{waiting && phone && item.expiresMin !== null ? (
								<>
									<span className="sr-only">Expires in </span>
									{item.expiresMin}m
								</>
							) : (
								readerStatus
							)}
						</span>
					)}
					{controls.inspectorToggle}
				</div>
			</div>
			<div className="mx-auto flex w-full max-w-2xl min-w-0 flex-col gap-3 p-3 sm:p-5">
				{props.prepared ? (
					<p
						role="status"
						className="flex items-center gap-2 rounded-md border border-wb-border-selected bg-primary-tint px-3 py-2 text-sm text-primary-text ring-1 ring-primary/40"
					>
						<SparklesIcon
							className="size-4 shrink-0 motion-safe:animate-pulse"
							aria-hidden="true"
						/>
						Prepared by the agent. Press to confirm.
					</p>
				) : null}
				{props.children}
			</div>
		</div>
	);
}

export function ApprovalsInboxView(props: ApprovalsInboxViewProps): ReactElement {
	const { state, preparedApprovalId, deepLinkRequest, syncUrl = false } = props;
	const tier = useWorkbenchTier(props.forcedTier);
	const items = useMemo(() => buildApprovalQueue(state), [state]);
	const [initial] = useState(() =>
		syncUrl ? approvalsStateFromQuery(browserPrototypeQuery()) : null,
	);
	const [activeStatus, setActiveStatus] = useState<M2ApprovalsStatusFilter>(
		props.initialStatus ?? initial?.status ?? 'waiting',
	);
	const [filters, setFilters] = useState<QueueFilters>(
		props.initialFilters ?? initial?.filters ?? emptyQueueFilters,
	);
	const [selectedId, setSelectedId] = useState<string | null>(
		props.initialSelectedId === undefined ? (initial?.selectedId ?? null) : props.initialSelectedId,
	);
	const [previousPreparation, setPreviousPreparation] = useState<string | null>(null);
	const [appliedLinkVersion, setAppliedLinkVersion] = useState<number | null>(null);

	// Consume each navigation once so a later render cannot undo a cleared filter.
	if (deepLinkRequest && deepLinkRequest.version !== appliedLinkVersion) {
		setAppliedLinkVersion(deepLinkRequest.version);
		setActiveStatus('waiting');
		setFilters({ ...emptyQueueFilters, machine: deepLinkRequest.machine ?? '' });
		setSelectedId(deepLinkRequest.selectedId ?? null);
	}

	// A new preparation must reveal its request even if the person was filtering Decided.
	if (previousPreparation !== preparedApprovalId) {
		setPreviousPreparation(preparedApprovalId);
		if (preparedApprovalId !== null) {
			setActiveStatus('waiting');
			setFilters(emptyQueueFilters);
			setSelectedId(preparedApprovalId);
		}
	}

	const grace = useDecidedApprovalGrace({
		requests: items,
		viewingWaiting: activeStatus === 'waiting',
		...(props.decidedGraceMs === undefined ? {} : { decidedGraceMs: props.decidedGraceMs }),
	});
	const waitingCount = items.filter(grace.isWaiting).length;
	const poolCount =
		activeStatus === 'waiting'
			? waitingCount
			: activeStatus === 'terminal'
				? items.length - waitingCount
				: items.length;
	const hasActiveFilter =
		filters.query.trim().length > 0 ||
		filters.kind !== '' ||
		filters.machine !== '' ||
		filters.workspace !== '';
	const visible = items.filter(
		(item: ApprovalQueueItem): boolean =>
			(activeStatus === 'all' || (activeStatus === 'waiting') === grace.isWaiting(item)) &&
			matchesQueueFilters(item, filters),
	);
	const selected =
		visible.find((item: ApprovalQueueItem): boolean => item.requestId === selectedId) ??
		(tier === 'phone' ? undefined : visible[0]);
	const visibleSelection = selected?.requestId ?? null;
	useEffect((): void => {
		if (!syncUrl || typeof window === 'undefined') return;
		const nextUrl = new URL(window.location.href);
		nextUrl.searchParams.set('route', 'approvals');
		nextUrl.search = buildApprovalsUrlSearch(nextUrl.search, {
			status: activeStatus,
			filters,
			selectedId: visibleSelection,
		});
		if (nextUrl.href !== window.location.href) window.history.replaceState(null, '', nextUrl);
	}, [activeStatus, filters, visibleSelection, syncUrl]);
	const ownsStepUp = selected !== undefined && props.sessionStepUpRequestId === selected.requestId;
	const stepUpOpen = ownsStepUp && props.sessionStepUpOpen === true;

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

	return (
		<WorkbenchShell
			forcedTier={tier}
			listLabel="Queue"
			inspectorLabel="Context"
			paneSlot={props.paneSlot}
			hasSelection={selected !== undefined}
			onBackToList={(): void => selectApproval(null)}
			list={
				<ApprovalQueueList
					items={items}
					visible={visible}
					selectedId={visibleSelection}
					waitingCount={waitingCount}
					status={activeStatus}
					filters={filters}
					onStatusChange={(status: M2ApprovalsStatusFilter): void => {
						props.onClearPreparation();
						setActiveStatus(status);
					}}
					onFilter={filterQueue}
					onSelect={selectApproval}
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
					<ApprovalReader
						item={selected}
						controls={controls}
						onSelectWorkspace={filterWorkspace}
						prepared={selected.status === 'waiting' && selected.requestId === preparedApprovalId}
					>
						{state.stepUpStyle === 'inline-card' ? (
							<div
								className="sb-step-up-shelf"
								data-open={stepUpOpen ? 'true' : 'false'}
								aria-hidden={!stepUpOpen}
								inert={!stepUpOpen}
							>
								<div className="sb-step-up-shelf-inner">
									{ownsStepUp ? props.sessionStepUp : null}
								</div>
							</div>
						) : null}
						<SelectedApprovalCard
							key={selected.requestId}
							item={selected}
							details={{
								...grace.detailsFor(selected),
								surface: 'pane',
								outcomeDetail: selected.outcomeDetail,
								metaLine: (
									<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
										<span className="min-w-0 wrap-anywhere">
											{[
												selected.requester,
												selected.harness,
												selected.shortMachineLabel,
												selected.requestedLabel,
											].join(' · ')}
										</span>
										{tier === 'phone' ? (
											<span className="inline-flex min-w-0 max-w-full">
												<ApprovalWorkspaces item={selected} onSelect={filterWorkspace} />
											</span>
										) : null}
									</div>
								),
							}}
							inbox={props}
							onSelectWorkspace={filterWorkspace}
						/>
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
