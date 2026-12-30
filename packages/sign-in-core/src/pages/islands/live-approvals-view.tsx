/** @jsxImportSource react */
import { formatShortId } from '@agent-collaboration/switchboard-auth-ui/admin';
import {
	isRawUuid,
	composerApprovalSummaryItems,
	ApprovalsWorkbenchPanel,
	ApprovalsWorkbenchStatus,
	LoadMoreSessionApprovals,
	RefreshApprovals,
	TimedPassesButton,
	type ApprovalsViewMode,
	type M2DecideCallRequest,
	type PendingMachineLoginRow,
} from '@agent-collaboration/switchboard-auth-ui/approval-workbench';
import type { OrganizationMachineSummary } from '@agent-collaboration/switchboard-auth-ui/machines';
import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import {
	createWorkbenchLayoutStore,
	defaultWorkbenchPaneSplit,
} from '@agent-collaboration/switchboard-ui/shell';
import { useQuery } from '@tanstack/react-query';
import {
	Suspense,
	useMemo,
	useSyncExternalStore,
	useState,
	useRef,
	useCallback,
	type ComponentProps,
	type ReactNode,
	type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';

import { useAgentSurfaceWorkbenchSlots } from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';
import { AgentPageLocation } from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import {
	type FocusedLiveApprovalRead,
	type SessionJoinApprovalPort,
} from '#sign-in-core/pages/islands/focused-approval-panel';
import { browserLocalStorage } from '#sign-in-core/pages/islands/live-compose-nudge';
import {
	sessionApprovalsUnavailable,
	sessionDecisionConfirmationWords,
	useLiveSessionApprovals,
	type SessionActionFocusState,
	type SessionApprovalFactors,
} from '#sign-in-core/pages/islands/live-session-approvals';
import {
	type OrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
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

import { loadedScopeLabel } from './agent-surface/agent-local-search';
import {
	notPermittedWords,
	decisionOutcomeWords,
	unreadAfterDecisionNotice,
} from './approval-decision-notices';
import { personApprovalsListQuery } from './approval-list-queries';
import { useApprovalStepUpFreshness } from './approval-step-up-freshness';
import {
	agentFilterChange,
	agentSelection,
	approvalSearchItem,
	openApproval,
	publishedApprovalItems,
} from './approvals-agent-location';
import { markStartup } from './browser-person-link';
import { DeferredStepUpConfirmation as StepUpConfirmation } from './deferred-step-up';
import { createIslandStore } from './island-subscriptions';
import { useLiveMcpToolApprovals } from './live-mcp-tool-approvals';
import { createPortalArgumentsReader } from './live-mcp-tool-arguments';
import { mapMcpToolApprovalToRecord, type ApprovalViewer } from './mcp-tool-approval-records';
import { centralQueryKey, PersonLinkQueryFailure } from './person-link-query-factories';
import { createPersonLinkStore, usePersonLinkStore } from './person-link-store';

const LiveApprovalLeasesDrawer = lazyChunk(async () => ({
	default: (await import('./live-approval-leases-drawer')).LiveApprovalLeasesDrawer,
}));
const FocusedApprovalPanel = lazyChunk(async () => ({
	default: await import('./focused-approval-panel').then(
		(module) => (props: Parameters<typeof module.FocusedApprovalPanel>[0]) => (
			<module.FocusedApprovalPanel {...props} />
		),
	),
}));
export interface LiveApprovalsViewProps {
	readonly initialStepUpRemainingMs?: number;
	readonly initialStepUpAnchorMs?: number;
	readonly deviceHref?: string;
	readonly canCreateWorkspace?: boolean;
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly personLink: PersonLinkCallPorts;
	/** Names the person's own Portal calls. */
	readonly viewer?: ApprovalViewer;
	readonly sessionApprovalFactors?: SessionApprovalFactors;
	readonly pendingLogins: readonly PendingMachineLoginRow[];
	readonly isPhone?: boolean;
	readonly viewMode?: ApprovalsViewMode;
	readonly phoneViewSwitch?: ReactNode;
	readonly phoneRefreshSlot?: HTMLDivElement | null;
	readonly refreshSlot?: HTMLDivElement | null;
	/** The clock that labels each request's remaining time; injected so tests fix it. */
	readonly now?: () => number;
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

let initialApprovals = true;
const emptyLabels = new Map<string, string>();
const emptyApprovalRecords: ComponentProps<typeof ApprovalsWorkbenchPanel>['requests'] = [];
const emptySessionRecords: ReturnType<typeof useLiveSessionApprovals>['records'] = [];
const emptyPortalRecords: readonly ReturnType<typeof mapMcpToolApprovalToRecord>[] = [];

/** One source that shows the request is enough; only when none does do the others matter. */
function combineFocus(
	left: SessionActionFocusState,
	right: SessionActionFocusState,
): SessionActionFocusState {
	return (
		(['visible', 'loading', 'unavailable'] as const).find(
			(state) => left === state || right === state,
		) ?? 'absent'
	);
}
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

export function LiveApprovalsView(props: LiveApprovalsViewProps): ReactElement {
	const shared = usePersonLinkStore();
	// A standalone surface owns its transport. Retire that scope on a focus change.
	// Routed surfaces keep using the session's shared connection.
	return (
		<ApprovalsInbox
			key={
				shared
					? shared.getSnapshot().sessionGeneration
					: props.organizationId + ':' + (props.focusedApprovalId ?? '')
			}
			{...props}
		/>
	);
}
function ApprovalsInbox(props: LiveApprovalsViewProps): ReactElement {
	const { organizationId, personLink, focusedApprovalId } = props;
	const shared = usePersonLinkStore();
	const connection = useMemo(
		() => shared ?? createPersonLinkStore({ organizationId, ports: personLink }),
		[shared, organizationId, personLink],
	);
	const { queryClient, checked } = connection;
	const { sessionGeneration } = connection.getSnapshot();
	const now = props.now ?? Date.now;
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
	const [activeStatusFilter, setStatusFilter] = useState<'waiting' | 'all' | 'terminal'>(
		focusedApprovalId ? 'all' : 'waiting',
	);
	const listOptions = (filter: 'waiting' | 'all'): ReturnType<typeof personApprovalsListQuery> =>
		personApprovalsListQuery(connection, filter);
	/** Reads the focused ID as a live approval on this organization's link; a visible one leads. */
	const {
		refetch: refetchFocused,
		data: focusedResult,
		error: focusedError,
	} = useQuery(
		{
			queryKey: centralQueryKey(sessionGeneration, organizationId, 'readPersonApproval', {
				requestId: focusedApprovalId,
				shape: 'focus',
			}),
			enabled: focusedApprovalId !== undefined && props.sessionJoinApprovalPort === undefined,
			staleTime: 15_000,
			queryFn: async () => {
				if (!focusedApprovalId) throw new Error('Missing focused approval');
				const result = await readPersonApprovalView({
					link: checked,
					requestId: focusedApprovalId,
				});
				if (result.kind === 'unavailable') throw new Error('Approval unavailable');
				return result;
			},
		},
		queryClient,
	);
	const waiting = useQuery(listOptions('waiting'), queryClient);
	const [explicitRefreshFailed, setExplicitRefreshFailed] = useState(false);
	if (waiting.isSuccess && explicitRefreshFailed) setExplicitRefreshFailed(false);
	// `⌘K` can load the history to search it while the queue stays on Waiting.
	const [historyRequested, setHistoryRequested] = useState(false);
	const [explicitHistoryRefreshFailed, setExplicitHistoryRefreshFailed] = useState(false);
	const [personHistoryHadError, setPersonHistoryHadError] = useState(false);
	const historyEnabled = activeStatusFilter !== 'waiting' || historyRequested;
	// Keep the local confirmation visible when the waiting-only refresh omits it.
	// Other tabs have no local settlement and simply remove the row.
	const [settlements, setSettlements] = useState<
		ReadonlyMap<string, PersonApprovalSettlement & { readonly savedView?: WireApprovalRequestView }>
	>(new Map());
	const [notice, setNotice] = useState<string | null>(null);
	const [busyRequestIds, setBusyRequestIds] = useState<ReadonlySet<string>>(new Set());
	const linkRef = useRef<OrganizationAdminLink | null>(null);
	// The focused request as central answered a direct read of it: the authority over any listing
	// row for the same request (`view: null` when it is not visible).

	// Bumped by Refresh, so the focused panel reads its request from central again too.
	const [focusRefreshToken, setFocusRefreshToken] = useState(0);
	const [failedFocusId, setFailedFocusId] = useState<string | null>(null);
	if (failedFocusId !== null && (failedFocusId !== focusedApprovalId || !focusedError))
		setFailedFocusId(null);

	const retainedDecisions = useRef(new Map<string, RetainedDecision>());
	// Another organization or link starts over: its approvals load afresh, with no notice and no
	// decision in flight. Reset while rendering, so the first paint already shows the reset state.
	const [passesOpen, setPassesOpen] = useState(false);
	const [loadedFor, setLoadedFor] = useState({ organizationId, personLink });
	if (loadedFor.organizationId !== organizationId || loadedFor.personLink !== personLink) {
		setLoadedFor({ organizationId, personLink });
		setPassesOpen(false);
		setStatusFilter(focusedApprovalId ? 'all' : 'waiting');
		setHistoryRequested(false);
		setFailedFocusId(null);
		setExplicitHistoryRefreshFailed(false);
		setPersonHistoryHadError(false);
		setExplicitRefreshFailed(false);
		setNotice(null);
		setBusyRequestIds(new Set());
		setSettlements(new Map());
	}

	const freshness = useApprovalStepUpFreshness({
		scopeKey: organizationId,
		initialRemainingMs:
			props.initialStepUpAnchorMs === undefined ? undefined : props.initialStepUpRemainingMs,
		initialAnchorMs: props.initialStepUpAnchorMs ?? 0,
		deadlineTickMs: deadlineTick,
		stepUpLapsedGeneration,
		hasPasskeyConfirmation: props.sessionApprovalFactors?.confirmPasskey !== undefined,
		now,
	});
	const sessionApprovals = useLiveSessionApprovals({
		onApprovalStepUpLapsed: freshness.markStepUpLapsed,
		onApprovalStepUpRenewed: freshness.markStepUpRenewed,
		scope: loadedFor,
		store: connection,
		linkRef,
		deadlineTick,
		...(focusedApprovalId === undefined ? {} : { focusedApprovalId }),
		factorsAvailable: props.sessionApprovalFactors !== undefined,
		...(props.sessionApprovalFactors?.confirmPasskey === undefined
			? {}
			: { confirmPasskey: props.sessionApprovalFactors.confirmPasskey }),
	});
	const { reload: reloadSessions, close: closeSessions } = sessionApprovals;

	const portal = useLiveMcpToolApprovals({
		store: connection,
		linkRef,
		nextId: personLink.nextId,
		historyEnabled,
		focusedApprovalId,
	});
	// Reconnect visits queries in registration order. A failed history read can close the link.
	const history = useQuery({ ...listOptions('all'), enabled: historyEnabled }, queryClient);
	if (history.isSuccess && explicitHistoryRefreshFailed) setExplicitHistoryRefreshFailed(false);
	// A retry without cached rows is pending again until Central answers.
	if (historyEnabled && history.isError && !history.data && !personHistoryHadError)
		setPersonHistoryHadError(true);
	if (history.isSuccess && personHistoryHadError) setPersonHistoryHadError(false);
	const personHistoryFailed =
		historyEnabled &&
		((!history.data && (history.isError || personHistoryHadError)) ||
			(history.isError && explicitHistoryRefreshFailed));
	const central = useMemo((): CentralApprovalsState => {
		if (waiting.isError && (!waiting.data || explicitRefreshFailed)) {
			const failure = waiting.error;
			return {
				kind:
					failure instanceof PersonLinkQueryFailure &&
					failure.detail.kind === 'link-refused' &&
					failure.detail.reason.kind === 'notPermitted'
						? 'not-permitted'
						: 'unavailable',
			};
		}
		if (!waiting.data) return { kind: 'loading' };
		const historyPage = personHistoryFailed ? undefined : history.data;
		const rows = new Map(waiting.data.views.map((view) => [view.requestId, view]));
		for (const view of historyPage?.views ?? [])
			if (!rows.has(view.requestId)) rows.set(view.requestId, view);
		for (const [id, settlement] of settlements) {
			if (settlement.savedView && !rows.has(id)) rows.set(id, settlement.savedView);
		}
		return {
			kind: 'loaded',
			views: [...rows.values()],
			hasMoreWaiting: waiting.data.hasMore,
			hasMoreHistory: historyPage?.hasMore ?? true,
			historyFailed: personHistoryFailed,
		};
	}, [
		explicitRefreshFailed,
		waiting.isError,
		waiting.error,
		waiting.data,
		personHistoryFailed,
		history.data,
		settlements,
	]);
	const ArgumentsReader = useMemo(() => createPortalArgumentsReader(connection), [connection]);

	const refreshing = waiting.isFetching || sessionApprovals.refreshing || portal.refreshing;
	const markProgress = useCallback(
		(node: HTMLSpanElement | null): void => {
			if (!node || !initialApprovals) return;
			if (waiting.data && !performance.getEntriesByName?.('sb:approvals-waiting-loaded').length)
				markStartup('approvals-waiting-loaded');
			if (!refreshing) {
				initialApprovals = false;
				markStartup('approvals-settled');
			}
		},
		[waiting.data, refreshing],
	);
	const needLabels =
		sessionApprovals.approvals.length > 0 ||
		portal.approvals.some((approval) => approval.caller.kind === 'machineSession') ||
		(central.kind === 'loaded' &&
			central.views.some((view) => 'machineId' in view && typeof view.machineId === 'string'));
	const labels = useQuery(
		{
			queryKey: centralQueryKey(sessionGeneration, organizationId, 'listOrganizationMachines', {
				shape: 'approval-labels',
			}),
			enabled: needLabels,
			staleTime: 15_000,
			queryFn: async () => {
				const inventory = await import('./person-machines-calls');
				const page = await inventory.loadOrganizationMachinesPage({
					link: checked,
					nextId: personLink.nextId,
				});
				if (page.kind !== 'loaded') throw new Error('Machine labels unavailable');
				return buildMachineLabelMap(page.machines);
			},
		},
		queryClient,
	);
	const machineLabels = labels.data ?? emptyLabels;
	const sessionRecords = useMemo(
		() =>
			sessionApprovals.records.map((record, index) => {
				const approval = sessionApprovals.approvals[index];
				const label =
					approval &&
					(machineLabels.get(approval.machineId) ?? machineLabels.get(approval.enrollmentId));
				return label ? { ...record, machineLabel: label } : record;
			}),
		[machineLabels, sessionApprovals.records, sessionApprovals.approvals],
	);
	const sessionWorkspaceNames = useMemo(
		() => new Map(sessionApprovals.approvals.map((row) => [row.workspaceId, row.workspaceName])),
		[sessionApprovals.approvals],
	);
	// A Portal approval names its workspace by ID alone. One list, shared with Machines, names all.
	const workspaces = useQuery(
		{
			queryKey: centralQueryKey(sessionGeneration, organizationId, 'listOrganizationWorkspaces', {
				shape: 'options',
				limit: 100,
			}),
			enabled: portal.approvals.some((row) => !sessionWorkspaceNames.has(row.workspaceId)),
			staleTime: 15_000,
			queryFn: async () =>
				(await import('./person-machines-calls')).loadMachinesKnownWorkspaces({
					link: checked,
					nextId: personLink.nextId,
				}),
		},
		queryClient,
	);
	const { viewer } = props;
	const portalRecords = useMemo(() => {
		const workspaceNames = new Map([
			...sessionWorkspaceNames,
			...(workspaces.data ?? []).map((row) => [row.workspaceId, row.workspaceName] as const),
		]);
		return portal.approvals.map((approval) =>
			mapMcpToolApprovalToRecord(approval, { machineLabels, workspaceNames, viewer }, deadlineTick),
		);
	}, [
		portal.approvals,
		machineLabels,
		sessionWorkspaceNames,
		workspaces.data,
		viewer,
		deadlineTick,
	]);
	const ensureLink = useCallback((): OrganizationAdminLink => {
		if (linkRef.current) return linkRef.current;
		const created: OrganizationAdminLink = {
			...connection.link,
			call: (request, confirm) =>
				connection.call(request, confirm, () => linkRef.current === created),
		};
		linkRef.current = created;
		return created;
	}, [connection]);
	const attachInbox = useCallback(
		(node: HTMLDivElement | null) => {
			if (!node) return undefined;
			const link = ensureLink();
			retainedDecisions.current.clear();

			return (): void => {
				if (!shared) link.close();
				if (linkRef.current === link) linkRef.current = null;
				closeSessions(link);
			};
		},
		[ensureLink, closeSessions, shared],
	);

	const focusedRead = useMemo((): FocusedApprovalRead | null => {
		if (!focusedApprovalId) return null;
		if (focusedResult && failedFocusId !== focusedApprovalId)
			return {
				requestId: focusedApprovalId,
				view: focusedResult.kind === 'visible' ? focusedResult.view : null,
			};
		return focusedError instanceof PersonLinkQueryFailure &&
			focusedError.detail.kind === 'link-refused' &&
			focusedError.detail.reason.kind === 'notPermitted'
			? { requestId: focusedApprovalId, view: null }
			: null;
	}, [focusedResult, focusedApprovalId, focusedError, failedFocusId]);
	const readFocusedLiveApproval = useCallback(
		async (requestId: string): Promise<FocusedLiveApprovalRead> => {
			if (requestId !== focusedApprovalId) return 'unavailable';
			const link = ensureLink();
			// The focused panel can mount after the observer has already read this ID.
			const latest = queryClient.getQueryState<NonNullable<typeof focusedResult>>(
				centralQueryKey(sessionGeneration, organizationId, 'readPersonApproval', {
					requestId: focusedApprovalId,
					shape: 'focus',
				}),
			);
			const { data: read, error } =
				latest?.data && !latest.isInvalidated && latest.fetchStatus === 'idle'
					? latest
					: await refetchFocused({ cancelRefetch: false });
			if (error || !read) {
				// A direct retry or Refresh reports its own failure. Notices only update the query.
				if (error && read && linkRef.current === link && connection.isActive())
					setFailedFocusId(requestId);
				if (
					error instanceof PersonLinkQueryFailure &&
					error.detail.kind === 'link-refused' &&
					error.detail.reason.kind === 'notPermitted'
				) {
					return 'not-visible';
				}
				return 'unavailable';
			}
			if (linkRef.current !== link) return 'unavailable';

			// Not permitted to see it answers like a missing request: nothing about it is disclosed.

			return read.kind === 'visible' ? 'visible' : 'not-visible';
		},
		[
			connection,
			setFailedFocusId,
			ensureLink,
			refetchFocused,
			focusedApprovalId,
			queryClient,
			sessionGeneration,
			organizationId,
		],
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
		sessionApprovals.records.filter((record) => record.status === 'waiting').length +
		portalRecords.filter((record) => record.status === 'waiting').length;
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
		const map = new Map<string, number>();
		for (const { requestId, window: approvalWindow } of views ?? [])
			if (approvalWindow !== null) map.set(requestId, Date.parse(approvalWindow.deadline));
		for (const approval of sessionApprovals.approvals)
			map.set(approval.approvalId, Date.parse(approval.expiresAt));
		for (const approval of portal.approvals)
			map.set(approval.approvalId, Date.parse(approval.expiresAt));
		return map;
	}, [views, sessionApprovals.approvals, portal.approvals]);

	const portalUnavailable = portal.listing === 'unavailable';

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
		if (requestId === focusedApprovalId)
			queryClient.setQueryData(
				centralQueryKey(sessionGeneration, organizationId, 'readPersonApproval', {
					requestId,
					shape: 'focus',
				}),
				read,
			);
		for (const filter of ['waiting', 'all'] as const) {
			queryClient.setQueryData<typeof waiting.data>(
				listOptions(filter).queryKey,
				(current) =>
					current && {
						...current,
						views:
							read.kind === 'visible'
								? current.views.map((view) => (view.requestId === requestId ? read.view : view))
								: current.views.filter((view) => view.requestId !== requestId),
					},
			);
		}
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
		setSettlements((current) =>
			new Map(current).set(
				request.requestId,
				settlement.kind === 'saved' ? { ...settlement, savedView: view } : settlement,
			),
		);
		queryClient.setQueryData<typeof waiting.data>(
			listOptions('waiting').queryKey,
			(current) =>
				current && { ...current, settledIds: [...(current.settledIds ?? []), request.requestId] },
		);
		if ((await rereadRequest(link, request.requestId)) === 'unread')
			setNotice(unreadAfterDecisionNotice(outcome));
	}

	// The first load shows every source at once, so a late one never pushes rows down. A failed source
	// has answered too. It reads as loading again on Refresh, which must not hide what already shows.
	const waitingSourceLoading =
		central.kind === 'loading' ||
		sessionApprovals.listing.kind === 'loading' ||
		portal.listing === 'loading';
	const [waitingAnsweredFor, setWaitingAnsweredFor] = useState<typeof loadedFor | null>(null);
	if (!waitingSourceLoading && waitingAnsweredFor !== loadedFor) setWaitingAnsweredFor(loadedFor);
	const initialWaitingLoading =
		focusedApprovalId === undefined && waitingSourceLoading && waitingAnsweredFor !== loadedFor;
	const centralWords =
		central.kind === 'not-permitted'
			? notPermittedWords
			: central.kind === 'unavailable'
				? unavailableWords
				: null;
	const durableCountsIncomplete =
		sessionApprovals.hasMore ||
		sessionApprovals.listing.kind === 'unavailable' ||
		portal.hasMore ||
		portalUnavailable;
	const sessionsUnavailable = sessionApprovalsUnavailable(sessionApprovals.listing);
	const pendingApprovalsState =
		central.kind === 'loading' ||
		sessionApprovals.listing.kind === 'loading' ||
		portal.listing === 'loading'
			? 'loading'
			: central.kind !== 'loaded'
				? sessionApprovals.listing.kind === 'loaded' || portal.listing === 'loaded'
					? 'partial'
					: 'unavailable'
				: central.hasMoreWaiting || durableCountsIncomplete || sessionsUnavailable
					? 'partial'
					: 'loaded';
	const shownWords =
		sessionApprovals.notice ??
		portal.notice ??
		notice ??
		centralWords ??
		(sessionsUnavailable
			? 'Session approvals are unavailable right now. Refresh to try again.'
			: portalUnavailable
				? 'Portal approvals are unavailable right now. Refresh to try again.'
				: null);
	const historyFailed = personHistoryFailed || portal.historyFailed;
	// The main unavailable notice already covers person history when its queue failed.
	const showHistoryWarning =
		(central.kind === 'loaded' && central.historyFailed) || portal.historyFailed;
	const hasMoreDurable = sessionApprovals.hasMore || portal.hasMore || portal.historyHasMore;
	const loadingMoreDurable = sessionApprovals.loadingMore || portal.loadingMore;
	function loadMoreDurable(): void {
		void sessionApprovals.loadMore();
		portal.loadMore();
	}
	const factors = props.sessionApprovalFactors;
	const { confirmation } = sessionApprovals;
	const confirmationWords =
		confirmation === null
			? undefined
			: sessionDecisionConfirmationWords(
					sessionApprovals.records.find((record) => record.requestId === confirmation.approvalId),
					confirmation.decision,
				);

	function refreshPersonHistory(): void {
		const link = linkRef.current;
		setExplicitHistoryRefreshFailed(false);
		void history.refetch().then((result) => {
			if (connection.isActive() && linkRef.current === link && result.isError)
				setExplicitHistoryRefreshFailed(true);
		});
	}
	function refreshApprovals(): void {
		const link = linkRef.current;
		if (link === null) return;
		setNotice(null);
		sessionApprovals.clearNotice();

		if (focusedApprovalId)
			void queryClient.invalidateQueries({
				queryKey: centralQueryKey(sessionGeneration, organizationId, 'readPersonApproval', {
					requestId: focusedApprovalId,
					shape: 'focus',
				}),
				refetchType: 'none',
			});
		setFailedFocusId(null);
		setFocusRefreshToken((current) => current + 1);
		setExplicitRefreshFailed(false);
		void waiting.refetch().then((result) => {
			if (connection.isActive() && linkRef.current === link && result.isError)
				setExplicitRefreshFailed(true);
		});
		reloadSessions();
		portal.reload();
		if (workspaces.data) void workspaces.refetch();
		if (historyEnabled) refreshPersonHistory();
		if (needLabels) void labels.refetch();
	}
	const openPasses = (): void => setPassesOpen(true);
	const refresh = (
		<div className="flex items-center gap-2">
			<TimedPassesButton onOpen={openPasses} />
			<RefreshApprovals refreshing={refreshing} onRefresh={refreshApprovals} />
		</div>
	);

	return (
		<div ref={attachInbox} className="flex min-h-0 min-w-0 flex-1 flex-col">
			<span hidden ref={markProgress} />
			{props.phoneRefreshSlot
				? createPortal(
						<>
							<TimedPassesButton compact onOpen={openPasses} />
							<RefreshApprovals iconOnly refreshing={refreshing} onRefresh={refreshApprovals} />
						</>,
						props.phoneRefreshSlot,
					)
				: null}
			{props.refreshSlot
				? createPortal(refresh, props.refreshSlot)
				: props.refreshSlot === undefined
					? refresh
					: null}
			{passesOpen ? (
				<ChunkErrorBoundary
					resetKey={organizationId}
					onRetry={LiveApprovalLeasesDrawer.retry}
					onClose={() => setPassesOpen(false)}
				>
					<Suspense fallback={<div role="status">Loading timed passes…</div>}>
						<LiveApprovalLeasesDrawer
							open={passesOpen}
							onOpenChange={setPassesOpen}
							store={connection}
							nextId={personLink.nextId}
							requests={records}
							nowMs={deadlineTick}
						/>
					</Suspense>
				</ChunkErrorBoundary>
			) : null}
			<ApprovalsWorkbenchPanel
				onStatusChange={setStatusFilter}
				key={`${organizationId}:${focusedApprovalId ?? ''}`}
				organizationId={organizationId}
				organizationName={props.organizationName}
				requests={initialWaitingLoading ? emptyApprovalRecords : records}
				machineLabels={machineLabels}
				sessionActions={{
					requests: initialWaitingLoading ? emptySessionRecords : sessionRecords,
					busyRequestIds: sessionApprovals.busyRequestIds,
					stepUpMode: freshness.stepUpMode,
					pendingDecision: sessionApprovals.pendingDecision,
					onDecide: (requestId, decision): void => {
						setNotice(null);
						portal.clearNotice();
						void sessionApprovals.decide(requestId, decision);
					},
				}}
				portalApprovals={{
					requests: initialWaitingLoading ? emptyPortalRecords : portalRecords,
					busyRequestIds: portal.busyRequestIds,
					ArgumentsReader,
					onDecide: (requestId, decision): void => {
						setNotice(null);
						sessionApprovals.clearNotice();
						void portal.decide(requestId, decision);
					},
				}}
				{...(focusedApprovalId === undefined ? {} : { focusedRequestId: focusedApprovalId })}
				nextOperationId={personLink.nextId}
				allowAbort={false}
				busyRequestIds={busyRequestIds}
				onDecide={(request): void => {
					sessionApprovals.clearNotice();
					portal.clearNotice();
					void decide(request);
				}}
				{...slots}
				{...(props.isPhone ? { forcedTier: 'phone' } : {})}
				viewMode={props.viewMode ?? 'all'}
				pendingLogins={props.pendingLogins}
				{...(props.deviceHref === undefined ? {} : { deviceHref: props.deviceHref })}
				waitingCountIncomplete={
					(central.kind === 'loaded' && central.hasMoreWaiting) || durableCountsIncomplete
				}
				historyCountIncomplete={
					(central.kind === 'loaded' && central.hasMoreHistory) ||
					durableCountsIncomplete ||
					portal.historyHasMore
				}
				historyUnavailable={historyFailed}
				historyLoading={
					historyEnabled &&
					!historyFailed &&
					((!history.data && history.isPending) || portal.historyLoading)
				}
				loading={
					central.kind === 'loading' ||
					sessionApprovals.listing.kind === 'loading' ||
					portal.listing === 'loading' ||
					portal.historyLoading ||
					(historyEnabled && history.isPending)
				}
				unavailable={
					central.kind === 'not-permitted' ||
					central.kind === 'unavailable' ||
					((sessionsUnavailable || portalUnavailable) &&
						waitingCount === 0 &&
						props.pendingLogins.length === 0)
				}
				nowMs={deadlineTick}
				deadlineMsByRequestId={deadlines}
				paneSplit={split}
				onPaneSplitChange={(next) => {
					setSplit(next);
					store?.save(next);
				}}
				phoneQueueControls={null}
				phoneControls={props.phoneViewSwitch}
				{...(agentFilter ? { agentFilterLabel: agentFilter } : {})}
				onResetAgentFilter={() => setAgentFilter(undefined)}
				renderLocation={({ items, selected, visible, status, type, reveal, filter }) => (
					<AgentPageLocation
						page="approvals"
						selection={
							selected && selected.kind !== 'machineLogin' ? agentSelection(selected) : null
						}
						visibleItems={publishedApprovalItems(items, visible)}
						pendingApprovals={composerApprovalSummaryItems(items, props.deviceHref)}
						pendingApprovalsState={pendingApprovalsState}
						onOpenApproval={(id) => openApproval(id, reveal)}
						localSearch={{
							items: items.map((item) => approvalSearchItem(item, props.deviceHref ?? '/device')),
							scopeLabel: historyEnabled
								? loadedScopeLabel(items.length, 'approval', 'approvals')
								: loadedScopeLabel(items.length, 'waiting approval', 'waiting approvals'),
							...(!historyEnabled || historyFailed
								? {
										loadMore: {
											label: 'Load decided history',
											pending: history.isFetching,
											onLoad: (): void => {
												if (!historyEnabled) setHistoryRequested(true);
												else {
													refreshPersonHistory();
													portal.reload();
												}
											},
										},
									}
								: hasMoreDurable
									? {
											loadMore: {
												label: 'Load more',
												pending: loadingMoreDurable,
												onLoad: loadMoreDurable,
											},
										}
									: {}),
							onSelectItem: (_itemKind, itemId): void => openApproval(itemId, reveal),
						}}
						listFilter={{
							filterId: 'approvals',
							label: `${status === 'terminal' ? 'decided' : status}${type === 'all-types' ? '' : `, ${type}`}`,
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
								const change = agentFilterChange(value);
								if (change !== undefined) {
									setAgentFilter(value);
									filter(change);
								}
							}
						}}
					/>
				)}
				queueFooter={
					hasMoreDurable ? (
						<LoadMoreSessionApprovals
							loading={loadingMoreDurable}
							{...(portal.hasMore || portal.historyHasMore ? { label: 'Load more approvals' } : {})}
							onLoad={loadMoreDurable}
						/>
					) : null
				}
				topBanner={
					<>
						{/* At once, never waiting for the inbox: a durable approval reads over its own port. */}
						{focusedApprovalId !== undefined ? (
							<ChunkErrorBoundary resetKey={focusedApprovalId} onRetry={FocusedApprovalPanel.retry}>
								<Suspense fallback={<div role="status">Loading approval…</div>}>
									<FocusedApprovalPanel
										focusedApprovalId={focusedApprovalId}
										sessionActionFocus={combineFocus(
											sessionApprovals.focusedStatus,
											portal.focusedStatus,
										)}
										onRetrySessionActionFocus={(): void => {
											sessionApprovals.retryFocused();
											portal.retryFocused();
										}}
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
								</Suspense>
							</ChunkErrorBoundary>
						) : null}
						<ApprovalsWorkbenchStatus
							message={shownWords}
							historyWarning={showHistoryWarning ? historyUnavailableWords : null}
							moreWaiting={
								(central.kind === 'loaded' && central.hasMoreWaiting) || portal.hasMore
									? moreWaitingWords
									: null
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
