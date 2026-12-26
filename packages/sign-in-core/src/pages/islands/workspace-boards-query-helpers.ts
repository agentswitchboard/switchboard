import {
	formatPartialBoardFailureMessage,
	type BoardInboxItemView,
	type BoardLoadable,
	type BoardThreadView,
	type BoardWorkspaceFailure,
} from '@agent-collaboration/switchboard-auth-ui/boards';
import {
	queryOptions,
	hashKey,
	type UseQueryOptions,
	type UseQueryResult,
} from '@tanstack/react-query';

import type { PersonSeatedActor } from '#sign-in-core/person-link/person-link-calls';

import {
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
import {
	trimPostCache,
	recordPage,
	refreshPostPage,
	lastPageRequest,
	type CachedThreadPosts,
} from './workspace-boards-post-cache';

function boardOutcome(error: unknown): Exclude<PersonLinkQueryError, { kind: 'call-refused' }> {
	if (!(error instanceof PersonLinkQueryFailure)) throw error;
	const detail: PersonLinkQueryError<unknown> = error.detail;
	return detail.kind === 'call-refused' ? { kind: 'unavailable' } : detail;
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
const signInFailure: BoardReadFailure = {
	kind: 'failed',
	refused: true,
	message: 'Sign in again to view this board.',
};
const readOptions = {
	retry: false,
	networkMode: 'always',
	refetchOnWindowFocus: false,
	refetchOnReconnect: false,
	staleTime: 15_000,
	gcTime: 300_000,
} as const;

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
	readonly clearPostsRefusal: (thread: ThreadSelection) => void;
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

function mergeThreads(
	previous: WorkspaceThreadsCacheEntry | undefined,
	incoming: WorkspaceThreadsCacheEntry,
	more: boolean,
): WorkspaceThreadsCacheEntry {
	if (!previous) return incoming;
	const next = incoming.nextCursor;
	const alreadyLoaded =
		next && previous.threads.some((thread) => thread.threadId === next.next.threadId);
	return {
		threads: mergeLoadedThreads(previous.threads, incoming.threads),
		seatedActors: mergeSeatedActors(previous.seatedActors, incoming.seatedActors),
		nextCursor: more ? next : (previous.nextCursor ?? (alreadyLoaded ? null : next)),
		refreshFailure: null,
	};
}

export function createBoardQueries(store: PersonLinkStore, nextId: () => string): BoardQueries {
	const { queryClient, checked } = store;
	const { sessionGeneration, organizationId } = store.getSnapshot();
	const authorityRefusals = new Map<string, BoardReadFailure>();
	const pending = new Map<number, string>();
	let readSequence = 0;
	// A manual refusal removes the observed entry. Deliver it to its replacement once.
	const pageRefusals = new Map<string, BoardReadFailure>();
	function clearAuthorityRefusal(key: BoardKey): void {
		const hash = hashKey(key);
		authorityRefusals.delete(hash);
		pageRefusals.delete(hash);
	}
	function boardReader(
		key: BoardKey,
		manual = false,
	): { readonly link: OrganizationAdminLink; readonly nextId: () => string } {
		const hash = hashKey(key);
		function checkRefusal(): void {
			const prior = authorityRefusals.get(hash) ?? pageRefusals.get(hash);
			if (prior) {
				pageRefusals.delete(hash);
				throw new BoardQueryFailure(prior);
			}
		}
		if (!manual) checkRefusal();
		const link: OrganizationAdminLink = {
			...checked,
			call: (request, confirm, proceed) =>
				checked.call(request, confirm, proceed).catch(boardOutcome),
			sendOnce: async (request, proceed, generation) => {
				const read = ++readSequence;
				pending.set(read, hash);
				let queuedThrough = read;
				try {
					const maySend = (): boolean => {
						if (!manual) checkRefusal();
						return proceed?.() ?? true;
					};
					const onSend = (id: number): void => {
						queuedThrough = readSequence;
						generation?.(id);
					};
					const outcome = await checked.sendOnce(request, maySend, onSend).catch(boardOutcome);
					if (outcome.kind === 'answered') clearAuthorityRefusal(key);
					if (outcome.kind === 'link-refused') {
						const reason = outcome.reason.kind;
						if (reason === 'authorityLapsed' || reason === 'sessionProofNotAccepted') {
							// The link also revokes siblings already queued when this read was sent.
							for (const [sequence, sibling] of pending)
								if (sequence <= queuedThrough) authorityRefusals.set(sibling, signInFailure);
						} else if (manual && reason === 'notPermitted') {
							// The fallback loader can continue with the other workspaces.
							if (
								request.call === 'fetchPersonInbox' &&
								'workspaceId' in request.body &&
								typeof request.body.workspaceId === 'string'
							)
								return outcome;
							const failure: BoardReadFailure = {
								kind: 'failed',
								refused: true,
								message: 'You do not have permission to read this board.',
							};
							pageRefusals.set(hash, failure);
							throw new BoardQueryFailure(failure);
						}
					}
					if (!manual) checkRefusal();
					return outcome;
				} finally {
					pending.delete(read);
				}
			},
		};
		return { link, nextId };
	}
	function setQueryError(key: BoardKey, error: BoardQueryFailure): void {
		const query = queryClient.getQueryCache().find({ queryKey: key, exact: true });
		query?.setState({
			...(error.failure.refused ? { data: undefined, dataUpdatedAt: 0 } : {}),
			status: 'error',
			error,
		});
	}
	function writePage<Data>(
		key: BoardKey,
		merge: (previous: Data | undefined) => Data | undefined,
	): void {
		const query = queryClient.getQueryCache().find({ queryKey: key, exact: true });
		// A manual write must not acknowledge a pending refresh.
		const invalidated = query?.state.isInvalidated;
		queryClient.setQueryData<Data>(key, merge);
		if (invalidated) query?.invalidate();
	}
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
		manual = false,
	): Promise<WorkspaceThreadsCacheEntry> {
		const { workspaceId } = workspace;
		const listed = await loadWorkspaceThreadsPage({
			...boardReader(threadKey(workspaceId), manual),
			workspaces: [workspace],
			...(cursor ? { cursors: new Map([[workspaceId, cursor]]) } : {}),
		});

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
		if (manual) return incoming;
		const previous = queryClient.getQueryData<WorkspaceThreadsCacheEntry>(threadKey(workspaceId));
		const deeper = previous?.nextCursor
			? previous.nextCursor.seenKeys.size > 1
			: next && previous?.threads.some((thread) => thread.threadId === next.next.threadId);
		return deeper ? mergeThreads(previous, incoming, false) : incoming;
	}

	async function updateThreads(
		workspace: BoardWorkspace,
		current: () => boolean,
		cursor?: WorkspaceThreadCursorEntry,
	): Promise<void> {
		const key = threadKey(workspace.workspaceId);
		try {
			const page = await readThreads(workspace, cursor, true);
			if (!current() || !store.isActive()) return;
			writePage<WorkspaceThreadsCacheEntry>(key, (previous) =>
				mergeThreads(previous, page, !!cursor),
			);
		} catch (error) {
			if (!current() || !store.isActive()) return;
			if (!(error instanceof BoardQueryFailure)) throw error;
			if (error.failure.refused || !queryClient.getQueryData(key)) setQueryError(key, error);
			else
				writePage<WorkspaceThreadsCacheEntry>(
					key,
					(previous) => previous && { ...previous, refreshFailure: error.message },
				);
		}
	}

	async function readInbox(
		input: InboxInput,
		cursor?: PersonInboxCursor,
	): Promise<PersonInboxCacheEntry> {
		let pageActors: readonly PersonSeatedActor[] | undefined;
		const result = await loadPersonInboxPage({
			...boardReader(inboxKey, !!cursor),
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
		try {
			const page = await readInbox(input, cursor);
			if (!store.isActive()) return;
			writePage<PersonInboxCacheEntry>(inboxKey, (previous) => {
				const items = mergeInboxItems(previous?.items ?? [], page.items);
				const failures = new Map(
					previous?.failedWorkspaces.map((item) => [item.workspaceId, item]),
				);
				for (const failure of page.failedWorkspaces) failures.set(failure.workspaceId, failure);
				return { ...page, items, failedWorkspaces: [...failures.values()], deeper: true };
			});
		} catch (error) {
			if (!(error instanceof BoardQueryFailure)) throw error;
			if (store.isActive()) setQueryError(inboxKey, error);
		}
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
					...boardReader(key),
					...request,
					...thread,
				});
				// Consuming the signal cancels obsolete deliveries on selection changes.
				// The checked transport must still finish so a late refusal evicts its own key.
				const latest = queryClient.getQueryData<CachedThreadPosts>(key);
				if (result.kind === 'failed') {
					if (result.refused && signal.aborted)
						queryClient.removeQueries({ queryKey: key, exact: true, type: 'inactive' });
					return stalePosts(latest, result);
				}
				if (!latest && !signal.aborted) trimPostCache(queryClient, key);
				return refreshPostPage(cached, latest, { ...result, lastFetchedCursor: request.cursor });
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
			...boardReader(key, true),
			...thread,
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
		try {
			const result = await readPages();
			if (result.kind === 'failed') throw new BoardQueryFailure(result);
			if (!current() || !store.isActive()) return;
			writePage<CachedThreadPosts>(key, (previous) => {
				if (!previous) trimPostCache(queryClient, key);
				let page = previous;
				for (const fetched of result.pages) page = recordPage(page, fetched);
				return page;
			});
		} catch (error) {
			if (!(error instanceof BoardQueryFailure)) throw error;
			if (!current() || !store.isActive()) {
				if (error.failure.refused)
					queryClient.removeQueries({ queryKey: key, exact: true, type: 'inactive' });
				return;
			}
			if (error.failure.refused || !queryClient.getQueryData(key)) setQueryError(key, error);
			else if (mode === 'confirmation')
				writePage<CachedThreadPosts>(
					key,
					(previous) => previous && stalePosts(previous, error.failure),
				);
		}
	}

	return {
		clearPostsRefusal: (thread) => clearAuthorityRefusal(postKey(thread)),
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
