import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useMemo, useRef, useState, useSyncExternalStore } from 'react';

import type { PendingApprovalDevice } from '#sign-in-core/contracts/sign-in-navigation';
import type { WireApprovalRequestView } from '#sign-in-core/person-link/person-link-calls';
import { approvalDeadlineTickIntervalMs } from '#sign-in-core/second-factors/second-factor-step-up';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import { approvalsMachineLabelsQuery } from './approval-directory-queries';
import {
	pendingMachineLoginsQuery,
	personApprovalsListQuery,
	type LoadedPersonApprovals,
} from './approval-list-queries';
import { useApprovalStepUpFreshness } from './approval-step-up-freshness';
import { createIslandStore } from './island-subscriptions';
import { machinesKnownWorkspacesQuery } from './known-workspaces-query';
import type { LiveApprovalsViewProps } from './live-approvals-view';
import { useLiveMcpToolApprovals } from './live-mcp-tool-approvals';
import { useLiveSessionApprovals } from './live-session-approvals';
import type { OrganizationAdminLink, PersonLinkCallPorts } from './organization-admin-calls';
import type { readPersonApprovalView, PersonApprovalSettlement } from './person-approvals-calls';
import { usePersonLinkStore, type PersonLinkStore } from './person-link-store';
const noopSubscribe = (): (() => void) => () => undefined;
/** The operation ID a request's decision was sent with, kept until central answers it. */
interface RetainedDecision {
	readonly answerKey: string;
	readonly operationId: string;
}

interface FeedProps extends LiveApprovalsViewProps {
	readonly connection: PersonLinkStore;
	readonly focus: UseQueryResult<Awaited<ReturnType<typeof readPersonApprovalView>>>;
}
type Setter<Value> = import('react').Dispatch<import('react').SetStateAction<Value>>;
type ApprovalSettlements = ReadonlyMap<
	string,
	PersonApprovalSettlement & { readonly savedView?: WireApprovalRequestView }
