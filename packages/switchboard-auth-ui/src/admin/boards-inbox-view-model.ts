/**
 * What the Boards & Inbox view shows, in the view's own terms: the page that reads central's
 * person Board calls maps its answers here, so this package never depends on a wire.
 */

export type BoardSessionLiveness = 'active' | 'idle' | 'offline';

/** One actor seated on a thread. Only an agent session has a Mac and a session to nudge. */
export type BoardSeatedActorView =
	| {
			readonly kind: 'agentSession';
			readonly actorId: string;
			readonly displayName: string;
			readonly machineId: string;
			readonly sessionId: string;
			readonly liveness: BoardSessionLiveness;
	  }
	| { readonly kind: 'person'; readonly actorId: string; readonly displayName: string };

export interface BoardThreadView {
	readonly workspaceId: string;
	readonly workspaceName: string;
	readonly threadId: string;
	readonly title: string;
	readonly state: 'active' | 'archived';
	readonly postCount: number;
	readonly lastPostAtMs: number | null;
	readonly lastPostPreview: string | null;
	readonly seatedActors: readonly BoardSeatedActorView[];
}

/** Who wrote a post: a nudgeable agent session, or a person. */
export type BoardAuthorView =
	| {
			readonly kind: 'agentSession';
			readonly label: string;
			readonly machineId: string;
			readonly sessionId: string;
			readonly liveness: BoardSessionLiveness | null;
	  }
	| { readonly kind: 'person'; readonly label: string };

export interface BoardPostView {
	readonly postId: string;
	readonly author: BoardAuthorView;
	readonly markdown: string;
	readonly createdAtMs: number;
}

export interface BoardInboxItemView {
	readonly workspaceId: string;
	readonly workspaceName: string;
	readonly threadId: string;
	/** The thread's title when the page has listed its workspace's threads. */
	readonly threadTitle: string | null;
	readonly postId: string;
	readonly author: BoardAuthorView;
	readonly markdown: string;
	readonly createdAtMs: number;
	readonly read: boolean;
}

/** A read the page made: still loading, answered, or failed with words for the person. */
export type BoardLoadable<Value> =
	| { readonly kind: 'loading' }
	| { readonly kind: 'loaded'; readonly value: Value }
	| { readonly kind: 'failed'; readonly message: string };

/** Which slice of the Boards the person is looking at; null means no filter on that axis. */
export interface BoardsInboxFilter {
	/** Only posts naming the person: hides the workspace threads. */
	readonly myInboxOnly: boolean;
	readonly workspaceId: string | null;
	/** D7: threads where at least one currently seated agent session runs on this Mac. */
	readonly machineId: string | null;
}

export const allBoardsFilter: BoardsInboxFilter = {
	myInboxOnly: false,
	workspaceId: null,
	machineId: null,
};

/** Where Reply on Board opens the composer. */
export interface BoardReplyTarget {
	readonly workspaceId: string;
	readonly workspaceName: string;
	readonly threadId: string;
	readonly threadTitle: string | null;
}

/** Whom Nudge opens the composer on, and the thread it came from (for Post on Board instead). */
export interface BoardNudgeTarget {
	readonly workspaceId: string;
	readonly workspaceName: string;
	readonly machineId: string;
	readonly sessionId: string;
	readonly recipientLabel: string;
	readonly liveness: BoardSessionLiveness | null;
	readonly sourceThreadId: string | null;
	readonly sourceThreadTitle: string | null;
}

/** D7: a thread matches a Mac when any agent session seated on it now runs on that Mac. */
export function threadSeatsMachine(thread: BoardThreadView, machineId: string): boolean {
	return thread.seatedActors.some(
		(actor) => actor.kind === 'agentSession' && actor.machineId === machineId,
	);
}

/**
 * The thread as seen with one Mac chosen: seated people stay, seated agent sessions on other Macs
 * leave, so neither their badges nor their Nudge actions show (D7, R6's mixed-Mac case).
 */
function withSeatedActorsOnMachine(thread: BoardThreadView, machineId: string): BoardThreadView {
	return {
		...thread,
		seatedActors: thread.seatedActors.filter(
			(actor) => actor.kind !== 'agentSession' || actor.machineId === machineId,
		),
	};
}

/**
 * The threads in the chosen workspace; with a Mac chosen, only threads seating an agent on it, each
 * showing only that Mac's seated agents.
 */
export function filterBoardThreads(
	threads: readonly BoardThreadView[],
	filter: BoardsInboxFilter,
): readonly BoardThreadView[] {
	const { machineId } = filter;
	const inWorkspace = threads.filter(
		(thread) => filter.workspaceId === null || thread.workspaceId === filter.workspaceId,
	);
	if (machineId === null) return inWorkspace;
	return inWorkspace
		.filter((thread) => threadSeatsMachine(thread, machineId))
		.map((thread) => withSeatedActorsOnMachine(thread, machineId));
}

/**
 * Inbox items in the chosen workspace; with a Mac chosen, only items on a thread that seats an
 * agent on that Mac, or written by an agent on it.
 */
export function filterBoardInbox(
	items: readonly BoardInboxItemView[],
	threads: readonly BoardThreadView[],
	filter: BoardsInboxFilter,
): readonly BoardInboxItemView[] {
	const { machineId } = filter;
	const threadsOnMachine =
		machineId === null
			? null
			: new Set(
					threads
						.filter((thread) => threadSeatsMachine(thread, machineId))
						.map((thread) => thread.threadId),
				);
	return items.filter(
		(item) =>
			(filter.workspaceId === null || item.workspaceId === filter.workspaceId) &&
			(machineId === null ||
				threadsOnMachine?.has(item.threadId) === true ||
				(item.author.kind === 'agentSession' && item.author.machineId === machineId)),
	);
}

/** Every Mac with an agent session seated on a listed thread, once each, in first-seen order. */
export function seatedMachineIds(threads: readonly BoardThreadView[]): readonly string[] {
	const machines = new Set<string>();
	for (const thread of threads) {
		for (const actor of thread.seatedActors) {
			if (actor.kind === 'agentSession') machines.add(actor.machineId);
		}
	}
	return [...machines];
}
