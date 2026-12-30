import { CopyableId } from '@agent-collaboration/switchboard-ui';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { cn } from 'cn';
import {
	BotIcon,
	LayersIcon,
	MessageSquareIcon,
	MessagesSquareIcon,
	ReplyIcon,
	UserIcon,
} from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import { isRawUuid } from '../approvals/approval-identifier';
import {
	boardThreadDetailId,
	FailedRead,
	formatPostTime,
	LivenessDot,
	LoadingRows,
	machineLabel,
	nudgeTargetOfAuthor,
	PostMarkdown,
	ThreadStateBadge,
} from './boards-inbox-parts';
import {
	effectiveSeatedAgentLiveness,
	type BoardAuthorView,
	type BoardLoadable,
	type BoardNudgeTarget,
	type BoardPostView,
	type BoardReplyTarget,
	type BoardSessionLiveness,
	type BoardThreadView,
} from './boards-inbox-view-model';
import {
	groupConsecutiveBoardReplies,
	resolveBoardPostAccent,
	type BoardPostAccent,
	type BoardReplyTurnGroup,
} from './boards-thread/boards-thread-grouping';
import { LoadMoreFooter, type LoadMorePaginationProps } from './load-more-pagination';

/** How a post's metadata reads: Mac names where the page knows them, and times relative to now. */
interface PostMetaContext {
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	readonly machineLabels: ReadonlyMap<string, string> | undefined;
	readonly nowMs: number | undefined;
	readonly viewerPersonId?: string | undefined;
	readonly viewerDisplayName?: string | undefined;
	readonly onPrefetchComposer?: (() => void) | undefined;
	readonly onNudge?: ((target: BoardNudgeTarget) => void) | undefined;
}

function PostTimeText(props: {
	readonly ms: number;
	readonly nowMs: number | undefined;
	readonly className?: string | undefined;
}): ReactElement {
	return (
		<time
			dateTime={new Date(props.ms).toISOString()}
			className={cn('shrink-0 text-xs text-faint-foreground tabular-nums', props.className)}
		>
			{formatPostTime(props.ms, props.nowMs)}
		</time>
	);
}

function isViewerBoardAuthor(
	author: BoardAuthorView,
	viewerPersonId: string | undefined,
	viewerDisplayName: string | undefined,
): boolean {
	if (author.kind !== 'person') return false;
	if (viewerPersonId !== undefined && viewerPersonId.length > 0) {
		return author.personId !== undefined && author.personId === viewerPersonId;
	}
	return (
		viewerDisplayName !== undefined &&
		viewerDisplayName.length > 0 &&
		author.label === viewerDisplayName
	);
}

function effectiveAuthorLiveness(
	author: BoardAuthorView,
	connectedMachineIds: ReadonlySet<string> | undefined,
): BoardSessionLiveness | null {
	if (author.kind !== 'agentSession' || author.liveness === null) return null;
	return effectiveSeatedAgentLiveness(
		{ machineId: author.machineId, liveness: author.liveness },
		connectedMachineIds,
	);
}

function accentBorderClass(accent: BoardPostAccent): string {
	switch (accent) {
		case 'mention':
			return 'border-wb-border-attention';
		case 'viewer':
			return 'border-wb-border-selected';
		case 'none':
			return 'border-wb-border';
		default:
			return accent satisfies never;
	}
}

function PostAvatar(props: {
	readonly author: BoardAuthorView;
	readonly liveness: BoardSessionLiveness | null;
	readonly accent: BoardPostAccent;
	readonly ringed?: boolean;
}): ReactElement {
	const Icon = props.author.kind === 'agentSession' ? BotIcon : UserIcon;
	return (
		<span
			className={cn(
				'relative grid size-rail-avatar shrink-0 place-items-center rounded-md border bg-wb-pane text-muted-foreground',
				accentBorderClass(props.accent),
				props.ringed === true && 'ring-4 ring-wb-pane',
			)}
		>
			<Icon className="size-3.5" aria-hidden="true" />
			{props.author.kind === 'agentSession' && props.liveness !== null ? (
				<span className="absolute -right-0.5 -bottom-0.5 flex rounded-full ring-2 ring-wb-pane">
					<LivenessDot liveness={props.liveness} />
				</span>
			) : null}
		</span>
	);
}

