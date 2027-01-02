import { QueryObserver } from '@tanstack/react-query';
import { useCallback, useImperativeHandle, useRef, useSyncExternalStore } from 'react';

import { appendMemberPage } from '#sign-in-core/pages/islands/workspace-members-view-model';
import type {
	WorkspaceJoinRequestClient,
	WorkspaceMembershipClient,
} from '#sign-in-core/person-link/workspace-membership-client';
import type {
	MembershipCursor,
	WorkspaceJoinRequestRecord,
	WorkspaceJoinRequestRefusal,
	WorkspaceJoinRequestReply,
	WorkspaceMemberRecord,
	WorkspaceMembershipRefusal,
} from '#sign-in-core/person-link/workspace-membership-wire';

import { noSnapshot } from '../island-subscriptions';
import { centralQueryKey, isEvictedProtectedReadError } from '../person-link-query-factories';
import type { PersonLinkStore } from '../person-link-store';

export type GovernanceSheetSyncState =
	| { readonly kind: 'closed' }
	| {
			readonly kind: 'open-idle';
			readonly workspaceId: string;
			readonly session: number;
			readonly loadedPages: number;
			readonly loadingMore: boolean;
			readonly openedAtMs: number;
	  }
	| {
			readonly kind: 'open-refreshing';
			readonly workspaceId: string;
			readonly session: number;
			readonly loadedPages: number;
			readonly loadingMore: boolean;
			readonly openedAtMs: number;
	  }
	| {
			readonly kind: 'open-authority-lost';
			readonly workspaceId: string;
			readonly session: number;
			readonly openedAtMs: number;
	  };

export type GovernanceSheetSyncEvent =
	| {
			readonly kind: 'open';
			readonly workspaceId: string;
			readonly session: number;
			readonly openedAtMs: number;
	  }
	| { readonly kind: 'load-more-started'; readonly session: number }
	| { readonly kind: 'load-more-failed'; readonly session: number }
	| { readonly kind: 'page-loaded'; readonly session: number }
	| { readonly kind: 'start-refresh'; readonly session: number }
	| { readonly kind: 'refresh-succeeded'; readonly session: number; readonly loadedPages: number }
	| { readonly kind: 'refresh-failed'; readonly session: number }
	| { readonly kind: 'authority-lost'; readonly session: number }
	| { readonly kind: 'close' };

export function initialGovernanceSheetSyncState(): GovernanceSheetSyncState {
	return { kind: 'closed' };
}

export function isGovernanceObserverActive(
	state: GovernanceSheetSyncState,
): state is Extract<GovernanceSheetSyncState, { readonly kind: 'open-idle' | 'open-refreshing' }> {
	return state.kind === 'open-idle' || state.kind === 'open-refreshing';
}

export function targetPagesForGovernanceRefresh(state: GovernanceSheetSyncState): number {
	return isGovernanceObserverActive(state) ? state.loadedPages + (state.loadingMore ? 1 : 0) : 1;
}

export function reduceGovernanceSheetSyncState(
	state: GovernanceSheetSyncState,
	event: GovernanceSheetSyncEvent,
): GovernanceSheetSyncState {
	switch (event.kind) {
		case 'open':
			return {
				kind: 'open-idle',
				workspaceId: event.workspaceId,
				session: event.session,
				loadedPages: 1,
				loadingMore: false,
				openedAtMs: event.openedAtMs,
			};
		case 'close':
			return { kind: 'closed' };
		case 'load-more-started':
			if (!isGovernanceObserverActive(state) || state.session !== event.session) return state;
			return { ...state, loadingMore: true };
		case 'load-more-failed':
			if (!isGovernanceObserverActive(state) || state.session !== event.session) return state;
			return { ...state, loadingMore: false };
		case 'page-loaded':
			if (!isGovernanceObserverActive(state) || state.session !== event.session) return state;
			return { ...state, loadedPages: state.loadedPages + 1, loadingMore: false };
		case 'start-refresh':
			if (state.kind !== 'open-idle' || state.session !== event.session) return state;
			return { ...state, kind: 'open-refreshing' };
		case 'refresh-succeeded':
			if (!isGovernanceObserverActive(state) || state.session !== event.session) return state;
			return {
				...state,
				kind: 'open-idle',
				loadedPages: Math.max(1, event.loadedPages),
				loadingMore: false,
			};
		case 'refresh-failed':
			if (state.kind !== 'open-refreshing' || state.session !== event.session) return state;
			return { ...state, kind: 'open-idle' };
		case 'authority-lost':
			if (state.kind === 'closed' || state.session !== event.session) return state;
			return {
				kind: 'open-authority-lost',
				workspaceId: state.workspaceId,
				session: state.session,
				openedAtMs: state.openedAtMs,
			};
		default:
			return event satisfies never;
	}
}

