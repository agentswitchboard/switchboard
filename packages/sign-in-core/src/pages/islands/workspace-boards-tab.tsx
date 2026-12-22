import {
	allBoardsFilter,
	boardMachineLabel,
	filterBoardThreads,
	type BoardsInboxPanelProps,
	BoardsInboxPanel,
	type BoardInboxItemView,
	type BoardLoadable,
	type BoardNudgeTarget,
	type BoardReplyTarget,
	type BoardsInboxFilter,
	type BoardThreadView,
	type BoardWorkspaceFailure,
	type LoadMorePaginationProps,
} from '@agent-collaboration/switchboard-auth-ui/boards';
import { prefetchMarkdownText } from '@agent-collaboration/switchboard-auth-ui/markdown-text';
import { composerNudgeTarget } from '@agent-collaboration/switchboard-auth-ui/registry';
import {
	createWorkbenchLayoutStore,
	defaultWorkbenchPaneSplit,
	type WorkbenchLayoutStore,
	type WorkbenchPaneSplit,
} from '@agent-collaboration/switchboard-ui/shell';
import {
	useState,
	useRef,
	useCallback,
	useSyncExternalStore,
	useContext,
	useMemo,
	useImperativeHandle,
	type ReactElement,
} from 'react';

import { useAgentSurfaceWorkbenchSlots } from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';
import {
	AgentBoardsActive,
	useAgentLocation,
	type AgentSetFilter,
} from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import {
	loadPersonInboxPage,
	loadThreadPostsPage,
	loadThreadPostsThroughConfirmation,
	loadWorkspaceThreadsPage,
	mergeLoadedThreads,
	mergeSeatedActors,
	mergeInboxItems,
	type WorkspaceThreadCursors,
	type PersonInboxCursor,
	type BoardWorkspace,
} from '#sign-in-core/pages/islands/boards-inbox-calls';
import {
	browserLocalStorage,
	prefetchFloatingComposer,
	useComposeNudge,
} from '#sign-in-core/pages/islands/live-compose-nudge';
import {
	createOrganizationAdminLink,
	type OrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type { PersonSeatedActor } from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import { noSnapshot, createIslandStore, usePublishedValue } from './island-subscriptions';
import { usePersonLinkStore } from './person-link-store';
import { liveAgentsOf } from './workspace-board-live-agents';
import {
	lastPageRequest,
	reconcileConfirmedPostPages,
	reconcileRevalidatedPostPage,
	WorkspaceBoardsPostCache,
	type ThreadPostState,
} from './workspace-boards-post-cache';

function ActiveBoardsPanel(props: BoardsInboxPanelProps): ReactElement {
	const slots = useAgentSurfaceWorkbenchSlots();
	return <BoardsInboxPanel {...props} {...slots} />;
}

const NO_THREADS: readonly BoardThreadView[] = [];
const NO_INBOX: readonly BoardInboxItemView[] = [];
const LOADING = { kind: 'loading' } as const;

interface WorkspaceBoardsTabProps {
	readonly organizationId: OrganizationId;
	/** The workspaces the Manage listing showed; null until that listing loaded. */
	readonly workspaces: readonly BoardWorkspace[] | null;
	readonly ports: PersonLinkCallPorts;
}

/**
 * The Workspaces Boards & Inbox tab: reads the person's inbox and every listed workspace's threads
 * over the organization's link, and opens the shell's composer for Reply on Board and Nudge. It never
 * writes: a post or nudge leaves only when the person presses Send in the composer.
 */
export function WorkspaceBoardsTab(props: WorkspaceBoardsTabProps): ReactElement {
	return <OrganizationBoards key={props.organizationId} {...props} />;
}

function OrganizationBoards(props: WorkspaceBoardsTabProps): ReactElement {
	const { organizationId, workspaces, ports } = props;
	const shared = usePersonLinkStore();
	const [link] = useState<OrganizationAdminLink>(
		() => shared?.link ?? createOrganizationAdminLink({ organizationId, ports }),
	);
	const [boards] = useState(() =>
		createIslandStore<{
			readonly threads: BoardLoadable<readonly BoardThreadView[]>;
			readonly workspaceFailures: readonly BoardWorkspaceFailure[];
			readonly inbox: BoardLoadable<readonly BoardInboxItemView[]>;
			readonly inboxFailures: readonly BoardWorkspaceFailure[];
			readonly seatedActors: readonly PersonSeatedActor[];
			readonly threadCursors: WorkspaceThreadCursors;
			readonly loadingMoreThreads: boolean;
			readonly inboxCursor: PersonInboxCursor | null;
			readonly loadingMoreInbox: boolean;
		}>({
			threads: LOADING,
			workspaceFailures: [],
			inbox: LOADING,
			inboxFailures: [],
			seatedActors: [],
			threadCursors: new Map(),
			loadingMoreThreads: false,
			inboxCursor: null,
			loadingMoreInbox: false,
		}),
	);
	const mountedRef = useRef(false);
	const boardsGenRef = useRef(0);
	const publishedWorkspaceIdsRef = useRef(new Set<string>());
	const inFlightWorkspaceIdsRef = useRef(new Set<string>());
	const currentWorkspacesRef = useRef({ workspaces });
	const inboxStartedRef = useRef(false);
	useImperativeHandle(currentWorkspacesRef, () => ({ workspaces }), [workspaces]);
	const [filter, setFilter] = useState<BoardsInboxFilter>(allBoardsFilter);
	const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
	const selectedThreadRef = useRef<string | null>(null);
	// Every posts read (a selection or a confirmed post's refresh) takes the next number; only the
	// newest read may land, so an older answer finishing late never replaces a newer one.
	const postsReadSeqRef = useRef(0);
	const [postCache] = useState(() => new WorkspaceBoardsPostCache());
	const [postPage, setPostPage] = useState<ThreadPostState>(null);
	const loadedPage = postPage && 'posts' in postPage ? postPage : null;
	const threadPostsCursor = loadedPage?.nextCursor ?? null;
	const lastLoadedPostsCursor = loadedPage?.lastFetchedCursor ?? null;
	const [loadingMorePosts, setLoadingMorePosts] = useState(false);
	const inFlightPostsLoadMoreSeqRef = useRef<number | null>(null);
	const compose = useComposeNudge();
	// The person's Workbench split for this organization; without browser storage it lasts the page.
	const [layoutStore] = useState((): WorkbenchLayoutStore | null => {
		const storage = browserLocalStorage();
		return storage === null ? null : createWorkbenchLayoutStore({ storage, organizationId });
	});
	const [paneSplit, setPaneSplit] = useState<WorkbenchPaneSplit>(
		() => layoutStore?.load() ?? defaultWorkbenchPaneSplit,
	);

	// A Board post confirmed from the composer shows at once: the open thread's posts reload in
	// place (no loading state), and the thread list re-reads its counts and previews behind it.
	const lastConfirmedBoardPost = compose?.lastConfirmedBoardPost ?? null;
	const refreshedOperationIdRef = useRef<string | null>(
		lastConfirmedBoardPost?.operationId ?? null,
	);

	const subscribeLink = useCallback(() => {
		mountedRef.current = true;
		return (): void => {
			mountedRef.current = false;
			postCache.clear();
			boardsGenRef.current += 1;
			postsReadSeqRef.current += 1;
			refreshedOperationIdRef.current = null;
			if (!shared) link.close();
		};
	}, [link, shared, postCache]);

	useSyncExternalStore(subscribeLink, noSnapshot, noSnapshot);
	const subscribeBoards = useCallback(
		(notify: () => void) => {
			const unsubscribe = boards.subscribe(notify);
			if (workspaces === null) return unsubscribe;
			const nextIds = new Set(workspaces.map((workspace) => workspace.workspaceId));
			const names = new Map(workspaces.map((workspace) => [workspace.workspaceId, workspace.name]));
			const removed = new Set(
				[...publishedWorkspaceIdsRef.current, ...inFlightWorkspaceIdsRef.current].filter(
					(id) => !nextIds.has(id),
				),
			);
			for (const id of removed) publishedWorkspaceIdsRef.current.delete(id);
			const before = boards.getSnapshot();
			if (
				removed.size > 0 ||
				(before.threads.kind === 'loaded' &&
					before.threads.value.some(
						(thread) => names.get(thread.workspaceId) !== thread.workspaceName,
					))
			) {
				boards.publish({
					...before,
					threads:
						before.threads.kind === 'loaded'
							? {
									kind: 'loaded',
									value: before.threads.value
										.filter((thread) => nextIds.has(thread.workspaceId))
										.map((thread) => ({
											...thread,
											workspaceName: names.get(thread.workspaceId) ?? thread.workspaceName,
										})),
								}
							: before.threads,
					threadCursors: new Map([...before.threadCursors].filter(([id]) => nextIds.has(id))),
					workspaceFailures: before.workspaceFailures.filter((failure) =>
						nextIds.has(failure.workspaceId),
					),
					inbox:
						before.inbox.kind === 'loaded'
							? {
									kind: 'loaded',
									value: before.inbox.value
										.filter((item) => nextIds.has(item.workspaceId))
										.map((item) => ({
											...item,
											workspaceName: names.get(item.workspaceId) ?? item.workspaceName,
										})),
								}
							: before.inbox,
					inboxFailures: before.inboxFailures.filter((failure) => nextIds.has(failure.workspaceId)),
					inboxCursor:
						before.inboxCursor?.kind === 'per-workspace'
							? {
									kind: 'per-workspace',
									cursors: new Map(
										[...before.inboxCursor.cursors].filter(([id]) => nextIds.has(id)),
									),
								}
							: before.inboxCursor,
				});
			}
			const added = workspaces.filter(
				(workspace) =>
					!publishedWorkspaceIdsRef.current.has(workspace.workspaceId) &&
					!inFlightWorkspaceIdsRef.current.has(workspace.workspaceId),
			);
			for (const workspace of added) inFlightWorkspaceIdsRef.current.add(workspace.workspaceId);
			const generation = boardsGenRef.current;
			const isCurrent = (): boolean => mountedRef.current && generation === boardsGenRef.current;
			void (async (): Promise<void> => {
				if (added.length > 0 || workspaces.length === 0) {
					const listed = await loadWorkspaceThreadsPage({
						link,
						workspaces: added,
						nextId: ports.nextId,
					});
					if (!isCurrent()) return;
					const currentNames = new Map(
						(currentWorkspacesRef.current.workspaces ?? []).map((workspace) => [
							workspace.workspaceId,
							workspace.name,
						]),
					);
					for (const workspace of added) {
						inFlightWorkspaceIdsRef.current.delete(workspace.workspaceId);
						if (currentNames.has(workspace.workspaceId))
							publishedWorkspaceIdsRef.current.add(workspace.workspaceId);
					}
					const previous = boards.getSnapshot();
					const incoming =
						listed.threads.kind === 'loaded'
							? listed.threads.value
									.filter((thread) => currentNames.has(thread.workspaceId))
									.map((thread) => ({
										...thread,
										workspaceName: currentNames.get(thread.workspaceId) ?? thread.workspaceName,
									}))
							: [];
					boards.publish({
						...previous,
						threads:
							listed.threads.kind === 'loaded' || previous.threads.kind === 'loaded'
								? {
										kind: 'loaded',
										value: mergeLoadedThreads(
											previous.threads.kind === 'loaded' ? previous.threads.value : [],
											incoming,
										),
									}
								: listed.threads,
						seatedActors: mergeSeatedActors(previous.seatedActors, listed.seatedActors),
						threadCursors: new Map([
							...previous.threadCursors,
							...[...listed.nextCursors].filter(([id]) => currentNames.has(id)),
						]),
						workspaceFailures: [
							...previous.workspaceFailures,
							...listed.failedWorkspaces.filter((failure) => currentNames.has(failure.workspaceId)),
						],
					});
				}
				if (inboxStartedRef.current) return;
				inboxStartedRef.current = true;
				const snapshot = boards.getSnapshot();
				const loadedInbox = await loadPersonInboxPage({
					link,
					workspaces: currentWorkspacesRef.current.workspaces ?? [],
					threads: snapshot.threads.kind === 'loaded' ? snapshot.threads.value : [],
					seatedActors: snapshot.seatedActors,
					nextId: ports.nextId,
				});
				if (isCurrent()) {
					const visibleIds = new Set(
						(currentWorkspacesRef.current.workspaces ?? []).map(
							(workspace) => workspace.workspaceId,
						),
					);
					boards.publish({
						...boards.getSnapshot(),
						inbox:
							loadedInbox.inbox.kind === 'loaded'
								? {
										kind: 'loaded',
										value: loadedInbox.inbox.value.filter((item) =>
											visibleIds.has(item.workspaceId),
										),
									}
								: loadedInbox.inbox,
						inboxCursor: loadedInbox.nextCursor,
						inboxFailures: loadedInbox.failedWorkspaces.filter((failure) =>
							visibleIds.has(failure.workspaceId),
						),
					});
				}
			})();
			return unsubscribe;
		},
		[boards, link, workspaces, ports.nextId],
	);

	const {
		threads,
		inbox,
		workspaceFailures,
		inboxFailures,
		threadCursors,
		loadingMoreThreads,
		inboxCursor,
		loadingMoreInbox,
	} = useSyncExternalStore(subscribeBoards, boards.getSnapshot, boards.getSnapshot);
	const refreshAfterPost = useCallback(
		(post: typeof lastConfirmedBoardPost): void => {
			if (!post || workspaces === null) return;
			const { workspaceId, threadId, operationId } = post;
			if (refreshedOperationIdRef.current === operationId) return;
			refreshedOperationIdRef.current = operationId;
			// Only the latest confirmation's answers land, and posts only while their thread is open.
			const generation = boardsGenRef.current;
			const isLatestRefresh = (): boolean =>
				mountedRef.current &&
				generation === boardsGenRef.current &&
				refreshedOperationIdRef.current === operationId;
			if (selectedThreadRef.current === threadId) {
				postsReadSeqRef.current += 1;
				const postsReadSeq = postsReadSeqRef.current;
				inFlightPostsLoadMoreSeqRef.current = null;
				setLoadingMorePosts(false);
				void loadThreadPostsThroughConfirmation({
					link,
					workspaceId,
					threadId,
					nextId: ports.nextId,
					startCursor: threadPostsCursor?.nextCursor ?? lastLoadedPostsCursor,
					...(threadPostsCursor ? { seenKeys: threadPostsCursor.seenKeys } : {}),
				}).then((posts): void => {
					if (posts.kind === 'failed' && posts.refused) postCache.evict(post);
					if (
						isLatestRefresh() &&
						postsReadSeqRef.current === postsReadSeq &&
						selectedThreadRef.current === threadId
					)
						setPostPage(reconcileConfirmedPostPages(postCache, post, posts));
				});
			}
			const postedWorkspace = workspaces.find((workspace) => workspace.workspaceId === workspaceId);
			if (postedWorkspace)
				void loadWorkspaceThreadsPage({
					link,
					workspaces: [postedWorkspace],
					nextId: ports.nextId,
				}).then((listed): void => {
					if (
						!isLatestRefresh() ||
						!currentWorkspacesRef.current.workspaces?.some(
							(workspace) => workspace.workspaceId === workspaceId,
						)
					)
						return;
					const previous = boards.getSnapshot();
					const cursors = new Map(previous.threadCursors);
					const next = listed.nextCursors.get(workspaceId);
					if (
						!cursors.has(workspaceId) &&
						next &&
						!(
							previous.threads.kind === 'loaded' &&
							previous.threads.value.some((thread) => thread.threadId === next.next.threadId)
						)
					)
						cursors.set(workspaceId, next);
					boards.publish({
						...previous,
						threads:
							listed.threads.kind === 'loaded'
								? {
										kind: 'loaded',
										value: mergeLoadedThreads(
											previous.threads.kind === 'loaded' ? previous.threads.value : [],
											listed.threads.value,
										),
									}
								: previous.threads,
						seatedActors: mergeSeatedActors(previous.seatedActors, listed.seatedActors),
						threadCursors: cursors,
						workspaceFailures: [
							...previous.workspaceFailures.filter(
								(failure) => failure.workspaceId !== workspaceId,
							),
							...(listed.threads.kind === 'failed' && listed.failedWorkspaces.length === 0
								? [
										{
											workspaceId,
											workspaceName: postedWorkspace.name,
											message: listed.threads.message,
										},
									]
								: listed.failedWorkspaces),
						],
					});
				});
		},
		[boards, link, workspaces, ports.nextId, threadPostsCursor, lastLoadedPostsCursor, postCache],
	);
	usePublishedValue(lastConfirmedBoardPost, refreshAfterPost);

	const changePaneSplit = useCallback(
		(next: WorkbenchPaneSplit): void => {
			setPaneSplit(next);
			layoutStore?.save(next);
		},
		[layoutStore],
	);

	const loadedThreads = threads.kind === 'loaded' ? threads.value : NO_THREADS;
	const loadedInbox = inbox.kind === 'loaded' ? inbox.value : NO_INBOX;
	const enrichedInbox = useMemo(
		(): typeof inbox =>
			inbox.kind === 'loaded'
				? {
						kind: 'loaded',
						value: inbox.value.map((item) =>
							item.threadTitle === null
								? {
										...item,
										threadTitle:
											loadedThreads.find((thread) => thread.threadId === item.threadId)?.title ??
											null,
									}
								: item,
						),
					}
				: inbox,
		[inbox, loadedThreads],
	);
	const effectiveThreads = useMemo((): readonly BoardThreadView[] => {
		const combined = new Map(loadedThreads.map((thread) => [thread.threadId, thread]));
		for (const item of loadedInbox) {
			if (combined.has(item.threadId) || (item.read && item.threadId !== selectedThreadId))
				continue;
			combined.set(item.threadId, {
				workspaceId: item.workspaceId,
				workspaceName: item.workspaceName,
				threadId: item.threadId,
				title: item.threadTitle ?? 'Mentioned thread',
				state: 'active',
				postCount: 0,
				lastActivityAtMs: item.createdAtMs,
				lastPostAtMs: item.createdAtMs,
				lastPostPreview: item.markdown,
				seatedActors: [],
			});
		}
		return mergeLoadedThreads([], [...combined.values()]);
	}, [loadedThreads, loadedInbox, selectedThreadId]);

	const selectThread = useCallback(
		(threadId: string | null): void => {
			selectedThreadRef.current = threadId;
			setSelectedThreadId(threadId);
			// A new selection (or none) outdates any posts read still in flight.
			postsReadSeqRef.current += 1;
			const postsReadSeq = postsReadSeqRef.current;
			setLoadingMorePosts(false);
			inFlightPostsLoadMoreSeqRef.current = null;
			const thread =
				loadedThreads.find((candidate) => candidate.threadId === threadId) ??
				loadedInbox.find((candidate) => candidate.threadId === threadId);
			if (thread === undefined) {
				setPostPage(null);
				return;
			}
			prefetchMarkdownText();
			prefetchFloatingComposer();
			const cached = postCache.read(thread);
			setPostPage(cached ?? LOADING);
			const request = lastPageRequest(cached);
			void loadThreadPostsPage({
				...request,
				link,
				workspaceId: thread.workspaceId,
				threadId: thread.threadId,
				nextId: ports.nextId,
			}).then((posts): void => {
				// A refusal invalidates the thread even when another selection owns the reader.
				if (posts.kind === 'failed' && posts.refused) postCache.evict(thread);
				// Only the newest read, for the thread still selected, shows its posts.
				if (
					postsReadSeqRef.current === postsReadSeq &&
					selectedThreadRef.current === thread.threadId
				) {
					setPostPage(
						reconcileRevalidatedPostPage(postCache, thread, cached, request.cursor, posts),
					);
				}
			});
		},
		[loadedThreads, loadedInbox, link, ports.nextId, postCache],
	);

	const staleNotice =
		loadedPage?.staleMessage !== undefined && selectedThreadId !== null
			? { message: loadedPage.staleMessage, onRetry: () => selectThread(selectedThreadId) }
			: undefined;
	const threadPosts =
		postPage && 'posts' in postPage
			? { kind: 'loaded' as const, value: postPage.posts, staleNotice }
			: postPage;

	const replyOnBoard = useCallback(
		(target: BoardReplyTarget): void => {
			compose?.openComposer({
				target: {
					kind: 'boardThread',
					workspaceId: target.workspaceId,
					workspaceLabel: target.workspaceName,
					threadId: target.threadId,
					threadLabel: target.threadTitle,
				},
				availableThreads: loadedThreads
					.filter(
						(thread) => thread.workspaceId === target.workspaceId && thread.state === 'active',
					)
					.map((thread) => ({ threadId: thread.threadId, threadLabel: thread.title })),
			});
		},
		[compose, loadedThreads],
	);

	const nudge = useCallback(
		(target: BoardNudgeTarget): void => {
			compose?.openComposer({
				target: {
					kind: 'directNudge',
					workspaceId: target.workspaceId,
					workspaceLabel: target.workspaceName,
					machineId: target.machineId,
					machineLabel: boardMachineLabel(target.machineId),
					sessionId: target.sessionId,
					recipientLabel: target.recipientLabel,
					sourceThreadId: target.sourceThreadId,
					sourceThreadLabel: target.sourceThreadTitle,
				},
				...(target.liveness === null ? {} : { recipientLiveness: target.liveness }),
			});
		},
		[compose],
	);

	const loadMoreThreads = useCallback((): void => {
		const before = boards.getSnapshot();
		if (before.loadingMoreThreads || before.threads.kind !== 'loaded' || workspaces === null)
			return;
		const cursors = new Map(
			[...before.threadCursors].filter(
				([id]) => filter.workspaceId === null || filter.workspaceId === id,
			),
		);
		if (cursors.size === 0) return;
		boards.publish({ ...before, loadingMoreThreads: true });
		const generation = boardsGenRef.current;
		void loadWorkspaceThreadsPage({ link, workspaces, cursors, nextId: ports.nextId }).then(
			(result): void => {
				if (!mountedRef.current || generation !== boardsGenRef.current) return;
				const current = boards.getSnapshot();
				const names = new Map(
					(currentWorkspacesRef.current.workspaces ?? []).map((workspace) => [
						workspace.workspaceId,
						workspace.name,
					]),
				);
				const nextCursors = new Map(current.threadCursors);
				for (const id of cursors.keys()) nextCursors.delete(id);
				for (const [id, cursor] of result.nextCursors)
					if (names.has(id)) nextCursors.set(id, cursor);
				boards.publish({
					...current,
					loadingMoreThreads: false,
					threadCursors: nextCursors,
					threads:
						result.threads.kind === 'loaded'
							? {
									kind: 'loaded',
									value: mergeLoadedThreads(
										current.threads.kind === 'loaded' ? current.threads.value : [],
										result.threads.value
											.filter((thread) => names.has(thread.workspaceId))
											.map((thread) => ({
												...thread,
												workspaceName: names.get(thread.workspaceId) ?? thread.workspaceName,
											})),
									),
								}
							: current.threads,
					seatedActors: mergeSeatedActors(current.seatedActors, result.seatedActors),
					workspaceFailures: [
						...current.workspaceFailures.filter((failure) => !cursors.has(failure.workspaceId)),
						...result.failedWorkspaces.filter((failure) => names.has(failure.workspaceId)),
					],
				});
			},
		);
	}, [boards, workspaces, filter.workspaceId, link, ports.nextId]);
	const loadMoreInbox = useCallback((): void => {
		const before = boards.getSnapshot();
		if (
			before.loadingMoreInbox ||
			before.inbox.kind !== 'loaded' ||
			before.inboxCursor === null ||
			workspaces === null
		)
			return;
		boards.publish({ ...before, loadingMoreInbox: true });
		const generation = boardsGenRef.current;
		void loadPersonInboxPage({
			link,
			workspaces,
			threads: before.threads.kind === 'loaded' ? before.threads.value : [],
			seatedActors: before.seatedActors,
			cursor: before.inboxCursor,
			nextId: ports.nextId,
		}).then((result): void => {
			if (!mountedRef.current || generation !== boardsGenRef.current) return;
			const current = boards.getSnapshot();
			const ids = new Set(
				(currentWorkspacesRef.current.workspaces ?? []).map((workspace) => workspace.workspaceId),
			);
			boards.publish({
				...current,
				loadingMoreInbox: false,
				inbox:
					result.inbox.kind === 'loaded'
						? {
								kind: 'loaded',
								value: mergeInboxItems(
									current.inbox.kind === 'loaded' ? current.inbox.value : [],
									result.inbox.value.filter((item) => ids.has(item.workspaceId)),
								),
							}
						: current.inbox,
				inboxCursor: result.inbox.kind === 'loaded' ? result.nextCursor : current.inboxCursor,
				inboxFailures:
					result.inbox.kind === 'failed'
						? workspaces.map((workspace) => ({
								workspaceId: workspace.workspaceId,
								workspaceName: workspace.name,
								message: result.inbox.kind === 'failed' ? result.inbox.message : '',
							}))
						: result.failedWorkspaces,
			});
		});
	}, [boards, workspaces, link, ports.nextId]);
	const loadMoreThreadPosts = useCallback((): void => {
		const thread = effectiveThreads.find((candidate) => candidate.threadId === selectedThreadId);
		if (
			!thread ||
			!threadPostsCursor ||
			inFlightPostsLoadMoreSeqRef.current === postsReadSeqRef.current
		)
			return;
		postsReadSeqRef.current += 1;
		const sequence = postsReadSeqRef.current;
		inFlightPostsLoadMoreSeqRef.current = sequence;
		setLoadingMorePosts(true);
		void loadThreadPostsPage({
			link,
			workspaceId: thread.workspaceId,
			threadId: thread.threadId,
			cursor: threadPostsCursor.nextCursor,
			seenKeys: threadPostsCursor.seenKeys,
			nextId: ports.nextId,
		}).then((result): void => {
			if (result.kind === 'failed' && result.refused) postCache.evict(thread);
			if (
				!mountedRef.current ||
				sequence !== postsReadSeqRef.current ||
				selectedThreadRef.current !== thread.threadId
			)
				return;
			inFlightPostsLoadMoreSeqRef.current = null;
			setLoadingMorePosts(false);
			if (result.kind === 'loaded') {
				setPostPage(
					postCache.record(thread, { ...result, lastFetchedCursor: threadPostsCursor.nextCursor }),
				);
			} else if (result.refused) {
				setPostPage(result);
			}
		});
	}, [effectiveThreads, selectedThreadId, threadPostsCursor, link, ports.nextId, postCache]);
	const targetCursors = useMemo(
		() =>
			[...threadCursors].filter(([id]) => filter.workspaceId === null || filter.workspaceId === id),
		[threadCursors, filter.workspaceId],
	);
	const threadsPagination = useMemo(
		(): LoadMorePaginationProps | undefined =>
			threads.kind === 'loaded' && targetCursors.length > 0
				? { hasMore: true, loadingMore: loadingMoreThreads, onLoadMore: loadMoreThreads }
				: undefined,
		[threads.kind, targetCursors, loadingMoreThreads, loadMoreThreads],
	);
	const inboxPagination = useMemo(
		(): LoadMorePaginationProps | undefined =>
			inbox.kind === 'loaded' && inboxCursor !== null
				? { hasMore: true, loadingMore: loadingMoreInbox, onLoadMore: loadMoreInbox }
				: undefined,
		[inbox.kind, inboxCursor, loadingMoreInbox, loadMoreInbox],
	);
	const threadPostsPagination = useMemo(
		(): LoadMorePaginationProps | undefined =>
			threadPostsCursor !== null
				? { hasMore: true, loadingMore: loadingMorePosts, onLoadMore: loadMoreThreadPosts }
				: undefined,
		[threadPostsCursor, loadingMorePosts, loadMoreThreadPosts],
	);

	const active = useContext(AgentBoardsActive);
	const [needsYou, setNeedsYou] = useState(false);
	const unread = useMemo(
		() =>
			new Set(
				(inbox.kind === 'loaded' ? inbox.value : [])
					.filter((item) => !item.read)
					.map((item) => item.threadId),
			),
		[inbox],
	);
	const displayed = useMemo(
		() =>
			needsYou
				? effectiveThreads.filter(
						(thread) => thread.state === 'active' && unread.has(thread.threadId),
					)
				: effectiveThreads,
		[needsYou, effectiveThreads, unread],
	);
	const visible = filterBoardThreads(displayed, filter).filter(
		(thread) => thread.state === 'active' || thread.threadId === selectedThreadId,
	);
	const items = visible.map((thread) => ({
		itemKind: 'thread',
		itemId: thread.threadId,
		title: thread.title,
	}));
	const agentFilter: AgentSetFilter | null = needsYou
		? {
				label: 'Needs you',
				reset: () => {
					setNeedsYou(false);
					setFilter(allBoardsFilter);
				},
			}
		: null;
	const liveAgents = useMemo(() => liveAgentsOf(loadedThreads), [loadedThreads]);
	function openBoardThread(threadId: string): void {
		if (needsYou && !displayed.some((thread) => thread.threadId === threadId)) setNeedsYou(false);
		if (!filterBoardThreads(loadedThreads, filter).some((thread) => thread.threadId === threadId))
			setFilter(allBoardsFilter);
		selectThread(threadId);
	}
	useAgentLocation(
		active
			? {
					page: 'workspaces',
					selection: items.find((item) => item.itemId === selectedThreadId) ?? null,
					visibleItems: [
						...items,
						...(workspaces ?? [])
							.filter((item) => !filter.workspaceId || item.workspaceId === filter.workspaceId)
							.map((item) => ({
								itemKind: 'workspace',
								itemId: item.workspaceId,
								title: item.name,
							})),
					],
					listFilter: {
						filterId: 'threads',
						label: agentFilter?.label ?? (filter.myInboxOnly ? '@Mentions' : 'Inbox'),
					},
					availableCardKinds: ['createWorkspace'],
					knownThreads: loadedThreads.map(({ threadId, workspaceId, title, state }) => ({
						threadId,
						workspaceId,
						title,
						state,
					})),
					knownLiveAgents: liveAgents.map(
						({ actorId, workspaceId, displayName, machineId, liveness }) => ({
							actorId,
							workspaceId,
							displayName,
							machineId,
							liveness,
						}),
					),
					boardThreads: loadedThreads,
					unreadThreadIds: unread,
					liveAgents,
					onSelectBoardThread: openBoardThread,
					...(compose === null ? {} : { onReplyOnBoard: replyOnBoard, onNudgeAgent: nudge }),
					onViewAction: (action) => {
						if ('itemId' in action && action.itemKind === 'thread') openBoardThread(action.itemId);
						if ('itemId' in action && action.itemKind === 'live-agent') {
							const agent = liveAgents.find((candidate) => candidate.actorId === action.itemId);
							if (agent) nudge(composerNudgeTarget(agent));
						}
						if (action.kind === 'set-filter' && action.filterId === 'threads') {
							const value = action.value.toLowerCase().replaceAll(' ', '-');
							if (value === 'needs-you' || value === 'all') {
								setFilter(allBoardsFilter);
								setNeedsYou(value === 'needs-you');
							}
						}
					},
				}
			: null,
	);
	const Panel = active ? ActiveBoardsPanel : BoardsInboxPanel;
	const panelWorkspaces = useMemo(
		() =>
			(workspaces ?? []).map((workspace) => ({ id: workspace.workspaceId, name: workspace.name })),
		[workspaces],
	);
	const threadsProp = useMemo(
		(): typeof threads =>
			threads.kind === 'loaded' ? { kind: 'loaded', value: displayed } : threads,
		[threads, displayed],
	);
	const handleFilterChange = useCallback((next: BoardsInboxFilter): void => {
		setNeedsYou(false);
		setFilter(next);
	}, []);
	return (
		<Panel
			workspaces={panelWorkspaces}
			inbox={enrichedInbox}
			inboxFailures={inboxFailures}
			workspaceFailures={workspaceFailures}
			threads={threadsProp}
			threadsPagination={threadsPagination}
			inboxPagination={inboxPagination}
			threadPostsPagination={threadPostsPagination}
			{...(agentFilter
				? { agentFilterLabel: agentFilter.label, onResetAgentFilter: agentFilter.reset }
				: {})}
			filter={filter}
			onFilterChange={handleFilterChange}
			selectedThreadId={selectedThreadId}
			onSelectThread={selectThread}
			onPrefetchComposer={prefetchFloatingComposer}
			threadPosts={threadPosts}
			paneSplit={paneSplit}
			onPaneSplitChange={changePaneSplit}
			{...(compose === null ? {} : { onReplyOnBoard: replyOnBoard, onNudge: nudge })}
		/>
	);
}