function PostSpeakerHeader(props: {
	readonly thread: BoardThreadView;
	readonly author: BoardAuthorView;
	readonly liveness: BoardSessionLiveness | null;
	readonly ms: number;
	readonly namesPerson: boolean;
	readonly isViewer: boolean;
	readonly context: PostMetaContext;
}): ReactElement {
	const { author, context, thread } = props;
	const unnamedAgent =
		author.kind === 'agentSession' &&
		(author.isUnnamedFallback === true || isRawUuid(author.label));
	return (
		<div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
			<div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
				{props.isViewer ? (
					<span className="min-w-0 truncate font-semibold text-foreground">You</span>
				) : unnamedAgent ? (
					<span className="font-semibold text-foreground">
						<CopyableId prefix="Session" id={author.sessionId} label="session ID" />
					</span>
				) : (
					<span className="min-w-0 truncate font-semibold text-foreground">{author.label}</span>
				)}
				{author.kind === 'agentSession' ? (
					<span className="min-w-0 truncate text-faint-foreground">
						{`· ${machineLabel(author.machineId, context.machineLabels)}`}
					</span>
				) : null}
				{props.namesPerson ? (
					<span className="inline-flex shrink-0 items-center gap-1 font-medium text-warning">
						<span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
						Mentioned you
					</span>
				) : null}
			</div>
			<div className="flex shrink-0 items-center gap-2">
				{author.kind === 'agentSession' && context.onNudge !== undefined ? (
					<span className="hidden opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 sm:inline-flex">
						<Button
							type="button"
							variant="outline"
							size="2xs"
							aria-label={`Nudge ${author.label}`}
							onPointerEnter={context.onPrefetchComposer}
							onFocus={context.onPrefetchComposer}
							onTouchStart={context.onPrefetchComposer}
							onClick={(): void => {
								context.onNudge?.(
									nudgeTargetOfAuthor(
										{ ...author, liveness: props.liveness },
										{
											workspaceId: thread.workspaceId,
											workspaceName: thread.workspaceName,
											threadId: thread.threadId,
											threadTitle: thread.title,
										},
									),
								);
							}}
						>
							<MessageSquareIcon className="size-3" aria-hidden="true" />
							Nudge
						</Button>
					</span>
				) : null}
				<PostTimeText ms={props.ms} nowMs={context.nowMs} />
			</div>
		</div>
	);
}

/** The thread's opening post: a raised brief card with avatar, speaker header and Markdown. */
function BriefPost(props: {
	readonly thread: BoardThreadView;
	readonly post: BoardPostView;
	readonly namesPerson: boolean;
	readonly context: PostMetaContext;
}): ReactElement {
	const { post, context } = props;
	const isViewer = isViewerBoardAuthor(
		post.author,
		context.viewerPersonId,
		context.viewerDisplayName,
	);
	const accent = resolveBoardPostAccent({ namesPerson: props.namesPerson, isViewer });
	const liveness = effectiveAuthorLiveness(post.author, context.connectedMachineIds);
	return (
		<li
			data-board-post={post.postId}
			data-names-person={props.namesPerson ? '' : undefined}
			data-board-post-surface="card"
			data-board-post-accent={accent === 'none' ? undefined : accent}
			className={cn(
				'group sb-scroll-margin-under-boards-bars flex min-w-0 flex-col gap-2.5 rounded-lg border bg-wb-raised px-4 py-3.5',
				accentBorderClass(accent),
			)}
		>
			<div className="flex min-w-0 items-center gap-2.5">
				<PostAvatar author={post.author} liveness={liveness} accent={accent} />
				<div className="min-w-0 flex-1">
					<PostSpeakerHeader
						thread={props.thread}
						author={post.author}
						liveness={liveness}
						ms={post.createdAtMs}
						namesPerson={props.namesPerson}
						isViewer={isViewer}
						context={context}
					/>
				</div>
			</div>
			<PostMarkdown markdown={post.markdown} />
		</li>
	);
}