export type MembersPagesRefreshResult =
	| {
			readonly kind: 'loaded';
			readonly records: readonly WorkspaceMemberRecord[];
			readonly next: MembershipCursor | null;
			readonly loadedPages: number;
	  }
	| { readonly kind: 'refused'; readonly reason: WorkspaceMembershipRefusal }
	| { readonly kind: 'unavailable' }
	| { readonly kind: 'stale-generation' }
	| { readonly kind: 'aborted' };

/** Re-reads pages `1..targetPages()` of a workspace's members sequentially, aborting on session/epoch drift. */
export async function readMembersPages(props: {
	readonly client: WorkspaceMembershipClient;
	readonly workspaceId: string;
	readonly targetPages: () => number;
	readonly stillCurrent: () => boolean;
	readonly generationMatches: () => boolean;
}): Promise<MembersPagesRefreshResult> {
	const seenCursors = new Set<string>();

	async function readPage(
		accumulated: readonly WorkspaceMemberRecord[],
		after: MembershipCursor | null,
		pagesRead: number,
	): Promise<MembersPagesRefreshResult> {
		if (!props.stillCurrent()) return { kind: 'aborted' };
		const page = await props.client
			.listMembers({ operation: 'listMembers', workspaceId: props.workspaceId, after, limit: 100 })
			.catch((): { readonly kind: 'unavailable' } => ({ kind: 'unavailable' }));
		if (!props.stillCurrent()) return { kind: 'aborted' };
		if (page.kind === 'unavailable') return { kind: 'unavailable' };
		const reply = page.reply;
		if (reply.result === 'refused') return { kind: 'refused', reason: reply.reason };
		if (!props.generationMatches()) return { kind: 'stale-generation' };
		if (reply.result !== 'membersPage') return { kind: 'unavailable' };
		const records = pagesRead === 0 ? reply.members : appendMemberPage(accumulated, reply.members);
		const nextCount = pagesRead + 1;
		if (reply.next === null || nextCount >= Math.max(1, props.targetPages())) {
			return { kind: 'loaded', records, next: reply.next, loadedPages: nextCount };
		}
		const cursorKey = JSON.stringify(reply.next);
		if (seenCursors.has(cursorKey)) {
			return { kind: 'loaded', records, next: null, loadedPages: nextCount };
		}
		seenCursors.add(cursorKey);
		return readPage(records, reply.next, nextCount);
	}

	return readPage([], null, 0);
}

type JoinRequestCursor = Extract<
	WorkspaceJoinRequestReply,
	{ readonly result: 'workspaceRequestsPage' }
>['next'];

export type JoinRequestsPagesRefreshResult =
	| {
			readonly kind: 'loaded';
			readonly requests: readonly WorkspaceJoinRequestRecord[];
			readonly next: JoinRequestCursor;
			readonly loadedPages: number;
	  }
	| { readonly kind: 'refused'; readonly reason: WorkspaceJoinRequestRefusal }
	| { readonly kind: 'unavailable' }
	| { readonly kind: 'stale-generation' }
	| { readonly kind: 'aborted' };

function dedupeJoinRequests(
	requests: readonly WorkspaceJoinRequestRecord[],
): readonly WorkspaceJoinRequestRecord[] {
	const seen = new Set<string>();
	return requests.filter((request) => {
		if (seen.has(request.joinRequestId)) return false;
		seen.add(request.joinRequestId);
		return true;
	});
}

