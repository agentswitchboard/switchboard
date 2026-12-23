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
	type OrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	loadPersonApprovals,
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
import { markStartup } from './browser-person-link';
import { DeferredStepUpConfirmation as StepUpConfirmation } from './deferred-step-up';
import { createIslandStore, usePublishedValue } from './island-subscriptions';
import { centralQueryKey, PersonLinkQueryFailure } from './person-link-query-factories';
import { createPersonLinkStore, usePersonLinkStore } from './person-link-store';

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

let initialApprovals = true;
const emptyLabels = new Map<string, string>();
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
	const shared = usePersonLinkStore();
	// A standalone surface owns its transport. Retire that scope on a focus change.
	// Routed surfaces keep using the session's ordered connection.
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
	const { organizationId, personLink, onWaitingCountChange, focusedApprovalId } = props;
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
	const listOptions = (
		filter: 'waiting' | 'all',
	): {
		queryKey: ReturnType<typeof centralQueryKey>;
		staleTime: number;
		queryFn: () => Promise<
			Extract<Awaited<ReturnType<typeof loadPersonApprovals>>, { kind: 'loaded' }>
		>;
	} => ({
		queryKey: centralQueryKey(sessionGeneration, organizationId, 'listPersonApprovals', {
			filter,
			shape: 'batch',
		}),
		staleTime: 15_000,
		queryFn: async () => {
			const result = await loadPersonApprovals({ link: checked, filter });
			if (result.kind !== 'loaded') throw new Error('Approval list unavailable');
			return result;
		},
	});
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
	const historyEnabled = activeStatusFilter !== 'waiting';
	const history = useQuery({ ...listOptions('all'), enabled: historyEnabled }, queryClient);
	const central = useMemo((): CentralApprovalsState => {
		if (waiting.isError) {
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
		const historyPage = history.isError ? undefined : history.data;
		const rows = new Map(waiting.data.views.map((view) => [view.requestId, view]));
		for (const view of historyPage?.views ?? [])
			if (!rows.has(view.requestId)) rows.set(view.requestId, view);
		return {
			kind: 'loaded',
			views: [...rows.values()],
			hasMoreWaiting: waiting.data.hasMore,
			hasMoreHistory: historyPage?.hasMore ?? true,
			historyFailed: history.isError,
		};
	}, [waiting.isError, waiting.error, waiting.data, history.data, history.isError]);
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

	// Bumped by Refresh, so the focused panel reads its request from central again too.
	const [focusRefreshToken, setFocusRefreshToken] = useState(0);

	const retainedDecisions = useRef(new Map<string, RetainedDecision>());
	// Another organization or link starts over: its approvals load afresh, with no notice and no
	// decision in flight. Reset while rendering, so the first paint already shows the reset state.
	const [loadedFor, setLoadedFor] = useState({ organizationId, personLink });
	if (loadedFor.organizationId !== organizationId || loadedFor.personLink !== personLink) {
		setLoadedFor({ organizationId, personLink });
		setStatusFilter(focusedApprovalId ? 'all' : 'waiting');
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

	const refreshing = waiting.isFetching || sessionApprovals.refreshing;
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
		if (!focusedError && focusedResult)
			return {
				requestId: focusedApprovalId,
				view: focusedResult.kind === 'visible' ? focusedResult.view : null,
			};
		return focusedError instanceof PersonLinkQueryFailure &&
			focusedError.detail.kind === 'link-refused' &&
			focusedError.detail.reason.kind === 'notPermitted'
			? { requestId: focusedApprovalId, view: null }
			: null;
	}, [focusedResult, focusedApprovalId, focusedError]);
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
		[ensureLink, refetchFocused, focusedApprovalId, queryClient, sessionGeneration, organizationId],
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

		if (focusedApprovalId)
			void queryClient.invalidateQueries({
				queryKey: centralQueryKey(sessionGeneration, organizationId, 'readPersonApproval', {
					requestId: focusedApprovalId,
					shape: 'focus',
				}),
				refetchType: 'none',
			});
		setFocusRefreshToken((current) => current + 1);
		void waiting.refetch();
		reloadSessions();
		if (historyEnabled) void history.refetch();
		if (needLabels) void labels.refetch();
	}
	const refresh = <RefreshApprovals refreshing={refreshing} onRefresh={refreshApprovals} />;

	return (
		<div ref={attachInbox} className="flex min-h-0 min-w-0 flex-1 flex-col">
			<span hidden ref={markProgress} />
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
				onStatusChange={setStatusFilter}
				key={`${organizationId}:${focusedApprovalId ?? ''}`}
				organizationId={organizationId}
				organizationName={props.organizationName}
				requests={records}
				machineLabels={machineLabels}
				sessionActions={{
					requests: sessionRecords,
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
				loading={
					central.kind === 'loading' ||
					sessionApprovals.listing.kind === 'loading' ||
					(historyEnabled && history.isPending)
				}
				unavailable={
					central.kind === 'not-permitted' ||
					central.kind === 'unavailable' ||
					(sessionsUnavailable && waitingCount === 0 && props.pendingLogins.length === 0)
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
							<ChunkErrorBoundary resetKey={focusedApprovalId} onRetry={FocusedApprovalPanel.retry}>
								<Suspense fallback={<div role="status">Loading approval…</div>}>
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
								</Suspense>
							</ChunkErrorBoundary>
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