>;
interface ApprovalFeeds {
	readonly labels: UseQueryResult<ReadonlyMap<string, string>>;
	readonly workspaces: UseQueryResult<
		Awaited<ReturnType<typeof import('./person-machines-calls').loadMachinesKnownWorkspaces>>
	>;
	readonly queryClient: PersonLinkStore['queryClient'];
	readonly sessionGeneration: number;
	readonly deadlineTick: number;
	readonly setStatusFilter: Setter<'waiting' | 'all' | 'terminal'>;
	readonly listOptions: (filter: 'waiting' | 'all') => ReturnType<typeof personApprovalsListQuery>;
	readonly refetchFocused: FeedProps['focus']['refetch'];
	readonly focusedResult: FeedProps['focus']['data'];
	readonly focusedError: FeedProps['focus']['error'];
	readonly setHistoryRequested: Setter<boolean>;
	readonly setExplicitHistoryRefreshFailed: Setter<boolean>;
	readonly historyEnabled: boolean;
	readonly settlements: ApprovalSettlements;
	readonly setSettlements: Setter<ApprovalSettlements>;
	readonly notice: string | null;
	readonly setNotice: Setter<string | null>;
	readonly busyRequestIds: ReadonlySet<string>;
	readonly setBusyRequestIds: Setter<ReadonlySet<string>>;
	readonly linkRef: import('react').RefObject<OrganizationAdminLink | null>;
	readonly focusRefreshToken: number;
	readonly setFocusRefreshToken: Setter<number>;
	readonly failedFocusId: string | null;
	readonly setFailedFocusId: Setter<string | null>;
	readonly retainedDecisions: import('react').RefObject<Map<string, RetainedDecision>>;
	readonly loadedFor: {
		readonly organizationId: OrganizationId;
		readonly personLink: PersonLinkCallPorts;
	};
	readonly freshness: ReturnType<typeof useApprovalStepUpFreshness>;
	readonly sessionApprovals: ReturnType<typeof useLiveSessionApprovals>;
	readonly reloadSessions: ReturnType<typeof useLiveSessionApprovals>['reload'];
	readonly closeSessions: ReturnType<typeof useLiveSessionApprovals>['close'];
	readonly portal: ReturnType<typeof useLiveMcpToolApprovals>;
	readonly history: UseQueryResult<LoadedPersonApprovals>;
	readonly personHistoryFailed: boolean;
	readonly pendingLoginsQuery: UseQueryResult<readonly PendingApprovalDevice[]>;
	readonly pendingLogins: readonly PendingApprovalDevice[];
	readonly pendingLoginsUnavailable: boolean;
	readonly setExplicitPendingLoginsRefreshFailed: Setter<boolean>;
}
/** These observers and in-flight decisions outlive the Waiting fallback and its retry. */
export function useApprovalFeeds(props: FeedProps): ApprovalFeeds {
	const { organizationId, personLink, focusedApprovalId, connection } = props;
	const shared = usePersonLinkStore();
	const { queryClient } = connection;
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
	const { refetch: refetchFocused, data: focusedResult, error: focusedError } = props.focus;

	// `⌘K` can load the history to search it while the queue stays on Waiting.
	const [historyRequested, setHistoryRequested] = useState(false);
	const [explicitHistoryRefreshFailed, setExplicitHistoryRefreshFailed] = useState(false);
	const [explicitPendingLoginsRefreshFailed, setExplicitPendingLoginsRefreshFailed] =
		useState(false);
	const [personHistoryHadError, setPersonHistoryHadError] = useState(false);
	const historyEnabled = activeStatusFilter !== 'waiting' || historyRequested;
	// Keep the local confirmation visible when the waiting-only refresh omits it.
	// Other tabs have no local settlement and simply remove the row.
	const [settlements, setSettlements] = useState<ApprovalSettlements>(new Map());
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
	const [loadedFor, setLoadedFor] = useState({ organizationId, personLink });
	if (loadedFor.organizationId !== organizationId || loadedFor.personLink !== personLink) {
		setLoadedFor({ organizationId, personLink });
		setStatusFilter(focusedApprovalId ? 'all' : 'waiting');
		setHistoryRequested(false);
		setFailedFocusId(null);
		setExplicitHistoryRefreshFailed(false);
		setExplicitPendingLoginsRefreshFailed(false);
		setPersonHistoryHadError(false);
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

	const labels = useQuery(approvalsMachineLabelsQuery(connection, personLink.nextId), queryClient);
	const workspaces = useQuery(
		machinesKnownWorkspacesQuery(connection, personLink.nextId),
		queryClient,
	);
	const [initialPendingLoginsUpdatedAt] = useState(now);
	const { readPendingLogins } = props;
	const pendingLoginsQuery = useQuery(
		{
			...pendingMachineLoginsQuery(
				connection,
				readPendingLogins ?? (() => Promise.resolve(props.pendingLogins)),
				{ data: props.pendingLogins, updatedAt: initialPendingLoginsUpdatedAt },
			),
			enabled: readPendingLogins !== undefined,
		},
		queryClient,
	);
	if (pendingLoginsQuery.isSuccess && explicitPendingLoginsRefreshFailed)
		setExplicitPendingLoginsRefreshFailed(false);
	const pendingLoginsUnavailable =
		readPendingLogins !== undefined &&
		pendingLoginsQuery.isError &&
		explicitPendingLoginsRefreshFailed;
	const pendingLogins = pendingLoginsUnavailable
		? []
		: readPendingLogins === undefined
			? props.pendingLogins
			: (pendingLoginsQuery.data ?? props.pendingLogins);
	return {
		labels,
		workspaces,
		queryClient,
		sessionGeneration,
		deadlineTick,
		setStatusFilter,
		listOptions,
		refetchFocused,
		focusedResult,
		focusedError,
		setHistoryRequested,
		setExplicitHistoryRefreshFailed,
		historyEnabled,
		settlements,
		setSettlements,
		notice,
		setNotice,
		busyRequestIds,
		setBusyRequestIds,
		linkRef,
		focusRefreshToken,
		setFocusRefreshToken,
		failedFocusId,
		setFailedFocusId,
		retainedDecisions,
		loadedFor,
		freshness,
		sessionApprovals,
		reloadSessions,
		closeSessions,
		portal,
		history,
		personHistoryFailed,
		pendingLoginsQuery,
		pendingLogins,
		pendingLoginsUnavailable,
		setExplicitPendingLoginsRefreshFailed,
	};
}
