import { InfiniteQueryObserver, QueryObserver } from '@tanstack/react-query';

import {
	isWaitingApprovalView,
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
	readonly pendingLogins: number | undefined;
}): WaitingApprovalCount {
	const { personApprovals, sessionApprovals, pendingLogins } = input;
	const lists = [personApprovals, sessionApprovals];
	if (pendingLogins === undefined && lists.every((list) => list.kind === 'unknown'))
		return { kind: 'unknown' };
	return {
		kind: 'counted',
		count: lists.reduce(
			(total, list) => total + (list.kind === 'read' ? list.waiting : 0),
			pendingLogins ?? 0,
		),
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

/**
 * Counts what waits on the person while a page other than Approvals shows, until the returned
 * function stops it. It loads on demand, so the page's own first reads take the ordered link ahead
 * of it, and starting again on another page rereads whatever has gone stale.
 */
export function observeWaitingApprovals(input: {
	readonly store: PersonLinkStore;
	/** Absent when this person cannot approve machines. */
	readonly readPendingLoginCount?: (signal: AbortSignal) => Promise<number>;
	readonly onCount: (count: WaitingApprovalCount) => void;
}): () => void {
	const { store, readPendingLoginCount, onCount } = input;
	const person = new QueryObserver(store.queryClient, personApprovalsListQuery(store, 'waiting'));
	const sessions = new InfiniteQueryObserver(store.queryClient, sessionApprovalsListQuery(store));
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
			waiting: data.views.filter(isWaitingApprovalView).length,
			hasMore: data.hasMore || isError,
		};
	}
	function readSessions(): WaitingListRead {
		const { data, error, isError, hasNextPage } = sessions.getCurrentResult();
		if (isRefusedToPerson(error)) return NOTHING_TO_DECIDE;
		if (data === undefined) return { kind: 'unknown' };
		const waiting = new Set(
			data.pages.flatMap((page) =>
				page.approvals.flatMap((row) => (row.state === 'pending' ? [row.approvalId] : [])),
			),
		);
		return { kind: 'read', waiting: waiting.size, hasMore: hasNextPage || isError };
	}
	function publish(): void {
		onCount(
			combineWaitingApprovalCount({
				personApprovals: readPerson(),
				sessionApprovals: readSessions(),
				pendingLogins: logins?.getCurrentResult().data,
			}),
		);
	}
	const stops = [
		person.subscribe(publish),
		sessions.subscribe(publish),
		...(logins === null ? [] : [logins.subscribe(publish)]),
	];
	publish();
	return (): void => {
		for (const stop of stops) stop();
	};
}
