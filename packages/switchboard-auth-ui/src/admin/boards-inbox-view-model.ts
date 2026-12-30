/**
 * What the Boards & Inbox view shows, in the view's own terms: the page that reads central's
 * person Board calls maps its answers here, so this package never depends on a wire.
 */

import type { OrganizationMachineSummary } from '../machines/machine-list-schema';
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
	| { readonly kind: 'person'; readonly actorId: string; readonly displayName: string }
	| { readonly kind: 'unknown'; readonly actorId: string; readonly displayName: string };

export interface BoardThreadView {
	readonly workspaceId: string;
	readonly workspaceName: string;
	readonly threadId: string;
	readonly title: string;
	readonly state: 'active' | 'archived';
	readonly postCount: number;
	readonly lastActivityAtMs?: number;
	readonly lastPostAtMs: number | null;
	readonly lastPostPreview: string | null;
	readonly seatedActors: readonly BoardSeatedActorView[];
}

/** Only a session author can receive a Nudge. */
export type BoardAuthorView =
	| {
			readonly kind: 'agentSession';
			readonly label: string;
			readonly machineId: string;
			readonly sessionId: string;
			readonly liveness: BoardSessionLiveness | null;
			readonly isUnnamedFallback?: boolean;
	  }
	| { readonly kind: 'person'; readonly label: string; readonly personId?: string }
	| { readonly kind: 'unknown'; readonly label: string };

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
	| {
			readonly kind: 'loaded';
			readonly value: Value;
			readonly staleNotice?: { readonly message: string; readonly onRetry: () => void } | undefined;
	  }
	| { readonly kind: 'failed'; readonly message: string };

/** A workspace whose Board read failed or was cut short by a lost link. */
export interface BoardWorkspaceFailure {
	readonly workspaceId: string;
	readonly workspaceName: string;
	readonly message: string;
}

export function formatPartialBoardFailureMessage(
	subject: 'threads' | 'mentions',
	failures: readonly BoardWorkspaceFailure[],
): string {
	const firstNames = failures
		.slice(0, 3)
		.map((failure) => failure.workspaceName)
		.join(', ');
	const names =
		failures.length > 3 ? `${firstNames} and ${String(failures.length - 3)} more` : firstNames;
	const firstMessage = failures[0]?.message;
	const message =
		firstMessage !== undefined && failures.every((failure) => failure.message === firstMessage)
			? firstMessage
			: 'Refresh to try again.';
	return `Couldn’t load ${subject} for ${names}. ${message}`;
}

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
 * The thread as seen with one Mac chosen: people and historical actors stay visible.
 * Hiding sessions on other Macs also hides their Nudge actions.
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

/**
 * Bold and italic markers left without a partner, because Central cut the preview inside them: an
 * opener before a word or a closer after one. A lone `*` or `_` between spaces, an escaped marker
 * and `snake_case` are text.
 */
const DANGLING_EMPHASIS_PATTERN =
	/(?<![\\\w*_])(?:\*{1,3}|_{1,3})(?=[^\s*_])|(?<=[^\s*_\\])(?:\*{1,3}|_{1,3})(?![\w*_])|(?<![\\\w*_])(?:\*{2,3}|_{2,3})$/gu;

const HTML_ENTITIES: Readonly<Record<string, string>> = {
	'&nbsp;': ' ',
	'&lt;': '<',
	'&gt;': '>',
	'&quot;': '"',
	'&#39;': "'",
	'&amp;': '&',
};

