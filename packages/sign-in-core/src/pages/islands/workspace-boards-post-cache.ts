import type { QueryClient, QueryKey } from '@tanstack/react-query';

import { appendThreadPosts, type FetchedPostPage } from './boards-inbox-calls';

export interface CachedThreadPosts extends FetchedPostPage {
	/** Posts preceding the page that will be replaced on the next revalidation. */
	readonly pageBoundaryCount?: number;
	readonly staleMessage?: string;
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

export function recordPage(
	previous: CachedThreadPosts | undefined,
	page: FetchedPostPage,
): CachedThreadPosts {
	const earlier =
		page.lastFetchedCursor === null || !previous
			? []
			: page.lastFetchedCursor === previous.lastFetchedCursor
				? previous.posts.slice(0, previous.pageBoundaryCount ?? 0)
				: previous.posts;
	return {
		posts: page.lastFetchedCursor === null ? page.posts : appendThreadPosts(earlier, page.posts),
		pageBoundaryCount: earlier.length,
		nextCursor: page.nextCursor,
		lastFetchedCursor: page.lastFetchedCursor,
	};
}

// A continuation can land while the previous tail is being revalidated.
// Replace the requested page, keeping the newer tail and its cursor boundary.
export function refreshPostPage(
	requested: CachedThreadPosts | undefined,
	latest: CachedThreadPosts | undefined,
	page: FetchedPostPage,
): CachedThreadPosts {
	if (!requested || !latest || latest.lastFetchedCursor === page.lastFetchedCursor)
		return recordPage(latest, page);
	const refreshed = recordPage(requested, page);
	const later = latest.posts.slice(requested.posts.length);
	const posts = appendThreadPosts(refreshed.posts, later);
	const tailSize = latest.posts.length - (latest.pageBoundaryCount ?? 0);
	return {
		posts,
		nextCursor: latest.nextCursor,
		lastFetchedCursor: latest.lastFetchedCursor,
		pageBoundaryCount: Math.max(0, posts.length - tailSize),
	};
}

export function trimPostCache(client: QueryClient, key: QueryKey): void {
	const entries = client
		.getQueryCache()
		.findAll({ queryKey: [...key.slice(0, 4), { shape: 'boards-pages' }] })
		.filter((query) => query.state.data !== undefined);
	if (entries.length < 50) return;
	const oldest = entries
		.filter((query) => !query.getObserversCount())
		.toSorted((left, right) => left.state.dataUpdatedAt - right.state.dataUpdatedAt);
	for (const query of oldest.slice(0, entries.length - 49))
		client.removeQueries({ queryKey: query.queryKey, exact: true });
}
