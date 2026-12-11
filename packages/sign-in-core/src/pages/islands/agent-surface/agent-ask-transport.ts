import type { AgentTask } from '@agent-collaboration/switchboard-genui';

/**
 * How the agent surface host reaches the agent for one ask. This is the host's port: DEL-AS-3
 * implements it over `POST /api/ui/compose` with the task request and the task stream; until then a
 * test or the demo supplies a scripted transport. Its events are shown while they arrive and
 * applied to the task only when the answer is done.
 */
export type AgentAskStreamEvent =
	| { readonly kind: 'reply-delta'; readonly textDelta: string }
	| { readonly kind: 'fill'; readonly fieldId: string; readonly value: string }
	| {
			readonly kind: 'propose-card';
			readonly cardKind: string;
			readonly targetRef: string | null;
	  }
	| { readonly kind: 'done' };

/** One ask, carrying the task so far (the composer proxy is stateless). */
export interface AgentAskRequest {
	readonly turnId: string;
	readonly prompt: string;
	readonly organizationId: string;
	/** Completed turns only. */
	readonly turns: readonly { readonly ask: string; readonly replyText: string }[];
	readonly draft: {
		readonly cardKind: string;
		readonly fields: readonly { readonly fieldId: string; readonly value: string }[];
	} | null;
}

export type AgentAskTransport = (
	request: AgentAskRequest,
	signal: AbortSignal,
) => AsyncIterable<AgentAskStreamEvent>;

/** Builds the ask for a turn of `task` (completed turns and the current draft). */
export function buildAgentAskRequest(task: AgentTask, turnId: string): AgentAskRequest | null {
	const turn = task.turns.find((candidate) => candidate.turnId === turnId);
	if (turn === undefined) return null;
	return {
		turnId,
		prompt: turn.ask,
		organizationId: task.organizationId,
		turns: task.turns.flatMap((candidate) =>
			candidate.turnId !== turnId && candidate.reply?.state === 'complete'
				? [{ ask: candidate.ask, replyText: candidate.reply.text }]
				: [],
		),
		draft:
			task.draft === null
				? null
				: {
						cardKind: task.draft.cardKind,
						fields: Object.entries(task.draft.fields).map(([fieldId, field]) => ({
							fieldId,
							value: field.value,
						})),
					},
	};
}
