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

/** Items asked for per page; each read follows central's continuation cursor to the last page. */
const boardPageLimit = 100;
/**
 * Defensive upper bound on pages per read (10,000 items at the page limit), matching the workspace
 * listing's bound. A read that would need more fails visibly rather than showing a silent prefix.
 */
export const maxBoardReadPages = 100;

const noAnswerWords = 'Switchboard did not answer. Try again.';
const tooManyPagesWords = `Switchboard listed more than ${String(maxBoardReadPages * boardPageLimit)} items; this view cannot show them all.`;

type FailedOutcome = Exclude<
	OrganizationAdminCallOutcome<PersonLinkCallName>,
	{ readonly kind: 'answered' }
>;

type PageFailure = FailedOutcome | { readonly kind: 'paging-failed'; readonly message: string };
type BoardPages<Page> = { readonly kind: 'loaded'; readonly value: readonly Page[] } | PageFailure;

type BoardReadFailure = Extract<BoardLoadable<never>, { kind: 'failed' }>;

function failedRead(outcome: PageFailure): BoardReadFailure {
	switch (outcome.kind) {
		case 'paging-failed':
			return { kind: 'failed', message: outcome.message };
		case 'link-refused':
			switch (outcome.reason.kind) {
				case 'notPermitted':
					return { kind: 'failed', message: 'You do not have permission to read this board.' };
				case 'authorityLapsed':
				case 'sessionProofNotAccepted':
					return { kind: 'failed', message: 'Sign in again to view this board.' };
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
		case 'unavailable':
		case 'not-confirmed':
			return { kind: 'failed', message: noAnswerWords };
		default:
			return outcome satisfies never;
	}
}

/** One answered page: its items and central's cursor for the next page, null on the last. */
type BoardPageRead<Page, Cursor> =
	| { readonly kind: 'answered'; readonly page: Page; readonly continuation: Cursor | null }
	| FailedOutcome;

/**
 * Every page of one read, in central's order: asks with a null cursor, then with each continuation
 * until central answers null. A cursor that repeats (central would answer the same page forever) or
 * a read past `maxBoardReadPages` fails the whole read, so no page is ever silently dropped.
 */
function readEveryBoardPage<Page, Cursor = string>(
	readPage: (cursor: Cursor | null) => Promise<BoardPageRead<Page, Cursor>>,
	cursorKey: (cursor: Cursor) => string = String,
): Promise<BoardPages<Page>> {
	const pages: Page[] = [];
	const seenCursors = new Set<string>();
	async function readNext(cursor: Cursor | null): Promise<BoardPages<Page>> {
		if (pages.length === maxBoardReadPages)
			return { kind: 'paging-failed', message: tooManyPagesWords };
		const read: BoardPageRead<Page, Cursor> = await readPage(cursor);
		if (read.kind !== 'answered') return read;
		pages.push(read.page);
		if (read.continuation === null) return { kind: 'loaded', value: pages };
		const key = cursorKey(read.continuation);
		if (seenCursors.has(key)) return { kind: 'paging-failed', message: noAnswerWords };
		seenCursors.add(key);
		return readNext(read.continuation);
	}
	return readNext(null);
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
			};
		case 'person':
			return {
				kind: 'person',
				label: known?.displayName ?? `Person ${shortId(identity.personId)}`,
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
export async function loadWorkspaceThreads(props: {
	readonly link: OrganizationAdminLink;
	readonly workspaces: readonly BoardWorkspace[];
	readonly nextId: () => string;
}): Promise<{
	readonly threads: BoardLoadable<readonly BoardThreadView[]>;
	readonly seatedActors: readonly PersonSeatedActor[];
	readonly failedWorkspaces: readonly BoardWorkspaceFailure[];
}> {
	const threads: BoardThreadView[] = [];
	const seatedActors: PersonSeatedActor[] = [];
	const { failure, failedWorkspaces } = await readBoardWorkspaces<PersonBoardThreadSummary>({
		subject: 'threads',
		workspaces: props.workspaces,
		read: (workspaceId) =>
			readEveryBoardPage<readonly PersonBoardThreadSummary[], BoardThreadCursor>(
				async (after) => {
					const outcome = await props.link.sendOnce({
						call: 'listWorkspaceThreads',
						body: { operationId: props.nextId(), workspaceId, after, limit: boardPageLimit },
					});
					return outcome.kind === 'answered'
						? { kind: 'answered', page: outcome.answer.threads, continuation: outcome.answer.next }
						: outcome;
				},
				(cursor) => `${String(cursor.lastActivityAtMs)}:${cursor.threadId}`,
			),
		collect: (summary, workspace) => {
			threads.push(toThreadView(summary, workspace.name));
			seatedActors.push(...summary.seatedActors);
		},
	});
	threads.sort(
		(left, right) =>
			(right.lastActivityAtMs ?? right.lastPostAtMs ?? 0) -
				(left.lastActivityAtMs ?? left.lastPostAtMs ?? 0) ||
			right.threadId.localeCompare(left.threadId),
	);
	return { threads: failure ?? { kind: 'loaded', value: threads }, seatedActors, failedWorkspaces };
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
export async function loadPersonInbox(props: {
	readonly link: OrganizationAdminLink;
	readonly workspaces: readonly BoardWorkspace[];
	readonly threads: readonly BoardThreadView[];
	readonly seatedActors: readonly PersonSeatedActor[];
	readonly nextId: () => string;
}): Promise<{
	readonly inbox: BoardLoadable<readonly BoardInboxItemView[]>;
	readonly failedWorkspaces: readonly BoardWorkspaceFailure[];
}> {
	function readInbox(workspaceId: string | null): Promise<BoardPages<readonly PersonInboxItem[]>> {
		return readEveryBoardPage(async (after) => {
			const outcome = await props.link.sendOnce({
				call: 'fetchPersonInbox',
				body: { operationId: props.nextId(), workspaceId, after, limit: boardPageLimit },
			});
			return outcome.kind === 'answered'
				? { kind: 'answered', page: outcome.answer.items, continuation: outcome.answer.next }
				: outcome;
		});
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
	const pages = await readInbox(null);
	if (pages.kind === 'loaded')
		return { inbox: loadedInbox(pages.value.flat()), failedWorkspaces: [] };
	if (
		pages.kind !== 'link-refused' ||
		pages.reason.kind !== 'centralFault' ||
		props.workspaces.length <= 1
	) {
		return { inbox: failedRead(pages), failedWorkspaces: [] };
	}

	const byPostId = new Map<string, PersonInboxItem>();
	const { failure, failedWorkspaces } = await readBoardWorkspaces<PersonInboxItem>({
		subject: 'mentions',
		workspaces: props.workspaces,
		read: readInbox,
		collect: (item) => {
			if (!byPostId.has(item.postId)) byPostId.set(item.postId, item);
		},
	});
	const newestFirst = [...byPostId.values()].toSorted((left, right) =>
		right.postId.localeCompare(left.postId),
	);
	return { inbox: failure ?? loadedInbox(newestFirst), failedWorkspaces };
}

/** One thread's posts (every page), oldest first, each author named from its page's actors. */
export async function loadThreadPosts(props: {
	readonly link: OrganizationAdminLink;
	readonly workspaceId: string;
	readonly threadId: string;
	readonly nextId: () => string;
}): Promise<BoardLoadable<readonly BoardPostView[]>> {
	const pages = await readEveryBoardPage(async (cursor) => {
		const outcome = await props.link.sendOnce({
			call: 'listThreadPosts',
			body: {
				operationId: props.nextId(),
				workspaceId: props.workspaceId,
				threadId: props.threadId,
				order: 'ascending',
				cursor,
				limit: boardPageLimit,
			},
		});
		return outcome.kind === 'answered'
			? { kind: 'answered', page: outcome.answer, continuation: outcome.answer.nextCursor }
			: outcome;
	});
	if (pages.kind !== 'loaded') return failedRead(pages);
	return {
		kind: 'loaded',
		value: pages.value.flatMap(({ posts, actors }) =>
			posts.map((post): BoardPostView => ({
				postId: post.postId,
				author: toAuthorView({
					authorActorId: post.authorActorId,
					identity: post.authorIdentity,
					actors,
				}),
				markdown: post.body,
				createdAtMs: post.createdAtMs,
			})),
		),
	};
}
