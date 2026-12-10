import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { FilterBar, FilterPicker } from '@agent-collaboration/switchboard-ui/ui/filter-picker';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { cn } from 'cn';
import { AlertCircleIcon, MessageSquareIcon, ReplyIcon } from 'lucide-react';
import { lazy, Suspense, type ReactElement } from 'react';

import {
	filterBoardInbox,
	filterBoardThreads,
	seatedMachineIds,
	type BoardAuthorView,
	type BoardInboxItemView,
	type BoardLoadable,
	type BoardNudgeTarget,
	type BoardPostView,
	type BoardReplyTarget,
	type BoardSeatedActorView,
	type BoardSessionLiveness,
	type BoardsInboxFilter,
	type BoardThreadView,
} from './boards-inbox-view-model';
import { formatShortId } from './format-short-id';

const LazyMarkdownView = lazy(async () => {
	const markdown = await import('@agent-collaboration/switchboard-ui/markdown');
	return { default: markdown.MarkdownView };
});

export * from './boards-inbox-view-model';

export interface BoardsWorkspaceOption {
	readonly id: string;
	readonly name: string;
}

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
}

const LIVENESS_BADGES: Readonly<
	Record<
		BoardSessionLiveness,
		{ readonly label: string; readonly variant: 'positive' | 'neutral' | 'destructive' }
	>
> = {
	active: { label: 'Active', variant: 'positive' },
	idle: { label: 'Idle', variant: 'neutral' },
	offline: { label: 'Offline', variant: 'destructive' },
};

const postTimeFormat = new Intl.DateTimeFormat(undefined, {
	dateStyle: 'medium',
	timeStyle: 'short',
});

function formatPostTime(ms: number): string {
	return postTimeFormat.format(new Date(ms));
}

function machineLabel(machineId: string): string {
	return `Mac ${formatShortId(machineId)}`;
}

function LoadingRows(props: { readonly label: string }): ReactElement {
	return (
		<div aria-busy="true" aria-label={props.label} className="flex flex-col gap-2 p-4">
			<Skeleton size="md" />
			<Skeleton size="sm" />
		</div>
	);
}

function FailedRead(props: { readonly message: string }): ReactElement {
	return (
		<div className="p-3">
			<Alert variant="destructive">
				<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
				<AlertDescription>{props.message}</AlertDescription>
			</Alert>
		</div>
	);
}

function SeatedActorChip(props: { readonly actor: BoardSeatedActorView }): ReactElement {
	const { actor } = props;
	if (actor.kind === 'person') {
		return <Badge variant="neutral">{actor.displayName}</Badge>;
	}
	const liveness = LIVENESS_BADGES[actor.liveness];
	return (
		<Badge
			variant={liveness.variant}
			dot
			data-seated-agent={actor.actorId}
			title={`${actor.displayName} on ${machineLabel(actor.machineId)}: ${liveness.label}`}
		>
			<span className="max-w-40 truncate">{actor.displayName}</span>
			<span className="sr-only">{liveness.label}</span>
		</Badge>
	);
}

