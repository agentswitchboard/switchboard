/** @jsxImportSource react */
import { formatShortId } from '@agent-collaboration/switchboard-auth-ui/admin';
import {
	isRawUuid,
	composerApprovalSummaryItems,
	ApprovalsWorkbenchPanel,
	ApprovalsWorkbenchStatus,
	LoadMoreSessionApprovals,
	RefreshApprovals,
	type ApprovalsViewMode,
	type ApprovalWorkbenchItem,
	type M2DecideCallRequest,
	type PendingMachineLoginRow,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import type { OrganizationMachineSummary } from '@agent-collaboration/switchboard-auth-ui/machines';
import {
	createWorkbenchLayoutStore,
	defaultWorkbenchPaneSplit,
} from '@agent-collaboration/switchboard-ui/shell';
import {
	useMemo,
	useSyncExternalStore,
	useState,
	useRef,
	useCallback,
	type ReactNode,
	type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';

import {
	parseApprovalRequestId,
	approvalsDeeplinkPath,
} from '#sign-in-core/contracts/sign-in-navigation';
import { useAgentSurfaceWorkbenchSlots } from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';
import {
	AgentPageLocation,
	type PublishedAgentLocation,
} from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import {
	FocusedApprovalPanel,
	type FocusedLiveApprovalRead,
	type SessionJoinApprovalPort,
} from '#sign-in-core/pages/islands/focused-approval-panel';
import { browserLocalStorage } from '#sign-in-core/pages/islands/live-compose-nudge';
import {
	sessionApprovalsUnavailable,
	sessionDecisionConfirmationWords,
	useLiveSessionApprovals,
	type SessionApprovalFactors,
} from '#sign-in-core/pages/islands/live-session-approvals';
import {
	createOrganizationAdminLink,
	type OrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	loadPersonApprovalsInbox,
	mapM2DecideAnswerToWireAnswer,
	mapWireRequestViewToApprovalRecord,
	readPersonApprovalView,
	settleApprovalRecord,
	settlementOfDecision,
	shownApprovalViews,
	submitPersonApprovalDecision,
	type FocusedApprovalRead,
	type PersonApprovalSettlement,
} from '#sign-in-core/pages/islands/person-approvals-calls';
import type { WireApprovalRequestView } from '#sign-in-core/person-link/person-link-calls';
import { approvalDeadlineTickIntervalMs } from '#sign-in-core/second-factors/second-factor-step-up';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import {
	notPermittedWords,
	decisionOutcomeWords,
	unreadAfterDecisionNotice,
} from './approval-decision-notices';
import { useApprovalStepUpFreshness } from './approval-step-up-freshness';
import { DeferredStepUpConfirmation as StepUpConfirmation } from './deferred-step-up';
import { createIslandStore, usePublishedValue } from './island-subscriptions';
import { usePersonLinkStore } from './person-link-store';

export interface LiveApprovalsViewProps {
	readonly initialStepUpRemainingMs?: number;
	readonly initialStepUpAnchorMs?: number;
	readonly deviceHref?: string;
	readonly canCreateWorkspace?: boolean;
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly personLink: PersonLinkCallPorts;
	readonly sessionApprovalFactors?: SessionApprovalFactors;
	readonly pendingLogins: readonly PendingMachineLoginRow[];
	readonly isPhone?: boolean;
	readonly viewMode?: ApprovalsViewMode;
	readonly phoneViewSwitch?: ReactNode;
	readonly phoneRefreshSlot?: HTMLDivElement | null;
	readonly refreshSlot?: HTMLDivElement | null;
	/** The clock that labels each request's remaining time; injected so tests fix it. */
	readonly now?: () => number;
	/** Central's waiting approvals, so the shell's badge can count them with machine logins. */
	readonly onWaitingCountChange?: (count: number) => void;
	/** `/approvals/<id>` (D118): this approval is focused above the list. */
	readonly focusedApprovalId?: string;
	/** Central's durable `session_join` approvals, once migration 0028's transport is wired. */
	readonly sessionJoinApprovalPort?: SessionJoinApprovalPort;
}

type CentralApprovalsState =
	| { readonly kind: 'loading' }
	| {
			readonly kind: 'loaded';
			readonly views: readonly WireApprovalRequestView[];
			/** Central holds waiting requests beyond the ones listed. */
			readonly hasMoreWaiting: boolean;
			readonly hasMoreHistory: boolean;
			readonly historyFailed: boolean;
	  }
	| { readonly kind: 'not-permitted' }
	| { readonly kind: 'unavailable' };

/** The operation ID a request's decision was sent with, kept until central answers it. */
interface RetainedDecision {
	readonly answerKey: string;
	readonly operationId: string;
}

const unavailableWords = 'Approvals are unavailable right now. Refresh to try again.';
const historyUnavailableWords = 'Older approval history could not be loaded right now.';
export const moreWaitingWords =
	'Showing the newest waiting approvals; more waiting requests are available.';

const noopSubscribe = (): (() => void) => () => undefined;

export { decisionOutcomeWords, unreadAfterDecisionNotice };

function buildMachineLabelMap(
	machines: readonly OrganizationMachineSummary[],
): ReadonlyMap<string, string> {
	const labels = new Map<string, string>();
	for (const { machineId, enrollmentId, label } of machines) {
		if (label.trim().length === 0 || label === formatShortId(machineId) || isRawUuid(label))
			continue;
		labels.set(machineId, label);
		labels.set(enrollmentId, label);
	}
	return labels;
}

function withoutRequest(set: ReadonlySet<string>, requestId: string): ReadonlySet<string> {
	const next = new Set(set);
	next.delete(requestId);
	return next;
}

/** Only Central items may enter public approval metadata. Device codes stay in browser-local rows. */
function agentItem(item: ApprovalWorkbenchItem): PublishedAgentLocation['visibleItems'][number] {
	return {
		itemKind: 'approval',
		itemId: item.requestId,
		title: item.label,
	};
}

function openApproval(id: string, reveal: (id: string) => boolean): void {
	const parsed = parseApprovalRequestId(id);
	if (parsed && !reveal(parsed)) location.assign(approvalsDeeplinkPath(parsed));
}

function publishedApprovalItems(
	items: readonly ApprovalWorkbenchItem[],
	visible: readonly ApprovalWorkbenchItem[],
): PublishedAgentLocation['visibleItems'] {
	const workspaces = new Map<string, string>();
	for (const item of items) {
		if (item.status !== 'waiting') continue;
		for (const workspace of item.workspaces) {
			if (workspaces.size === 10) break;
			if (!workspaces.has(workspace.id)) workspaces.set(workspace.id, workspace.name);
		}
		if (workspaces.size === 10) break;
	}
	return [
		...Array.from(workspaces, ([itemId, title]) => ({ itemKind: 'workspace', itemId, title })),
		...visible
			.filter((item) => item.status === 'waiting' && item.kind !== 'machineLogin')
			.slice(0, 50 - workspaces.size)
			.map(agentItem),
	];
}

export function LiveApprovalsView(props: LiveApprovalsViewProps): ReactElement {
	const { organizationId, personLink, onWaitingCountChange, focusedApprovalId } = props;
	const shared = usePersonLinkStore();
	const now = props.now ?? Date.now;
	const [fallbackStepUpAnchorMs] = useState(now);
	const stepUpLapsedGeneration = useSyncExternalStore(
		shared ? shared.subscribe : noopSubscribe,
		() => shared?.getSnapshot().stepUpLapsedGeneration ?? 0,
		() => 0,
	);
	const ticker = useMemo(
		() =>
			createIslandStore(now(), (publish) => {
				const timer = window.setInterval(() => publish(now()), approvalDeadlineTickIntervalMs);
				const onVisibility = (): void => {
					if (document.visibilityState === 'visible') publish(now());
				};
				document.addEventListener('visibilitychange', onVisibility);
				return (): void => {
					window.clearInterval(timer);
					document.removeEventListener('visibilitychange', onVisibility);
				};
			}),
		[now],
	);
	const deadlineTick = useSyncExternalStore(
		ticker.subscribe,
		ticker.getSnapshot,
		ticker.getSnapshot,
	);
	const [machineLabels, setMachineLabels] = useState<ReadonlyMap<string, string>>(() => new Map());
	const [central, setCentral] = useState<CentralApprovalsState>({ kind: 'loading' });
	const [refreshing, setRefreshing] = useState(true);
	const [notice, setNotice] = useState<string | null>(null);
	const [busyRequestIds, setBusyRequestIds] = useState<ReadonlySet<string>>(new Set());
	// Each request central answered a decision for: it never shows as waiting again, whatever order
	// later reads and refreshes arrive in.
	const [settlements, setSettlements] = useState<ReadonlyMap<string, PersonApprovalSettlement>>(
		new Map(),
	);
	const linkRef = useRef<OrganizationAdminLink | null>(null);
	// The focused request as central answered a direct read of it: the authority over any listing
	// row for the same request (`view: null` when it is not visible).
	const [focusedRead, setFocusedRead] = useState<FocusedApprovalRead | null>(null);
	// Bumped by Refresh, so the focused panel reads its request from central again too.
	const [focusRefreshToken, setFocusRefreshToken] = useState(0);
	const loadGeneration = useRef(0);
	const retainedDecisions = useRef(new Map<string, RetainedDecision>());
	// Another organization or link starts over: its approvals load afresh, with no notice and no
	// decision in flight. Reset while rendering, so the first paint already shows the reset state.
	const [loadedFor, setLoadedFor] = useState({ organizationId, personLink });
	if (loadedFor.organizationId !== organizationId || loadedFor.personLink !== personLink) {
		setLoadedFor({ organizationId, personLink });
		setCentral({ kind: 'loading' });
		setMachineLabels(new Map());
		setRefreshing(true);
		setNotice(null);
		setBusyRequestIds(new Set());
		setSettlements(new Map());
		setFocusedRead(null);
	}

	const freshness = useApprovalStepUpFreshness({
		scopeKey: organizationId,
		initialRemainingMs: props.initialStepUpRemainingMs,
		initialAnchorMs: props.initialStepUpAnchorMs ?? fallbackStepUpAnchorMs,
		deadlineTickMs: deadlineTick,
		stepUpLapsedGeneration,
		hasPasskeyConfirmation: props.sessionApprovalFactors?.confirmPasskey !== undefined,
		now,
	});
	const sessionApprovals = useLiveSessionApprovals({
		onApprovalStepUpLapsed: freshness.markStepUpLapsed,
		onApprovalStepUpRenewed: freshness.markStepUpRenewed,
		scope: loadedFor,
		machineLabels,
		linkRef,
		deadlineTick,
		...(focusedApprovalId === undefined ? {} : { focusedApprovalId }),
		factorsAvailable: props.sessionApprovalFactors !== undefined,
		...(props.sessionApprovalFactors?.confirmPasskey === undefined
			? {}
			: { confirmPasskey: props.sessionApprovalFactors.confirmPasskey }),
	});
	const { reload: reloadSessions, close: closeSessions } = sessionApprovals;

	/** Loads central's approvals on `link`; the caller marks the view as refreshing first. */
	const reload = useCallback(
		async (link: OrganizationAdminLink): Promise<void> => {
			loadGeneration.current += 1;
			const generation = loadGeneration.current;
			const currentLoad = (): boolean =>
				generation === loadGeneration.current && linkRef.current === link;
			const providerListing = loadPersonApprovalsInbox({
				link,
				onWaiting: (waiting): void => {
					if (!currentLoad()) return;
					setCentral({
						kind: 'loaded',
						views: waiting.views,
						hasMoreWaiting: waiting.hasMoreWaiting,
						hasMoreHistory: false,
						historyFailed: false,
					});
				},
			});
			let machinesModulePromise: Promise<typeof import('./person-machines-calls') | null> | null =
				null;
			const sessionListing = reloadSessions(link).then((sessions) => {
				if (sessions.length > 0 && currentLoad())
					machinesModulePromise ??= import('./person-machines-calls').catch(() => null);
				return sessions;
			});
			const loaded = await providerListing;
			if (!currentLoad()) return;
			setCentral((current) => {
				if (loaded.kind !== 'loaded') return loaded;
				if (current.kind !== 'loaded') return current;
				if (loaded.historyFailure !== undefined)
					return { ...current, historyFailed: true, hasMoreHistory: false };
				// A decision may already have reread a waiting row while history was in flight.
				const byId = new Map(loaded.views.map((view) => [view.requestId, view]));
				for (const view of current.views) byId.set(view.requestId, view);
				return {
					...current,
					views: [...byId.values()],
					hasMoreHistory: loaded.hasMoreHistory,
					historyFailed: false,
				};
			});
			const sessions = await sessionListing;
			if (!currentLoad()) return;
			setRefreshing(false);

			// Current provider views are unattributed. Never infer their machine from a session ID.
			const hasProviderMachine =
				loaded.kind === 'loaded' &&
				loaded.views.some((view) => 'machineId' in view && typeof view.machineId === 'string');
			if (!hasProviderMachine && sessions.length === 0) return;
			// The inventory chunk is only needed for approvals carrying machine provenance.
			const inventory = await (machinesModulePromise ??
				import('./person-machines-calls').catch(() => null));
			if (!inventory || !currentLoad()) return;
			const page = await inventory.loadOrganizationMachinesPage({
				link,
				nextId: personLink.nextId,
			});
			if (currentLoad() && page.kind === 'loaded')
				setMachineLabels(buildMachineLabelMap(page.machines));
		},
		[reloadSessions, personLink.nextId],
	);

	// The focused panel can ask before the inbox ref attaches.
	const ensureLink = useCallback((): OrganizationAdminLink => {
		const existing = linkRef.current;
		if (existing !== null) return existing;
		const created: OrganizationAdminLink = shared
			? {
					...shared.link,
					call: (request, confirm) =>
						shared.call(request, confirm, () => linkRef.current === created),
				}
			: createOrganizationAdminLink({ organizationId, ports: personLink });
		linkRef.current = created;
		return created;
	}, [organizationId, personLink, shared]);

	const attachInbox = useCallback(
		(node: HTMLDivElement | null) => {
			if (!node) return undefined;
			const link = ensureLink();
			retainedDecisions.current.clear();
			void reload(link);
			return (): void => {
				if (!shared) link.close();
				if (linkRef.current === link) linkRef.current = null;
				closeSessions(link);
			};
		},
		[ensureLink, reload, closeSessions, shared],
	);

	/** Reads the focused ID as a live approval on this organization's link; a visible one leads. */
	const readFocusedLiveApproval = useCallback(
		async (requestId: string): Promise<FocusedLiveApprovalRead> => {
			const link = ensureLink();
			const read = await readPersonApprovalView({ link, requestId });
			if (linkRef.current !== link) return 'unavailable';
			if (read.kind === 'unavailable') return 'unavailable';
			// Not permitted to see it answers like a missing request: nothing about it is disclosed.
			setFocusedRead({ requestId, view: read.kind === 'visible' ? read.view : null });
			return read.kind === 'visible' ? 'visible' : 'not-visible';
		},
		[ensureLink],
	);

	const views = useMemo(
		() =>
			shownApprovalViews({
				listed: central.kind === 'loaded' ? central.views : null,
				focusedRead:
					focusedRead !== null && focusedRead.requestId === focusedApprovalId ? focusedRead : null,
				settlements,
			}),
		[central, settlements, focusedRead, focusedApprovalId],
	);

	const records = useMemo(
		() =>
			views === null
				? []
				: views.map((view) => {
						const record = mapWireRequestViewToApprovalRecord(view, deadlineTick);
						const settlement = settlements.get(view.requestId);
						return settlement === undefined || settlement.kind === 'gone'
							? record
							: settleApprovalRecord(record, settlement);
					}),
		[views, settlements, deadlineTick],
	);
	const waitingCount =
		records.filter((record) => record.status === 'waiting').length +
		sessionApprovals.records.filter((record) => record.status === 'waiting').length;
	const slots = useAgentSurfaceWorkbenchSlots();
	const [agentFilter, setAgentFilter] = useState<string>();
	const store = useMemo(() => {
		const storage = browserLocalStorage();
		return storage === null ? null : createWorkbenchLayoutStore({ storage, organizationId });
	}, [organizationId]);
	const [split, setSplit] = useState(() => store?.load() ?? defaultWorkbenchPaneSplit);
	if (loadedFor.organizationId !== organizationId) {
		setSplit(store?.load() ?? defaultWorkbenchPaneSplit);
		setAgentFilter(undefined);
	}
	const deadlines = useMemo(() => {
		const map = new Map(views?.map((view) => [view.requestId, Date.parse(view.window.deadline)]));
		for (const approval of sessionApprovals.approvals)
			map.set(approval.approvalId, Date.parse(approval.expiresAt));
		return map;
	}, [views, sessionApprovals.approvals]);

	usePublishedValue(waitingCount, onWaitingCountChange);

	/**
	 * Reads one request's current view into the list: `unread` when central gave no view, and
	 * `superseded` when the page moved to another link meanwhile.
	 */
	async function rereadRequest(
		link: OrganizationAdminLink,
		requestId: string,
	): Promise<'read' | 'unread' | 'superseded'> {
		const read = await readPersonApprovalView({ link, requestId });
		if (linkRef.current !== link) return 'superseded';
		if (read.kind !== 'visible' && read.kind !== 'not-visible') return 'unread';
		if (read.kind === 'not-visible') {
			setSettlements((current) => new Map(current).set(requestId, { kind: 'gone' }));
		}
		// A fresher read of the focused request becomes its authority too.
		setFocusedRead((current) =>
			current?.requestId === requestId
				? { requestId, view: read.kind === 'visible' ? read.view : null }
				: current,
		);
		setCentral((current) => {
			if (current.kind !== 'loaded') return current;
			return {
				...current,
				views:
					read.kind === 'visible'
						? current.views.map((view) => (view.requestId === requestId ? read.view : view))
						: current.views.filter((view) => view.requestId !== requestId),
			};
		});
		return 'read';
	}

	async function decide(request: M2DecideCallRequest): Promise<void> {
		const link = linkRef.current;
		const view = views?.find((candidate) => candidate.requestId === request.requestId);
		if (link === null || view === undefined || busyRequestIds.has(request.requestId)) return;
		const answer = mapM2DecideAnswerToWireAnswer(request.answer, view);
		if (answer === null) {
			setNotice('That answer is not offered for this request.');
			return;
		}
		// The same answer after no reply reuses its operation ID, so central returns the retained
		// result instead of deciding twice; a different answer is a new operation.
		const answerKey = JSON.stringify(answer);
		const retained = retainedDecisions.current.get(request.requestId);
		const operationId =
			retained?.answerKey === answerKey ? retained.operationId : request.operationId;
		retainedDecisions.current.set(request.requestId, { answerKey, operationId });
		setNotice(null);
		setBusyRequestIds((current) => new Set(current).add(request.requestId));
		const outcome = await submitPersonApprovalDecision({
			link,
			requestId: request.requestId,
			operationId,
			answer,
		});
		if (linkRef.current !== link) return;
		setBusyRequestIds((current) => withoutRequest(current, request.requestId));
		if (outcome.kind !== 'unavailable') retainedDecisions.current.delete(request.requestId);
		setNotice(decisionOutcomeWords(outcome));
		const settlement = settlementOfDecision(outcome);
		if (settlement === null) return;
		// Settle the request now, before central's fresh view arrives, so it cannot be decided again
		// if that read fails or an older refresh lands after it.
		setSettlements((current) => new Map(current).set(request.requestId, settlement));
		if ((await rereadRequest(link, request.requestId)) === 'unread')
			setNotice(unreadAfterDecisionNotice(outcome));
	}

	const centralWords =
		central.kind === 'not-permitted'
			? notPermittedWords
			: central.kind === 'unavailable'
				? unavailableWords
				: null;
	const sessionCountsIncomplete =
		sessionApprovals.hasMore || sessionApprovals.listing.kind === 'unavailable';
	const sessionsUnavailable = sessionApprovalsUnavailable(sessionApprovals.listing);
	const pendingApprovalsState =
		central.kind === 'loading' || sessionApprovals.listing.kind === 'loading'
			? 'loading'
			: central.kind !== 'loaded'
				? sessionApprovals.listing.kind === 'loaded'
					? 'partial'
					: 'unavailable'
				: central.hasMoreWaiting || sessionCountsIncomplete || sessionsUnavailable
					? 'partial'
					: 'loaded';
	const shownWords =
		sessionApprovals.notice ??
		notice ??
		centralWords ??
		(sessionsUnavailable
			? 'Session approvals are unavailable right now. Refresh to try again.'
			: null);
	const factors = props.sessionApprovalFactors;
	const { confirmation } = sessionApprovals;
	const confirmationWords =
		confirmation === null
			? undefined
			: sessionDecisionConfirmationWords(
					sessionApprovals.records.find((record) => record.requestId === confirmation.approvalId),
					confirmation.decision,
				);

	function refreshApprovals(): void {
		const link = linkRef.current;
		if (link === null) return;
		setNotice(null);
		sessionApprovals.clearNotice();
		setRefreshing(true);
		setFocusRefreshToken((current) => current + 1);
		void reload(link);
	}
	const refresh = <RefreshApprovals refreshing={refreshing} onRefresh={refreshApprovals} />;
	const inlinePhoneRefresh =
		props.phoneRefreshSlot === undefined && props.refreshSlot !== undefined;
	const compactRefresh = (
		<RefreshApprovals compactOnPhone refreshing={refreshing} onRefresh={refreshApprovals} />
	);
	return (
		<div ref={attachInbox} className="flex min-h-0 min-w-0 flex-1 flex-col">
			{props.phoneRefreshSlot
				? createPortal(
						<RefreshApprovals iconOnly refreshing={refreshing} onRefresh={refreshApprovals} />,
						props.phoneRefreshSlot,
					)
				: null}
			{props.refreshSlot
				? createPortal(refresh, props.refreshSlot)
				: props.refreshSlot === undefined
					? refresh
					: null}
			<ApprovalsWorkbenchPanel
				key={`${organizationId}:${focusedApprovalId ?? ''}`}
				organizationId={organizationId}
				organizationName={props.organizationName}
				requests={records}
				machineLabels={machineLabels}
				sessionActions={{
					requests: sessionApprovals.records,
					busyRequestIds: sessionApprovals.busyRequestIds,
					stepUpMode: freshness.stepUpMode,
					pendingDecision: sessionApprovals.pendingDecision,
					onDecide: (requestId, decision): void => {
						setNotice(null);
						void sessionApprovals.decide(requestId, decision);
					},
				}}
				{...(focusedApprovalId === undefined ? {} : { focusedRequestId: focusedApprovalId })}
				nextOperationId={personLink.nextId}
				allowAbort={false}
				busyRequestIds={busyRequestIds}
				onDecide={(request): void => {
					sessionApprovals.clearNotice();
					void decide(request);
				}}
				{...slots}
				{...(props.isPhone ? { forcedTier: 'phone' } : {})}
				viewMode={props.viewMode ?? 'all'}
				pendingLogins={props.pendingLogins}
				{...(props.deviceHref === undefined ? {} : { deviceHref: props.deviceHref })}
				waitingCountIncomplete={
					(central.kind === 'loaded' && central.hasMoreWaiting) || sessionCountsIncomplete
				}
				historyCountIncomplete={
					(central.kind === 'loaded' && central.hasMoreHistory) || sessionCountsIncomplete
				}
				historyUnavailable={central.kind === 'loaded' && central.historyFailed}
				loading={central.kind === 'loading' || sessionApprovals.listing.kind === 'loading'}
				unavailable={central.kind === 'not-permitted' || central.kind === 'unavailable'}
				nowMs={deadlineTick}
				deadlineMsByRequestId={deadlines}
				paneSplit={split}
				onPaneSplitChange={(next) => {
					setSplit(next);
					store?.save(next);
				}}
				phoneQueueControls={inlinePhoneRefresh ? refresh : null}
				phoneControls={
					<>
						{props.phoneViewSwitch}
						{inlinePhoneRefresh ? compactRefresh : null}
					</>
				}
				{...(agentFilter ? { agentFilterLabel: agentFilter } : {})}
				onResetAgentFilter={() => setAgentFilter(undefined)}
				renderLocation={({ items, selected, visible, status, reveal, filter }) => (
					<AgentPageLocation
						page="approvals"
						selection={selected && selected.kind !== 'machineLogin' ? agentItem(selected) : null}
						visibleItems={publishedApprovalItems(items, visible)}
						pendingApprovals={composerApprovalSummaryItems(items, props.deviceHref)}
						pendingApprovalsState={pendingApprovalsState}
						onOpenApproval={(id) => openApproval(id, reveal)}
						listFilter={{
							filterId: 'approvals',
							label: agentFilter ?? (status === 'terminal' ? 'decided' : status),
						}}
						availableCardKinds={
							props.canCreateWorkspace
								? ['approvalDecision', 'createWorkspace']
								: ['approvalDecision']
						}
						onViewAction={(action) => {
							if ('itemId' in action && action.itemKind === 'approval') {
								openApproval(action.itemId, reveal);
							}
							if (action.kind === 'set-filter' && action.filterId === 'approvals') {
								const value = action.value.toLowerCase();
								if (
									value === 'waiting' ||
									value === 'all' ||
									value === 'decided' ||
									value === 'machine-login'
								) {
									setAgentFilter(value);
									if (value === 'machine-login') filter('waiting', 'Machine login');
									else filter(value === 'decided' ? 'terminal' : value);
								}
							}
						}}
					/>
				)}
				queueFooter={
					sessionApprovals.hasMore ? (
						<LoadMoreSessionApprovals
							loading={sessionApprovals.loadingMore}
							onLoad={() => {
								void sessionApprovals.loadMore();
							}}
						/>
					) : null
				}
				topBanner={
					<>
						{/* At once, never waiting for the inbox: a durable approval reads over its own port. */}
						{focusedApprovalId !== undefined ? (
							<FocusedApprovalPanel
								focusedApprovalId={focusedApprovalId}
								sessionActionFocus={sessionApprovals.focusedStatus}
								onRetrySessionActionFocus={sessionApprovals.retryFocused}
								organizationId={organizationId}
								readLiveApproval={readFocusedLiveApproval}
								refreshToken={focusRefreshToken}
								liveApprovalGone={
									focusedRead !== null &&
									focusedRead.requestId === focusedApprovalId &&
									focusedRead.view === null
								}
								nextOperationId={personLink.nextId}
								{...(props.sessionJoinApprovalPort === undefined
									? {}
									: { sessionJoinApprovalPort: props.sessionJoinApprovalPort })}
							/>
						) : null}
						<ApprovalsWorkbenchStatus
							message={shownWords}
							historyWarning={
								central.kind === 'loaded' && central.historyFailed ? historyUnavailableWords : null
							}
							moreWaiting={
								central.kind === 'loaded' && central.hasMoreWaiting ? moreWaitingWords : null
							}
						/>
						{confirmation === null || factors === undefined ? null : (
							<StepUpConfirmation
								key={`${confirmation.approvalId}:${confirmation.decision}`}
								presentation="dialog"
								verify={factors.verifySecondFactor}
								{...(factors.confirmPasskey === undefined
									? {}
									: { confirmPasskey: factors.confirmPasskey })}
								heading="Confirm your session decision"
								{...(confirmationWords === undefined ? {} : { description: confirmationWords })}
								initialMethod={confirmation.initialMethod}
								initialError={confirmation.initialError}
								finish={confirmation.finish}
							/>
						)}
					</>
				}
			/>
		</div>
	);
}
