import {
	formatPartialBoardFailureMessage,
	type BoardInboxItemView,
	type BoardLoadable,
	type BoardThreadView,
	type BoardWorkspaceFailure,
} from '@agent-collaboration/switchboard-auth-ui/boards';
import {
	queryOptions,
	isCancelledError,
	type QueryClient,
	type UseQueryOptions,
	type UseQueryResult,
} from '@tanstack/react-query';

import type { PersonSeatedActor } from '#sign-in-core/person-link/person-link-calls';

import {
	appendThreadPosts,
	loadPersonInboxPage,
	loadThreadPostsPage,
	loadThreadPostsThroughConfirmation,
	loadWorkspaceThreadsPage,
	mergeInboxItems,
	mergeLoadedThreads,
	mergeSeatedActors,
	type BoardReadFailure,
	type BoardWorkspace,
	type FetchedPostPage,
	type PersonInboxCursor,
	type WorkspaceThreadCursorEntry,
} from './boards-inbox-calls';
import type { OrganizationAdminLink } from './organization-admin-calls';
import {
	centralQueryKey,
	PersonLinkQueryFailure,
	type PersonLinkQueryError,
} from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';
import { lastPageRequest, type CachedThreadPosts } from './workspace-boards-post-cache';

function boardOutcome(error: unknown): Exclude<PersonLinkQueryError, { kind: 'call-refused' }> {
	if (!(error instanceof PersonLinkQueryFailure)) throw error;
	const detail: PersonLinkQueryError<unknown> = error.detail;
	return detail.kind === 'call-refused' ? { kind: 'unavailable' } : detail;
}

// The checked link fences pending reads before throwing. Restore the outcomes
// the page loaders need to distinguish aggregate faults from lost authority.
function createBoardsOutcomeLink(checked: OrganizationAdminLink): OrganizationAdminLink {
	return {
		...checked,
		call: (request, confirm, proceed) =>
			checked.call(request, confirm, proceed).catch(boardOutcome),
		sendOnce: (request, proceed, generation) =>
			checked.sendOnce(request, proceed, generation).catch(boardOutcome),
	};
}

class BoardQueryFailure extends Error {
	constructor(readonly failure: BoardReadFailure) {
		super(failure.message);
	}
}

export function boardFailure(error: unknown): BoardReadFailure {
	return error instanceof BoardQueryFailure
		? error.failure
		: { kind: 'failed', message: 'Switchboard did not answer. Try again.' };
}

interface WorkspaceThreadsCacheEntry {
	readonly threads: readonly BoardThreadView[];
	readonly seatedActors: readonly PersonSeatedActor[];
	readonly nextCursor: WorkspaceThreadCursorEntry | null;
	readonly refreshFailure: string | null;
}
interface PersonInboxCacheEntry {
	readonly items: readonly BoardInboxItemView[];
	readonly failedWorkspaces: readonly BoardWorkspaceFailure[];
	readonly nextCursor: PersonInboxCursor | null;
	readonly deeper?: boolean;
}
interface ThreadSelection {
	readonly workspaceId: string;
	readonly threadId: string;
}
type BoardKey = ReturnType<typeof centralQueryKey>;
const readOptions = {
	retry: false,
	networkMode: 'always',
	refetchOnWindowFocus: false,
	refetchOnReconnect: false,
	staleTime: 15_000,
	gcTime: 300_000,
} as const;

function recordPage(
	previous: CachedThreadPosts | undefined,
	page: FetchedPostPage,
): CachedThreadPosts {
	const earlier =
		page.lastFetchedCursor === null || !previous
			? []
			: page.lastFetchedCursor === previous.lastFetchedCursor
				? previous.posts.slice(0, previous.pageBoundaryCount ?? 0)
				: previous.posts;
	return {
		posts: page.lastFetchedCursor === null ? page.posts : appendThreadPosts(earlier, page.posts),
		pageBoundaryCount: earlier.length,
		nextCursor: page.nextCursor,
		lastFetchedCursor: page.lastFetchedCursor,
	};
}

