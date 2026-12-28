import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { cn } from 'cn';
import { LayersIcon, MessagesSquareIcon, ReplyIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import {
	boardThreadDetailId,
	FailedRead,
	formatPostTime,
	LivenessDot,
	LoadingRows,
	machineLabel,
	PostMarkdown,
	ThreadStateBadge,
} from './boards-inbox-parts';
import {
	effectiveSeatedAgentLiveness,
	type BoardAuthorView,
	type BoardLoadable,
	type BoardPostView,
	type BoardReplyTarget,
	type BoardThreadView,
} from './boards-inbox-view-model';
import { LoadMoreFooter, type LoadMorePaginationProps } from './load-more-pagination';

/** How a post's metadata reads: Mac names where the page knows them, and times relative to now. */
interface PostMetaContext {
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	readonly machineLabels: ReadonlyMap<string, string> | undefined;
	readonly nowMs: number | undefined;
}

function PostTimeText(props: {
	readonly ms: number;
	readonly nowMs: number | undefined;
}): ReactElement {
	return (
		<time dateTime={new Date(props.ms).toISOString()}>{formatPostTime(props.ms, props.nowMs)}</time>
	);
}

/** `<author> · <Mac> · <time>` for an agent session, `<author> · <time>` otherwise. */
function PostMeta(props: {
	readonly author: BoardAuthorView;
	readonly ms: number;
	readonly context: PostMetaContext;
}): ReactElement {
	const { author, context } = props;
	return (
		<span className="min-w-0 truncate">
			{author.label}
			{author.kind === 'agentSession'
				? ` · ${machineLabel(author.machineId, context.machineLabels)}`
				: null}
			{' · '}
			<PostTimeText ms={props.ms} nowMs={context.nowMs} />
		</span>
	);
}

/** The thread's opening post: a raised brief card with its metadata above the Markdown. */
function BriefPost(props: {
	readonly post: BoardPostView;
	readonly namesPerson: boolean;
	readonly context: PostMetaContext;
}): ReactElement {
	const { post } = props;
	return (
		<li
			data-board-post={post.postId}
			data-names-person={props.namesPerson ? '' : undefined}
			className={
				props.namesPerson
					? 'sb-scroll-margin-under-boards-bars flex min-w-0 flex-col gap-1.5 rounded-xl border border-wb-border-attention bg-wb-raised px-3.5 py-3'
					: 'sb-scroll-margin-under-boards-bars flex min-w-0 flex-col gap-1.5 rounded-xl border border-wb-border bg-wb-raised px-3.5 py-3'
			}
		>
			<div className="flex min-w-0 text-xs text-faint-foreground">
				<PostMeta author={post.author} ms={post.createdAtMs} context={props.context} />
			</div>
			<PostMarkdown markdown={post.markdown} />
		</li>
	);
}

/**
 * Only session replies show a liveness dot and Mac. Replies naming the person sit in an amber bubble.
 */
function ReplyPost(props: {
	readonly post: BoardPostView;
	readonly namesPerson: boolean;
	readonly context: PostMetaContext;
}): ReactElement {
	const { post } = props;
	const { author } = post;
	return (
		<li
			data-board-post={post.postId}
			data-names-person={props.namesPerson ? '' : undefined}
			className="sb-scroll-margin-under-boards-bars mt-4 flex min-w-0 flex-col gap-1 text-sm"
		>
			<div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-muted-foreground">
				{author.kind === 'agentSession' ? (
					<LivenessDot
						liveness={
							author.liveness === null
								? null
								: effectiveSeatedAgentLiveness(
										{ machineId: author.machineId, liveness: author.liveness },
										props.context.connectedMachineIds,
									)
						}
					/>
				) : null}
				<PostMeta author={author} ms={post.createdAtMs} context={props.context} />
			</div>
			{props.namesPerson ? (
				<div className="min-w-0 rounded-lg border border-wb-border-attention bg-wb-raised px-3 py-2.5">
					<PostMarkdown markdown={post.markdown} />
				</div>
			) : (
				<PostMarkdown markdown={post.markdown} />
			)}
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
			<div className="mx-auto w-full max-w-2xl min-w-0 px-4.5 pt-4">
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
	return (
		<>
			{notice}
			<ol
				aria-label={`Posts on ${thread.title}`}
				className="mx-auto flex w-full max-w-2xl min-w-0 flex-col px-4.5 py-4"
			>
				{first === undefined ? null : (
					<BriefPost
						post={first}
						namesPerson={props.postIdsNamingPerson.has(first.postId)}
						context={props.context}
					/>
				)}
				{rest.map((post) => (
					<ReplyPost
						key={post.postId}
						post={post}
						namesPerson={props.postIdsNamingPerson.has(post.postId)}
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
 * and the inspector toggle) above its reading column, the opening post as a brief card and later
 * posts below it, or a prompt to pick a thread when none is selected.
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
				}}
			/>
		</div>
	);
}
