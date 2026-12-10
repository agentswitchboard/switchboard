import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { FilterBar, FilterPicker } from '@agent-collaboration/switchboard-ui/ui/filter-picker';
import { cn } from 'cn';
import { MessageSquareIcon, ReplyIcon } from 'lucide-react';
import { useId, type ReactElement } from 'react';

import {
	boardThreadDetailId,
	FailedRead,
	LoadingRows,
	machineLabel,
	nudgeTargetOfAuthor,
	PostMarkdown,
	PostTime,
	SeatedActorChip,
	ThreadStateBadge,
} from './boards-inbox-parts';
import {
	stripMarkdownPreview,
	type BoardInboxItemView,
	type BoardLoadable,
	type BoardNudgeTarget,
	type BoardReplyTarget,
	type BoardsInboxFilter,
	type BoardThreadView,
} from './boards-inbox-view-model';

export interface BoardsWorkspaceOption {
	readonly id: string;
	readonly name: string;
}

function ToggleChip(props: {
	readonly label: string;
	readonly pressed: boolean;
	readonly onToggle: () => void;
}): ReactElement {
	return (
		<Button
			type="button"
			variant={props.pressed ? 'secondary' : 'outline'}
			size="xs"
			shape="pill"
			aria-pressed={props.pressed}
			onClick={props.onToggle}
		>
			{props.label}
		</Button>
	);
}

function BoardsFilterStrip(props: {
	readonly workspaces: readonly BoardsWorkspaceOption[];
	readonly machines: readonly string[];
	readonly filter: BoardsInboxFilter;
	readonly onFilterChange: (filter: BoardsInboxFilter) => void;
}): ReactElement {
	const { filter, onFilterChange } = props;
	const selectedWorkspace = props.workspaces.find(
		(workspace) => workspace.id === filter.workspaceId,
	);
	return (
		<FilterBar
			sticky={false}
			primary={
				<div
					role="group"
					aria-label="Board filters"
					className="flex min-w-0 flex-wrap items-center gap-2"
				>
					<ToggleChip
						label="My Inbox"
						pressed={filter.myInboxOnly}
						onToggle={(): void => {
							onFilterChange({ ...filter, myInboxOnly: !filter.myInboxOnly });
						}}
					/>
					{props.machines.map((machineId) => (
						<ToggleChip
							key={machineId}
							label={machineLabel(machineId)}
							pressed={filter.machineId === machineId}
							onToggle={(): void => {
								onFilterChange({
									...filter,
									machineId: filter.machineId === machineId ? null : machineId,
								});
							}}
						/>
					))}
				</div>
			}
			controls={
				<FilterPicker
					label={selectedWorkspace?.name ?? 'All workspaces'}
					ariaLabel="Filter by workspace"
					value={filter.workspaceId ?? ''}
					options={[
						{ value: '', label: 'All workspaces' },
						...props.workspaces.map((workspace) => ({
							value: workspace.id,
							label: workspace.name,
						})),
					]}
					onValueChange={(value): void => {
						onFilterChange({ ...filter, workspaceId: value === '' ? null : value });
					}}
				/>
			}
		/>
	);
}

function InboxItemCard(props: {
	readonly item: BoardInboxItemView;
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
				'flex min-w-0 flex-col gap-2 rounded-md border bg-wb-raised/60 px-3 py-2.5',
				item.read ? 'border-wb-border' : 'border-wb-border-attention',
			)}
		>
			<div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
				{item.read ? null : (
					<Badge variant="warning" dot>
						Unread
					</Badge>
				)}
				<span className="min-w-0 truncate font-semibold text-foreground">{author.label}</span>
				<Badge variant="accent" mono>
					{item.workspaceName}
				</Badge>
				{item.threadTitle === null ? null : (
					<span className="min-w-0 truncate text-muted-foreground">{item.threadTitle}</span>
				)}
				<PostTime ms={item.createdAtMs} />
			</div>
			<PostMarkdown markdown={item.markdown} />
			<div className="flex flex-wrap gap-2">
				{onReplyOnBoard === undefined ? null : (
					<Button
						type="button"
						variant="outline"
						size="xs"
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
						onClick={(): void => {
							onNudge(nudgeTargetOfAuthor(author, item));
						}}
					>
						<MessageSquareIcon aria-hidden="true" />
						Nudge
					</Button>
				)}
			</div>
		</li>
	);
}