interface BoardLists {
	readonly threads: BoardLoadable<readonly BoardThreadView[]>;
	readonly seatedActors: readonly PersonSeatedActor[];
	readonly workspaceFailures: readonly BoardWorkspaceFailure[];
	readonly cursors: readonly (readonly [BoardWorkspace, WorkspaceThreadCursorEntry])[];
	readonly settled: boolean;
}

export function combineWorkspaceThreads(
	workspaces: readonly BoardWorkspace[] | null,
	results: readonly UseQueryResult<WorkspaceThreadsCacheEntry>[],
): BoardLists {
	const workspaceFailures: BoardWorkspaceFailure[] = [];
	const cursors: (readonly [BoardWorkspace, WorkspaceThreadCursorEntry])[] = [];
	const threads: BoardThreadView[] = [];
	const actors: PersonSeatedActor[] = [];
	const settled = workspaces !== null && results.every((result) => !result.isPending);
	let loaded = workspaces?.length === 0;
	workspaces?.forEach((workspace, index) => {
		const result = results[index];
		const data = result?.data;
		const message = result?.isError ? boardFailure(result.error).message : data?.refreshFailure;
		if (message)
			workspaceFailures.push({
				workspaceId: workspace.workspaceId,
				workspaceName: workspace.name,
				message,
			});
		if (!data) return;
		loaded = true;
		for (const thread of data.threads) threads.push({ ...thread, workspaceName: workspace.name });
		actors.push(...data.seatedActors);
		if (data.nextCursor) cursors.push([workspace, data.nextCursor]);
	});
	const first = workspaceFailures[0];
	const allFailed = !loaded && settled && first;
	return {
		settled,
		cursors,
		seatedActors: mergeSeatedActors([], actors),
		workspaceFailures: allFailed ? [] : workspaceFailures,
		threads: loaded
			? { kind: 'loaded', value: mergeLoadedThreads([], threads) }
			: allFailed
				? {
						kind: 'failed',
						message: workspaceFailures.every((failure) => failure.message === first.message)
							? first.message
							: formatPartialBoardFailureMessage('threads', workspaceFailures),
					}
				: { kind: 'loading' },
	};
}

function liveInboxAuthor(
	author: BoardInboxItemView['author'],
	seatedActors: readonly PersonSeatedActor[],
): BoardInboxItemView['author'] {
	if (author.kind !== 'agentSession') return author;
	const actor = seatedActors.find(
		({ identity }) =>
			identity.kind === 'agentSession' &&
			identity.session.machineId === author.machineId &&
			identity.session.sessionId === author.sessionId,
	);
	return actor ? { ...author, label: actor.displayName, liveness: actor.sessionLiveness } : author;
}

export function visibleInbox(
	workspaces: readonly BoardWorkspace[] | null,
	threads: readonly BoardThreadView[],
	seatedActors: readonly PersonSeatedActor[],
	result: Pick<UseQueryResult<PersonInboxCacheEntry>, 'data' | 'error'>,
): {
	readonly inbox: BoardLoadable<readonly BoardInboxItemView[]>;
	readonly inboxFailures: readonly BoardWorkspaceFailure[];
	readonly inboxCursor: PersonInboxCursor | null;
} {
	const { data, error } = result;
	if (!workspaces || !data)
		return {
			inbox: workspaces && error ? boardFailure(error) : { kind: 'loading' },
			inboxFailures: [],
			inboxCursor: null,
		};
	const names = new Map(workspaces.map((workspace) => [workspace.workspaceId, workspace.name]));
	const titles = new Map(threads.map((thread) => [thread.threadId, thread.title]));
	const cursor = data.nextCursor;
	const cursors =
		cursor?.kind === 'per-workspace'
			? new Map([...cursor.cursors].filter(([id]) => names.has(id)))
			: null;
	const failures = error
		? workspaces.map(({ workspaceId, name }) => ({
				workspaceId,
				workspaceName: name,
				message: boardFailure(error).message,
			}))
		: data.failedWorkspaces;
	const items: BoardInboxItemView[] = [];
	for (const item of data.items) {
		const workspaceName = names.get(item.workspaceId);
		if (workspaceName !== undefined)
			items.push({
				...item,
				author: liveInboxAuthor(item.author, seatedActors),
				workspaceName,
				threadTitle: titles.get(item.threadId) ?? item.threadTitle,
			});
	}
	const inboxFailures: BoardWorkspaceFailure[] = [];
	for (const failure of failures) {
		const workspaceName = names.get(failure.workspaceId);
		if (workspaceName !== undefined) inboxFailures.push({ ...failure, workspaceName });
	}
	return {
		inbox: { kind: 'loaded', value: items },
		inboxFailures,
		inboxCursor: cursors ? (cursors.size ? { kind: 'per-workspace', cursors } : null) : cursor,
	};
}

