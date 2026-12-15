import type {
	BoardAuthorView,
	BoardInboxItemView,
	BoardLoadable,
	BoardPostView,
	BoardSeatedActorView,
	BoardThreadView,
} from '@agent-collaboration/switchboard-auth-ui/boards';

import type {
	OrganizationAdminCallOutcome,
	OrganizationAdminLink,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type {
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

function failedRead<Value>(outcome: FailedOutcome): BoardLoadable<Value> {
	switch (outcome.kind) {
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
type BoardPageRead<Page> =
	| { readonly kind: 'answered'; readonly page: Page; readonly continuation: string | null }
	| FailedOutcome;

/**
 * Every page of one read, in central's order: asks with a null cursor, then with each continuation
 * until central answers null. A cursor that repeats (central would answer the same page forever) or
 * a read past `maxBoardReadPages` fails the whole read, so no page is ever silently dropped.
 */
function readEveryBoardPage<Page>(
	readPage: (cursor: string | null) => Promise<BoardPageRead<Page>>,
): Promise<BoardLoadable<readonly Page[]>> {
	const pages: Page[] = [];
	const seenCursors = new Set<string>();
	async function readNext(cursor: string | null): Promise<BoardLoadable<readonly Page[]>> {
		if (pages.length === maxBoardReadPages) return { kind: 'failed', message: tooManyPagesWords };
		const read: BoardPageRead<Page> = await readPage(cursor);
		if (read.kind !== 'answered') return failedRead(read);
		pages.push(read.page);
		if (read.continuation === null) return { kind: 'loaded', value: pages };
		if (seenCursors.has(read.continuation)) return { kind: 'failed', message: noAnswerWords };
		seenCursors.add(read.continuation);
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
		default:
			return identity satisfies never;
	}
}

/**
 * Who wrote a post: named from the actors central described when one matches, else from the
 * identity alone (a session or person ID, shortened).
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
		lastPostAtMs: summary.lastPostAtMs,
		lastPostPreview: summary.lastPostPreview,
		seatedActors: summary.seatedActors.map(toSeatedActorView),
	};
}

/** Every listed workspace's threads (every page each), newest post first. */
export async function loadWorkspaceThreads(props: {
	readonly link: OrganizationAdminLink;
	readonly workspaces: readonly BoardWorkspace[];
	readonly nextId: () => string;
}): Promise<{
	readonly threads: BoardLoadable<readonly BoardThreadView[]>;
	readonly seatedActors: readonly PersonSeatedActor[];
}> {
	const threads: BoardThreadView[] = [];
	const seatedActors: PersonSeatedActor[] = [];
	async function readWorkspace(index: number): Promise<BoardLoadable<readonly BoardThreadView[]>> {
		const workspace = props.workspaces[index];
		if (workspace === undefined) {
			threads.sort((left, right) => (right.lastPostAtMs ?? 0) - (left.lastPostAtMs ?? 0));
			return { kind: 'loaded', value: threads };
		}
		const pages = await readEveryBoardPage(async (after) => {
			const outcome = await props.link.sendOnce({
				call: 'listWorkspaceThreads',
				body: {
					operationId: props.nextId(),
					workspaceId: workspace.workspaceId,
					after,
					limit: boardPageLimit,
				},
			});
			return outcome.kind === 'answered'
				? { kind: 'answered', page: outcome.answer.threads, continuation: outcome.answer.next }
				: outcome;
		});
		if (pages.kind !== 'loaded') return pages;
		for (const summary of pages.value.flat()) {
			threads.push(toThreadView(summary, workspace.name));
			seatedActors.push(...summary.seatedActors);
		}
		return readWorkspace(index + 1);
	}
	return { threads: await readWorkspace(0), seatedActors };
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
}): Promise<BoardLoadable<readonly BoardInboxItemView[]>> {
	const pages = await readEveryBoardPage(async (after) => {
		const outcome = await props.link.sendOnce({
			call: 'fetchPersonInbox',
			body: { operationId: props.nextId(), workspaceId: null, after, limit: boardPageLimit },
		});
		return outcome.kind === 'answered'
			? { kind: 'answered', page: outcome.answer.items, continuation: outcome.answer.next }
			: outcome;
	});
	if (pages.kind !== 'loaded') return pages;
	const workspaceNames = new Map(props.workspaces.map((ws) => [ws.workspaceId, ws.name]));
	const threadTitles = new Map(props.threads.map((thread) => [thread.threadId, thread.title]));
	return {
		kind: 'loaded',
		value: pages.value
			.flat()
			.map((item) =>
				toInboxItemView({ item, workspaceNames, threadTitles, actors: props.seatedActors }),
			),
	};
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
	if (pages.kind !== 'loaded') return pages;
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
