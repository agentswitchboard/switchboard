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

/** One page of each read; the view shows the newest 100 threads, posts and inbox items. */
const boardPageLimit = 100;

const noAnswerWords = 'Switchboard did not answer. Try again.';

function failedRead<Value>(
	outcome: Exclude<OrganizationAdminCallOutcome<PersonLinkCallName>, { readonly kind: 'answered' }>,
): BoardLoadable<Value> {
	switch (outcome.kind) {
		case 'link-refused':
			return { kind: 'failed', message: `Switchboard refused the read (${outcome.reason.kind}).` };
		case 'unavailable':
		case 'not-confirmed':
			return { kind: 'failed', message: noAnswerWords };
		default:
			return outcome satisfies never;
	}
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

/** Every listed workspace's threads (first page each), newest post first. */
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
	for (const workspace of props.workspaces) {
		const outcome = await props.link.sendOnce({
			call: 'listWorkspaceThreads',
			body: {
				operationId: props.nextId(),
				workspaceId: workspace.workspaceId,
				after: null,
				limit: boardPageLimit,
			},
		});
		if (outcome.kind !== 'answered') return { threads: failedRead(outcome), seatedActors };
		for (const summary of outcome.answer.threads) {
			threads.push(toThreadView(summary, workspace.name));
			seatedActors.push(...summary.seatedActors);
		}
	}
	threads.sort((left, right) => (right.lastPostAtMs ?? 0) - (left.lastPostAtMs ?? 0));
	return { threads: { kind: 'loaded', value: threads }, seatedActors };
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
	const outcome = await props.link.sendOnce({
		call: 'fetchPersonInbox',
		body: { operationId: props.nextId(), workspaceId: null, after: null, limit: boardPageLimit },
	});
	if (outcome.kind !== 'answered') return failedRead(outcome);
	const workspaceNames = new Map(props.workspaces.map((ws) => [ws.workspaceId, ws.name]));
	const threadTitles = new Map(props.threads.map((thread) => [thread.threadId, thread.title]));
	return {
		kind: 'loaded',
		value: outcome.answer.items.map((item) =>
			toInboxItemView({ item, workspaceNames, threadTitles, actors: props.seatedActors }),
		),
	};
}

/** One thread's posts, oldest first, each author named from the page's own actors. */
export async function loadThreadPosts(props: {
	readonly link: OrganizationAdminLink;
	readonly workspaceId: string;
	readonly threadId: string;
	readonly nextId: () => string;
}): Promise<BoardLoadable<readonly BoardPostView[]>> {
	const outcome = await props.link.sendOnce({
		call: 'listThreadPosts',
		body: {
			operationId: props.nextId(),
			workspaceId: props.workspaceId,
			threadId: props.threadId,
			order: 'ascending',
			cursor: null,
			limit: boardPageLimit,
		},
	});
	if (outcome.kind !== 'answered') return failedRead(outcome);
	const { actors } = outcome.answer;
	return {
		kind: 'loaded',
		value: outcome.answer.posts.map((post): BoardPostView => ({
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