function trimPostCache(client: QueryClient, key: BoardKey): void {
	const entries = client
		.getQueryCache()
		.findAll({ queryKey: [...key.slice(0, 4), { shape: 'boards-pages' }] })
		.filter((query) => query.state.data !== undefined);
	if (entries.length < 50) return;
	const oldest = entries
		.filter((query) => !query.getObserversCount())
		.toSorted((left, right) => left.state.dataUpdatedAt - right.state.dataUpdatedAt);
	for (const query of oldest.slice(0, entries.length - 49))
		client.removeQueries({ queryKey: query.queryKey, exact: true });
}

type InboxInput = Pick<
	Parameters<typeof loadPersonInboxPage>[0],
	'workspaces' | 'threads' | 'seatedActors'
>;

function stalePosts(
	cached: CachedThreadPosts | undefined,
	failure: BoardReadFailure,
): CachedThreadPosts {
	if (!cached || failure.refused) throw new BoardQueryFailure(failure);
	return { ...cached, staleMessage: "Couldn't refresh — showing posts from earlier." };
}

type BoardOptions<Data> = UseQueryOptions<Data, Error, Data, BoardKey>;
interface BoardQueries {
	readonly threads: (workspace: BoardWorkspace) => BoardOptions<WorkspaceThreadsCacheEntry>;
	readonly inbox: (input: InboxInput) => BoardOptions<PersonInboxCacheEntry>;
	readonly posts: (thread: ThreadSelection | undefined) => BoardOptions<CachedThreadPosts>;
	readonly updateThreads: (
		workspace: BoardWorkspace,
		current: () => boolean,
		cursor?: WorkspaceThreadCursorEntry,
	) => Promise<void>;
	readonly moreInbox: (input: InboxInput, cursor: PersonInboxCursor) => Promise<void>;
	readonly updatePosts: (
		thread: ThreadSelection,
		mode: 'more' | 'confirmation',
		current: () => boolean,
	) => Promise<void>;
}

