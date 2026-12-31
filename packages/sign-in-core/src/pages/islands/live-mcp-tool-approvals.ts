import type { PortalApprovalDecision } from '@agent-collaboration/switchboard-auth-ui/approval-workbench';
import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { useMemo, useState, type RefObject } from 'react';

import type { McpToolApproval } from '#sign-in-core/person-link/mcp-tool-approval-wire';
import {
	decideMcpToolApproval,
	readMcpToolApproval,
	type McpToolApprovalDecisionOutcome,
	type McpToolApprovalRefusal,
} from '#sign-in-core/person-link/mcp-tool-approvals-client';

import {
	mcpPersonQueryKey,
	mcpToolApprovalsListQuery,
	type LoadedMcpToolApprovals,
} from './approval-list-queries';
import type { SessionActionFocusState } from './live-session-approvals';
import type { OrganizationAdminLink } from './organization-admin-calls';
import { PersonLinkQueryFailure } from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';

type ListPages = InfiniteData<LoadedMcpToolApprovals, string | null>;
type ListingState = 'loading' | 'loaded' | 'not-permitted' | 'unavailable';

/** Central's reason, when it refused the call itself or the person may not make it. */
function refusalOf(error: unknown): string | null {
	if (!(error instanceof PersonLinkQueryFailure)) return null;
	const { detail } = error;
	if (detail.kind !== 'call-refused' && detail.kind !== 'link-refused') return null;
	const reason: unknown = detail.reason;
	return typeof reason === 'object' &&
		reason !== null &&
		'kind' in reason &&
		typeof reason.kind === 'string'
		? reason.kind
		: null;
}

function refusalWords(reason: McpToolApprovalRefusal, personal: boolean): string {
	switch (reason) {
		case 'alreadyTerminal':
			return 'This portal approval has already ended.';
		case 'notPermitted':
			return personal
				? 'Only the personal account owner can decide this portal approval.'
				: 'You do not have permission to decide this portal approval.';
		case 'notFound':
			return 'This portal approval is no longer available to you.';
		case 'operationConflict':
			return 'That decision conflicts with an earlier one. Choose again.';
		case 'conflict':
		case 'staleRevision':
		case 'modeNotAvailable':
		case 'invalidBinding':
		case 'invalidConnectGrant':
		case 'connectGrantUnavailable':
		case 'invalidRequest':
		case 'invalidPosition':
			return 'Switchboard could not accept this decision. Refresh to check the request.';
		default:
			return reason satisfies never;
	}
}

interface McpToolApprovalsController {
	readonly approvals: readonly McpToolApproval[];
	readonly listing: ListingState;
	readonly hasMore: boolean;
	readonly historyHasMore: boolean;
	readonly historyFailed: boolean;
	readonly historyLoading: boolean;
	readonly loadingMore: boolean;
	readonly refreshing: boolean;
	readonly focusedStatus: SessionActionFocusState;
	readonly retryFocused: () => void;
	readonly busyRequestIds: ReadonlySet<string>;
	readonly notice: string | null;
	readonly clearNotice: () => void;
	readonly loadMore: () => void;
	readonly reload: () => void;
	readonly decide: (approvalId: string, decision: PortalApprovalDecision) => Promise<void>;
}

