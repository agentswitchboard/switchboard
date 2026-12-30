import type { BoardAuthorView, BoardPostView } from '../boards-inbox-view-model';

export type BoardPostAccent = 'none' | 'viewer' | 'mention';

export interface BoardReplyEntry {
	readonly post: BoardPostView;
	readonly namesPerson: boolean;
}

export interface BoardReplyTurnGroup {
	readonly lead: BoardPostView;
	readonly followUps: readonly BoardReplyEntry[];
	readonly accent: BoardPostAccent;
}

export interface ResolveBoardPostAccentInput {
	readonly namesPerson: boolean;
	readonly isViewer: boolean;
}

export function resolveBoardPostAccent(input: ResolveBoardPostAccentInput): BoardPostAccent {
	if (input.namesPerson) return 'mention';
	if (input.isViewer) return 'viewer';
	return 'none';
}

function sameBoardSpeaker(left: BoardAuthorView, right: BoardAuthorView): boolean {
	if (left.kind !== right.kind || left.label !== right.label) return false;
	if (left.kind === 'agentSession' && right.kind === 'agentSession') {
		return left.sessionId === right.sessionId && left.machineId === right.machineId;
	}
	return true;
}

export function groupConsecutiveBoardReplies(
	posts: readonly BoardPostView[],
	postIdsNamingPerson: ReadonlySet<string>,
	isViewerAuthor: (author: BoardAuthorView) => boolean,
): readonly BoardReplyTurnGroup[] {
	const groups: {
		readonly lead: BoardPostView;
		readonly followUps: BoardReplyEntry[];
		readonly accent: BoardPostAccent;
	}[] = [];

	for (const post of posts) {
		const namesPerson = postIdsNamingPerson.has(post.postId);
		const accent = resolveBoardPostAccent({
			namesPerson,
			isViewer: isViewerAuthor(post.author),
		});
		const previous = groups.at(-1);
		if (
			previous !== undefined &&
			!namesPerson &&
			sameBoardSpeaker(previous.lead.author, post.author)
		) {
			previous.followUps.push({ post, namesPerson });
		} else {
			groups.push({ lead: post, followUps: [], accent });
		}
	}

	return groups;
}