export function createBoardQueries(store: PersonLinkStore, nextId: () => string): BoardQueries {
	const { queryClient, checked } = store;
	const { sessionGeneration, organizationId } = store.getSnapshot();
	const reader = { link: createBoardsOutcomeLink(checked), nextId };
	const shape = 'boards-pages';
	const threadKey = (workspaceId: string): BoardKey =>
		centralQueryKey(sessionGeneration, organizationId, 'listWorkspaceThreads', {
			shape,
			workspaceId,
		});
	const inboxKey = centralQueryKey(sessionGeneration, organizationId, 'fetchPersonInbox', {
		shape,
	});
	const postKey = (thread?: ThreadSelection): BoardKey =>
		centralQueryKey(sessionGeneration, organizationId, 'listThreadPosts', {
			shape,
			workspaceId: thread?.workspaceId ?? '',
			threadId: thread?.threadId ?? '',
		});

	async function readThreads(
		workspace: BoardWorkspace,
		cursor?: WorkspaceThreadCursorEntry,
		confirmation = false,
	): Promise<WorkspaceThreadsCacheEntry> {
		const { workspaceId } = workspace;
		const listed = await loadWorkspaceThreadsPage({
			...reader,
			workspaces: [workspace],
			...(cursor ? { cursors: new Map([[workspaceId, cursor]]) } : {}),
		});
		const previous = queryClient.getQueryData<WorkspaceThreadsCacheEntry>(threadKey(workspaceId));
		if (listed.threads.kind !== 'loaded')
			throw new BoardQueryFailure(
				listed.threads.kind === 'failed' ? listed.threads : boardFailure(null),
			);
		const next = listed.nextCursors.get(workspaceId) ?? null;
		const incoming = {
			threads: listed.threads.value,
			seatedActors: listed.seatedActors,
			nextCursor: next,
			refreshFailure: null,
		};
		if (!previous) return incoming;
		const alreadyLoaded =
			next && previous.threads.some((thread) => thread.threadId === next.next.threadId);
		const deeper = previous.nextCursor ? previous.nextCursor.seenKeys.size > 1 : alreadyLoaded;
		if (!cursor && !confirmation && !deeper) return incoming;
		return {
			threads: mergeLoadedThreads(previous.threads, incoming.threads),
			seatedActors: mergeSeatedActors(previous.seatedActors, incoming.seatedActors),
			nextCursor: cursor ? next : (previous.nextCursor ?? (alreadyLoaded ? null : next)),
			refreshFailure: null,
		};
	}

	// Run manual page reads under the observed key. The checked link can then
	// erase protected data and deliver the refusal without restarting page one.
	async function updatePage<Data>(
		queryKey: BoardKey,
		read: (signal: AbortSignal) => Promise<Data>,
	): Promise<void> {
		void queryClient.cancelQueries({ queryKey, exact: true });
		try {
			await queryClient.fetchQuery({
				...readOptions,
				queryKey,
				staleTime: 0,
				queryFn: ({ signal }) => read(signal),
			});
		} catch (error) {
			if (!(error instanceof BoardQueryFailure) && !isCancelledError(error)) throw error;
		}
	}

	async function updateThreads(
		workspace: BoardWorkspace,
		current: () => boolean,
		cursor?: WorkspaceThreadCursorEntry,
	): Promise<void> {
		const key = threadKey(workspace.workspaceId);
		await updatePage(key, async (signal) => {
			try {
				const page = await readThreads(workspace, cursor, !cursor);
				if (!current() || signal.aborted) throw new BoardQueryFailure(boardFailure(null));
				return page;
			} catch (error) {
				if (error instanceof BoardQueryFailure && current() && !signal.aborted) {
					queryClient.setQueryData<WorkspaceThreadsCacheEntry>(
						key,
						(previous) => previous && { ...previous, refreshFailure: error.message },
					);
				}
				throw error;
			}
		});
	}

	async function readInbox(
		input: InboxInput,
		cursor?: PersonInboxCursor,
	): Promise<PersonInboxCacheEntry> {
		let pageActors: readonly PersonSeatedActor[] | undefined;
		const result = await loadPersonInboxPage({
			...reader,
			...input,
			// The loader resolves actor IDs while mapping the reply. Read the seats once
			// then, since a person's view only retains the resulting display label.
			get seatedActors(): readonly PersonSeatedActor[] {
				pageActors ??= mergeSeatedActors(
					[],
					input.workspaces.flatMap(
						({ workspaceId }) =>
							queryClient.getQueryData<WorkspaceThreadsCacheEntry>(threadKey(workspaceId))
								?.seatedActors ?? [],
					),
				);
				return pageActors;
			},
			...(cursor ? { cursor } : {}),
		});
		if (result.inbox.kind !== 'loaded')
			throw new BoardQueryFailure(
				result.inbox.kind === 'failed' ? result.inbox : boardFailure(null),
			);
		if (cursor === undefined) {
			const previous = queryClient.getQueryData<PersonInboxCacheEntry>(inboxKey);
			if (previous?.deeper)
				return {
					items: mergeInboxItems(previous.items, result.inbox.value),
					nextCursor: previous.nextCursor,
					failedWorkspaces: result.failedWorkspaces,
					deeper: true,
				};
		}
		return {
			items: result.inbox.value,
			nextCursor: result.nextCursor,
			failedWorkspaces: result.failedWorkspaces,
		};
	}

	async function moreInbox(input: InboxInput, cursor: PersonInboxCursor): Promise<void> {
		await updatePage(inboxKey, async () => {
			const page = await readInbox(input, cursor);
			const previous = queryClient.getQueryData<PersonInboxCacheEntry>(inboxKey);
			return { ...page, items: mergeInboxItems(previous?.items ?? [], page.items), deeper: true };
		});
	}

	function posts(thread: ThreadSelection | undefined): BoardOptions<CachedThreadPosts> {
		const key = postKey(thread);
		return queryOptions({
			...readOptions,
			queryKey: key,
			enabled: !!thread,
			staleTime: 0,
			queryFn: async ({ signal }): Promise<CachedThreadPosts> => {
				if (!thread) throw new Error('Missing thread');
				const cached = queryClient.getQueryData<CachedThreadPosts>(key);
				const request = lastPageRequest(cached);
				const result = await loadThreadPostsPage({
					...reader,
					...request,
					workspaceId: thread.workspaceId,
					threadId: thread.threadId,
				});
				// Consuming the signal cancels obsolete deliveries on selection changes.
				// The checked transport must still finish so a late refusal evicts its own key.
				if (result.kind === 'failed') {
					if (result.refused && signal.aborted)
						queryClient.removeQueries({ queryKey: key, exact: true, type: 'inactive' });
					return stalePosts(cached, result);
				}
				if (!cached && !signal.aborted) trimPostCache(queryClient, key);
				return recordPage(cached, { ...result, lastFetchedCursor: request.cursor });
			},
		});
	}

	async function updatePosts(
		thread: ThreadSelection,
		mode: 'more' | 'confirmation',
		current: () => boolean,
	): Promise<void> {
		const key = postKey(thread);
		const cached = queryClient.getQueryData<CachedThreadPosts>(key);
		const cursor = cached?.nextCursor;
		if (mode === 'more' && !cursor) return;

		const input = {
			...reader,
			workspaceId: thread.workspaceId,
			threadId: thread.threadId,
			...(cursor ? { seenKeys: cursor.seenKeys } : {}),
		};
		async function readPages(): Promise<
			BoardReadFailure | { readonly kind: 'loaded'; readonly pages: readonly FetchedPostPage[] }
		> {
			if (mode === 'confirmation') {
				const drain = await loadThreadPostsThroughConfirmation({
					...input,
					startCursor: cursor?.nextCursor ?? cached?.lastFetchedCursor ?? null,
				});
				return drain.kind === 'failed'
					? drain
					: { kind: 'loaded', pages: [...drain.precedingPages, drain.lastPage] };
			}
			const lastFetchedCursor = cursor?.nextCursor ?? null;
			const next = await loadThreadPostsPage({ ...input, cursor: lastFetchedCursor });
			return next.kind === 'failed'
				? next
				: { kind: 'loaded', pages: [{ ...next, lastFetchedCursor }] };
		}
		await updatePage(key, async (signal) => {
			const result = await readPages();
			if (result.kind === 'failed') {
				if (mode === 'confirmation') return stalePosts(cached, result);
				throw new BoardQueryFailure(result);
			}
			if (!current() || signal.aborted) throw new BoardQueryFailure(boardFailure(null));
			let page = cached;
			for (const fetched of result.pages) page = recordPage(page, fetched);
			if (!page) throw new Error('Empty post read');
			if (!cached) trimPostCache(queryClient, key);
			return page;
		});
	}

	return {
		threads: (workspace: BoardWorkspace) =>
			queryOptions({
				...readOptions,
				queryKey: threadKey(workspace.workspaceId),
				queryFn: () => readThreads(workspace),
			}),
		inbox: (input: InboxInput) =>
			queryOptions({ ...readOptions, queryKey: inboxKey, queryFn: () => readInbox(input) }),
		posts,
		updateThreads,
		moreInbox,
		updatePosts,
	};
}
