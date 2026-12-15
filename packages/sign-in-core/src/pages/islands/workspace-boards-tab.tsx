import {
	allBoardsFilter,
	boardMachineLabel,
	seatedAgentsOf,
	filterBoardThreads,
	type BoardsInboxPanelProps,
	BoardsInboxPanel,
	type BoardInboxItemView,
	type BoardLoadable,
	type BoardNudgeTarget,
	type BoardPostView,
	type BoardReplyTarget,
	type BoardsInboxFilter,
	type BoardThreadView,
	type BoardWorkspaceFailure,
} from '@agent-collaboration/switchboard-auth-ui/boards';
import {
	composerNudgeTarget,
	type ComposerLiveAgentItem,
} from '@agent-collaboration/switchboard-auth-ui/registry';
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
	type ReactElement,
} from 'react';

import { useAgentSurfaceWorkbenchSlots } from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';
import {
	AgentBoardsActive,
	useAgentLocation,
	type AgentSetFilter,
} from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import {
	loadPersonInbox,
	loadThreadPosts,
	loadWorkspaceThreads,
	type BoardWorkspace,
} from '#sign-in-core/pages/islands/boards-inbox-calls';
import {
	browserLocalStorage,
	useComposeNudge,
} from '#sign-in-core/pages/islands/live-compose-nudge';
import {
	createOrganizationAdminLink,
	type OrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import { noSnapshot, createIslandStore, usePublishedValue } from './island-subscriptions';
import { usePersonLinkStore } from './person-link-store';
function ActiveBoardsPanel(props: BoardsInboxPanelProps): ReactElement {
	const slots = useAgentSurfaceWorkbenchSlots();
	return <BoardsInboxPanel {...props} {...slots} />;
}

function liveAgentsOf(threads: readonly BoardThreadView[]): readonly ComposerLiveAgentItem[] {
	const agents = new Map<string, ComposerLiveAgentItem>();
	for (const thread of threads) {
		for (const agent of seatedAgentsOf(thread)) {
			if (agents.has(agent.actorId)) continue;
			const { actorId, displayName, machineId, sessionId, liveness } = agent;
			agents.set(actorId, {
				actorId,
				displayName,
				machineId,
				sessionId,
				liveness,
				workspaceId: thread.workspaceId,
				workspaceName: thread.workspaceName,
				machineLabel: boardMachineLabel(machineId),
				sourceThreadId: thread.threadId,
				sourceThreadTitle: thread.title,
			});
		}
	}
	return [...agents.values()];
}

const NO_THREADS: readonly BoardThreadView[] = [];
const LOADING = { kind: 'loading' } as const;

/**
 * The Workspaces Boards & Inbox tab: reads the person's inbox and every listed workspace's threads
 * over the organization's link, and opens the shell's composer for Reply on Board and Nudge. It never
 * writes: a post or nudge leaves only when the person presses Send in the composer.
 */
export function WorkspaceBoardsTab(props: {
	readonly organizationId: OrganizationId;
	/** The workspaces the Manage listing showed; null until that listing loaded. */
	readonly workspaces: readonly BoardWorkspace[] | null;
	readonly ports: PersonLinkCallPorts;
}): ReactElement {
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
		}>({ threads: LOADING, workspaceFailures: [], inbox: LOADING, inboxFailures: [] }),
	);
	const [filter, setFilter] = useState<BoardsInboxFilter>(allBoardsFilter);
	const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
	const selectedThreadRef = useRef<string | null>(null);
	// Every posts read (a selection or a confirmed post's refresh) takes the next number; only the
	// newest read may land, so an older answer finishing late never replaces a newer one.
	const postsReadSeqRef = useRef(0);
	const [threadPosts, setThreadPosts] = useState<BoardLoadable<readonly BoardPostView[]> | null>(
		null,
	);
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

	const subscribeLink = useCallback(
		() => (): void => {
			postsReadSeqRef.current += 1;
			refreshedOperationIdRef.current = null;
			if (!shared) link.close();
		},
		[link, shared],
	);

	useSyncExternalStore(subscribeLink, noSnapshot, noSnapshot);
	const subscribeBoards = useCallback(
		(notify: () => void) => {
			const unsubscribe = boards.subscribe(notify);
			if (workspaces === null) return unsubscribe;
			// A re-listing keeps the last answer shown until its own answer replaces it.
			let current = true;
			void (async (): Promise<void> => {
				const listed = await loadWorkspaceThreads({ link, workspaces, nextId: ports.nextId });
				if (!current) return;
				boards.publish({
					...boards.getSnapshot(),
					threads: listed.threads,
					workspaceFailures: listed.failedWorkspaces,
				});
				const loadedInbox = await loadPersonInbox({
					link,
					workspaces,
					threads: listed.threads.kind === 'loaded' ? listed.threads.value : [],
					seatedActors: listed.seatedActors,
					nextId: ports.nextId,
				});
				if (current)
					boards.publish({
						...boards.getSnapshot(),
						inbox: loadedInbox.inbox,
						inboxFailures: loadedInbox.failedWorkspaces,
					});
			})();
			return (): void => {
				current = false;
				unsubscribe();
			};
		},
		[boards, link, workspaces, ports.nextId],
	);

	const { threads, inbox, workspaceFailures, inboxFailures } = useSyncExternalStore(
		subscribeBoards,
		boards.getSnapshot,
		boards.getSnapshot,
	);
	const refreshAfterPost = useCallback(
		(post: typeof lastConfirmedBoardPost): void => {
			if (!post || workspaces === null) return;
			const { workspaceId, threadId, operationId } = post;
			if (refreshedOperationIdRef.current === operationId) return;
			refreshedOperationIdRef.current = operationId;
			// Only the latest confirmation's answers land, and posts only while their thread is open.
			const isLatestRefresh = (): boolean => refreshedOperationIdRef.current === operationId;
			if (selectedThreadRef.current === threadId) {
				postsReadSeqRef.current += 1;
				const postsReadSeq = postsReadSeqRef.current;
				void loadThreadPosts({ link, workspaceId, threadId, nextId: ports.nextId }).then(
					(posts): void => {
						if (
							isLatestRefresh() &&
							postsReadSeqRef.current === postsReadSeq &&
							selectedThreadRef.current === threadId
						) {
							setThreadPosts(posts);
						}
					},
				);
			}
			void loadWorkspaceThreads({ link, workspaces, nextId: ports.nextId }).then((listed): void => {
				if (isLatestRefresh())
					boards.publish({
						...boards.getSnapshot(),
						threads: listed.threads,
						workspaceFailures: listed.failedWorkspaces,
					});
			});
		},
		[boards, link, workspaces, ports.nextId],
	);
	usePublishedValue(lastConfirmedBoardPost, refreshAfterPost);

	function changePaneSplit(next: WorkbenchPaneSplit): void {
		setPaneSplit(next);
		layoutStore?.save(next);
	}

	const loadedThreads = threads.kind === 'loaded' ? threads.value : NO_THREADS;

	function selectThread(threadId: string | null): void {
		selectedThreadRef.current = threadId;
		setSelectedThreadId(threadId);
		// A new selection (or none) outdates any posts read still in flight.
		postsReadSeqRef.current += 1;
		const postsReadSeq = postsReadSeqRef.current;
		const thread = loadedThreads.find((candidate) => candidate.threadId === threadId);
		if (thread === undefined) {
			setThreadPosts(null);
			return;
		}
		setThreadPosts(LOADING);
		void loadThreadPosts({
			link,
			workspaceId: thread.workspaceId,
			threadId: thread.threadId,
			nextId: ports.nextId,
		}).then((posts): void => {
			// Only the newest read, for the thread still selected, shows its posts.
			if (
				postsReadSeqRef.current === postsReadSeq &&
				selectedThreadRef.current === thread.threadId
			) {
				setThreadPosts(posts);
			}
		});
	}

	function replyOnBoard(target: BoardReplyTarget): void {
		compose?.openComposer({
			target: {
				kind: 'boardThread',
				workspaceId: target.workspaceId,
				workspaceLabel: target.workspaceName,
				threadId: target.threadId,
				threadLabel: target.threadTitle,
			},
			availableThreads: loadedThreads
				.filter((thread) => thread.workspaceId === target.workspaceId && thread.state === 'active')
				.map((thread) => ({ threadId: thread.threadId, threadLabel: thread.title })),
		});
	}

	function nudge(target: BoardNudgeTarget): void {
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
	}

	const active = useContext(AgentBoardsActive);
	const [needsYou, setNeedsYou] = useState(false);
	const unread = new Set(
		(inbox.kind === 'loaded' ? inbox.value : [])
			.filter((item) => !item.read)
			.map((item) => item.threadId),
	);
	const displayed = needsYou
		? loadedThreads.filter((thread) => thread.state === 'active' && unread.has(thread.threadId))
		: loadedThreads;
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
	return (
		<Panel
			workspaces={(workspaces ?? []).map((workspace) => ({
				id: workspace.workspaceId,
				name: workspace.name,
			}))}
			inbox={inbox}
			inboxFailures={inboxFailures}
			workspaceFailures={workspaceFailures}
			threads={threads.kind === 'loaded' ? { kind: 'loaded', value: displayed } : threads}
			{...(agentFilter
				? { agentFilterLabel: agentFilter.label, onResetAgentFilter: agentFilter.reset }
				: {})}
			filter={filter}
			onFilterChange={(next) => {
				setNeedsYou(false);
				setFilter(next);
			}}
			selectedThreadId={selectedThreadId}
			onSelectThread={selectThread}
			threadPosts={threadPosts}
			paneSplit={paneSplit}
			onPaneSplitChange={changePaneSplit}
			{...(compose === null ? {} : { onReplyOnBoard: replyOnBoard, onNudge: nudge })}
		/>
	);
}
