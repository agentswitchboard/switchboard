import {
	WorkbenchShell,
	type WorkbenchDockOverrideMode,
	type WorkbenchPaneSplit,
	type WorkbenchTier,
} from '@agent-collaboration/switchboard-ui/shell';
import type { ReactElement, ReactNode } from 'react';

import { BoardsInboxInspectorPane, type BoardsOverviewCounts } from './boards-inbox-inspector-pane';
import { BoardsInboxListPane, type BoardsWorkspaceOption } from './boards-inbox-list-pane';
import { BoardsInboxReaderPane } from './boards-inbox-reader-pane';
import {
	filterBoardInbox,
	filterBoardThreads,
	seatedAgentsOf,
	seatedMachineIds,
	type BoardInboxItemView,
	type BoardLoadable,
	type BoardNudgeTarget,
	type BoardPostView,
	type BoardReplyTarget,
	type BoardsInboxFilter,
	type BoardThreadView,
} from './boards-inbox-view-model';

export * from './boards-inbox-view-model';
export type { BoardsWorkspaceOption } from './boards-inbox-list-pane';

export interface BoardsInboxPanelProps {
	readonly workspaces: readonly BoardsWorkspaceOption[];
	readonly inbox: BoardLoadable<readonly BoardInboxItemView[]>;
	readonly threads: BoardLoadable<readonly BoardThreadView[]>;
	readonly filter: BoardsInboxFilter;
	readonly onFilterChange: (filter: BoardsInboxFilter) => void;
	readonly selectedThreadId: string | null;
	readonly onSelectThread: (threadId: string | null) => void;
	/** The selected thread's posts; null while no thread is selected. */
	readonly threadPosts: BoardLoadable<readonly BoardPostView[]> | null;
	/** Opens the shell composer on a thread; absent, no Reply on Board button is shown. */
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	/** Opens the shell composer on one agent session; absent, no Nudge button is shown. */
	readonly onNudge?: (target: BoardNudgeTarget) => void;
	/** The Workbench pane widths (controlled when given, e.g. restored from browser storage). */
	readonly paneSplit?: WorkbenchPaneSplit;
	readonly onPaneSplitChange?: (next: WorkbenchPaneSplit) => void;
	/** Rendered at the top of the reader column only (the agent surface's island seam). */
	readonly paneSlot?: ReactNode;
	/** Replaces the inspector while present (the docked agent surface's seam). */
	readonly dockOverrideSlot?: ReactNode;
	/** Whether the docked override is open or folded to a strip (default `open`). */
	readonly dockOverrideMode?: WorkbenchDockOverrideMode;
	/** Fixes the Workbench tier (demo and test simulation); omitted, the viewport decides. */
	readonly forcedTier?: WorkbenchTier;
}

function countBoardsOverview(props: {
	readonly workspaceCount: number;
	readonly visibleThreads: readonly BoardThreadView[];
	readonly inboxItems: readonly BoardInboxItemView[];
}): BoardsOverviewCounts {
	const liveAgents = new Set<string>();
	for (const thread of props.visibleThreads) {
		for (const agent of seatedAgentsOf(thread)) {
			if (agent.liveness === 'active') liveAgents.add(agent.actorId);
		}
	}
	return {
		workspaceCount: props.workspaceCount,
		activeThreadCount: props.visibleThreads.filter((thread) => thread.state === 'active').length,
		unreadInboxCount: props.inboxItems.filter((item) => !item.read).length,
		liveAgentCount: liveAgents.size,
	};
}

/**
 * The Workspaces Boards & Inbox Workbench: the posts naming the person (My Inbox) and the
 * workspace threads on the left, the selected thread's posts in the middle, and its seated agents
 * on the right, filtered by workspace and by Mac (D7). Reply on Board and Nudge hand a target to
 * the caller, which opens the shell's composer; nothing here ever sends.
 */
export function BoardsInboxPanel(props: BoardsInboxPanelProps): ReactElement {
	const { filter, onReplyOnBoard, onNudge } = props;
	const threads = props.threads.kind === 'loaded' ? props.threads.value : [];
	const inboxItems = props.inbox.kind === 'loaded' ? props.inbox.value : [];
	const visibleThreads = filterBoardThreads(threads, filter);
	const visibleInboxItems = filterBoardInbox(inboxItems, threads, filter);
	// The selection as the filters show it: a Mac filter also narrows its seated agents (D7).
	const selectedThread = visibleThreads.find(
		(thread) => thread.threadId === props.selectedThreadId,
	);
	const attentionThreadIds = new Set(
		inboxItems.filter((item) => !item.read).map((item) => item.threadId),
	);
	const postIdsNamingPerson = new Set(inboxItems.map((item) => item.postId));

	return (
		<div data-sb-view="boards-inbox" data-surface="workbench" className="flex min-w-0 flex-col">
			<WorkbenchShell
				list={
					<BoardsInboxListPane
						workspaces={props.workspaces}
						machines={seatedMachineIds(threads)}
						inbox={props.inbox}
						visibleInboxItems={visibleInboxItems}
						threads={props.threads}
						visibleThreads={visibleThreads}
						attentionThreadIds={attentionThreadIds}
						filter={filter}
						onFilterChange={props.onFilterChange}
						selectedThreadId={props.selectedThreadId}
						onSelectThread={props.onSelectThread}
						{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
						{...(onNudge === undefined ? {} : { onNudge })}
					/>
				}
				reader={
					<BoardsInboxReaderPane
						thread={selectedThread}
						posts={props.threadPosts}
						postIdsNamingPerson={postIdsNamingPerson}
						{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
					/>
				}
				inspector={
					<BoardsInboxInspectorPane
						thread={selectedThread}
						overview={countBoardsOverview({
							workspaceCount: props.workspaces.length,
							visibleThreads,
							inboxItems,
						})}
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
