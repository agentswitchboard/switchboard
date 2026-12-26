import type { BoardReadFailure, FetchedPostPage } from './boards-inbox-calls';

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
