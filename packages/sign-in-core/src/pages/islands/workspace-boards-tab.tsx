import {
	allBoardsFilter,
	boardMachineLabel,
	boardMachinesById,
	boardMacsFromCentralMachines,
	connectedCentralMachineIds,
	effectiveSeatedAgentLiveness,
	seatedAgentsOf,
	filterBoardThreads,
	type BoardsInboxPanelProps,
	BoardsInboxPanel,
	type BoardInboxItemView,
	type BoardNudgeTarget,
	type BoardReplyTarget,
	type BoardsInboxFilter,
	type BoardThreadView,
	type LoadMorePaginationProps,
} from '@agent-collaboration/switchboard-auth-ui/boards';
import { prefetchMarkdownText } from '@agent-collaboration/switchboard-auth-ui/markdown-text';
import {
	createWorkbenchLayoutStore,
	defaultWorkbenchPaneSplit,
	useWorkbenchTier,
	type WorkbenchLayoutStore,
	type WorkbenchPaneSplit,
} from '@agent-collaboration/switchboard-ui/shell';
import { useQueries, useQuery } from '@tanstack/react-query';
import {
	useState,
	useRef,
	useCallback,
	useSyncExternalStore,
	useContext,
	useMemo,
	type ReactElement,
} from 'react';

import { useAgentSurfaceWorkbenchSlots } from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';
import {
	AgentBoardsActive,
	useAgentLocation,
	type AgentSetFilter,
} from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import {
	mergeLoadedThreads,
	type BoardWorkspace,
} from '#sign-in-core/pages/islands/boards-inbox-calls';
import {
	browserLocalStorage,
	prefetchFloatingComposer,
	useComposeNudge,
} from '#sign-in-core/pages/islands/live-compose-nudge';
import { type PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import { usePublishedValue, useMountedRef } from './island-subscriptions';
import { boardsDirectoryFailureMessage } from './live-sync/boards-directory-failure-message';
import { centralQueryKey } from './person-link-query-factories';
import {
	createPersonLinkStore,
	usePersonLinkStore,
	type PersonLinkStore,
} from './person-link-store';
import { loadBoardOrganizationMachines } from './person-machines-calls';
import { liveAgentsOf } from './workspace-board-live-agents';
import {
	boardFailure,
	combineWorkspaceThreads,
	createBoardQueries,
	visibleInbox,
} from './workspace-boards-query-helpers';

function ActiveBoardsPanel(props: BoardsInboxPanelProps): ReactElement {
	const slots = useAgentSurfaceWorkbenchSlots();
	return <BoardsInboxPanel {...props} {...slots} />;
}

const NO_THREADS: readonly BoardThreadView[] = [];
const NO_INBOX: readonly BoardInboxItemView[] = [];
const NO_FAILURES: readonly never[] = [];
const LOADING = { kind: 'loading' } as const;

interface WorkspaceBoardsTabProps {
	readonly organizationId: OrganizationId;
	/** The signed-in viewer's person ID, for identifying own posts in the thread timeline. */
	readonly viewerPersonId?: string;
	/** The workspaces the Manage listing showed; null until that listing loaded. */
	readonly workspaces: readonly BoardWorkspace[] | null;
	/** Visible directory refusal or initial load failure to display instead of an empty list. */
	readonly directoryFailure?: string | null;
	readonly ports: PersonLinkCallPorts;
}

function usePagination(
	hasMore: boolean,
	load: () => Promise<void>,
	selection = '',
): LoadMorePaginationProps | undefined {
	const pending = useRef<string | null>(null);
	const [loading, setLoading] = useState<string | null>(null);
	return useMemo(
		() =>
			hasMore
				? {
						hasMore: true,
						loadingMore: loading === selection,
						onLoadMore: () => {
							if (pending.current === selection) return;
							pending.current = selection;
							setLoading(selection);
							void load().finally(() => {
								if (pending.current !== selection) return;
								pending.current = null;
								setLoading(null);
							});
						},
					}
				: undefined,
		[hasMore, load, loading, selection],
	);
}

/**
 * The Workspaces Boards & Inbox tab: reads the person's inbox and every listed workspace's threads
 * over the organization's link, and opens the shell's composer for Reply on Board and Nudge. It never
 * writes: a post or nudge leaves only when the person presses Send in the composer.
 */
export function WorkspaceBoardsTab(props: WorkspaceBoardsTabProps): ReactElement {
	const shared = usePersonLinkStore();
	const key = shared
		? `${String(shared.getSnapshot().sessionGeneration)}:${props.organizationId}`
		: props.organizationId;
	return <OrganizationBoards key={key} {...props} />;
}

function OrganizationBoards(props: WorkspaceBoardsTabProps): ReactElement | null {
	const { organizationId, ports } = props;
	const shared = usePersonLinkStore();

	const connection = useMemo(
		() => shared ?? createPersonLinkStore({ organizationId, ports }),
		[shared, organizationId, ports],
	);
	const subscribeLink = useCallback(
		(notify: () => void) => {
			const unsubscribe = connection.subscribe(notify);
			return (): void => {
				unsubscribe();
				if (!shared) connection.close();
			};
		},
		[connection, shared],
	);
	// Clearing Query cancels reads silently. Withdraw the reader on session loss
	// even when no query result will arrive to replace its last rendered posts.
	const active = useSyncExternalStore(subscribeLink, connection.isActive, connection.isActive);
	return active ? <ConnectedBoards {...props} connection={connection} /> : null;
}

function ConnectedBoards(
	props: WorkspaceBoardsTabProps & { readonly connection: PersonLinkStore },
): ReactElement {
	const { organizationId, workspaces, ports, connection } = props;
	const mounted = useMountedRef();
	const { queryClient } = connection;
	const queries = useMemo(
		() => createBoardQueries(connection, ports.nextId),
		[connection, ports.nextId],
	);
	const [filter, setFilter] = useState<BoardsInboxFilter>(allBoardsFilter);
	const [selection, setSelection] = useState<Pick<
		BoardThreadView,
		'threadId' | 'workspaceId'
	> | null>(null);
	const selectedThreadId = selection?.threadId ?? null;
	const selectedThreadRef = useRef<string | null>(null);
	const sequence = useRef(0);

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

	const workspaceRefreshOpRef = useRef(new Map<string, string>());

	const { threads, workspaceFailures, seatedActors, cursors, settled } = useQueries(
		{
			queries: (workspaces ?? []).map(queries.threads),
			combine: (results) => combineWorkspaceThreads(workspaces, results),
		},
		queryClient,
	);
	const loadedThreads = threads.kind === 'loaded' ? threads.value : NO_THREADS;
	const inboxInput = useMemo(
		() => ({ workspaces: workspaces ?? [], threads: loadedThreads, seatedActors }),
		[workspaces, loadedThreads, seatedActors],
	);
	const { data, error } = useQuery(
		{ ...queries.inbox(inboxInput), enabled: workspaces !== null },
		queryClient,
	);
	const { inbox, inboxFailures, inboxCursor } = useMemo(
		() => visibleInbox(workspaces, loadedThreads, seatedActors, { data, error }),
		[workspaces, loadedThreads, seatedActors, data, error],
	);
	const loadedInbox = inbox.kind === 'loaded' ? inbox.value : NO_INBOX;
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

	// Authority loss evicts the directory and inbox before the post refusal settles.
	// Keep only the selected key during that reload so its observer receives the refusal.
	const selectedThread =
		selection &&
		workspaces?.some((workspace) => workspace.workspaceId === selection.workspaceId) &&
		(threads.kind === 'failed' ||
			!settled ||
			inbox.kind === 'loading' ||
			effectiveThreads.some(
				(thread) =>
					thread.threadId === selection.threadId && thread.workspaceId === selection.workspaceId,
			))
			? selection
			: undefined;
	const {
		data: posts,
		error: postsError,
		refetch,
	} = useQuery(queries.posts(selectedThread), queryClient);
	const threadPosts = useMemo((): BoardsInboxPanelProps['threadPosts'] => {
		if (!selectedThreadId) return null;

		if (!posts) return postsError ? boardFailure(postsError) : LOADING;
		return {
			kind: 'loaded',
			value: posts.posts,
			staleNotice: posts.staleMessage
				? {
						message: posts.staleMessage,
						onRetry: () => {
							if (selectedThread) queries.clearPostsRefusal(selectedThread);
							void refetch();
						},
					}
				: undefined,
		};
	}, [selectedThreadId, posts, postsError, refetch, queries, selectedThread]);

	const selectThread = useCallback(
		(threadId: string | null): void => {
			selectedThreadRef.current = threadId;
			sequence.current += 1;
			const selected =
				loadedThreads.find((thread) => thread.threadId === threadId) ??
				loadedInbox.find((item) => item.threadId === threadId);
			if (selected) queries.clearPostsRefusal(selected);
			setSelection(
				selected ? { threadId: selected.threadId, workspaceId: selected.workspaceId } : null,
			);

			if (threadId) {
				prefetchMarkdownText();
				prefetchFloatingComposer();
			}
		},
		[loadedThreads, loadedInbox, queries],
	);

	const updatePosts = useCallback(
		async (mode: 'more' | 'confirmation'): Promise<void> => {
			if (!selectedThread) return;
			const currentSequence = ++sequence.current;
			const current = (): boolean => mounted.current && sequence.current === currentSequence;
			await queries.updatePosts(selectedThread, mode, current);
		},
		[queries, selectedThread, mounted],
	);

	const refreshAfterPost = useCallback(
		(post: typeof lastConfirmedBoardPost): void => {
			if (!post || !workspaces || refreshedOperationIdRef.current === post.operationId) return;
			refreshedOperationIdRef.current = post.operationId;
			workspaceRefreshOpRef.current.set(post.workspaceId, post.operationId);
			if (selectedThreadRef.current === post.threadId) void updatePosts('confirmation');
			const workspace = workspaces.find((item) => item.workspaceId === post.workspaceId);
			if (workspace)
				void queries.updateThreads(
					workspace,
					() =>
						mounted.current &&
						workspaceRefreshOpRef.current.get(workspace.workspaceId) === post.operationId,
				);
		},
		[workspaces, queries, mounted, updatePosts],
	);
	usePublishedValue(lastConfirmedBoardPost, refreshAfterPost);

	const targetCursors = useMemo(
		() =>
			cursors.filter(
				([workspace]) =>
					filter.workspaceId === null || filter.workspaceId === workspace.workspaceId,
			),
		[cursors, filter.workspaceId],
	);
	const loadMoreThreads = useCallback(async (): Promise<void> => {
		await Promise.all(
			targetCursors.map(([workspace, cursor]) =>
				queries.updateThreads(workspace, () => mounted.current, cursor),
			),
		);
	}, [targetCursors, queries, mounted]);
	const loadMoreInbox = useCallback(async (): Promise<void> => {
		if (inboxCursor) await queries.moreInbox(inboxInput, inboxCursor);
	}, [inboxInput, inboxCursor, queries]);
	const loadMoreThreadPosts = useCallback(() => updatePosts('more'), [updatePosts]);
	const threadsPagination = usePagination(targetCursors.length > 0, loadMoreThreads);
	const inboxPagination = usePagination(inboxCursor !== null, loadMoreInbox);
	const threadPostsPagination = usePagination(
		!!posts?.nextCursor,
		loadMoreThreadPosts,
		selectedThreadId ?? '',
	);
	const changePaneSplit = useCallback(
		(next: WorkbenchPaneSplit): void => {
			setPaneSplit(next);
			layoutStore?.save(next);
		},
		[layoutStore],
	);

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

	const active = useContext(AgentBoardsActive);
	const phone = useWorkbenchTier(undefined) === 'phone';
	const setBottomSlot = compose?.setBottomSlot;
	const bottomPaneSlot = useMemo(
		() =>
			active && !phone && setBottomSlot !== undefined ? (
				<div ref={setBottomSlot} data-boards-compose-slot="" className="empty:hidden" />
			) : undefined,
		[active, phone, setBottomSlot],
	);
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
	const needsMachines =
		workspaces !== null &&
		(loadedThreads.some((thread) => seatedAgentsOf(thread).length > 0) ||
			loadedInbox.some((item) => item.author.kind === 'agentSession'));
	const machinesQuery = useQuery(
		{
			queryKey: centralQueryKey(
				connection.getSnapshot().sessionGeneration,
				organizationId,
				'listOrganizationMachines',
				{ shape: 'boards-presence' },
			),
			enabled: needsMachines && active,
			refetchInterval: active ? 15_000 : false,
			refetchIntervalInBackground: false,
			retry: false,
			networkMode: 'always',
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
			staleTime: 15_000,
			gcTime: 300_000,
			queryFn: () =>
				loadBoardOrganizationMachines({ link: connection.checked, nextId: ports.nextId }),
		},
		queryClient,
	);
	const machines = needsMachines && !machinesQuery.isError ? machinesQuery.data : undefined;
	const machineLabels = useMemo(
		() =>
			new Map(
				[...boardMachinesById(machines)].map(([id, machine]) => [
					id,
					machine.label.trim() || boardMachineLabel(id),
				]),
			),
		[machines],
	);
	const onlineMacs = useMemo(
		() => boardMacsFromCentralMachines(displayed, machines),
		[displayed, machines],
	);
	const connectedMachineIds = useMemo(() => connectedCentralMachineIds(machines), [machines]);
	const nudge = useCallback(
		(target: BoardNudgeTarget): void => {
			compose?.openComposer({
				target: {
					kind: 'directNudge',
					workspaceId: target.workspaceId,
					workspaceLabel: target.workspaceName,
					machineId: target.machineId,
					machineLabel: machineLabels.get(target.machineId) ?? boardMachineLabel(target.machineId),
					sessionId: target.sessionId,
					recipientLabel: target.recipientLabel,
					sourceThreadId: target.sourceThreadId,
					sourceThreadLabel: target.sourceThreadTitle,
				},
				...(target.liveness === null
					? {}
					: {
							recipientLiveness: effectiveSeatedAgentLiveness(
								{ machineId: target.machineId, liveness: target.liveness },
								connectedMachineIds,
							),
						}),
			});
		},
		[compose, machineLabels, connectedMachineIds],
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
	const liveAgents = useMemo(
		() => liveAgentsOf(loadedThreads, machineLabels, connectedMachineIds),
		[loadedThreads, machineLabels, connectedMachineIds],
	);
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
					knownMachineLabels: machineLabels,
					connectedMachineIds,
					liveAgents,
					onSelectBoardThread: openBoardThread,
					...(compose === null ? {} : { onReplyOnBoard: replyOnBoard, onNudgeAgent: nudge }),
					onViewAction: (action) => {
						if ('itemId' in action && action.itemKind === 'thread') openBoardThread(action.itemId);
						if ('itemId' in action && action.itemKind === 'live-agent') {
							const agent = liveAgents.find((candidate) => candidate.actorId === action.itemId);
							if (agent) nudge({ ...agent, recipientLabel: agent.displayName });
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
	const directoryFailure =
		typeof props.directoryFailure === 'string' && props.directoryFailure.length > 0
			? boardsDirectoryFailureMessage(props.directoryFailure)
			: null;
	const directoryFailedState = useMemo(
		() =>
			directoryFailure !== null ? ({ kind: 'failed', message: directoryFailure } as const) : null,
		[directoryFailure],
	);
	const threadsProp = useMemo(
		(): typeof threads =>
			directoryFailedState ??
			(threads.kind === 'loaded' ? { kind: 'loaded', value: displayed } : threads),
		[directoryFailedState, threads, displayed],
	);
	const handleFilterChange = useCallback((next: BoardsInboxFilter): void => {
		setNeedsYou(false);
		setFilter(next);
	}, []);
	return (
		<Panel
			onlineMacs={onlineMacs}
			connectedMachineIds={connectedMachineIds}
			machineLabels={machineLabels}
			workspaces={panelWorkspaces}
			inbox={directoryFailedState ?? inbox}
			inboxFailures={directoryFailedState ? NO_FAILURES : inboxFailures}
			workspaceFailures={directoryFailedState ? NO_FAILURES : workspaceFailures}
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
			{...(props.viewerPersonId === undefined ? {} : { viewerPersonId: props.viewerPersonId })}
			{...(bottomPaneSlot === undefined ? {} : { bottomPaneSlot })}
			{...(compose === null ? {} : { onReplyOnBoard: replyOnBoard, onNudge: nudge })}
		/>
	);
}
