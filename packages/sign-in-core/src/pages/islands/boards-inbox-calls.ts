import {
	formatPartialBoardFailureMessage,
	type BoardWorkspaceFailure,
	type BoardAuthorView,
	type BoardInboxItemView,
	type BoardLoadable,
	type BoardPostView,
	type BoardSeatedActorView,
	type BoardThreadView,
} from '@agent-collaboration/switchboard-auth-ui/boards';

import type {
	OrganizationAdminCallOutcome,
	OrganizationAdminLink,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type {
	BoardThreadCursor,
	PersonBoardIdentity,
	PersonBoardThreadSummary,
	PersonInboxItem,
	PersonLinkCallName,
	PersonSeatedActor,
} from '#sign-in-core/person-link/person-link-calls';

/** The workspaces the Boards view reads: those the Manage listing showed the person. */
export interface BoardWorkspace {
	readonly workspaceId: string;
	readonly name: string;
}

/** Items asked for on each explicit read. */
const boardPageLimit = 100;
export const maxPostConfirmationDrainPages = 20;

export interface WorkspaceThreadCursorEntry {
	readonly next: BoardThreadCursor;
	readonly seenKeys: ReadonlySet<string>;
}
export type WorkspaceThreadCursors = ReadonlyMap<string, WorkspaceThreadCursorEntry>;
interface InboxWorkspaceCursor {
	readonly after: string;
	readonly seenKeys: ReadonlySet<string>;
}
export type PersonInboxCursor =
	| ({ readonly kind: 'aggregate' } & InboxWorkspaceCursor)
	| { readonly kind: 'per-workspace'; readonly cursors: ReadonlyMap<string, InboxWorkspaceCursor> };
export interface ThreadPostsCursorState {
	readonly nextCursor: string;
	readonly seenKeys: ReadonlySet<string>;
}

const noAnswerWords = 'Switchboard did not answer. Try again.';

type FailedOutcome = Exclude<
	OrganizationAdminCallOutcome<PersonLinkCallName>,
	{ readonly kind: 'answered' }
>;

type PageFailure = FailedOutcome | { readonly kind: 'paging-failed'; readonly message: string };
type BoardPages<Page> = { readonly kind: 'loaded'; readonly value: readonly Page[] } | PageFailure;

export type BoardReadFailure = Extract<BoardLoadable<never>, { kind: 'failed' }> & {
	readonly refused?: boolean;
};

function failedRead(outcome: PageFailure): BoardReadFailure {
	switch (outcome.kind) {
		case 'paging-failed':
			return { kind: 'failed', message: outcome.message };
		case 'link-refused':
			switch (outcome.reason.kind) {
				case 'notPermitted':
					return {
						kind: 'failed',
						refused: true,
						message: 'You do not have permission to read this board.',
					};
				case 'authorityLapsed':
				case 'sessionProofNotAccepted':
					return { kind: 'failed', refused: true, message: 'Sign in again to view this board.' };
				case 'wrongTarget':
				case 'unknownCall':
				case 'centralFault':
					return {
						kind: 'failed',
						message: 'Switchboard could not load this board. Refresh to try again.',
					};
				default:
					return outcome.reason satisfies never;
			}
		case 'signed-out':
			return { kind: 'failed', refused: true, message: 'Sign in again to view this board.' };
		case 'unavailable':
		case 'not-confirmed':
			return { kind: 'failed', message: noAnswerWords };
		default:
			return outcome satisfies never;
	}
}

function threadCursorKey(cursor: BoardThreadCursor): string {
	return `${String(cursor.lastActivityAtMs)}:${cursor.threadId}`;
}

function shortId(id: string): string {
	return id.length > 12 ? `…${id.slice(-8)}` : id;
}

/** A seated actor as the view shows it; an agent session carries its address from its identity. */
export function toSeatedActorView(actor: PersonSeatedActor): BoardSeatedActorView {
	const { identity } = actor;
	switch (identity.kind) {
		case 'agentSession':
			return {
				kind: 'agentSession',
				actorId: actor.actorId,
				displayName: actor.displayName,
				machineId: identity.session.machineId,
				sessionId: identity.session.sessionId,
				liveness: actor.sessionLiveness,
			};
		case 'person':
			return { kind: 'person', actorId: actor.actorId, displayName: actor.displayName };
		case 'unknown':
			return {
				kind: 'unknown',
				actorId: actor.actorId,
				displayName: actor.displayName.trim() || 'Unknown actor',
			};
		default:
			return identity satisfies never;
	}
}

/**
 * Who wrote a post: named from the actors central described when one matches, else from the
 * identity alone (a shortened ID or a neutral label for historical authors).
 */
export function toAuthorView(props: {
	readonly authorActorId: string;
	readonly identity: PersonBoardIdentity;
	readonly actors: readonly PersonSeatedActor[];
}): BoardAuthorView {
	const known = props.actors.find((actor) => actor.actorId === props.authorActorId);
	const { identity } = props;
	switch (identity.kind) {
		case 'agentSession':
			return {
				kind: 'agentSession',
				label: known?.displayName ?? `Agent ${shortId(identity.session.sessionId)}`,
				machineId: identity.session.machineId,
				sessionId: identity.session.sessionId,
				liveness: known?.sessionLiveness ?? null,
				...(known === undefined ? { isUnnamedFallback: true } : {}),
			};
		case 'person':
			return {
				kind: 'person',
				label: known?.displayName ?? `Person ${shortId(identity.personId)}`,
				personId: identity.personId,
			};
		case 'unknown':
			return { kind: 'unknown', label: known?.displayName.trim() || 'Unknown actor' };
		default:
			return identity satisfies never;
	}
}

export function toThreadView(
	summary: PersonBoardThreadSummary,
	workspaceName: string,
): BoardThreadView {
	return {
		workspaceId: summary.workspaceId,
		workspaceName,
		threadId: summary.threadId,
		title: summary.title,
		state: summary.state,
		postCount: summary.postCount,
		lastActivityAtMs: summary.lastActivityAtMs,
		lastPostAtMs: summary.lastPostAtMs,
		lastPostPreview: summary.lastPostPreview,
		seatedActors: summary.seatedActors.map(toSeatedActorView),
	};
}

/** Commit a workspace's rows only after its final page. A lost link also covers every unread workspace. */
async function readBoardWorkspaces<Item>(props: {
	readonly subject: 'threads' | 'mentions';
	readonly workspaces: readonly BoardWorkspace[];
	readonly read: (workspaceId: string) => Promise<BoardPages<readonly Item[]>>;
	readonly collect: (item: Item, workspace: BoardWorkspace) => void;
}): Promise<{
	readonly failure: BoardReadFailure | null;
	readonly failedWorkspaces: readonly BoardWorkspaceFailure[];
}> {
	const failedWorkspaces: BoardWorkspaceFailure[] = [];
	let succeededWorkspaces = 0;
	async function readNext(index: number): Promise<BoardReadFailure | null> {
		const workspace = props.workspaces[index];
		if (workspace === undefined) return null;
		const pages = await props.read(workspace.workspaceId);
		if (pages.kind === 'loaded') {
			succeededWorkspaces += 1;
			for (const page of pages.value) {
				for (const item of page) props.collect(item, workspace);
			}
			return readNext(index + 1);
		}
		const failure = failedRead(pages);
		const linkFatal =
			pages.kind !== 'paging-failed' &&
			(pages.kind !== 'link-refused' ||
				pages.reason.kind === 'authorityLapsed' ||
				pages.reason.kind === 'sessionProofNotAccepted');
		if (linkFatal && succeededWorkspaces === 0) return failure;
		for (const unread of linkFatal ? props.workspaces.slice(index) : [workspace]) {
			failedWorkspaces.push({
				workspaceId: unread.workspaceId,
				workspaceName: unread.name,
				message: failure.message,
			});
		}
		return linkFatal ? null : readNext(index + 1);
	}
	const linkFailure = await readNext(0);
	if (linkFailure) return { failure: linkFailure, failedWorkspaces: [] };
	const first = failedWorkspaces[0];
	if (succeededWorkspaces > 0 || first === undefined) return { failure: null, failedWorkspaces };
	const message = failedWorkspaces.every((failure) => failure.message === first.message)
		? first.message
		: formatPartialBoardFailureMessage(props.subject, failedWorkspaces);
	return { failure: { kind: 'failed', message }, failedWorkspaces };
}

/** Every successfully read workspace's threads, newest activity first. */
export async function loadWorkspaceThreadsPage(props: {
	readonly link: OrganizationAdminLink;
	readonly workspaces: readonly BoardWorkspace[];
	readonly cursors?: WorkspaceThreadCursors;
	readonly nextId: () => string;
}): Promise<{
	readonly threads: BoardLoadable<readonly BoardThreadView[]>;
	readonly seatedActors: readonly PersonSeatedActor[];
	readonly failedWorkspaces: readonly BoardWorkspaceFailure[];
	readonly nextCursors: WorkspaceThreadCursors;
}> {
	const threads: BoardThreadView[] = [];
	const seatedActors: PersonSeatedActor[] = [];
	const nextCursors = new Map<string, WorkspaceThreadCursorEntry>();
	const { failure, failedWorkspaces } = await readBoardWorkspaces<PersonBoardThreadSummary>({
		subject: 'threads',
		workspaces: props.workspaces.filter(
			(workspace) => props.cursors === undefined || props.cursors.has(workspace.workspaceId),
		),
		read: async (workspaceId) => {
			const previous = props.cursors?.get(workspaceId);
			const outcome = await props.link.sendOnce({
				call: 'listWorkspaceThreads',
				body: {
					operationId: props.nextId(),
					workspaceId,
					after: previous?.next ?? null,
					limit: boardPageLimit,
				},
			});
			if (outcome.kind !== 'answered') return outcome;
			const next = outcome.answer.next;
			if (next !== null) {
				const key = threadCursorKey(next);
				if (previous?.seenKeys.has(key)) return { kind: 'paging-failed', message: noAnswerWords };
				nextCursors.set(workspaceId, { next, seenKeys: new Set(previous?.seenKeys).add(key) });
			}
			return { kind: 'loaded', value: [outcome.answer.threads] };
		},
		collect: (summary, workspace) => {
			threads.push(toThreadView(summary, workspace.name));
			seatedActors.push(...summary.seatedActors);
		},
	});
	return {
		threads: failure ?? { kind: 'loaded', value: mergeLoadedThreads([], threads) },
		seatedActors,
		failedWorkspaces,
		nextCursors,
	};
}

export function mergeLoadedThreads(
	existing: readonly BoardThreadView[],
	incoming: readonly BoardThreadView[],
): readonly BoardThreadView[] {
	return [
		...new Map([...existing, ...incoming].map((thread) => [thread.threadId, thread])).values(),
	].toSorted(
		(left, right) =>
			(right.lastActivityAtMs ?? right.lastPostAtMs ?? 0) -
				(left.lastActivityAtMs ?? left.lastPostAtMs ?? 0) ||
			right.threadId.localeCompare(left.threadId),
	);
}

export function mergeSeatedActors(
	existing: readonly PersonSeatedActor[],
	incoming: readonly PersonSeatedActor[],
): readonly PersonSeatedActor[] {
	return [...new Map([...existing, ...incoming].map((actor) => [actor.actorId, actor])).values()];
}

export function mergeInboxItems(
	existing: readonly BoardInboxItemView[],
	incoming: readonly BoardInboxItemView[],
): readonly BoardInboxItemView[] {
	return [
		...new Map([...existing, ...incoming].map((item) => [item.postId, item])).values(),
	].toSorted((left, right) => right.postId.localeCompare(left.postId));
}

export function appendThreadPosts(
	existing: readonly BoardPostView[],
	incoming: readonly BoardPostView[],
): readonly BoardPostView[] {
	return [
		...new Map([...existing, ...incoming].map((post) => [post.postId, post])).values(),
	].toSorted((left, right) => left.postId.localeCompare(right.postId));
}

function toInboxItemView(props: {
	readonly item: PersonInboxItem;
	readonly workspaceNames: ReadonlyMap<string, string>;
	readonly threadTitles: ReadonlyMap<string, string>;
	readonly actors: readonly PersonSeatedActor[];
}): BoardInboxItemView {
	const { item } = props;
	return {
		workspaceId: item.workspaceId,
		workspaceName: props.workspaceNames.get(item.workspaceId) ?? shortId(item.workspaceId),
		threadId: item.threadId,
		threadTitle: props.threadTitles.get(item.threadId) ?? null,
		postId: item.postId,
		author: toAuthorView({
			authorActorId: item.authorActorId,
			identity: item.authorIdentity,
			actors: props.actors,
		}),
		markdown: item.body,
		createdAtMs: item.createdAtMs,
		read: item.read,
	};
}

/** The posts naming the person across every workspace they may view, newest first. */
export async function loadPersonInboxPage(props: {
	readonly link: OrganizationAdminLink;
	readonly workspaces: readonly BoardWorkspace[];
	readonly threads: readonly BoardThreadView[];
	readonly seatedActors: readonly PersonSeatedActor[];
	readonly nextId: () => string;
	readonly cursor?: PersonInboxCursor;
}): Promise<{
	readonly inbox: BoardLoadable<readonly BoardInboxItemView[]>;
	readonly failedWorkspaces: readonly BoardWorkspaceFailure[];
	readonly nextCursor: PersonInboxCursor | null;
}> {
	const cursors = new Map<string, InboxWorkspaceCursor>();
	const aggregate: { next: InboxWorkspaceCursor | null } = { next: null };
	async function readInbox(
		workspaceId: string | null,
	): Promise<BoardPages<readonly PersonInboxItem[]>> {
		const previous =
			props.cursor?.kind === 'aggregate'
				? props.cursor
				: workspaceId === null
					? undefined
					: props.cursor?.cursors.get(workspaceId);
		const outcome = await props.link.sendOnce({
			call: 'fetchPersonInbox',
			body: {
				operationId: props.nextId(),
				workspaceId,
				after: previous?.after ?? null,
				limit: boardPageLimit,
			},
		});
		if (outcome.kind !== 'answered') return outcome;
		const next = outcome.answer.next;
		if (next !== null) {
			if (previous?.seenKeys.has(next)) return { kind: 'paging-failed', message: noAnswerWords };
			const continuation = { after: next, seenKeys: new Set(previous?.seenKeys).add(next) };
			if (workspaceId === null) aggregate.next = continuation;
			else cursors.set(workspaceId, continuation);
		}
		return { kind: 'loaded', value: [outcome.answer.items] };
	}
	const workspaceNames = new Map(props.workspaces.map((ws) => [ws.workspaceId, ws.name]));
	const threadTitles = new Map(props.threads.map((thread) => [thread.threadId, thread.title]));
	function loadedInbox(
		items: readonly PersonInboxItem[],
	): BoardLoadable<readonly BoardInboxItemView[]> {
		return {
			kind: 'loaded',
			value: items.map((item) =>
				toInboxItemView({ item, workspaceNames, threadTitles, actors: props.seatedActors }),
			),
		};
	}
	if (props.cursor?.kind !== 'per-workspace') {
		const pages = await readInbox(null);
		if (pages.kind === 'loaded') {
			return {
				inbox: loadedInbox(pages.value.flat()),
				failedWorkspaces: [],
				nextCursor: aggregate.next === null ? null : { kind: 'aggregate', ...aggregate.next },
			};
		}
		if (
			props.cursor !== undefined ||
			pages.kind !== 'link-refused' ||
			pages.reason.kind !== 'centralFault' ||
			props.workspaces.length <= 1
		) {
			const { kind, message } = failedRead(pages);
			return { inbox: { kind, message }, failedWorkspaces: [], nextCursor: props.cursor ?? null };
		}
	}

	const byPostId = new Map<string, PersonInboxItem>();
	const { failure, failedWorkspaces } = await readBoardWorkspaces<PersonInboxItem>({
		subject: 'mentions',
		workspaces: props.workspaces.filter(
			(workspace) =>
				props.cursor?.kind !== 'per-workspace' || props.cursor.cursors.has(workspace.workspaceId),
		),
		read: readInbox,
		collect: (item) => {
			if (!byPostId.has(item.postId)) byPostId.set(item.postId, item);
		},
	});
	const newestFirst = [...byPostId.values()].toSorted((left, right) =>
		right.postId.localeCompare(left.postId),
	);
	return {
		inbox: failure ?? loadedInbox(newestFirst),
		failedWorkspaces,
		nextCursor: cursors.size === 0 ? null : { kind: 'per-workspace', cursors },
	};
}

/** One thread's posts (every page), oldest first, each author named from its page's actors. */
export async function loadThreadPostsPage(props: {
	readonly link: OrganizationAdminLink;
	readonly workspaceId: string;
	readonly threadId: string;
	readonly nextId: () => string;
	readonly cursor?: string | null;
	readonly seenKeys?: ReadonlySet<string>;
}): Promise<
	| {
			readonly kind: 'loaded';
			readonly posts: readonly BoardPostView[];
			readonly nextCursor: ThreadPostsCursorState | null;
	  }
	| BoardReadFailure
> {
	const outcome = await props.link.sendOnce({
		call: 'listThreadPosts',
		body: {
			operationId: props.nextId(),
			workspaceId: props.workspaceId,
			threadId: props.threadId,
			order: 'ascending',
			cursor: props.cursor ?? null,
			limit: boardPageLimit,
		},
	});
	if (outcome.kind !== 'answered') return failedRead(outcome);
	const { posts, actors, nextCursor } = outcome.answer;
	if (nextCursor !== null && props.seenKeys?.has(nextCursor))
		return { kind: 'failed', message: noAnswerWords };
	return {
		kind: 'loaded',
		nextCursor:
			nextCursor === null
				? null
				: { nextCursor, seenKeys: new Set(props.seenKeys).add(nextCursor) },
		posts: posts.map((post): BoardPostView => ({
			postId: post.postId,
			author: toAuthorView({
				authorActorId: post.authorActorId,
				identity: post.authorIdentity,
				actors,
			}),
			markdown: post.body,
			createdAtMs: post.createdAtMs,
		})),
	};
}

export interface FetchedPostPage {
	readonly posts: readonly BoardPostView[];
	readonly nextCursor: ThreadPostsCursorState | null;
	readonly lastFetchedCursor: string | null;
}

export async function loadThreadPostsThroughConfirmation(props: {
	readonly link: OrganizationAdminLink;
	readonly workspaceId: string;
	readonly threadId: string;
	readonly startCursor: string | null;
	readonly seenKeys?: ReadonlySet<string>;
	readonly nextId: () => string;
}): Promise<
	| (FetchedPostPage & {
			readonly kind: 'loaded';
			readonly precedingPages: readonly FetchedPostPage[];
			readonly lastPage: FetchedPostPage;
	  })
	| BoardReadFailure
> {
	let cursor = props.startCursor;
	let seenKeys = props.seenKeys ?? new Set<string>();
	let posts: readonly BoardPostView[] = [];
	const precedingPages: FetchedPostPage[] = [];
	for (let count = 0; count < maxPostConfirmationDrainPages; count += 1) {
		const page = await loadThreadPostsPage({ ...props, cursor, seenKeys });
		if (page.kind === 'failed') return page;
		posts = appendThreadPosts(posts, page.posts);
		const fetched = { ...page, lastFetchedCursor: cursor };
		if (page.nextCursor === null || count + 1 === maxPostConfirmationDrainPages)
			return { ...fetched, posts, precedingPages, lastPage: fetched };
		precedingPages.push(fetched);
		cursor = page.nextCursor.nextCursor;
		seenKeys = page.nextCursor.seenKeys;
	}
	return { kind: 'failed', message: noAnswerWords };
}
