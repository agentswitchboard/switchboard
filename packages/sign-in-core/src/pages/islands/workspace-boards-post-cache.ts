import type { BoardPostView } from '@agent-collaboration/switchboard-auth-ui/boards';

import { appendThreadPosts, type ThreadPostsCursorState } from './boards-inbox-calls';

interface ThreadKey {
	readonly workspaceId: string;
	readonly threadId: string;
}
export interface CachedThreadPosts {
	readonly posts: readonly BoardPostView[];
	readonly nextCursor: ThreadPostsCursorState | null;
	readonly lastFetchedCursor: string | null;
}

const maxCachedThreads = 50;

function threadKey(thread: ThreadKey): string {
	return `${thread.workspaceId}:${thread.threadId}`;
}

// Re-read the final visible page, retaining earlier pages and their cursor-cycle protection.
// The continuation returned by this page is allowed to repeat on a re-read.
export function lastPageRequest(cached: CachedThreadPosts | undefined): {
	readonly cursor: string | null;
	readonly seenKeys: ReadonlySet<string>;
} {
	const seenKeys = new Set(cached?.nextCursor?.seenKeys);
	if (cached?.nextCursor) seenKeys.delete(cached.nextCursor.nextCursor);
	if (cached?.lastFetchedCursor) seenKeys.add(cached.lastFetchedCursor);
	return { cursor: cached?.lastFetchedCursor ?? null, seenKeys };
}

export class WorkspaceBoardsPostCache {
	private readonly entries = new Map<string, CachedThreadPosts>();

	read(thread: ThreadKey): CachedThreadPosts | undefined {
		return this.entries.get(threadKey(thread));
	}

	record(thread: ThreadKey, page: CachedThreadPosts): CachedThreadPosts {
		const key = threadKey(thread);
		const previous = this.entries.get(key);
		const entry = {
			posts: previous ? appendThreadPosts(previous.posts, page.posts) : page.posts,
			nextCursor: page.nextCursor,
			lastFetchedCursor: page.lastFetchedCursor,
		};
		this.entries.delete(key);
		this.entries.set(key, entry);
		if (this.entries.size > maxCachedThreads) {
			const oldest = this.entries.keys().next();
			if (!oldest.done) this.entries.delete(oldest.value);
		}
		return entry;
	}

	clear(): void {
		this.entries.clear();
	}
}
