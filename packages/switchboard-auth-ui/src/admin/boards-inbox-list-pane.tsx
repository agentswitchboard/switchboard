import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { EntityChip } from '@agent-collaboration/switchboard-ui/ui/entity-chip';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import { Tabs, TabsList, TabsTrigger } from '@agent-collaboration/switchboard-ui/ui/tabs';
import { cn } from 'cn';
import { AtSignIcon, InboxIcon, LayersIcon, MessageSquareIcon, ReplyIcon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

import {
	boardThreadDetailId,
	ThreadStatusBadge,
	FailedRead,
	LoadingRows,
	nudgeTargetOfAuthor,
	PostMarkdown,
	PostTime,
} from './boards-inbox-parts';
import {
	boardThreadsInScope,
	boardThreadStatus,
	effectiveSeatedAgentLiveness,
	formatPartialBoardFailureMessage,
	groupBoardThreadsByWorkspace,
	stripMarkdownPreview,
	type BoardInboxItemView,
	type BoardLoadable,
	type BoardNudgeTarget,
	type BoardReplyTarget,
	type BoardsInboxFilter,
	type BoardThreadScope,
	type BoardThreadView,
	type BoardWorkspaceFailure,
} from './boards-inbox-view-model';
import { LoadMoreFooter, type LoadMorePaginationProps } from './load-more-pagination';

export interface BoardsWorkspaceOption {
	readonly id: string;
	readonly name: string;
}

/** The list's three slices: active threads, posts naming the person, every thread. */
type BoardsListSegment = 'inbox' | 'mentions' | 'all';

function formatSegmentCount(
	count: number,
	loaded: boolean,
	failedPartial: boolean,
	hasMore = false,
): string {
	if (!loaded) return '—';
	if (failedPartial) return count > 0 ? `${String(count)}+` : '—';
	return hasMore ? `${String(count)}+` : String(count);
}

/**
 * The list's recessed segment bar: `Inbox | Mentions | All`, or, while the agent has set the list's
 * filter, what it set, how many threads it leaves, and Reset.
 */
function BoardsSegmentBar(props: {
	readonly segment: BoardsListSegment;
	readonly inboxCountLabel: string;
	readonly mentionsCountLabel: string;
	readonly allCountLabel: string;
	readonly shownCountLabel: string;
	readonly agentFilterLabel: string | null;
	readonly onResetAgentFilter?: () => void;
	readonly onSelectSegment: (segment: BoardsListSegment) => void;
}): ReactElement {
	const { agentFilterLabel, onResetAgentFilter } = props;
	if (agentFilterLabel !== null) {
		return (
			<div
				role="group"
				aria-label="Board view"
				data-boards-agent-filter=""
				className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-wb-border-selected bg-wb-input px-2 py-1 text-xs"
			>
				<span className="min-w-0 truncate font-semibold text-foreground">
					{`${agentFilterLabel} · ${props.shownCountLabel}`}
				</span>
				{onResetAgentFilter === undefined ? (
					<span className="shrink-0 text-primary-text">set by agent</span>
				) : (
					<button
						type="button"
						onClick={onResetAgentFilter}
						className="shrink-0 cursor-pointer rounded-sm text-primary-text outline-none hover:underline transition-opacity duration-100 active:opacity-75 focus-visible:ring-2 focus-visible:ring-ring"
					>
						set by agent · Reset
					</button>
				)}
			</div>
		);
	}
	return (
		<div className="mb-2.5">
			<Tabs
				value={props.segment}
				onValueChange={(value: unknown): void => {
					if (value === 'inbox' || value === 'mentions' || value === 'all')
						props.onSelectSegment(value);
				}}
			>
				<TabsList layout="workbench" aria-label="Board view">
					<TabsTrigger phoneHitbox size="sm" value="inbox" data-boards-segment="Inbox">
						<InboxIcon className="size-3.5" aria-hidden="true" />
						<span>
							Inbox{' '}
							<span
								data-boards-segment-count=""
								className="ml-0.5 font-normal text-faint-foreground tabular-nums"
							>
								{props.inboxCountLabel}
							</span>
						</span>
					</TabsTrigger>
					<TabsTrigger phoneHitbox size="sm" value="mentions" data-boards-segment="@Mentions">
						<AtSignIcon className="size-3.5" aria-hidden="true" />
						<span>
							Mentions{' '}
							<span
								data-boards-segment-count=""
								className="ml-0.5 font-normal text-faint-foreground tabular-nums"
							>
								{props.mentionsCountLabel}
							</span>
						</span>
					</TabsTrigger>
					<TabsTrigger phoneHitbox size="sm" value="all" data-boards-segment="All">
						<LayersIcon className="size-3.5" aria-hidden="true" />
						<span>
							All{' '}
							<span
								data-boards-segment-count=""
								className="ml-0.5 font-normal text-faint-foreground tabular-nums"
							>
								{props.allCountLabel}
							</span>
						</span>
					</TabsTrigger>
				</TabsList>
			</Tabs>
		</div>
	);
}

function MentionCard(props: {
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	readonly item: BoardInboxItemView;
	readonly onPrefetchComposer?: (() => void) | undefined;
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { item, onReplyOnBoard, onNudge } = props;
	const { author } = item;
	return (
		<li
			data-inbox-item={item.postId}
			data-unread={item.read ? undefined : ''}
			className={cn(
				'flex min-w-0 flex-col gap-1.5 rounded-lg border bg-wb-list px-3 py-2.5',
				item.read ? 'border-wb-border' : 'border-wb-border-attention',
			)}
		>
			{/* Wraps in a narrow list pane, so Unread and the time never squeeze the author to nothing. */}
			<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
				<span className="min-w-0 truncate font-bold text-foreground">{author.label}</span>
				{item.read ? null : (
					<StatusBadge tone="warning" dot>
						Unread
					</StatusBadge>
				)}
				<PostTime ms={item.createdAtMs} />
			</div>
			{item.threadTitle === null ? null : (
				<span className="min-w-0 truncate text-xs text-faint-foreground">{item.threadTitle}</span>
			)}
			<PostMarkdown markdown={item.markdown} />
			{onReplyOnBoard === undefined &&
			(onNudge === undefined || author.kind !== 'agentSession') ? null : (
				<div className="flex flex-wrap gap-2">
					{onReplyOnBoard === undefined ? null : (
						<Button
							type="button"
							variant="outline"
							size="xs"
							onPointerEnter={props.onPrefetchComposer}
							onFocus={props.onPrefetchComposer}
							onTouchStart={props.onPrefetchComposer}
							onClick={(): void => {
								onReplyOnBoard({
									workspaceId: item.workspaceId,
									workspaceName: item.workspaceName,
									threadId: item.threadId,
									threadTitle: item.threadTitle,
								});
							}}
						>
							<ReplyIcon aria-hidden="true" />
							Reply on Board
						</Button>
					)}
					{onNudge === undefined || author.kind !== 'agentSession' ? null : (
						<Button
							type="button"
							variant="outline"
							size="xs"
							aria-label={`Nudge ${author.label}`}
							onPointerEnter={props.onPrefetchComposer}
							onFocus={props.onPrefetchComposer}
							onTouchStart={props.onPrefetchComposer}
							onClick={(): void => {
								const liveness =
									author.liveness === null
										? null
										: effectiveSeatedAgentLiveness(
												{ machineId: author.machineId, liveness: author.liveness },
												props.connectedMachineIds,
											);
								onNudge(nudgeTargetOfAuthor({ ...author, liveness }, item));
							}}
						>
							<MessageSquareIcon aria-hidden="true" />
							Nudge
						</Button>
					)}
				</div>
			)}
		</li>
	);
}

function partialFailureBanner(
	subject: 'threads' | 'mentions',
	failures: readonly BoardWorkspaceFailure[],
): ReactElement | null {
	if (failures.length === 0) return null;
	return (
		<div data-boards-partial-failure={subject} className="min-w-0 wrap-anywhere">
			<FailedRead message={formatPartialBoardFailureMessage(subject, failures)} />
		</div>
	);
}

const emptyBoardMessageClass =
	'rounded-lg border border-border-subtle bg-wb-pane/60 px-4 py-6 text-center text-sm text-muted-foreground';

/** The @Mentions slice: each post naming the person, in the order the page gives them. */
function MentionsList(props: {
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	readonly inbox: BoardLoadable<readonly BoardInboxItemView[]>;
	readonly inboxPagination?: LoadMorePaginationProps | undefined;
	readonly visibleInboxFailures: readonly BoardWorkspaceFailure[];
	readonly filteredToWorkspace: boolean;
	readonly visibleItems: readonly BoardInboxItemView[];
	readonly onPrefetchComposer?: (() => void) | undefined;
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { inbox, onReplyOnBoard, onNudge } = props;
	if (inbox.kind === 'loading') return <LoadingRows label="Loading mentions" />;
	if (inbox.kind === 'failed') return <FailedRead message={inbox.message} />;
	const banner = partialFailureBanner('mentions', props.visibleInboxFailures);
	const footer = (
		<div data-sb-action-footer="" className="contents">
			<LoadMoreFooter
				pagination={props.inboxPagination}
				idleLabel="Load more mentions"
				loadingLabel="Loading more mentions…"
				placement="board-inbox"
			/>
		</div>
	);
	if (props.visibleItems.length === 0) {
		if (banner && props.filteredToWorkspace) return banner;
		return (
			<>
				{banner}
				<p data-sb-first-content="" className={emptyBoardMessageClass}>
					{banner ? 'Nothing names you in the other workspaces.' : 'Nothing names you here.'}
				</p>
				{footer}
			</>
		);
	}
	const mentions = (
		<ul data-sb-first-content="" aria-label="Mentions" className="flex min-w-0 flex-col gap-2">
			{props.visibleItems.map((item) => (
				<MentionCard
					connectedMachineIds={props.connectedMachineIds}
					onPrefetchComposer={props.onPrefetchComposer}
					key={item.postId}
					item={item}
					{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
					{...(onNudge === undefined ? {} : { onNudge })}
				/>
			))}
		</ul>
	);
	return (
		<>
			{banner}
			{mentions}
			{footer}
		</>
	);
}

function ThreadCard(props: {
	readonly thread: BoardThreadView;
	readonly selected: boolean;
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	readonly needsAttention: boolean;
	readonly onToggle: () => void;
}): ReactElement {
	const { thread, selected } = props;
	const preview =
		thread.lastPostPreview === null ? '' : stripMarkdownPreview(thread.lastPostPreview);
	const status = boardThreadStatus(thread, props.needsAttention, props.connectedMachineIds);

	return (
		// A raw button: the whole card is the selection target and must wrap, unlike <Button>.
		<button
			type="button"
			aria-expanded={selected}
			aria-controls={boardThreadDetailId(thread.threadId)}
			data-thread-status={status}
			data-selected={selected ? 'true' : undefined}
			onClick={props.onToggle}
			className={cn(
				'relative mb-2 flex w-full min-w-0 cursor-pointer flex-col rounded-lg border px-3 py-2.5 text-left transition-colors duration-100 active:bg-wb-raised outline-none focus-visible:ring-2 focus-visible:ring-ring',
				selected
					? 'border-wb-border-selected bg-wb-raised'
					: props.needsAttention
						? 'border-wb-border-attention bg-wb-list hover:bg-wb-raised'
						: 'border-wb-border bg-wb-list hover:bg-wb-raised',
			)}
		>
			<span className="line-clamp-2 min-w-0 text-xs font-bold wrap-anywhere text-foreground">
				{thread.title}
			</span>
			<span className="mt-1.5 flex min-w-0 items-center justify-between gap-2">
				<span className="min-w-0 truncate text-xs text-faint-foreground">{preview}</span>
				<ThreadStatusBadge status={status} />
			</span>
		</button>
	);
}

/** The thread slices: cards grouped under their workspace, in the order the page lists them. */
function ThreadGroups(props: {
	readonly threads: BoardLoadable<readonly BoardThreadView[]>;
	readonly threadsPagination?: LoadMorePaginationProps | undefined;
	readonly visibleWorkspaceFailures: readonly BoardWorkspaceFailure[];
	readonly filteredToWorkspace: boolean;
	readonly shownThreads: readonly BoardThreadView[];
	readonly selectedThreadId: string | null;
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	readonly attentionThreadIds: ReadonlySet<string>;
	readonly onSelectThread: (threadId: string | null) => void;
}): ReactElement {
	const { threads, shownThreads } = props;
	if (threads.kind === 'loading') return <LoadingRows label="Loading threads" />;
	if (threads.kind === 'failed') return <FailedRead message={threads.message} />;
	const banner = partialFailureBanner('threads', props.visibleWorkspaceFailures);
	const footer = (
		<div data-sb-action-footer="" className="contents">
			<LoadMoreFooter
				pagination={props.threadsPagination}
				idleLabel="Load more threads"
				loadingLabel="Loading more threads…"
				placement="board-threads"
			/>
		</div>
	);
	if (shownThreads.length === 0) {
		if (banner && props.filteredToWorkspace) return banner;
		return (
			<>
				{banner}
				<p data-sb-first-content="" className={emptyBoardMessageClass}>
					{banner ? 'No threads in the other workspaces.' : 'No threads match.'}
				</p>
				{footer}
			</>
		);
	}
	const groups = (
		// One list of workspace groups, each holding its own list of thread cards.
		<div
			data-sb-first-content=""
			role="list"
			aria-label="Threads"
			className="flex min-w-0 flex-col"
		>
			{groupBoardThreadsByWorkspace(shownThreads).map((group) => (
				<div
					key={group.workspaceId}
					role="listitem"
					aria-label={`${group.workspaceName} threads`}
					data-board-workspace-group={group.workspaceId}
					className="min-w-0"
				>
					<div className="mt-2.5 mb-2 flex items-center gap-2">
						<EntityChip kind="workspace" mono>
							<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
							{group.workspaceName}
						</EntityChip>
						<span className="text-xs text-faint-foreground tabular-nums">
							{group.threads.length}
						</span>
					</div>
					<ul className="flex min-w-0 flex-col">
						{group.threads.map((thread) => {
							const selected = props.selectedThreadId === thread.threadId;
							return (
								<li key={thread.threadId} data-board-thread={thread.threadId} className="min-w-0">
									<ThreadCard
										thread={thread}
										selected={selected}
										connectedMachineIds={props.connectedMachineIds}
										needsAttention={props.attentionThreadIds.has(thread.threadId)}
										onToggle={(): void => {
											props.onSelectThread(selected ? null : thread.threadId);
										}}
									/>
								</li>
							);
						})}
					</ul>
				</div>
			))}
		</div>
	);
	return (
		<>
			{banner}
			{groups}
			{footer}
		</>
	);
}

/**
 * The Workbench list pane: the `Inbox | Mentions | All` segment bar (or the agent's filter with
 * Reset), then the threads grouped by workspace, or the posts naming the person on Mentions.
 * Mentions is the page's `myInboxOnly` filter; Inbox and All are this pane's own choice.
 */
export function BoardsInboxListPane(props: {
	readonly threadsPagination?: LoadMorePaginationProps | undefined;
	readonly inboxPagination?: LoadMorePaginationProps | undefined;
	readonly inbox: BoardLoadable<readonly BoardInboxItemView[]>;
	readonly visibleWorkspaceFailures: readonly BoardWorkspaceFailure[];
	readonly visibleInboxFailures: readonly BoardWorkspaceFailure[];
	readonly visibleInboxItems: readonly BoardInboxItemView[];
	readonly threads: BoardLoadable<readonly BoardThreadView[]>;
	readonly visibleThreads: readonly BoardThreadView[];
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	readonly attentionThreadIds: ReadonlySet<string>;
	readonly filter: BoardsInboxFilter;
	readonly onFilterChange: (filter: BoardsInboxFilter) => void;
	readonly selectedThreadId: string | null;
	readonly onSelectThread: (threadId: string | null) => void;
	/** What the agent set the list to (for example `Needs you`); null when the person chose. */
	readonly agentFilterLabel: string | null;
	readonly onResetAgentFilter?: () => void;
	readonly onPrefetchComposer?: (() => void) | undefined;
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { filter, onReplyOnBoard, onNudge, onResetAgentFilter } = props;
	const [threadScope, setThreadScope] = useState<BoardThreadScope>('inbox');
	const segment: BoardsListSegment = filter.myInboxOnly ? 'mentions' : threadScope;
	const shownThreads = boardThreadsInScope(props.visibleThreads, threadScope);
	const inboxThreads = boardThreadsInScope(props.visibleThreads, 'inbox');

	const threadsLoaded = props.threads.kind === 'loaded';
	const inboxLoaded = props.inbox.kind === 'loaded';
	const threadsIncomplete = props.visibleWorkspaceFailures.length > 0;
	const inboxIncomplete = props.visibleInboxFailures.length > 0;
	const threadsHasMore = props.threadsPagination?.hasMore === true;
	const inboxHasMore = props.inboxPagination?.hasMore === true;
	const mentionsCountLabel = formatSegmentCount(
		props.visibleInboxItems.length,
		inboxLoaded,
		inboxIncomplete,
		inboxHasMore,
	);

	function selectSegment(next: BoardsListSegment): void {
		if (next === 'mentions') {
			if (!filter.myInboxOnly) props.onFilterChange({ ...filter, myInboxOnly: true });
			return;
		}
		setThreadScope(next);
		if (filter.myInboxOnly) props.onFilterChange({ ...filter, myInboxOnly: false });
	}

	return (
		<div className="flex min-w-0 flex-col px-3 pt-phone-tab-stack-gap pb-3">
			<BoardsSegmentBar
				segment={segment}
				inboxCountLabel={formatSegmentCount(
					inboxThreads.length,
					threadsLoaded,
					threadsIncomplete,
					threadsHasMore,
				)}
				mentionsCountLabel={mentionsCountLabel}
				allCountLabel={formatSegmentCount(
					props.visibleThreads.length,
					threadsLoaded,
					threadsIncomplete,
					threadsHasMore,
				)}
				shownCountLabel={
					segment === 'mentions'
						? mentionsCountLabel
						: formatSegmentCount(
								shownThreads.length,
								threadsLoaded,
								threadsIncomplete,
								threadsHasMore,
							)
				}
				agentFilterLabel={props.agentFilterLabel}
				{...(onResetAgentFilter === undefined ? {} : { onResetAgentFilter })}
				onSelectSegment={selectSegment}
			/>
			{segment === 'mentions' ? (
				<MentionsList
					connectedMachineIds={props.connectedMachineIds}
					onPrefetchComposer={props.onPrefetchComposer}
					inboxPagination={props.inboxPagination}
					visibleInboxFailures={props.visibleInboxFailures}
					filteredToWorkspace={filter.workspaceId !== null}
					inbox={props.inbox}
					visibleItems={props.visibleInboxItems}
					{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
					{...(onNudge === undefined ? {} : { onNudge })}
				/>
			) : (
				<ThreadGroups
					threadsPagination={props.threadsPagination}
					visibleWorkspaceFailures={props.visibleWorkspaceFailures}
					filteredToWorkspace={filter.workspaceId !== null}
					threads={props.threads}
					shownThreads={shownThreads}
					selectedThreadId={props.selectedThreadId}
					connectedMachineIds={props.connectedMachineIds}
					attentionThreadIds={props.attentionThreadIds}
					onSelectThread={props.onSelectThread}
				/>
			)}
		</div>
	);
}
