import {
	WorkbenchShell,
	type WorkbenchDockOverrideMode,
	type WorkbenchPaneSplit,
	type WorkbenchTier,
} from '@agent-collaboration/switchboard-ui/shell';
import type { ReactElement, ReactNode } from 'react';

import { BoardsInboxInspectorPane } from './boards-inbox-inspector-pane';
import { BoardsInboxListPane, type BoardsWorkspaceOption } from './boards-inbox-list-pane';
import { BoardsInboxReaderPane } from './boards-inbox-reader-pane';
import {
	boardMacsFromSeatedAgents,
	connectedMachineIdSet,
	filterBoardInbox,
	filterBoardThreads,
	type BoardInboxItemView,
	type BoardLinkedApprovalView,
	type BoardLoadable,
	type BoardNudgeTarget,
	type BoardOnlineMacView,
	type BoardPostView,
	type BoardReplyTarget,
	type BoardsInboxFilter,
	type BoardThreadView,
	type BoardWorkspaceFailure,
} from './boards-inbox-view-model';
import type { LoadMorePaginationProps } from './load-more-pagination';

export * from './boards-inbox-view-model';
export type { BoardsWorkspaceOption } from './boards-inbox-list-pane';
export type { LoadMorePaginationProps } from './load-more-pagination';

export interface BoardsInboxPanelProps {
	readonly workspaces: readonly BoardsWorkspaceOption[];
	readonly inbox: BoardLoadable<readonly BoardInboxItemView[]>;
	readonly threads: BoardLoadable<readonly BoardThreadView[]>;
	/** On-demand pagination for the thread list. Omit when all threads are loaded. */
	readonly threadsPagination?: LoadMorePaginationProps | undefined;
	/** On-demand pagination for @Mentions. Omit when all items are loaded. */
	readonly inboxPagination?: LoadMorePaginationProps | undefined;
	readonly workspaceFailures?: readonly BoardWorkspaceFailure[];
	readonly inboxFailures?: readonly BoardWorkspaceFailure[];
	readonly filter: BoardsInboxFilter;
	readonly onFilterChange: (filter: BoardsInboxFilter) => void;
	readonly selectedThreadId: string | null;
	readonly onSelectThread: (threadId: string | null) => void;
	/** The selected thread's posts; null while no thread is selected. */
	readonly threadPosts: BoardLoadable<readonly BoardPostView[]> | null;
	/**
	 * Keep threadPosts.value oldest first across pages (ascending order). The opening
	 * brief stays at index zero and onLoadMore appends newer replies at the end.
	 */
	readonly threadPostsPagination?: LoadMorePaginationProps | undefined;
	/** Warms the composer on intent, without opening or altering a draft. */
	readonly onPrefetchComposer?: (() => void) | undefined;
	/** Opens the shell composer on a thread; absent, no Reply on Board button is shown. */
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	/** Opens the shell composer on one agent session; absent, no Nudge button is shown. */
	readonly onNudge?: (target: BoardNudgeTarget) => void;
	/** The Workbench pane widths (controlled when given, e.g. restored from browser storage). */
	readonly paneSplit?: WorkbenchPaneSplit;
	readonly onPaneSplitChange?: (next: WorkbenchPaneSplit) => void;
	/** Rendered at the top of the reader column only (the agent surface's island seam). */
	readonly paneSlot?: ReactNode;
	/** Rendered at the bottom of the reader column (e.g. desktop docked composer island). */
	readonly bottomPaneSlot?: ReactNode;
	/** Viewer's person ID for highlighting self-authored posts in the thread timeline. */
	readonly viewerPersonId?: string | undefined;
	/** Viewer's display name for highlighting self-authored posts in standalone stories. */
	readonly viewerDisplayName?: string | undefined;
	/** Replaces the inspector while present (the docked agent surface's seam). */
	readonly dockOverrideSlot?: ReactNode;
	/** Whether the docked override is open or folded to a strip (default `open`). */
	readonly dockOverrideMode?: WorkbenchDockOverrideMode;
	/** Fixes the Workbench tier (demo and test simulation); omitted, the viewport decides. */
	readonly forcedTier?: WorkbenchTier;
	/** Approvals linked to the Boards, in the inspector; absent, it says none wait. */
	readonly linkedApprovals?: readonly BoardLinkedApprovalView[];
	readonly machineLabels?: ReadonlyMap<string, string>;
	/** The inspector's Macs; absent, the Macs seating an agent on a listed thread. */
	readonly onlineMacs?: readonly BoardOnlineMacView[];
	readonly connectedMachineIds?: ReadonlySet<string>;
	/**
	 * What the agent set the list's filter to (for example `Needs you`), shown in place of the
	 * segment bar with Reset; null or absent while the person chose the view.
	 */
	readonly agentFilterLabel?: string | null;
	readonly onResetAgentFilter?: () => void;
	/**
	 * The current time; given, the reader shows a post from the last week relative to it (`18m
	 * ago`); absent, as its date and time.
	 */
	readonly nowMs?: number;
}

/**
 * The Workspaces Boards & Inbox Workbench: the threads grouped by workspace (or the posts naming
 * the person on @Mentions) on the left, the selected thread's posts in the middle, and its seated
 * agents, the linked approvals and the Macs on the right. The page's filter still narrows by
 * workspace and by Mac (D7). Reply on Board and Nudge hand a target to the caller, which opens
 * the shell's composer; nothing here ever sends.
 */