/** One grouped reply turn on the vertical timeline rail with border-integrated accent. */
function ReplyTurnGroup(props: {
	readonly thread: BoardThreadView;
	readonly group: BoardReplyTurnGroup;
	readonly isLast: boolean;
	readonly leadNamesPerson: boolean;
	readonly context: PostMetaContext;
}): ReactElement {
	const { group, context } = props;
	const { lead, followUps, accent } = group;
	const isViewer = isViewerBoardAuthor(
		lead.author,
		context.viewerPersonId,
		context.viewerDisplayName,
	);
	const liveness = effectiveAuthorLiveness(lead.author, context.connectedMachineIds);
	return (
		<li
			data-board-post={lead.postId}
			data-names-person={props.leadNamesPerson ? '' : undefined}
			className="sb-scroll-margin-under-boards-bars relative flex min-w-0 items-stretch gap-3 pb-3 last:pb-0"
		>
			<div className="flex w-rail-avatar shrink-0 flex-col items-center self-stretch pt-1">
				<PostAvatar author={lead.author} liveness={liveness} accent={accent} ringed />
				{props.isLast ? null : (
					<span aria-hidden="true" className="mt-1 w-px flex-1 bg-wb-border" />
				)}
			</div>
			<div
				data-board-post-surface="card"
				data-board-post-accent={accent === 'none' ? undefined : accent}
				className={cn(
					'group flex min-w-0 flex-1 flex-col rounded-lg border bg-wb-raised/70 px-3.5 py-3',
					accentBorderClass(accent),
				)}
			>
				<PostSpeakerHeader
					thread={props.thread}
					author={lead.author}
					liveness={liveness}
					ms={lead.createdAtMs}
					namesPerson={props.leadNamesPerson}
					isViewer={isViewer}
					context={context}
				/>
				<div className="mt-1.5 min-w-0">
					<PostMarkdown markdown={lead.markdown} />
				</div>
				{followUps.map((entry) => (
					<div
						key={entry.post.postId}
						data-board-post={entry.post.postId}
						data-names-person={entry.namesPerson ? '' : undefined}
						className="mt-2.5 flex min-w-0 items-start justify-between gap-3 border-t border-wb-border/60 pt-2.5"
					>
						<div className="min-w-0 flex-1">
							<PostMarkdown markdown={entry.post.markdown} />
						</div>
						<PostTimeText ms={entry.post.createdAtMs} nowMs={context.nowMs} />
					</div>
				))}
			</div>
		</li>
	);
}

