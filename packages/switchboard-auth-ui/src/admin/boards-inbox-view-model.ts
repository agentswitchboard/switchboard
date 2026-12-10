/**
 * What the Boards & Inbox view shows, in the view's own terms: the page that reads central's
 * person Board calls maps its answers here, so this package never depends on a wire.
 */

import { formatShortId } from './format-short-id';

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

/** A seated agent session: the actors a Nudge can address. */
export type BoardSeatedAgentView = Extract<BoardSeatedActorView, { readonly kind: 'agentSession' }>;

export function seatedAgentsOf(thread: BoardThreadView): readonly BoardSeatedAgentView[] {
	return thread.seatedActors.filter(
		(actor): actor is BoardSeatedAgentView => actor.kind === 'agentSession',
	);
}

const INLINE_CODE_PATTERN = /(`+)([\s\S]*?)\1/gu;

/** Links, images, emphasis, strikethrough and escapes reduced to their text (outside code). */
function stripInlineFormatting(text: string): string {
	return text
		.replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
		.replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
		.replace(/(\*\*|__)(?=\S)([\s\S]+?)(?<=\S)\1/gu, '$2')
		.replace(/\*(?=\S)([\s\S]+?)(?<=\S)\*/gu, '$1')
		.replace(/(?<!\w)_(?=\S)([\s\S]+?)(?<=\S)_(?!\w)/gu, '$1')
		.replace(/~~(?=\S)([\s\S]+?)(?<=\S)~~/gu, '$1')
		.replace(/\\([\\`*_{}[\]()#+\-.!>~|])/gu, '$1');
}

/** Inline formatting stripped everywhere except inside code spans, whose text is kept verbatim. */
function stripInlineMarkdown(text: string): string {
	let plain = '';
	let consumedUpTo = 0;
	for (const match of text.matchAll(INLINE_CODE_PATTERN)) {
		plain += stripInlineFormatting(text.slice(consumedUpTo, match.index)) + (match[2] ?? '');
		consumedUpTo = match.index + match[0].length;
	}
	return plain + stripInlineFormatting(text.slice(consumedUpTo));
}

/** Block syntax at the start of one line: fences, rules, headings, quotes, list and task markers. */
function stripBlockMarkdown(line: string): string {
	if (/^\s*(?:`{3,}|~{3,})/u.test(line) || /^\s*(?:[-*_]\s*){3,}$/u.test(line)) return '';
	return line
		.replace(/^\s{0,3}#{1,6}\s+/u, '')
		.replace(/^\s*(?:>\s?)+/u, '')
		.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/u, '');
}

/**
 * A post's Markdown as one line of plain text for a collapsed preview: headings, emphasis, code
 * marks, links (their label kept), quotes and list markers removed, and whitespace collapsed.
 */
export function stripMarkdownPreview(markdown: string): string {
	const plainLines = markdown.split(/\r?\n/u).map(stripBlockMarkdown);
	return stripInlineMarkdown(plainLines.join(' ')).replace(/\s+/gu, ' ').trim();
}

/** A name shared this far is likely to truncate identically on adjacent Nudge buttons. */
const NUDGE_LABEL_SHARED_PREFIX_MIN = 8;
const NAME_SEPARATORS = new Set(['-', '_', '.', ' ', '/', ':']);

function sharedPrefixLength(left: string, right: string): number {
	const limit = Math.min(left.length, right.length);
	let length = 0;
	while (length < limit && left[length] === right[length]) length += 1;
	return length;
}

/** Where a name's distinguishing tail starts: after the last separator within the shared prefix. */
function distinguishingTailStart(name: string, prefixLength: number): number {
	for (let index = Math.min(prefixLength, name.length) - 1; index >= 0; index -= 1) {
		const character = name[index];
		if (character !== undefined && NAME_SEPARATORS.has(character)) return index + 1;
	}
	return prefixLength;
}

/**
 * The visible label of an agent's Nudge button, distinct from the other agents' on the same
 * thread: the full name when it stands out, the distinguishing tail (`Nudge …verifier`) when
 * several names share a long prefix, and the short session ID when two names are identical.
 */
export function distinctNudgeButtonLabel(
	agent: BoardSeatedAgentView,
	allAgents: readonly BoardSeatedAgentView[],
): string {
	const name = agent.displayName;
	const others = allAgents.filter((other) => other.actorId !== agent.actorId);
	if (others.some((other) => other.displayName === name)) {
		return `Nudge ${formatShortId(agent.sessionId)}`;
	}
	const longestSharedPrefix = Math.max(
		0,
		...others.map((other) => sharedPrefixLength(name, other.displayName)),
	);
	if (longestSharedPrefix < NUDGE_LABEL_SHARED_PREFIX_MIN) return `Nudge ${name}`;
	const tail = name.slice(distinguishingTailStart(name, longestSharedPrefix));
	return tail.length === 0 ? `Nudge ${name}` : `Nudge …${tail}`;
}

/**
 * The accessible name of an agent's Nudge button: `Nudge <name>`, with the short session ID added
 * only when another agent on the thread has the very same name.
 */
export function nudgeButtonAccessibleName(
	agent: BoardSeatedAgentView,
	allAgents: readonly BoardSeatedAgentView[],
): string {
	const duplicateName = allAgents.some(
		(other) => other.actorId !== agent.actorId && other.displayName === agent.displayName,
	);
	return duplicateName
		? `Nudge ${agent.displayName} (${formatShortId(agent.sessionId)})`
		: `Nudge ${agent.displayName}`;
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
