import { QueryObserver } from '@tanstack/react-query';

import {
	loadOrganizationAdminOverview,
	readWorkspacesPage,
	type ConfirmSecondFactor,
	type OrganizationAdminLink,
	type OrganizationAdminOverview,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type { MembershipOrderClock } from '#sign-in-core/pages/islands/workspace-caller-memberships';
import type { OrganizationWorkspaceListEntry } from '#sign-in-core/person-link/person-link-calls';

import { isPermissionOrAuthorityRefusal } from '../boards-directory-query';
import { createIslandStore, type IslandStore } from '../island-subscriptions';
import {
	centralQueryKey,
	isEvictedProtectedReadError,
	outcomeFromCheckedError,
	PersonLinkQueryFailure,
} from '../person-link-query-factories';
import type { PersonLinkStore } from '../person-link-store';

export type LoadedOrganizationAdminOverview = Extract<
	OrganizationAdminOverview,
	{ readonly kind: 'loaded' }
>;
export type FailedOrganizationAdminOverview = Exclude<
	OrganizationAdminOverview,
	{ readonly kind: 'loaded' }
>;
export type RefusedOrganizationAdminOverview = Extract<
	OrganizationAdminOverview,
	{ readonly kind: 'refused' }
>;
export type OverviewView = { readonly kind: 'loading' } | OrganizationAdminOverview;

interface LoadedFields {
	readonly overview: LoadedOrganizationAdminOverview;
	readonly loadedPages: number;
	readonly latestStartedAt: number;
	readonly seenCursors: ReadonlySet<string>;
}

export type OverviewSyncState =
	| { readonly kind: 'idle'; readonly latestStartedAt: number }
	| { readonly kind: 'loading-initial'; readonly latestStartedAt: number }
	| ({ readonly kind: 'ready' } & LoadedFields)
	| ({ readonly kind: 'loading-more' } & LoadedFields)
	| ({ readonly kind: 'refreshing'; readonly targetPages: number } & LoadedFields)
	| ({ readonly kind: 'refreshing-load-more'; readonly targetPages: number } & LoadedFields)
	| {
			readonly kind: 'refused';
			readonly overview: RefusedOrganizationAdminOverview;
			readonly latestStartedAt: number;
	  }
	| {
			readonly kind: 'failed';
			readonly overview: FailedOrganizationAdminOverview;
			readonly latestStartedAt: number;
	  };

export type OverviewSyncEvent =
	| {
			readonly kind:
				| 'start-initial'
				| 'start-refresh'
				| 'refresh-unavailable'
				| 'start-load-more'
				| 'reset';
	  }
	| {
			readonly kind: 'initial-succeeded';
			readonly overview: LoadedOrganizationAdminOverview;
			readonly startedAt: number;
			readonly loadedPages?: number;
			readonly seenCursors?: ReadonlySet<string>;
	  }
	| {
			readonly kind: 'initial-failed';
			readonly overview: FailedOrganizationAdminOverview;
			readonly startedAt: number;
	  }
	| {
			readonly kind: 'refresh-succeeded';
			readonly overview: LoadedOrganizationAdminOverview;
			readonly startedAt: number;
			readonly loadedPages: number;
			readonly seenCursors: ReadonlySet<string>;
	  }
	| {
			readonly kind: 'refresh-refused';
			readonly overview: RefusedOrganizationAdminOverview;
			readonly startedAt: number;
	  }
	| {
			readonly kind: 'load-more-succeeded';
			readonly overview: LoadedOrganizationAdminOverview;
			readonly baseStartedAt: number;
			readonly nextCursor: string | null;
	  }
	| { readonly kind: 'load-more-failed'; readonly baseStartedAt: number };

const liveObserverOptions = {
	staleTime: 15_000,
	gcTime: 300_000,
	retry: false,
	networkMode: 'always',
	refetchOnWindowFocus: false,
	refetchOnReconnect: false,
} as const;

const cursorsFrom = (cursor: string | null): ReadonlySet<string> =>
	new Set(cursor === null ? [] : [cursor]);

function overviewKeyOf(store: PersonLinkStore): ReturnType<typeof centralQueryKey> {
	const { sessionGeneration, organizationId } = store.getSnapshot();
	return centralQueryKey(sessionGeneration, organizationId, 'readOrganizationChangeRecords', {
		overview: true,
	});
}

export function initialOverviewSyncState(): OverviewSyncState {
	return { kind: 'idle', latestStartedAt: 0 };
}

export function isOverviewLoaded(
	state: OverviewSyncState,
): state is Extract<OverviewSyncState, LoadedFields> {
	return (
		state.kind === 'ready' ||
		state.kind === 'loading-more' ||
		state.kind === 'refreshing' ||
		state.kind === 'refreshing-load-more'
	);
}

export function overviewViewOf(state: OverviewSyncState): OverviewView {
	switch (state.kind) {
		case 'idle':
		case 'loading-initial':
			return { kind: 'loading' };
		case 'ready':
		case 'loading-more':
		case 'refreshing':
		case 'refreshing-load-more':
		case 'refused':
		case 'failed':
			return state.overview;
		default:
			return state satisfies never;
	}
}

export function targetPagesForOverviewRefresh(state: OverviewSyncState): number {
	switch (state.kind) {
		case 'idle':
		case 'loading-initial':
		case 'refused':
		case 'failed':
			return 1;
		case 'ready':
			return state.loadedPages;
		case 'loading-more':
			return state.loadedPages + 1;
		case 'refreshing':
		case 'refreshing-load-more':
			return state.targetPages;
		default:
			return state satisfies never;
	}
}

export function reduceOverviewSyncState(
	state: OverviewSyncState,
	event: OverviewSyncEvent,
): OverviewSyncState {
	switch (event.kind) {
		case 'reset':
			return initialOverviewSyncState();
		case 'start-initial':
			return state.kind === 'idle' || state.kind === 'failed' || state.kind === 'refused'
				? { kind: 'loading-initial', latestStartedAt: state.latestStartedAt }
				: state;
		case 'initial-succeeded':
			return event.startedAt <= state.latestStartedAt
				? state
				: {
						kind: 'ready',
						overview: event.overview,
						loadedPages: Math.max(1, event.loadedPages ?? 1),
						latestStartedAt: event.startedAt,
						seenCursors: event.seenCursors ?? cursorsFrom(event.overview.nextWorkspacesCursor),
					};
		case 'initial-failed':
			if (isOverviewLoaded(state) || event.startedAt <= state.latestStartedAt) return state;
			return event.overview.kind === 'refused'
				? { kind: 'refused', overview: event.overview, latestStartedAt: event.startedAt }
				: { kind: 'failed', overview: event.overview, latestStartedAt: event.startedAt };
		case 'start-refresh':
			if (state.kind === 'ready')
				return { ...state, kind: 'refreshing', targetPages: state.loadedPages };
			if (state.kind === 'loading-more')
				return { ...state, kind: 'refreshing', targetPages: state.loadedPages + 1 };
			return state;
		case 'refresh-succeeded':
			return event.startedAt <= state.latestStartedAt
				? state
				: {
						kind: 'ready',
						overview: event.overview,
						loadedPages: Math.max(1, event.loadedPages),
						latestStartedAt: event.startedAt,
						seenCursors: event.seenCursors,
					};
		case 'refresh-refused':
			return event.startedAt <= state.latestStartedAt
				? state
				: { kind: 'refused', overview: event.overview, latestStartedAt: event.startedAt };
		case 'refresh-unavailable':
			return state.kind === 'refreshing' || state.kind === 'refreshing-load-more'
				? {
						kind: 'ready',
						overview: state.overview,
						loadedPages: state.loadedPages,
						latestStartedAt: state.latestStartedAt,
						seenCursors: state.seenCursors,
					}
				: state;
		case 'start-load-more':
			if (state.kind === 'ready' && state.overview.nextWorkspacesCursor !== null)
				return { ...state, kind: 'loading-more' };
			if (state.kind === 'refreshing' && state.overview.nextWorkspacesCursor !== null)
				return { ...state, kind: 'refreshing-load-more' };
			return state;
		case 'load-more-succeeded':
			if (state.kind !== 'loading-more' || state.latestStartedAt !== event.baseStartedAt)
				return state;
			return {
				kind: 'ready',
				overview: event.overview,
				loadedPages: state.loadedPages + 1,
				latestStartedAt: state.latestStartedAt,
				seenCursors:
					event.nextCursor === null
						? state.seenCursors
						: new Set([...state.seenCursors, event.nextCursor]),
			};
		case 'load-more-failed':
			return state.kind === 'loading-more' && state.latestStartedAt === event.baseStartedAt
				? { ...state, kind: 'ready' }
				: state;
		default:
			return event satisfies never;
	}
}

export type MultiPageOverviewResult =
	| {
			readonly kind: 'loaded';
			readonly overview: LoadedOrganizationAdminOverview;
			readonly loadedPages: number;
			readonly seenCursors: ReadonlySet<string>;
	  }
	| FailedOrganizationAdminOverview;

function withEntries(
	base: LoadedOrganizationAdminOverview,
	rawEntries: readonly OrganizationWorkspaceListEntry[],
	nextCursor: string | null,
): LoadedOrganizationAdminOverview {
	const entries = [
		...new Map(rawEntries.map((entry) => [entry.workspace.workspaceId, entry])).values(),
	];
	return {
		...base,
		workspaceEntries: entries,
		workspaces: entries.map((entry) => entry.workspace),
		nextWorkspacesCursor: nextCursor,
		workspacesCoveredRange: { afterExclusive: null, throughInclusive: nextCursor },
	};
}

/** Reads audit records and up to `pages` workspace pages sequentially, deduped by workspace ID. */
export async function loadOrganizationAdminOverviewPages(props: {
	readonly link: OrganizationAdminLink;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly nextId: () => string;
	readonly pages: number;
	readonly onFailure?: Parameters<typeof loadOrganizationAdminOverview>[0]['onFailure'];
}): Promise<MultiPageOverviewResult> {
	const targetPages = Math.max(1, props.pages);
	const readBase = {
		link: props.link,
		confirmSecondFactor: props.confirmSecondFactor,
		nextId: props.nextId,
		...(props.onFailure === undefined ? {} : { onFailure: props.onFailure }),
	};
	const first = await loadOrganizationAdminOverview(readBase);
	if (first.kind !== 'loaded') return first;
	const loadedFirst: LoadedOrganizationAdminOverview = first;
	const seenCursors = new Set(cursorsFrom(loadedFirst.nextWorkspacesCursor));
	if (targetPages === 1 || loadedFirst.nextWorkspacesCursor === null)
		return { kind: 'loaded', overview: loadedFirst, loadedPages: 1, seenCursors };
	async function readNext(
		accumulated: readonly OrganizationWorkspaceListEntry[],
		cursor: string | null,
		pagesRead: number,
	): Promise<MultiPageOverviewResult> {
		if (pagesRead >= targetPages || cursor === null)
			return {
				kind: 'loaded',
				overview: withEntries(loadedFirst, accumulated, cursor),
				loadedPages: pagesRead,
				seenCursors,
			};
		const page = await readWorkspacesPage({ ...readBase, after: cursor });
		if (page.kind !== 'listed') return page;
		const merged = [...accumulated, ...page.entries];
		if (page.nextCursor !== null && seenCursors.has(page.nextCursor))
			return {
				kind: 'loaded',
				overview: withEntries(loadedFirst, merged, null),
				loadedPages: pagesRead + 1,
				seenCursors,
			};
		if (page.nextCursor !== null) seenCursors.add(page.nextCursor);
		return readNext(merged, page.nextCursor, pagesRead + 1);
	}
	return readNext(loadedFirst.workspaceEntries, loadedFirst.nextWorkspacesCursor, 1);
}

export interface OverviewLiveHandlers {
	readonly isMounted: () => boolean;
	readonly onLoaded: (input: {
		readonly overview: LoadedOrganizationAdminOverview;
		readonly startedAt: number;
		readonly initial: boolean;
	}) => void;
	readonly onInitialFailure: (failure: FailedOrganizationAdminOverview) => void;
	readonly onRefreshRefused: (
		failure: RefusedOrganizationAdminOverview,
		clearedWorkspaceIds: ReadonlySet<string>,
	) => void;
	readonly onLoadMorePage: (input: {
		readonly entries: readonly OrganizationWorkspaceListEntry[];
		readonly startedAt: number;
		readonly coveredRange: LoadedOrganizationAdminOverview['workspacesCoveredRange'];
		readonly allEntries: readonly OrganizationWorkspaceListEntry[];
		readonly allCoveredRange: LoadedOrganizationAdminOverview['workspacesCoveredRange'];
	}) => void;
	readonly onLoadMoreFailure: () => void;
}

export interface OverviewLiveController extends IslandStore<OverviewSyncState> {
	readonly start: (handlers: OverviewLiveHandlers) => () => void;
	readonly refresh: () => void;
	readonly loadMore: () => void;
}

export function createOverviewLiveController(props: {
	readonly store: PersonLinkStore | null;
	readonly link: OrganizationAdminLink;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly nextId: () => string;
	readonly orderClock: MembershipOrderClock;
}): OverviewLiveController {
	const syncStore = createIslandStore<OverviewSyncState>(initialOverviewSyncState());
	let handlers: OverviewLiveHandlers | null = null;
	let activeObserver: QueryObserver<
		LoadedOrganizationAdminOverview,
		PersonLinkQueryFailure
	> | null = null;
	const isMounted = (): boolean => handlers?.isMounted() === true;
	const dispatch = (event: OverviewSyncEvent): void =>
		syncStore.publish(reduceOverviewSyncState(syncStore.getSnapshot(), event));
	// Use `store.checked` so live refreshes never join an older in-flight `loadMore` page fetch.
	const readLink: OrganizationAdminLink = props.store
		? {
				...props.store.checked,
				call: (request, confirm, shouldContinue) =>
					props.store
						? props.store.checked
								.call(request, confirm, () => isMounted() && (shouldContinue?.() ?? true))
								.catch((error: unknown) => outcomeFromCheckedError(error, request.call))
						: props.link.call(request, confirm, shouldContinue),
			}
		: props.link;

	function applyLoaded(
		overview: LoadedOrganizationAdminOverview,
		startedAt: number,
		loadedPages: number,
		seenCursors: ReadonlySet<string>,
	): void {
		if (!isMounted()) return;
		const before = syncStore.getSnapshot();
		if (startedAt <= before.latestStartedAt) return;
		const queuedLoadMore = before.kind === 'refreshing-load-more';
		const initial = !isOverviewLoaded(before);
		dispatch(
			initial
				? { kind: 'initial-succeeded', overview, startedAt, loadedPages, seenCursors }
				: { kind: 'refresh-succeeded', overview, startedAt, loadedPages, seenCursors },
		);
		handlers?.onLoaded({ overview, startedAt, initial });
		if (queuedLoadMore && overview.nextWorkspacesCursor !== null) loadMore();
	}

	function applyFailure(failure: FailedOrganizationAdminOverview, startedAt: number): void {
		if (!isMounted()) return;
		const before = syncStore.getSnapshot();
		if (isOverviewLoaded(before)) {
			if (failure.kind === 'refused' && isPermissionOrAuthorityRefusal(failure.reason)) {
				if (startedAt <= before.latestStartedAt) return;
				const cleared = new Set(before.overview.workspaces.map((item) => item.workspaceId));
				dispatch({ kind: 'refresh-refused', overview: failure, startedAt });
				handlers?.onRefreshRefused(failure, cleared);
				return;
			}
			dispatch({ kind: 'refresh-unavailable' });
			return;
		}
		if (startedAt <= before.latestStartedAt) return;
		dispatch({ kind: 'initial-failed', overview: failure, startedAt });
		handlers?.onInitialFailure(failure);
	}

	async function runStandalone(reread: boolean): Promise<void> {
		dispatch(reread ? { kind: 'start-refresh' } : { kind: 'start-initial' });
		const startedAt = props.orderClock.next();
		const result = await loadOrganizationAdminOverviewPages({ ...props, pages: 1 }).catch(
			(): FailedOrganizationAdminOverview => ({ kind: 'unavailable' }),
		);
		if (result.kind === 'loaded')
			applyLoaded(result.overview, startedAt, result.loadedPages, result.seenCursors);
		else applyFailure(result, startedAt);
	}

	function start(nextHandlers: OverviewLiveHandlers): () => void {
		handlers = nextHandlers;
		const { store } = props;
		if (!store) {
			void runStandalone(false);
			return (): void => {
				if (handlers === nextHandlers) handlers = null;
				dispatch({ kind: 'reset' });
			};
		}
		const observer = new QueryObserver<LoadedOrganizationAdminOverview, PersonLinkQueryFailure>(
			store.queryClient,
			{
				...liveObserverOptions,
				queryKey: overviewKeyOf(store),
				queryFn: async (): Promise<LoadedOrganizationAdminOverview> => {
					const before = syncStore.getSnapshot();
					dispatch(
						isOverviewLoaded(before) ? { kind: 'start-refresh' } : { kind: 'start-initial' },
					);
					const startedAt = props.orderClock.next();
					try {
						const result = await loadOrganizationAdminOverviewPages({
							...props,
							link: readLink,
							pages: targetPagesForOverviewRefresh(before),
							onFailure: (detail) => {
								throw new PersonLinkQueryFailure(detail);
							},
						});
						if (result.kind !== 'loaded') {
							applyFailure(result, startedAt);
							throw new PersonLinkQueryFailure({ kind: 'unavailable' });
						}
						applyLoaded(result.overview, startedAt, result.loadedPages, result.seenCursors);
						return result.overview;
					} catch (error) {
						const failure: FailedOrganizationAdminOverview =
							error instanceof PersonLinkQueryFailure && error.detail.kind === 'link-refused'
								? { kind: 'refused', reason: error.detail.reason.kind }
								: { kind: 'unavailable' };
						applyFailure(failure, startedAt);
						throw error instanceof PersonLinkQueryFailure
							? error
							: new PersonLinkQueryFailure({ kind: 'unavailable' });
					}
				},
			},
		);
		activeObserver = observer;
		const unsubscribe = observer.subscribe((result) => {
			if (
				isMounted() &&
				isEvictedProtectedReadError(result.error) &&
				isOverviewLoaded(syncStore.getSnapshot())
			) {
				applyFailure({ kind: 'refused', reason: 'authorityLapsed' }, props.orderClock.next());
			}
		});
		const cached = observer.getCurrentResult();
		if (cached.data !== undefined && !isOverviewLoaded(syncStore.getSnapshot()))
			applyLoaded(
				cached.data,
				props.orderClock.next(),
				1,
				cursorsFrom(cached.data.nextWorkspacesCursor),
			);
		return (): void => {
			unsubscribe();
			if (activeObserver === observer) activeObserver = null;
			if (handlers === nextHandlers) handlers = null;
			dispatch({ kind: 'reset' });
		};
	}

	function loadMore(): void {
		const before = syncStore.getSnapshot();
		if (before.kind === 'refreshing' && before.overview.nextWorkspacesCursor !== null) {
			dispatch({ kind: 'start-load-more' });
			return;
		}
		if (before.kind !== 'ready' || before.overview.nextWorkspacesCursor === null) return;
		const baseStartedAt = before.latestStartedAt;
		dispatch({ kind: 'start-load-more' });
		const pageStartedAt = props.orderClock.next();
		void readWorkspacesPage({
			...props,
			link: readLink,
			after: before.overview.nextWorkspacesCursor,
		})
			.catch(() => ({ kind: 'unavailable' }) as const)
			.then((result): void => {
				if (!isMounted()) return;
				const current = syncStore.getSnapshot();
				if (current.kind !== 'loading-more' || current.latestStartedAt !== baseStartedAt) return;
				if (result.kind === 'refused' && isPermissionOrAuthorityRefusal(result.reason)) {
					applyFailure(result, pageStartedAt);
					return;
				}
				if (
					result.kind !== 'listed' ||
					(result.nextCursor !== null && current.seenCursors.has(result.nextCursor))
				) {
					dispatch({ kind: 'load-more-failed', baseStartedAt });
					handlers?.onLoadMoreFailure();
					return;
				}
				const merged = withEntries(
					current.overview,
					[...current.overview.workspaceEntries, ...result.entries],
					result.nextCursor,
				);
				dispatch({
					kind: 'load-more-succeeded',
					overview: merged,
					baseStartedAt,
					nextCursor: result.nextCursor,
				});
				if (props.store !== null) {
					const key = overviewKeyOf(props.store);
					const query = props.store.queryClient
						.getQueryCache()
						.find({ queryKey: key, exact: true });
					const invalidated = query?.state.isInvalidated;
					props.store.queryClient.setQueryData(key, merged);
					if (invalidated) query?.invalidate();
				}
				handlers?.onLoadMorePage({
					entries: result.entries,
					startedAt: pageStartedAt,
					coveredRange: result.coveredRange,
					allEntries: merged.workspaceEntries,
					allCoveredRange: merged.workspacesCoveredRange,
				});
			});
	}

	return {
		...syncStore,
		start,
		refresh: (): void => {
			if (activeObserver !== null) void activeObserver.refetch({ cancelRefetch: false });
			else void runStandalone(true);
		},
		loadMore,
	};
}
