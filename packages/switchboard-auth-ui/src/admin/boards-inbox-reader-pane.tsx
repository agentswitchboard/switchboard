import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { cn } from 'cn';
import { MessagesSquareIcon, ReplyIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import {
	boardThreadDetailId,
	FailedRead,
	LoadingRows,
	PostMarkdown,
	PostTime,
	ThreadStateBadge,
} from './boards-inbox-parts';
import type {
	BoardLoadable,
	BoardPostView,
	BoardReplyTarget,
	BoardThreadView,
} from './boards-inbox-view-model';

function ThreadPosts(props: {
	readonly thread: BoardThreadView;
	readonly posts: BoardLoadable<readonly BoardPostView[]> | null;
	readonly postIdsNamingPerson: ReadonlySet<string>;
}): ReactElement {
	const { thread, posts } = props;
	if (posts === null || posts.kind === 'loading') return <LoadingRows label="Loading posts" />;
	if (posts.kind === 'failed') return <FailedRead message={posts.message} />;
	if (posts.value.length === 0) {
		return <p className="px-4 py-3 text-sm text-muted-foreground">No posts on this thread yet.</p>;
	}
	return (
		<ol aria-label={`Posts on ${thread.title}`} className="flex min-w-0 flex-col gap-2.5 p-4">
			{posts.value.map((post) => (
				<li
					key={post.postId}
					data-board-post={post.postId}
					className={cn(
						'flex min-w-0 flex-col gap-1.5 rounded-md border bg-wb-raised/60 px-3 py-2.5',
						props.postIdsNamingPerson.has(post.postId)
							? 'border-wb-border-attention'
							: 'border-wb-border',
					)}
				>
					<div className="flex min-w-0 items-center gap-2 text-xs">
						<span className="min-w-0 truncate font-semibold text-foreground">
							{post.author.label}
						</span>
						<PostTime ms={post.createdAtMs} />
					</div>
					<PostMarkdown markdown={post.markdown} />
				</li>
			))}
		</ol>
	);
}

/**
 * The Workbench reader pane: the selected thread's header (title, workspace, state and Reply on
 * Board) above its posts in order, or a prompt to pick a thread when none is selected.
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
			<div className="sticky top-0 z-10 flex min-w-0 flex-wrap items-center gap-2 border-b border-wb-border bg-wb-pane px-4 py-3">
				<h2 className="min-w-0 truncate text-base font-semibold text-foreground">{thread.title}</h2>
				<Badge variant="accent" mono>
					{thread.workspaceName}
				</Badge>
				<ThreadStateBadge state={thread.state} />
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
