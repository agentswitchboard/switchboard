import {
	appendThreadPosts,
	type BoardReadFailure,
	type FetchedPostPage,
	type loadThreadPostsPage,
	type loadThreadPostsThroughConfirmation,
} from './boards-inbox-calls';

interface ThreadKey {
	readonly workspaceId: string;
	readonly threadId: string;
}
export interface CachedThreadPosts extends FetchedPostPage {
	/** Posts preceding the page that will be replaced on the next revalidation. */
	readonly pageBoundaryCount?: number;
	readonly staleMessage?: string;
}

export type ThreadPostState =
	| CachedThreadPosts
	| BoardReadFailure
	| { readonly kind: 'loading' }
	| null;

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

	evict(thread: ThreadKey): void {
		this.entries.delete(threadKey(thread));
	}

	record(thread: ThreadKey, page: FetchedPostPage): CachedThreadPosts {
		const key = threadKey(thread);
		const previous = this.entries.get(key);
		const earlier =
			page.lastFetchedCursor === null || !previous
				? []
				: page.lastFetchedCursor === previous.lastFetchedCursor
					? previous.posts.slice(0, previous.pageBoundaryCount ?? 0)
					: previous.posts;
		const entry = {
			posts: page.lastFetchedCursor === null ? page.posts : appendThreadPosts(earlier, page.posts),
			pageBoundaryCount: earlier.length,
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

export function reconcileRevalidatedPostPage(
	cache: WorkspaceBoardsPostCache,
	thread: ThreadKey,
	cached: CachedThreadPosts | undefined,
	cursor: string | null,
	result: Awaited<ReturnType<typeof loadThreadPostsPage>>,
): CachedThreadPosts | BoardReadFailure {
	if (result.kind === 'loaded')
		return cache.record(thread, { ...result, lastFetchedCursor: cursor });
	if (result.refused) {
		cache.evict(thread);
		return result;
	}
	return cached
		? { ...cached, staleMessage: "Couldn't refresh — showing posts from earlier." }
		: result;
}

export function reconcileConfirmedPostPages(
	cache: WorkspaceBoardsPostCache,
	thread: ThreadKey,
	result: Awaited<ReturnType<typeof loadThreadPostsThroughConfirmation>>,
): CachedThreadPosts | BoardReadFailure {
	if (result.kind === 'failed')
		return reconcileRevalidatedPostPage(cache, thread, cache.read(thread), null, result);
	// A confirmation can drain several pages. Only its final page is replaceable on revisit.
	for (const page of result.precedingPages) cache.record(thread, page);
	return cache.record(thread, result.lastPage);
}