/** One pass, so an escaped entity such as `&amp;lt;` stays the text `&lt;`. */
function decodeHtmlEntities(text: string): string {
	return text.replace(
		/&(?:nbsp|lt|gt|quot|#39|amp);/gu,
		(entity) => HTML_ENTITIES[entity] ?? entity,
	);
}

/** Links, images, emphasis, strikethrough and escapes reduced to their text (outside code). */
function stripInlineFormatting(text: string): string {
	return text
		.replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
		.replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
		.replace(/(\*\*|__)(?=\S)([\s\S]+?)(?<=\S)\1/gu, '$2')
		.replace(/\*(?=\S)([\s\S]+?)(?<=\S)\*/gu, '$1')
		.replace(/(?<!\w)_(?=\S)([\s\S]+?)(?<=\S)_(?!\w)/gu, '$1')
		.replace(/~~(?=\S)([\s\S]+?)(?<=\S)~~/gu, '$1')
		.replace(DANGLING_EMPHASIS_PATTERN, '')
		.replace(/\\([\\`*_{}[\]()#+\-.!>~|])/gu, '$1');
}

/** Inline formatting stripped everywhere except inside code spans, whose text is kept verbatim. */
function stripInlineMarkdown(text: string): string {
	let plain = '';
	let consumedUpTo = 0;
	for (const match of text.matchAll(INLINE_CODE_PATTERN)) {
		plain +=
			decodeHtmlEntities(stripInlineFormatting(text.slice(consumedUpTo, match.index))) +
			(match[2] ?? '');
		consumedUpTo = match.index + match[0].length;
	}
	return plain + decodeHtmlEntities(stripInlineFormatting(text.slice(consumedUpTo)));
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
 * marks, links (their label kept), quotes and list markers removed, HTML entities decoded and
 * whitespace collapsed.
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

/** The end of the last separator within a name's first `prefixLength` characters, or 0. */
function lastSeparatorEnd(name: string, prefixLength: number): number {
	for (let index = Math.min(prefixLength, name.length) - 1; index >= 0; index -= 1) {
		const character = name[index];
		if (character !== undefined && NAME_SEPARATORS.has(character)) return index + 1;
	}
	return 0;
}

function hasNameTwin(
	agent: BoardSeatedAgentView,
	agents: readonly BoardSeatedAgentView[],
): boolean {
	return agents.some(
		(other) => other.actorId !== agent.actorId && other.displayName === agent.displayName,
	);
}

/** The label that always tells an agent apart: its full name, or its short session for a twin. */
function fullNudgeLabel(
	agent: BoardSeatedAgentView,
	agents: readonly BoardSeatedAgentView[],
): string {
	return hasNameTwin(agent, agents)
		? `Nudge ${formatShortId(agent.sessionId)}`
		: `Nudge ${agent.displayName}`;
}

/** First pass, one agent at a time: its tail after the longest prefix it shares with another. */
function candidateNudgeLabel(
	agent: BoardSeatedAgentView,
	agents: readonly BoardSeatedAgentView[],
): string {
	const name = agent.displayName;
	if (hasNameTwin(agent, agents)) return fullNudgeLabel(agent, agents);
	const longestSharedPrefix = Math.max(
		0,
		...agents
			.filter((other) => other.actorId !== agent.actorId)
			.map((other) => sharedPrefixLength(name, other.displayName)),
	);
	if (longestSharedPrefix < NUDGE_LABEL_SHARED_PREFIX_MIN) return `Nudge ${name}`;
	const tail = name.slice(distinguishingTailStart(name, longestSharedPrefix));
	return tail.length === 0 ? `Nudge ${name}` : `Nudge …${tail}`;
}

/** The agents (by actor ID) whose labels are the same as another's, one group per label. */
function collidingLabelGroups(labels: ReadonlyMap<string, string>): readonly (readonly string[])[] {
	const actorsByLabel = new Map<string, string[]>();
	for (const [actorId, label] of labels) {
		const group = actorsByLabel.get(label);
		if (group === undefined) actorsByLabel.set(label, [actorId]);
		else group.push(actorId);
	}
	return [...actorsByLabel.values()].filter((group) => group.length > 1);
}

/**
 * Every seated agent's visible Nudge label (by actor ID), all different: the full name when it
 * stands out, the distinguishing tail (`Nudge …verifier`) when names share a long prefix, and the
 * short session ID when two names are identical. Tails that still collide (`…lead` for both
 * `staging-v012-lead` and `staging-v013-lead`) keep more of the name, from the last separator
 * before what the colliding names share (`…v012-lead`, `…v013-lead`); anything still colliding
 * shows in full.
 */
export function nudgeButtonLabels(
	agents: readonly BoardSeatedAgentView[],
): ReadonlyMap<string, string> {
	const agentsById = new Map(agents.map((agent) => [agent.actorId, agent]));
	const labels = new Map(
		agents.map((agent) => [agent.actorId, candidateNudgeLabel(agent, agents)]),
	);
	for (const group of collidingLabelGroups(labels)) {
		const members = group.flatMap((actorId) => agentsById.get(actorId) ?? []);
		const [first, ...rest] = members;
		if (first === undefined) continue;
		const groupSharedPrefix = Math.min(
			...rest.map((member) => sharedPrefixLength(first.displayName, member.displayName)),
		);
		for (const member of members) {
			const name = member.displayName;
			const cut = lastSeparatorEnd(name, groupSharedPrefix);
			labels.set(
				member.actorId,
				cut < NUDGE_LABEL_SHARED_PREFIX_MIN || cut >= name.length
					? fullNudgeLabel(member, agents)
					: `Nudge …${name.slice(cut)}`,
			);
		}
	}
	for (const group of collidingLabelGroups(labels)) {
		for (const actorId of group) {
			const member = agentsById.get(actorId);
			if (member !== undefined) labels.set(actorId, fullNudgeLabel(member, agents));
		}
	}
	return labels;
}

/** One agent's visible Nudge label, distinct from every other agent's on the same thread. */
export function distinctNudgeButtonLabel(
	agent: BoardSeatedAgentView,
	allAgents: readonly BoardSeatedAgentView[],
): string {
	const agents = allAgents.some((other) => other.actorId === agent.actorId)
		? allAgents
		: [...allAgents, agent];
	return nudgeButtonLabels(agents).get(agent.actorId) ?? fullNudgeLabel(agent, agents);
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

/** Boards show `Machine …<short id>` when no human name is known. */
export function boardMachineLabel(machineId: string): string {
	return `Machine ${formatShortId(machineId)}`;
}

/** An approval linked to the Boards, shown in the inspector's Linked approvals. */
export interface BoardLinkedApprovalView {
	readonly id: string;
	readonly question: string;
	readonly workspace: string;
	readonly expiresLabel: string;
	/** Opens the approval; absent, no Review button is shown. */
	readonly onReview?: () => void;
}

export type BoardCentralMachineState = Readonly<
	Pick<OrganizationMachineSummary, 'machineId' | 'label' | 'state' | 'presence'>
>;
export type BoardMacPresence = BoardCentralMachineState['presence']['kind'];

export interface BoardOnlineMacView {
	readonly id: string;
	readonly label: string;
	readonly online: boolean;
	readonly presence?: BoardMacPresence;
	readonly lastSeenAtMs?: number | null;
}

function preferredEnrollment(
	candidate: BoardCentralMachineState,
	current: BoardCentralMachineState,
): boolean {
	if (candidate.state !== current.state) return candidate.state === 'active';
	const priority = { connected: 2, offline: 1, unknown: 0 };
	if (candidate.presence.kind === 'offline' && current.presence.kind === 'offline')
		return (candidate.presence.lastSeenAtMillis ?? -1) > (current.presence.lastSeenAtMillis ?? -1);
	return priority[candidate.presence.kind] > priority[current.presence.kind];
}

export function boardMachinesById(
	machines: readonly BoardCentralMachineState[] | undefined,
): ReadonlyMap<string, BoardCentralMachineState> {
	const byId = new Map<string, BoardCentralMachineState>();
	for (const machine of machines ?? []) {
		const current = byId.get(machine.machineId);
		if (!current || preferredEnrollment(machine, current)) byId.set(machine.machineId, machine);
	}
	return byId;
}

export function connectedCentralMachineIds(
	machines: readonly BoardCentralMachineState[] | undefined,
): ReadonlySet<string> {
	const connected = new Set<string>();
	for (const [id, machine] of boardMachinesById(machines)) {
		if (machine.state === 'active' && machine.presence.kind === 'connected') connected.add(id);
	}
	return connected;
}

export function boardMacsFromCentralMachines(
	threads: readonly BoardThreadView[],
	machines: readonly BoardCentralMachineState[] | undefined,
): readonly BoardOnlineMacView[] {
	const byId = boardMachinesById(machines);
	return seatedMachineIds(threads).map((id) => {
		const machine = byId.get(id);
		const presence =
			machine?.state === 'revoked' ? 'offline' : (machine?.presence.kind ?? 'unknown');
		return {
			id,
			label: machine?.label.trim() || boardMachineLabel(id),
			online: presence === 'connected',
			presence,
			lastSeenAtMs: machine?.presence.kind === 'offline' ? machine.presence.lastSeenAtMillis : null,
		};
	});
}

/** Seats identify Macs. Only Central link data supplied through onlineMacs establishes presence. */
export function boardMacsFromSeatedAgents(
	threads: readonly BoardThreadView[],
): readonly BoardOnlineMacView[] {
	return boardMacsFromCentralMachines(threads, undefined);
}

export function isBoardMacConnected(mac: BoardOnlineMacView): boolean {
	return mac.online && (mac.presence === undefined || mac.presence === 'connected');
}

export function connectedMachineIdSet(
	macs: readonly BoardOnlineMacView[] | undefined,
): ReadonlySet<string> {
	return new Set((macs ?? []).filter(isBoardMacConnected).map((mac) => mac.id));
}

export function effectiveSeatedAgentLiveness(
	agent: Pick<BoardSeatedAgentView, 'machineId' | 'liveness'>,
	connectedMachineIds?: ReadonlySet<string>,
): BoardSessionLiveness {
	return connectedMachineIds && !connectedMachineIds.has(agent.machineId)
		? 'offline'
		: agent.liveness;
}

/**
 * What a thread card's status pill says: `archived` once resolved; `for-you` while a post on it
 * names the person unread; `working` while a seated agent is active on a connected Mac; otherwise `waiting`.
 */
export type BoardThreadStatus = 'for-you' | 'working' | 'waiting' | 'archived';

export function boardThreadStatus(
	thread: BoardThreadView,
	needsAttention: boolean,
	connectedMachineIds: ReadonlySet<string> = new Set(),
): BoardThreadStatus {
	if (thread.state === 'archived') return 'archived';
	if (needsAttention) return 'for-you';
	return seatedAgentsOf(thread).some(
		(agent) => effectiveSeatedAgentLiveness(agent, connectedMachineIds) === 'active',
	)
		? 'working'
		: 'waiting';
}

/**
 * The thread slice the list shows: `inbox`, the active threads (with those needing the person
 * highlighted); `all`, archived threads too. The `@Mentions` slice lists posts, not threads.
 */
export type BoardThreadScope = 'inbox' | 'all';

export function boardThreadsInScope(
	threads: readonly BoardThreadView[],
	scope: BoardThreadScope,
): readonly BoardThreadView[] {
	return scope === 'all' ? threads : threads.filter((thread) => thread.state === 'active');
}

/** Threads of one workspace, as the list groups them. */
export interface BoardWorkspaceThreadGroup {
	readonly workspaceId: string;
	readonly workspaceName: string;
	readonly threads: readonly BoardThreadView[];
}

/** The threads grouped by workspace, groups and threads both in first-seen order. */
export function groupBoardThreadsByWorkspace(
	threads: readonly BoardThreadView[],
): readonly BoardWorkspaceThreadGroup[] {
	const groups = new Map<string, { workspaceName: string; threads: BoardThreadView[] }>();
	for (const thread of threads) {
		const group = groups.get(thread.workspaceId);
		if (group === undefined) {
			groups.set(thread.workspaceId, { workspaceName: thread.workspaceName, threads: [thread] });
		} else {
			group.threads.push(thread);
		}
	}
	return [...groups].map(([workspaceId, group]) => ({
		workspaceId,
		workspaceName: group.workspaceName,
		threads: group.threads,
	}));
}