export function BoardsInboxPanel(props: BoardsInboxPanelProps): ReactElement {
	const { filter, onReplyOnBoard, onNudge, onResetAgentFilter } = props;
	const threads = props.threads.kind === 'loaded' ? props.threads.value : [];
	const inboxItems = props.inbox.kind === 'loaded' ? props.inbox.value : [];
	const visibleThreads = filterBoardThreads(threads, filter);
	const visibleInboxItems = filterBoardInbox(inboxItems, threads, filter);
	const inWorkspace = (failure: BoardWorkspaceFailure): boolean =>
		filter.workspaceId === null || failure.workspaceId === filter.workspaceId;
	const visibleWorkspaceFailures = (props.workspaceFailures ?? []).filter(inWorkspace);
	const visibleInboxFailures = (props.inboxFailures ?? []).filter(inWorkspace);
	// The selection as the filters show it: a Mac filter also narrows its seated agents (D7).
	const selectedThread = visibleThreads.find(
		(thread) => thread.threadId === props.selectedThreadId,
	);
	const attentionThreadIds = new Set(
		inboxItems.filter((item) => !item.read).map((item) => item.threadId),
	);
	const postIdsNamingPerson = new Set(inboxItems.map((item) => item.postId));
	// The Macs the page names (`Mac Studio`), so posts and seated agents use those names.
	const connectedMachineIds = props.connectedMachineIds ?? connectedMachineIdSet(props.onlineMacs);
	const machineLabels = new Map((props.onlineMacs ?? []).map((mac) => [mac.id, mac.label]));
	for (const [id, label] of props.machineLabels ?? []) machineLabels.set(id, label);

	return (
		<div
			data-sb-view="boards-inbox"
			data-surface="workbench"
			className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
		>
			<WorkbenchShell
				list={
					<BoardsInboxListPane
						connectedMachineIds={connectedMachineIds}
						onPrefetchComposer={props.onPrefetchComposer}
						inbox={props.inbox}
						inboxPagination={props.inboxPagination}
						visibleInboxItems={visibleInboxItems}
						visibleInboxFailures={visibleInboxFailures}
						threads={props.threads}
						threadsPagination={props.threadsPagination}
						visibleThreads={visibleThreads}
						visibleWorkspaceFailures={visibleWorkspaceFailures}
						attentionThreadIds={attentionThreadIds}
						filter={filter}
						onFilterChange={props.onFilterChange}
						selectedThreadId={props.selectedThreadId}
						onSelectThread={props.onSelectThread}
						agentFilterLabel={props.agentFilterLabel ?? null}
						{...(onResetAgentFilter === undefined ? {} : { onResetAgentFilter })}
						{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
						{...(onNudge === undefined ? {} : { onNudge })}
					/>
				}
				renderReader={({ inspectorToggle, backButton }): ReactNode => (
					<BoardsInboxReaderPane
						connectedMachineIds={connectedMachineIds}
						onPrefetchComposer={props.onPrefetchComposer}
						thread={selectedThread}
						posts={props.threadPosts}
						postsPagination={props.threadPostsPagination}
						postIdsNamingPerson={postIdsNamingPerson}
						backButton={backButton}
						inspectorToggle={inspectorToggle}
						machineLabels={machineLabels}
						{...(props.viewerPersonId === undefined
							? {}
							: { viewerPersonId: props.viewerPersonId })}
						{...(props.viewerDisplayName === undefined
							? {}
							: { viewerDisplayName: props.viewerDisplayName })}
						{...(props.nowMs === undefined ? {} : { nowMs: props.nowMs })}
						{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
						{...(onNudge === undefined ? {} : { onNudge })}
					/>
				)}
				inspector={
					<BoardsInboxInspectorPane
						connectedMachineIds={connectedMachineIds}
						onPrefetchComposer={props.onPrefetchComposer}
						thread={selectedThread}
						linkedApprovals={props.linkedApprovals ?? []}
						nowMs={props.nowMs}
						macs={props.onlineMacs ?? boardMacsFromSeatedAgents(threads)}
						machineLabels={machineLabels}
						{...(onNudge === undefined ? {} : { onNudge })}
					/>
				}
				hasSelection={selectedThread !== undefined}
				onBackToList={(): void => {
					props.onSelectThread(null);
				}}
				listLabel="Threads"
				inspectorLabel="Details"
				{...(props.paneSplit === undefined ? {} : { paneSplit: props.paneSplit })}
				{...(props.onPaneSplitChange === undefined
					? {}
					: { onPaneSplitChange: props.onPaneSplitChange })}
				{...(props.paneSlot === undefined ? {} : { paneSlot: props.paneSlot })}
				{...(props.bottomPaneSlot === undefined ? {} : { bottomPaneSlot: props.bottomPaneSlot })}
				{...(props.dockOverrideSlot === undefined
					? {}
					: { dockOverrideSlot: props.dockOverrideSlot })}
				{...(props.dockOverrideMode === undefined
					? {}
					: { dockOverrideMode: props.dockOverrideMode })}
				{...(props.forcedTier === undefined ? {} : { forcedTier: props.forcedTier })}
			/>
		</div>
	);
}
