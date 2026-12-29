import { InfiniteQueryObserver, QueryObserver } from '@tanstack/react-query';

import {
	isWaitingApprovalView,
	mcpToolApprovalsListQuery,
	personApprovalsListQuery,
	sessionApprovalsListQuery,
} from './approval-list-queries';
import { PersonLinkQueryFailure, signInQueryKey } from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';
import type { WaitingApprovalCount } from './waiting-approval-count';

/** One Central list: not answered, or how many of its rows wait and whether it holds more. */
export type WaitingListRead =
	| { readonly kind: 'unknown' }
	| { readonly kind: 'read'; readonly waiting: number; readonly hasMore: boolean };

export function combineWaitingApprovalCount(input: {
	readonly personApprovals: WaitingListRead;
	readonly sessionApprovals: WaitingListRead;
	readonly portalApprovals: WaitingListRead;
	/** Null when this person cannot approve machines, so no login is ever counted. */
	readonly pendingLogins: WaitingListRead | null;
}): WaitingApprovalCount {
	const { personApprovals, sessionApprovals, portalApprovals, pendingLogins } = input;
	const lists = [
		personApprovals,
		sessionApprovals,
		portalApprovals,
		...(pendingLogins === null ? [] : [pendingLogins]),
	];
	if (lists.every((list) => list.kind === 'unknown')) return { kind: 'unknown' };
	return {
		kind: 'counted',
		count: lists.reduce((total, list) => total + (list.kind === 'read' ? list.waiting : 0), 0),
		incomplete: lists.some((list) => list.kind === 'unknown' || list.hasMore),
	};
}

/** This person may not see that list, so nothing in it waits on them. */
const NOTHING_TO_DECIDE: WaitingListRead = { kind: 'read', waiting: 0, hasMore: false };

function isRefusedToPerson(error: unknown): boolean {
	if (!(error instanceof PersonLinkQueryFailure)) return false;
	const { detail } = error;
	if (detail.kind !== 'link-refused' && detail.kind !== 'call-refused') return false;
	const reason: unknown = detail.reason;
	return (
		typeof reason === 'object' &&
		reason !== null &&
		'kind' in reason &&
		(reason.kind === 'notPermitted' || reason.kind === 'notMember')
	);
}

/** The badge and Approvals observe the same three cache entries on every route. */
export function observeWaitingApprovals(input: {
	readonly store: PersonLinkStore;
	/** Absent when this person cannot approve machines. */
	readonly pendingLoginCount?: number;
	readonly readPendingLoginCount?: (signal: AbortSignal) => Promise<number>;
	readonly onCount: (count: WaitingApprovalCount) => void;
}): () => void {
	const { store, readPendingLoginCount, onCount } = input;
	const person = new QueryObserver(store.queryClient, personApprovalsListQuery(store, 'waiting'));
	const sessions = new InfiniteQueryObserver(store.queryClient, sessionApprovalsListQuery(store));
	const portal = new InfiniteQueryObserver(
		store.queryClient,
		mcpToolApprovalsListQuery(store, 'waiting'),
	);
	const logins =
		readPendingLoginCount === undefined
			? null
			: new QueryObserver(store.queryClient, {
					queryKey: signInQueryKey(
						store.getSnapshot().sessionGeneration,
						'pending-machine-logins',
						{},
					),
					staleTime: 15_000,
					queryFn: ({ signal }) => readPendingLoginCount(signal),
				});
	function readPerson(): WaitingListRead {
		const { data, error, isError } = person.getCurrentResult();
		if (isRefusedToPerson(error)) return NOTHING_TO_DECIDE;
		if (data === undefined) return { kind: 'unknown' };
		return {
			kind: 'read',
			waiting: data.views.filter(
				(view) => isWaitingApprovalView(view) && !data.settledIds?.includes(view.requestId),
			).length,
			hasMore: data.hasMore || isError,
		};
	}
	function readDurable(observed: typeof sessions | typeof portal): WaitingListRead {
		const { data, error, isError, hasNextPage } = observed.getCurrentResult();
		if (isRefusedToPerson(error)) return NOTHING_TO_DECIDE;
		if (data === undefined) return { kind: 'unknown' };
		const waiting = new Set(
			data.pages.flatMap((page) =>
				page.approvals.flatMap((row) => (row.state === 'pending' ? [row.approvalId] : [])),
			),
		);
		return { kind: 'read', waiting: waiting.size, hasMore: hasNextPage || isError };
	}
	function readLogins(): WaitingListRead | null {
		if (input.pendingLoginCount !== undefined)
			return { kind: 'read', waiting: input.pendingLoginCount, hasMore: false };
		if (logins === null) return null;
		const { data, isError } = logins.getCurrentResult();
		return data === undefined
			? { kind: 'unknown' }
			: { kind: 'read', waiting: data, hasMore: isError };
	}
	function publish(): void {
		onCount(
			combineWaitingApprovalCount({
				personApprovals: readPerson(),
				sessionApprovals: readDurable(sessions),
				portalApprovals: readDurable(portal),
				pendingLogins: readLogins(),
			}),
		);
	}
	const stops = [
		person.subscribe(publish),
		sessions.subscribe(publish),
		portal.subscribe(publish),
		...(logins === null ? [] : [logins.subscribe(publish)]),
	];
	publish();
	return (): void => {
		for (const stop of stops) stop();
	};
}