/** Re-reads pages `1..targetPages()` of a workspace's join requests sequentially, preserving settled rows. */
export async function readJoinRequestsPages(props: {
	readonly client: WorkspaceJoinRequestClient;
	readonly workspaceId: string;
	readonly targetPages: () => number;
	readonly settledById: ReadonlyMap<string, WorkspaceJoinRequestRecord>;
	readonly stillCurrent: () => boolean;
	readonly generationMatches: () => boolean;
}): Promise<JoinRequestsPagesRefreshResult> {
	const seenCursors = new Set<string>();

	async function readPage(
		accumulated: readonly WorkspaceJoinRequestRecord[],
		after: JoinRequestCursor,
		pagesRead: number,
	): Promise<JoinRequestsPagesRefreshResult> {
		if (!props.stillCurrent()) return { kind: 'aborted' };
		const page = await props.client
			.listWorkspaceJoinRequests({
				operation: 'listWorkspaceJoinRequests',
				workspaceId: props.workspaceId,
				after,
				limit: 100,
			})
			.catch((): { readonly kind: 'unavailable' } => ({ kind: 'unavailable' }));
		if (!props.stillCurrent()) return { kind: 'aborted' };
		if (page.kind === 'unavailable') return { kind: 'unavailable' };
		const reply = page.reply;
		if (reply.result === 'refused') return { kind: 'refused', reason: reply.reason };
		if (!props.generationMatches()) return { kind: 'stale-generation' };
		if (reply.result !== 'workspaceRequestsPage') return { kind: 'unavailable' };
		const listed = reply.requests.map(
			(request) => props.settledById.get(request.joinRequestId) ?? request,
		);
		const requests = pagesRead === 0 ? listed : dedupeJoinRequests([...accumulated, ...listed]);
		const nextCount = pagesRead + 1;
		if (reply.next === null || nextCount >= Math.max(1, props.targetPages())) {
			return { kind: 'loaded', requests, next: reply.next, loadedPages: nextCount };
		}
		const cursorKey = JSON.stringify(reply.next);
		if (seenCursors.has(cursorKey)) {
			return { kind: 'loaded', requests, next: null, loadedPages: nextCount };
		}
		seenCursors.add(cursorKey);
		return readPage(requests, reply.next, nextCount);
	}

	return readPage([], null, 0);
}

/**
 * Attaches an active TanStack `QueryObserver` while a governance sheet is open, without
 * duplicating the initial open read (`initialData: 0`, `refetchOnMount: false`).
 */
export function useWorkspaceGovernanceLiveObserver(props: {
	readonly store: PersonLinkStore | null | undefined;
	readonly call: 'workspaceMembership' | 'workspaceJoinRequest';
	readonly operation: 'listMembers' | 'listWorkspaceJoinRequests';
	readonly syncState: GovernanceSheetSyncState;
	readonly active: boolean;
	readonly onRefresh: (target: {
		readonly workspaceId: string;
		readonly session: number;
	}) => Promise<void>;
	readonly onEvicted?: (target: { readonly workspaceId: string; readonly session: number }) => void;
}): void {
	const { store, call, operation, syncState, active, onRefresh, onEvicted } = props;
	const latestRef = useRef({ syncState, onRefresh, onEvicted });
	useImperativeHandle(latestRef, () => ({ syncState, onRefresh, onEvicted }), [
		syncState,
		onRefresh,
		onEvicted,
	]);

	const observerActive =
		active && store !== null && store !== undefined && isGovernanceObserverActive(syncState);
	const workspaceId = observerActive ? syncState.workspaceId : null;
	const session = observerActive ? syncState.session : 0;
	const openedAtMs = observerActive ? syncState.openedAtMs : 0;

	const subscribe = useCallback(() => {
		if (!store || workspaceId === null || session === 0) return (): void => undefined;
		const { sessionGeneration, organizationId } = store.getSnapshot();
		const queryKey = centralQueryKey(sessionGeneration, organizationId, call, {
			operation,
			shape: 'sheet-live',
			workspaceId,
		});
		store.queryClient.removeQueries({ queryKey, exact: true });
		let refreshSequence = 0;
		let evicted = false;
		const observer = new QueryObserver<number>(store.queryClient, {
			queryKey,
			staleTime: 15_000,
			gcTime: 300_000,
			retry: false,
			networkMode: 'always',
			refetchOnMount: false,
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
			initialData: 0,
			initialDataUpdatedAt: openedAtMs,
			queryFn: async (): Promise<number> => {
				const latest = latestRef.current;
				if (!isGovernanceObserverActive(latest.syncState) || latest.syncState.session !== session)
					return refreshSequence;
				void store.queryClient.invalidateQueries({
					queryKey: ['central', sessionGeneration, organizationId, call],
					predicate: (query) => {
						const params = query.queryKey[4];
						return (
							typeof params === 'object' &&
							params !== null &&
							'operation' in params &&
							params.operation === operation &&
							'workspaceId' in params &&
							params.workspaceId === workspaceId &&
							!('shape' in params && params.shape === 'sheet-live')
						);
					},
					refetchType: 'none',
				});
				await latest.onRefresh({ workspaceId, session });
				refreshSequence += 1;
				return refreshSequence;
			},
		});
		const stop = observer.subscribe((result) => {
			if (isEvictedProtectedReadError(result.error) || result.data === undefined) {
				if (!evicted) {
					evicted = true;
					latestRef.current.onEvicted?.({ workspaceId, session });
				}
			} else {
				evicted = false;
			}
		});
		return (): void => {
			stop();
			store.queryClient.removeQueries({ queryKey, exact: true });
		};
	}, [store, call, operation, workspaceId, session, openedAtMs]);

	useSyncExternalStore(subscribe, noSnapshot, noSnapshot);
}