function nudgeTargetOfAuthor(
	author: Extract<BoardAuthorView, { readonly kind: 'agentSession' }>,
	context: {
		readonly workspaceId: string;
		readonly workspaceName: string;
		readonly threadId: string;
		readonly threadTitle: string | null;
	},
): BoardNudgeTarget {
	return {
		workspaceId: context.workspaceId,
		workspaceName: context.workspaceName,
		machineId: author.machineId,
		sessionId: author.sessionId,
		recipientLabel: author.label,
		liveness: author.liveness,
		sourceThreadId: context.threadId,
		sourceThreadTitle: context.threadTitle,
	};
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
			className="flex min-w-0 flex-col gap-2 border-b border-border-subtle px-4 py-3 last:border-b-0"
		>
			<div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
				{item.read ? null : (
					<Badge variant="accent" dot>
						Unread
					</Badge>
				)}
				<span className="min-w-0 truncate font-semibold text-foreground">{author.label}</span>
				<Badge variant="neutral" mono>
					{item.workspaceName}
				</Badge>
				{item.threadTitle === null ? null : (
					<span className="min-w-0 truncate text-muted-foreground">{item.threadTitle}</span>
				)}
				<time
					className="ml-auto shrink-0 text-faint-foreground"
					dateTime={new Date(item.createdAtMs).toISOString()}
				>
					{formatPostTime(item.createdAtMs)}
				</time>
			</div>
			<Suspense
				fallback={
					<p className="min-w-0 whitespace-pre-wrap text-sm text-foreground">{item.markdown}</p>
				}
			>
				<LazyMarkdownView markdown={item.markdown} className="min-w-0 text-sm" />
			</Suspense>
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

function InboxList(props: {
	readonly items: readonly BoardInboxItemView[];
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { onReplyOnBoard, onNudge } = props;
	if (props.items.length === 0) {
		return <p className="px-4 py-3 text-sm text-muted-foreground">Nothing names you here.</p>;
	}
	return (
		<ul aria-label="My Inbox" className="flex min-w-0 flex-col">
			{props.items.map((item) => (
				<InboxItemCard
					key={item.postId}
					item={item}
					{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
					{...(onNudge === undefined ? {} : { onNudge })}
				/>
			))}
		</ul>
	);
}

function ThreadDetail(props: {
	readonly thread: BoardThreadView;
	readonly posts: BoardLoadable<readonly BoardPostView[]> | null;
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { thread, posts, onReplyOnBoard, onNudge } = props;
	const agents = thread.seatedActors.filter(
		(actor): actor is Extract<BoardSeatedActorView, { readonly kind: 'agentSession' }> =>
			actor.kind === 'agentSession',
	);
	return (
		<div
			id={`board-thread-detail-${thread.threadId}`}
			data-board-thread-detail={thread.threadId}
			className="flex min-w-0 flex-col gap-3 border-t border-border-subtle bg-card/60 px-4 py-3"
		>
			<div className="flex min-w-0 flex-wrap items-center gap-2">
				{onReplyOnBoard === undefined || thread.state === 'archived' ? null : (
					<Button
						type="button"
						size="xs"
						onClick={(): void => {
							onReplyOnBoard({
								workspaceId: thread.workspaceId,
								workspaceName: thread.workspaceName,
								threadId: thread.threadId,
								threadTitle: thread.title,
							});
						}}
					>
						<ReplyIcon aria-hidden="true" />
						Reply on Board
					</Button>
				)}
				{onNudge === undefined
					? null
					: agents.map((agent) => (
							<Button
								key={agent.actorId}
								type="button"
								variant="outline"
								size="xs"
								aria-label={`Nudge ${agent.displayName}`}
								onClick={(): void => {
									onNudge({
										workspaceId: thread.workspaceId,
										workspaceName: thread.workspaceName,
										machineId: agent.machineId,
										sessionId: agent.sessionId,
										recipientLabel: agent.displayName,
										liveness: agent.liveness,
										sourceThreadId: thread.threadId,
										sourceThreadTitle: thread.title,
									});
								}}
							>
								<MessageSquareIcon aria-hidden="true" />
								<span className="max-w-32 truncate">Nudge {agent.displayName}</span>
							</Button>
						))}
			</div>
			{posts === null || posts.kind === 'loading' ? (
				<LoadingRows label="Loading posts" />
			) : posts.kind === 'failed' ? (
				<FailedRead message={posts.message} />
			) : posts.value.length === 0 ? (
				<p className="text-sm text-muted-foreground">No posts on this thread yet.</p>
			) : (
				<ol aria-label={`Posts on ${thread.title}`} className="flex min-w-0 flex-col gap-3">
					{posts.value.map((post) => (
						<li
							key={post.postId}
							data-board-post={post.postId}
							className="flex min-w-0 flex-col gap-1"
						>
							<div className="flex min-w-0 items-center gap-2 text-xs">
								<span className="min-w-0 truncate font-semibold text-foreground">
									{post.author.label}
								</span>
								<time
									className="ml-auto shrink-0 text-faint-foreground"
									dateTime={new Date(post.createdAtMs).toISOString()}
								>
									{formatPostTime(post.createdAtMs)}
								</time>
							</div>
							<Suspense
								fallback={
									<p className="min-w-0 whitespace-pre-wrap text-sm text-foreground">
										{post.markdown}
									</p>
								}
							>
								<LazyMarkdownView markdown={post.markdown} className="min-w-0 text-sm" />
							</Suspense>
						</li>
					))}
				</ol>
			)}
		</div>
	);
}

function ThreadRow(props: {
	readonly thread: BoardThreadView;
	readonly selected: boolean;
	readonly onToggle: () => void;
}): ReactElement {
	const { thread, selected } = props;
	return (
		// A raw button: the whole summary is the expand target and must wrap, unlike <Button>.
		<button
			type="button"
			aria-expanded={selected}
			aria-controls={`board-thread-detail-${thread.threadId}`}
			onClick={props.onToggle}
			className={cn(
				'flex w-full min-w-0 cursor-pointer flex-col gap-1.5 px-4 py-3 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
				selected && 'bg-accent/60',
			)}
		>
			<span className="flex min-w-0 flex-wrap items-center gap-2">
				<span className="min-w-0 truncate text-sm font-semibold text-foreground">
					{thread.title}
				</span>
				<Badge variant={thread.state === 'active' ? 'positive' : 'neutral'}>
					{thread.state === 'active' ? 'Active' : 'Archived'}
				</Badge>
				<Badge variant="neutral" mono>
					{thread.workspaceName}
				</Badge>
				<span className="ml-auto shrink-0 text-xs text-faint-foreground tabular-nums">
					{thread.postCount === 1 ? '1 post' : `${String(thread.postCount)} posts`}
				</span>
			</span>
			{thread.lastPostPreview === null ? null : (
				<span className="line-clamp-2 min-w-0 text-xs wrap-anywhere text-muted-foreground">
					{thread.lastPostPreview}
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

/**
 * The Workspaces Boards & Inbox view: the posts naming the person (My Inbox) and the workspace
 * threads with their seated agents, filtered by workspace and by Mac (D7). Reply on Board and Nudge
 * hand a target to the caller, which opens the shell's composer; nothing here ever sends.
 */
export function BoardsInboxPanel(props: BoardsInboxPanelProps): ReactElement {
	const { filter, onFilterChange, onReplyOnBoard, onNudge } = props;
	const threads = props.threads.kind === 'loaded' ? props.threads.value : [];
	const visibleThreads = filterBoardThreads(threads, filter);
	const machines = seatedMachineIds(threads);
	const selectedWorkspace = props.workspaces.find(
		(workspace) => workspace.id === filter.workspaceId,
	);
	return (
		<div data-sb-view="boards-inbox" className="flex min-w-0 flex-col gap-4">
			{/* The Workspaces header titles the page; the filter chips lead the bar on the left. */}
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
						{machines.map((machineId) => (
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

			<Card padding="flush" aria-labelledby="boards-inbox-heading">
				<h2
					id="boards-inbox-heading"
					className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground"
				>
					My Inbox
				</h2>
				{props.inbox.kind === 'loading' ? (
					<LoadingRows label="Loading inbox" />
				) : props.inbox.kind === 'failed' ? (
					<FailedRead message={props.inbox.message} />
				) : (
					<InboxList
						items={filterBoardInbox(props.inbox.value, threads, filter)}
						{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
						{...(onNudge === undefined ? {} : { onNudge })}
					/>
				)}
			</Card>

			{filter.myInboxOnly ? null : (
				<Card padding="flush" aria-labelledby="boards-threads-heading">
					<h2
						id="boards-threads-heading"
						className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground"
					>
						Threads ({visibleThreads.length})
					</h2>
					{props.threads.kind === 'loading' ? (
						<LoadingRows label="Loading threads" />
					) : props.threads.kind === 'failed' ? (
						<FailedRead message={props.threads.message} />
					) : visibleThreads.length === 0 ? (
						<p className="px-4 py-3 text-sm text-muted-foreground">No threads match.</p>
					) : (
						<ul aria-label="Threads" className="flex min-w-0 flex-col">
							{visibleThreads.map((thread) => {
								const selected = props.selectedThreadId === thread.threadId;
								return (
									<li
										key={thread.threadId}
										data-board-thread={thread.threadId}
										className="min-w-0 border-b border-border-subtle last:border-b-0"
									>
										<ThreadRow
											thread={thread}
											selected={selected}
											onToggle={(): void => {
												props.onSelectThread(selected ? null : thread.threadId);
											}}
										/>
										{selected ? (
											<ThreadDetail
												thread={thread}
												posts={props.threadPosts}
												{...(onReplyOnBoard === undefined ? {} : { onReplyOnBoard })}
												{...(onNudge === undefined ? {} : { onNudge })}
											/>
										) : null}
									</li>
								);
							})}
						</ul>
					)}
				</Card>
			)}
		</div>
	);
}