function ThreadPosts(props: {
	readonly postsPagination?: LoadMorePaginationProps | undefined;
	readonly thread: BoardThreadView;
	readonly posts: BoardLoadable<readonly BoardPostView[]> | null;
	readonly postIdsNamingPerson: ReadonlySet<string>;
	readonly context: PostMetaContext;
}): ReactElement {
	const { thread, posts } = props;
	if (posts === null || posts.kind === 'loading') return <LoadingRows label="Loading posts" />;
	if (posts.kind === 'failed') return <FailedRead message={posts.message} />;
	const notice =
		posts.staleNotice === undefined ? null : (
			<div className="mx-auto w-full max-w-7xl min-w-0 px-4.5 pt-4">
				<div
					role="status"
					data-board-posts-stale=""
					className="flex items-center justify-between gap-2 rounded-md border border-wb-border bg-wb-raised px-3 py-2 text-xs text-muted-foreground"
				>
					<span>{posts.staleNotice.message}</span>
					<Button type="button" variant="outline" size="xs" onClick={posts.staleNotice.onRetry}>
						Retry
					</Button>
				</div>
			</div>
		);
	const footer = (
		<LoadMoreFooter
			pagination={props.postsPagination}
			idleLabel="Load more posts"
			loadingLabel="Loading more posts…"
			placement={posts.value.length === 0 ? 'board-posts-empty' : 'board-posts'}
		/>
	);
	if (posts.value.length === 0) {
		return (
			<>
				{notice}
				<p className="px-4.5 py-4 text-sm text-muted-foreground">No posts on this thread yet.</p>
				{footer}
			</>
		);
	}
	const [first, ...rest] = posts.value;
	const replyGroups = groupConsecutiveBoardReplies(rest, props.postIdsNamingPerson, (author) =>
		isViewerBoardAuthor(author, props.context.viewerPersonId, props.context.viewerDisplayName),
	);
	return (
		<>
			{notice}
			<ol
				aria-label={`Posts on ${thread.title}`}
				className="mx-auto flex w-full max-w-7xl min-w-0 flex-col px-4.5 py-4"
			>
				{first === undefined ? null : (
					<BriefPost
						thread={thread}
						post={first}
						namesPerson={props.postIdsNamingPerson.has(first.postId)}
						context={props.context}
					/>
				)}
				{rest.length > 0 ? (
					<li role="presentation" className="flex items-center gap-3 pt-3 pb-1.5">
						<span className="shrink-0 text-xs font-medium text-faint-foreground tabular-nums">
							{props.postsPagination?.hasMore === true
								? `${String(rest.length)}+ ${rest.length === 1 ? 'reply' : 'replies'}`
								: rest.length === 1
									? '1 reply'
									: `${String(rest.length)} replies`}
						</span>
						<span aria-hidden="true" className="h-px flex-1 bg-wb-border" />
					</li>
				) : null}
				{replyGroups.map((group, index) => (
					<ReplyTurnGroup
						key={group.lead.postId}
						thread={thread}
						group={group}
						isLast={index === replyGroups.length - 1}
						leadNamesPerson={props.postIdsNamingPerson.has(group.lead.postId)}
						context={props.context}
					/>
				))}
			</ol>
			{footer}
		</>
	);
}

export interface BoardsInboxReaderPaneProps {
	readonly postsPagination?: LoadMorePaginationProps | undefined;
	readonly thread: BoardThreadView | undefined;
	readonly posts: BoardLoadable<readonly BoardPostView[]> | null;
	readonly postIdsNamingPerson: ReadonlySet<string>;
	readonly onPrefetchComposer?: (() => void) | undefined;
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	readonly onNudge?: ((target: BoardNudgeTarget) => void) | undefined;
	readonly viewerPersonId?: string | undefined;
	readonly viewerDisplayName?: string | undefined;
	/** The Workbench's phone back button, drawn at the left of the header row. */
	readonly backButton?: ReactNode;
	/** The Workbench's inspector toggle, drawn at the right end of the header row. */
	readonly inspectorToggle?: ReactNode;
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	/** Mac names by machine ID; a Mac missing from it shows its short ID. */
	readonly machineLabels?: ReadonlyMap<string, string>;
	/** The current time; given, a post from the last week reads `18m ago` and the like. */
	readonly nowMs?: number;
}

function isPresentControl(node: ReactNode): boolean {
	return node !== undefined && node !== null && node !== false;
}

/**
 * The Workbench reader pane: the selected thread's header (back, workspace, title, Reply on Board
 * and the inspector toggle) above its reading column, the opening post as a brief card and grouped
 * timeline replies below it, or a prompt to pick a thread when none is selected.
 */