function InboxSection(props: {
	readonly inbox: BoardLoadable<readonly BoardInboxItemView[]>;
	readonly visibleItems: readonly BoardInboxItemView[];
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const headingId = useId();
	const { inbox, onReplyOnBoard, onNudge } = props;
	return (
		<section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2">
			<h2
				id={headingId}
				className="px-1 text-xs font-semibold tracking-wider text-faint-foreground uppercase"
			>
				My Inbox
			</h2>
			{inbox.kind === 'loading' ? (
				<LoadingRows label="Loading inbox" />
			) : inbox.kind === 'failed' ? (
				<FailedRead message={inbox.message} />
			) : props.visibleItems.length === 0 ? (
				<p className="px-1 text-sm text-muted-foreground">Nothing names you here.</p>
			) : (
				<ul aria-label="My Inbox" className="flex min-w-0 flex-col gap-1.5">
					{props.visibleItems.map((item) => (
						<InboxItemCard
							key={item.postId}
							item={item}
							{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
							{...(onNudge === undefined ? {} : { onNudge })}
						/>
					))}
				</ul>
			)}
		</section>
	);
}

function ThreadRow(props: {
	readonly thread: BoardThreadView;
	readonly selected: boolean;
	readonly needsAttention: boolean;
	readonly onToggle: () => void;
}): ReactElement {
	const { thread, selected } = props;
	const preview =
		thread.lastPostPreview === null ? '' : stripMarkdownPreview(thread.lastPostPreview);
	return (
		// A raw button: the whole summary is the selection target and must wrap, unlike <Button>.
		<button
			type="button"
			aria-expanded={selected}
			aria-controls={boardThreadDetailId(thread.threadId)}
			onClick={props.onToggle}
			className={cn(
				'flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-md border px-3 py-2.5 text-left outline-none transition-colors hover:bg-wb-raised focus-visible:ring-2 focus-visible:ring-ring',
				selected
					? 'border-wb-border-selected bg-wb-raised'
					: props.needsAttention
						? 'border-wb-border-attention bg-wb-raised/60'
						: 'border-wb-border bg-wb-raised/60',
			)}
		>
			<span className="flex min-w-0 items-center gap-2">
				<span className="min-w-0 truncate text-sm font-semibold text-foreground">
					{thread.title}
				</span>
				<span className="ml-auto shrink-0 text-xs text-faint-foreground tabular-nums">
					{thread.postCount === 1 ? '1 post' : `${String(thread.postCount)} posts`}
				</span>
			</span>
			<span className="flex min-w-0 flex-wrap items-center gap-1.5">
				<Badge variant="accent" mono>
					{thread.workspaceName}
				</Badge>
				<ThreadStateBadge state={thread.state} />
			</span>
			{preview.length === 0 ? null : (
				<span className="line-clamp-2 min-w-0 text-xs wrap-anywhere text-muted-foreground">
					{preview}
				</span>
			)}
			{thread.seatedActors.length === 0 ? null : (
				<span className="flex min-w-0 flex-wrap gap-1.5">
					{thread.seatedActors.map((actor) => (
						<SeatedActorChip key={actor.actorId} actor={actor} />
					))}
				</span>
			)}
		</button>
	);
}

function ThreadsSection(props: {
	readonly threads: BoardLoadable<readonly BoardThreadView[]>;
	readonly visibleThreads: readonly BoardThreadView[];
	readonly selectedThreadId: string | null;
	readonly attentionThreadIds: ReadonlySet<string>;
	readonly onSelectThread: (threadId: string | null) => void;
}): ReactElement {
	const headingId = useId();
	const { threads, visibleThreads } = props;
	return (
		<section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2">
			<h2
				id={headingId}
				className="px-1 text-xs font-semibold tracking-wider text-faint-foreground uppercase"
			>
				Threads ({visibleThreads.length})
			</h2>
			{threads.kind === 'loading' ? (
				<LoadingRows label="Loading threads" />
			) : threads.kind === 'failed' ? (
				<FailedRead message={threads.message} />
			) : visibleThreads.length === 0 ? (
				<p className="px-1 text-sm text-muted-foreground">No threads match.</p>
			) : (
				<ul aria-label="Threads" className="flex min-w-0 flex-col gap-1.5">
					{visibleThreads.map((thread) => {
						const selected = props.selectedThreadId === thread.threadId;
						return (
							<li key={thread.threadId} data-board-thread={thread.threadId} className="min-w-0">
								<ThreadRow
									thread={thread}
									selected={selected}
									needsAttention={props.attentionThreadIds.has(thread.threadId)}
									onToggle={(): void => {
										props.onSelectThread(selected ? null : thread.threadId);
									}}
								/>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

/**
 * The Workbench list pane: the filter strip, the posts naming the person (My Inbox) and the
 * workspace threads. My Inbox shows while it is loading, has posts, or is the only view chosen.
 */
export function BoardsInboxListPane(props: {
	readonly workspaces: readonly BoardsWorkspaceOption[];
	readonly machines: readonly string[];
	readonly inbox: BoardLoadable<readonly BoardInboxItemView[]>;
	readonly visibleInboxItems: readonly BoardInboxItemView[];
	readonly threads: BoardLoadable<readonly BoardThreadView[]>;
	readonly visibleThreads: readonly BoardThreadView[];
	readonly attentionThreadIds: ReadonlySet<string>;
	readonly filter: BoardsInboxFilter;
	readonly onFilterChange: (filter: BoardsInboxFilter) => void;
	readonly selectedThreadId: string | null;
	readonly onSelectThread: (threadId: string | null) => void;
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { inbox, filter, onReplyOnBoard, onNudge } = props;
	const showInbox = inbox.kind !== 'loaded' || inbox.value.length > 0 || filter.myInboxOnly;
	return (
		<div className="flex min-w-0 flex-col gap-4 p-3">
			<BoardsFilterStrip
				workspaces={props.workspaces}
				machines={props.machines}
				filter={filter}
				onFilterChange={props.onFilterChange}
			/>
			{showInbox ? (
				<InboxSection
					inbox={inbox}
					visibleItems={props.visibleInboxItems}
					{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
					{...(onNudge === undefined ? {} : { onNudge })}
				/>
			) : null}
			{filter.myInboxOnly ? null : (
				<ThreadsSection
					threads={props.threads}
					visibleThreads={props.visibleThreads}
					selectedThreadId={props.selectedThreadId}
					attentionThreadIds={props.attentionThreadIds}
					onSelectThread={props.onSelectThread}
				/>
			)}
		</div>
	);
}
