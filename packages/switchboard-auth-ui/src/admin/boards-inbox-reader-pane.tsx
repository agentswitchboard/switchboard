import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { MessagesSquareIcon, ReplyIcon } from 'lucide-react';
import type { ReactElement } from 'react';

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
import type {
	BoardAuthorView,
	BoardLoadable,
	BoardPostView,
	BoardReplyTarget,
	BoardThreadView,
} from './boards-inbox-view-model';

function PostTimeText(props: { readonly ms: number }): ReactElement {
	return <time dateTime={new Date(props.ms).toISOString()}>{formatPostTime(props.ms)}</time>;
}

/** `<author> · <Mac> · <time>` for an agent session, `<author> · <time>` for a person. */
function PostMeta(props: { readonly author: BoardAuthorView; readonly ms: number }): ReactElement {
	const { author } = props;
	return (
		<span className="min-w-0 truncate">
			{author.label}
			{author.kind === 'agentSession' ? ` · ${machineLabel(author.machineId)}` : null}
			{' · '}
			<PostTimeText ms={props.ms} />
		</span>
	);
}

/** The thread's opening post: a raised brief card with its metadata above the Markdown. */
function BriefPost(props: {
	readonly post: BoardPostView;
	readonly namesPerson: boolean;
}): ReactElement {
	const { post } = props;
	return (
		<li
			data-board-post={post.postId}
			data-names-person={props.namesPerson ? '' : undefined}
			className={
				props.namesPerson
					? 'flex min-w-0 flex-col gap-1.5 rounded-xl border border-wb-border-attention bg-wb-raised px-3.5 py-3'
					: 'flex min-w-0 flex-col gap-1.5 rounded-xl border border-wb-border bg-wb-raised px-3.5 py-3'
			}
		>
			<div className="flex min-w-0 text-xs text-faint-foreground">
				<PostMeta author={post.author} ms={post.createdAtMs} />
			</div>
			<PostMarkdown markdown={post.markdown} />
		</li>
	);
}

/** A later post: liveness dot and `<author> · <time>` above its body; posts naming the person sit in an amber bubble. */
function ReplyPost(props: {
	readonly post: BoardPostView;
	readonly namesPerson: boolean;
}): ReactElement {
	const { post } = props;
	const { author } = post;
	return (
		<li
			data-board-post={post.postId}
			data-names-person={props.namesPerson ? '' : undefined}
			className="mt-4 flex min-w-0 flex-col gap-1 text-sm"
		>
			<div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-muted-foreground">
				{author.kind === 'agentSession' ? <LivenessDot liveness={author.liveness} /> : null}
				<span className="min-w-0 truncate">
					{author.label}
					{' · '}
					<PostTimeText ms={post.createdAtMs} />
				</span>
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
	readonly thread: BoardThreadView;
	readonly posts: BoardLoadable<readonly BoardPostView[]> | null;
	readonly postIdsNamingPerson: ReadonlySet<string>;
}): ReactElement {
	const { thread, posts } = props;
	if (posts === null || posts.kind === 'loading') return <LoadingRows label="Loading posts" />;
	if (posts.kind === 'failed') return <FailedRead message={posts.message} />;
	if (posts.value.length === 0) {
		return (
			<p className="px-4.5 py-4 text-sm text-muted-foreground">No posts on this thread yet.</p>
		);
	}
	const [first, ...rest] = posts.value;
	return (
		<ol
			aria-label={`Posts on ${thread.title}`}
			className="mx-auto flex w-full max-w-2xl min-w-0 flex-col px-4.5 py-4"
		>
			{first === undefined ? null : (
				<BriefPost post={first} namesPerson={props.postIdsNamingPerson.has(first.postId)} />
			)}
			{rest.map((post) => (
				<ReplyPost
					key={post.postId}
					post={post}
					namesPerson={props.postIdsNamingPerson.has(post.postId)}
				/>
			))}
		</ol>
	);
}

/**
 * The Workbench reader pane: the selected thread's header (workspace, title and Reply on Board)
 * above its reading column, the opening post as a brief card and later posts below it, or a prompt
 * to pick a thread when none is selected.
 */
export function BoardsInboxReaderPane(props: {
	readonly thread: BoardThreadView | undefined;
	readonly posts: BoardLoadable<readonly BoardPostView[]> | null;
	readonly postIdsNamingPerson: ReadonlySet<string>;
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
}): ReactElement {
	const { thread, onReplyOnBoard } = props;
	if (thread === undefined) {
		return (
			<div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-16 text-center">
				<MessagesSquareIcon className="size-6 text-faint-foreground" aria-hidden="true" />
				<p className="max-w-xs text-sm text-muted-foreground">
					Select a thread from the list to read posts and seated agents.
				</p>
			</div>
		);
	}
	return (
		<div
			id={boardThreadDetailId(thread.threadId)}
			data-board-thread-detail={thread.threadId}
			className="flex min-w-0 flex-col"
		>
			<div className="sticky top-0 z-10 flex min-w-0 items-center gap-2.5 border-b border-wb-border bg-wb-pane px-4.5 py-3">
				<Badge variant="accent" mono>
					{thread.workspaceName}
				</Badge>
				<h2 className="min-w-0 truncate text-sm font-bold text-foreground">{thread.title}</h2>
				{/* Archived threads take no new posts; the badge says why Reply on Board is gone. */}
				{thread.state === 'archived' ? <ThreadStateBadge state={thread.state} /> : null}
				{onReplyOnBoard === undefined || thread.state === 'archived' ? null : (
					<Button
						type="button"
						size="sm"
						className="ml-auto"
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
			</div>
			<ThreadPosts
				thread={thread}
				posts={props.posts}
				postIdsNamingPerson={props.postIdsNamingPerson}
			/>
		</div>
	);
}