export function BoardsInboxReaderPane(props: BoardsInboxReaderPaneProps): ReactElement {
	const { thread, onReplyOnBoard } = props;
	const hasInspectorToggle = isPresentControl(props.inspectorToggle);
	if (thread === undefined) {
		return (
			<div className="flex min-w-0 flex-1 flex-col">
				{hasInspectorToggle ? (
					<div className="flex shrink-0 justify-end px-4.5 py-3">{props.inspectorToggle}</div>
				) : null}
				<div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-16 text-center">
					<MessagesSquareIcon className="size-6 text-faint-foreground" aria-hidden="true" />
					<p className="max-w-xs text-sm text-muted-foreground">
						Select a thread from the list to read posts and seated agents.
					</p>
				</div>
			</div>
		);
	}
	const showsReplyOnBoard = onReplyOnBoard !== undefined && thread.state !== 'archived';
	const workspaceBadge = (
		<Badge variant="info" mono>
			<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
			{thread.workspaceName}
		</Badge>
	);
	// Archived threads take no new posts; the badge says why Reply on Board is gone.
	const archivedBadge =
		thread.state === 'archived' ? <ThreadStateBadge state={thread.state} /> : null;
	const replyOnBoardButton = (className?: string): ReactNode =>
		onReplyOnBoard === undefined || thread.state === 'archived' ? null : (
			<Button
				type="button"
				size="sm"
				{...(className === undefined ? {} : { className })}
				onPointerEnter={props.onPrefetchComposer}
				onFocus={props.onPrefetchComposer}
				onTouchStart={props.onPrefetchComposer}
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
		);
	const hasBackButton = isPresentControl(props.backButton);
	return (
		<div
			id={boardThreadDetailId(thread.threadId)}
			data-board-thread-detail={thread.threadId}
			className="flex min-w-0 flex-col"
		>
			{hasBackButton ? (
				// Phone: two rows, so nothing is squeezed or clipped at 390px. Back on the left with
				// Reply on Board and the inspector toggle on the right, then the workspace and title.
				<div
					data-board-reader-header="phone"
					className="sticky sb-sticky-under-phone-topbar z-10 flex min-w-0 flex-col gap-2 border-b border-wb-border bg-wb-pane px-4.5 py-3"
				>
					<div className="flex w-full min-w-0 items-center gap-2">
						{props.backButton}
						<div className="ml-auto flex shrink-0 items-center gap-2">
							{replyOnBoardButton()}
							{hasInspectorToggle ? props.inspectorToggle : null}
						</div>
					</div>
					<div className="flex w-full min-w-0 items-center gap-2">
						{workspaceBadge}
						<h2 className="min-w-0 flex-1 truncate text-sm font-bold text-foreground">
							{thread.title}
						</h2>
						{archivedBadge}
					</div>
				</div>
			) : (
				<div className="sticky sb-sticky-under-phone-topbar z-10 flex min-w-0 items-center gap-2.5 border-b border-wb-border bg-wb-pane px-4.5 py-3">
					{workspaceBadge}
					<h2 className="min-w-0 truncate text-sm font-bold text-foreground">{thread.title}</h2>
					{archivedBadge}
					{replyOnBoardButton('ml-auto')}
					{/* Beside Reply on Board when it shows; otherwise pushed to the right end itself. */}
					{hasInspectorToggle ? (
						<div className={cn('flex shrink-0', showsReplyOnBoard ? '' : 'ml-auto')}>
							{props.inspectorToggle}
						</div>
					) : null}
				</div>
			)}
			<ThreadPosts
				postsPagination={props.postsPagination}
				thread={thread}
				posts={props.posts}
				postIdsNamingPerson={props.postIdsNamingPerson}
				context={{
					connectedMachineIds: props.connectedMachineIds,
					machineLabels: props.machineLabels,
					nowMs: props.nowMs,
					viewerPersonId: props.viewerPersonId,
					viewerDisplayName: props.viewerDisplayName,
					onPrefetchComposer: props.onPrefetchComposer,
					onNudge: props.onNudge,
				}}
			/>
		</div>
	);
}