/** Loads and settles the person's Switchboard Tool Portal approvals on the page's person link. */
export function useLiveMcpToolApprovals(props: {
	readonly store: PersonLinkStore;
	readonly linkRef: RefObject<OrganizationAdminLink | null>;
	readonly nextId: () => string;
	/** The person asked for decided approvals, so Central may read the history. */
	readonly historyEnabled: boolean;
	readonly focusedApprovalId?: string | undefined;
}): McpToolApprovalsController {
	const { focusedApprovalId, historyEnabled, linkRef, store } = props;
	const { queryClient } = store;
	const focusKey = mcpPersonQueryKey(store, {
		operation: 'readMcpToolApproval',
		approvalId: focusedApprovalId,
	});
	const focus = useQuery(
		{
			queryKey: focusKey,
			enabled: focusedApprovalId !== undefined,
			staleTime: 15_000,
			queryFn: async () => {
				if (focusedApprovalId === undefined) throw new Error('Missing portal approval');
				const read = await readMcpToolApproval(store.checked, { approvalId: focusedApprovalId });
				if (read.kind !== 'approval') throw new Error('Portal approval unavailable');
				return read;
			},
		},
		queryClient,
	);
	const waitingOptions = mcpToolApprovalsListQuery(store, 'waiting');
	const waiting = useInfiniteQuery(waitingOptions, queryClient);
	const historyOptions = mcpToolApprovalsListQuery(store, 'all');
	const history = useInfiniteQuery({ ...historyOptions, enabled: historyEnabled }, queryClient);
	/** What Central said once an approval had ended. No list read before that reopens it. */
	const [settled, setSettled] = useState<ReadonlyMap<string, McpToolApproval>>(new Map());
	const [busyRequestIds, setBusyRequestIds] = useState<ReadonlySet<string>>(new Set());
	const [notice, setNotice] = useState<string | null>(null);

	// Another connection starts over. A decision sent on the old one no longer reports here.
	const [explicitWaitingRefreshFailed, setExplicitWaitingRefreshFailed] = useState(false);
	const [explicitHistoryRefreshFailed, setExplicitHistoryRefreshFailed] = useState(false);
	const [historyHadError, setHistoryHadError] = useState(false);
	const [failedFocusId, setFailedFocusId] = useState<string | null>(null);
	const [loadedFor, setLoadedFor] = useState(store);
	if (loadedFor !== store) {
		setLoadedFor(store);
		setExplicitWaitingRefreshFailed(false);
		setExplicitHistoryRefreshFailed(false);
		setHistoryHadError(false);
		setFailedFocusId(null);
		setSettled(new Map());
		setBusyRequestIds(new Set());
		setNotice(null);
	}

	if (waiting.isSuccess && explicitWaitingRefreshFailed) setExplicitWaitingRefreshFailed(false);
	if (history.isSuccess && explicitHistoryRefreshFailed) setExplicitHistoryRefreshFailed(false);
	if (historyEnabled && history.isError && !history.data && !historyHadError)
		setHistoryHadError(true);
	if (history.isSuccess && historyHadError) setHistoryHadError(false);
	if (failedFocusId !== null && (failedFocusId !== focusedApprovalId || focus.isSuccess))
		setFailedFocusId(null);

	// A failed continuation leaves the earlier pages valid.
	const waitingFailed =
		waiting.isError &&
		(!waiting.data || (explicitWaitingRefreshFailed && !waiting.isFetchNextPageError));
	const refusal = waitingFailed ? refusalOf(waiting.error) : null;
	const listing: ListingState = waitingFailed
		? refusal === 'notPermitted'
			? 'not-permitted'
			: 'unavailable'
		: waiting.data
			? 'loaded'
			: 'loading';
	const waitingPages = waitingFailed ? undefined : waiting.data?.pages;
	const historyFailed =
		historyEnabled &&
		((!history.data && (history.isError || historyHadError)) ||
			(history.isError && explicitHistoryRefreshFailed && !history.isFetchNextPageError));
	const historyPages = historyEnabled && !historyFailed ? history.data?.pages : undefined;
	const focusRefusal = focus.isError ? refusalOf(focus.error) : null;
	const focusGone = focusRefusal === 'notFound' || focusRefusal === 'notPermitted';
	const focusRefreshFailed =
		focusedApprovalId !== undefined && !focus.isSuccess && failedFocusId === focusedApprovalId;
	const focused = focusGone || focusRefreshFailed ? undefined : focus.data?.approval;
	const approvals = useMemo((): readonly McpToolApproval[] => {
		const rows = new Map<string, McpToolApproval>();
		for (const approval of [
			...settled.values(),
			...(focused === undefined ? [] : [focused]),
			...(waitingPages ?? []).flatMap((page) => page.approvals),
			...(historyPages ?? []).flatMap((page) => page.approvals),
		]) {
			const known = rows.get(approval.approvalId);
			if (known === undefined || (known.state === 'pending' && approval.state !== 'pending'))
				rows.set(approval.approvalId, approval);
		}
		if (focusedApprovalId !== undefined && (focusGone || focusRefreshFailed))
			rows.delete(focusedApprovalId);
		return [...rows.values()];
	}, [
		settled,
		focused,
		waitingPages,
		historyPages,
		focusedApprovalId,
		focusGone,
		focusRefreshFailed,
	]);
	const focusedStatus: SessionActionFocusState =
		focusedApprovalId === undefined || focusGone
			? 'absent'
			: focusRefreshFailed
				? 'unavailable'
				: approvals.some((approval) => approval.approvalId === focusedApprovalId)
					? 'visible'
					: !focus.isError
						? 'loading'
						: 'unavailable';

	function settle(approval: McpToolApproval): void {
		const { approvalId } = approval;
		setSettled((current) => new Map(current).set(approvalId, approval));
		if (approvalId === focusedApprovalId)
			queryClient.setQueryData(focusKey, { kind: 'approval', approval });
		// The badge on the next page reads this list: the approval waits no longer.
		queryClient.setQueryData<ListPages>(
			waitingOptions.queryKey,
			(current) =>
				current && {
					...current,
					pages: current.pages.map((page) => ({
						...page,
						approvals: page.approvals.filter((row) => row.approvalId !== approvalId),
					})),
				},
		);
	}

	function refetchFocusedExplicitly(): void {
		if (focusedApprovalId === undefined) return;
		const link = linkRef.current;
		const targetId = focusedApprovalId;
		void focus.refetch().then((result) => {
			if (store.isActive() && linkRef.current === link && result.isError)
				setFailedFocusId(targetId);
		});
	}

	function reload(): void {
		const link = linkRef.current;
		setExplicitWaitingRefreshFailed(false);
		setExplicitHistoryRefreshFailed(false);
		setNotice(null);
		refetchFocusedExplicitly();
		for (const options of historyEnabled ? [waitingOptions, historyOptions] : [waitingOptions])
			queryClient.setQueryData<ListPages>(
				options.queryKey,
				(current) =>
					current && {
						pages: current.pages.slice(0, 1),
						pageParams: current.pageParams.slice(0, 1),
					},
			);
		void waiting.refetch().then((result) => {
			if (store.isActive() && linkRef.current === link && result.isError)
				setExplicitWaitingRefreshFailed(true);
		});
		if (historyEnabled)
			void history.refetch().then((result) => {
				if (store.isActive() && linkRef.current === link && result.isError)
					setExplicitHistoryRefreshFailed(true);
			});
	}

	async function decide(approvalId: string, decision: PortalApprovalDecision): Promise<void> {
		const link = linkRef.current;
		const approval = approvals.find((row) => row.approvalId === approvalId);
		if (link === null || approval?.state !== 'pending' || busyRequestIds.has(approvalId)) return;
		setNotice(null);
		setBusyRequestIds((current) => new Set(current).add(approvalId));
		const outcome = await decideMcpToolApproval(link, {
			operationId: props.nextId(),
			approvalId,
			decision,
		}).catch((): McpToolApprovalDecisionOutcome => ({ kind: 'unavailable' }));
		if (linkRef.current !== link) return;
		if (outcome.kind === 'decided') settle(outcome.approval);
		if (outcome.kind === 'refused' && outcome.reason === 'alreadyTerminal') {
			// Someone else, another tab or its deadline ended it: show how it stands now.
			const read = await readMcpToolApproval(store.checked, { approvalId }).catch(() => null);
			if (linkRef.current !== link) return;
			if (read?.kind === 'approval' && read.approval.state !== 'pending') settle(read.approval);
		}
		setBusyRequestIds((current) => {
			const next = new Set(current);
			next.delete(approvalId);
			return next;
		});
		if (outcome.kind === 'refused') {
			if (outcome.reason !== 'operationConflict') reload();
			setNotice(refusalWords(outcome.reason, approval.requiredApproverPersonId !== null));
		}
		if (outcome.kind === 'unavailable')
			setNotice('Switchboard did not answer. Your portal decision is safe to send again.');
	}

	function loadMore(): void {
		if (waiting.hasNextPage && !waiting.isFetching) void waiting.fetchNextPage();
		if (historyEnabled && history.hasNextPage && !history.isFetching) void history.fetchNextPage();
	}

	return {
		approvals,
		listing,
		hasMore: listing === 'loaded' && waiting.hasNextPage,
		historyHasMore: historyEnabled && history.hasNextPage,
		historyFailed,
		historyLoading: historyEnabled && !history.data && !historyFailed && history.isPending,
		loadingMore: waiting.isFetching || (historyEnabled && history.isFetching),
		refreshing: waiting.isFetching && !waiting.isFetchingNextPage,
		focusedStatus,
		retryFocused: refetchFocusedExplicitly,
		busyRequestIds,
		notice,
		clearNotice: (): void => setNotice(null),
		loadMore,
		reload,
		decide,
	};
}
