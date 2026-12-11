import { z } from 'zod';

z.config({ jitless: true });

/**
 * The agent task (E2), its exchange (E3) and its card draft (E4), as stored in browser storage
 * under `switchboard:agent-task:v1:${personId}:${organizationId}` (program design, stored shapes).
 *
 * Card kinds, pages and view actions are declared by the Switchboard catalog (switchboard-auth-ui),
 * which this layer may not import; they are kept here as bounded strings and checked against the
 * declarations where they are used.
 */

/** A declared card kind id (the catalog's `CardKindIdSchema` narrows it). */
export const AgentCardKindIdSchema = z.string().min(1).max(60);

/** E7: the filled-by-agent icon shows when `filledBy` is `agent`. */
export const DraftFieldValueSchema = z.strictObject({
	value: z.string().max(2000),
	filledBy: z.enum(['agent', 'person']),
});
export type DraftFieldValue = z.infer<typeof DraftFieldValueSchema>;

export const CardDraftSchema = z.strictObject({
	cardKind: AgentCardKindIdSchema,
	/** The item the card acts on, if any. */
	targetRef: z.string().max(200).nullable(),
	fields: z
		.record(z.string(), DraftFieldValueSchema)
		.refine((fields) => Object.keys(fields).length <= 20),
	phase: z.enum(['ready', 'committing', 'unconfirmed', 'no-longer-available']),
	/** For example Approve, prepared by the agent. */
	preparedActionId: z.string().max(60).nullable(),
	/** Saved before the commit port is called. */
	commitAttempt: z
		.strictObject({
			actionId: z.string().max(60),
			attemptId: z.string().uuid(),
		})
		.nullable(),
	lastCommitError: z.string().max(500).nullable(),
});
export type CardDraft = z.infer<typeof CardDraftSchema>;

export const TaskTurnSchema = z.strictObject({
	/** Retry keeps it. */
	turnId: z.string().uuid(),
	ask: z.string().min(1).max(600),
	/** Null while the answer is in flight. */
	reply: z
		.discriminatedUnion('state', [
			z.strictObject({ state: z.literal('complete'), text: z.string().max(4000) }),
			z.strictObject({ state: z.literal('incomplete'), text: z.string().max(4000) }),
		])
		.nullable(),
});
export type TaskTurn = z.infer<typeof TaskTurnSchema>;

export const AgentTaskInterruptionReasonSchema = z.enum([
	'stalled',
	'cut-off',
	'refused',
	'rate-limited',
	'page-changed',
]);
export type AgentTaskInterruptionReason = z.infer<typeof AgentTaskInterruptionReasonSchema>;

export const AgentTaskStateSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('working'), turnId: z.string().uuid() }),
	z.strictObject({ kind: z.literal('ready') }),
	z.strictObject({ kind: z.literal('committing') }),
	/** A commit's outcome is unknown. */
	z.strictObject({ kind: z.literal('unconfirmed') }),
	z.strictObject({
		kind: z.literal('interrupted'),
		turnId: z.string().uuid(),
		reason: AgentTaskInterruptionReasonSchema,
	}),
	z.strictObject({ kind: z.literal('no-longer-available') }),
]);
export type AgentTaskState = z.infer<typeof AgentTaskStateSchema>;

/** A page the next page load applies a view action on (the catalog narrows both). */
export const AgentViewActionSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('go-to-page'), page: z.string().min(1).max(40) }),
	z.strictObject({
		kind: z.literal('set-filter'),
		filterId: z.string().max(40),
		value: z.string().max(120),
	}),
	z.strictObject({
		kind: z.literal('select-item'),
		itemKind: z.string().max(40),
		itemId: z.string().max(200),
	}),
	z.strictObject({
		kind: z.literal('open-detail'),
		itemKind: z.string().max(40),
		itemId: z.string().max(200),
	}),
]);
export type AgentViewAction = z.infer<typeof AgentViewActionSchema>;

export const AgentTaskSchema = z.strictObject({
	taskId: z.string().uuid(),
	personId: z.string(),
	organizationId: z.string(),
	/** Compared under the lock on every write. */
	revision: z.number().int().nonnegative(),
	state: AgentTaskStateSchema,
	turns: z.array(TaskTurnSchema).max(20),
	draft: CardDraftSchema.nullable(),
	/** Applied once by the next page. */
	viewHandoff: z
		.strictObject({
			page: z.string().min(1).max(40),
			action: AgentViewActionSchema,
		})
		.nullable(),
});
export type AgentTask = z.infer<typeof AgentTaskSchema>;

/** What is stored under the task key: the active task, or a marker naming the task that ended. */
export const StoredAgentTaskSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('active'), task: AgentTaskSchema }),
	/** Never deleted to nothing, so a late writer can tell its task ended. */
	z.strictObject({ kind: z.literal('ended'), taskId: z.string().uuid() }),
]);
export type StoredAgentTask = z.infer<typeof StoredAgentTaskSchema>;

/** The message a tab shows when another tab's change won a write. */
export const agentTaskConflictMessage = 'Updated in another tab';

/** Whether an ask may be sent now, and the request to send when it may. */
export type AskDecision<Request> =
	| { readonly kind: 'send'; readonly request: Request; readonly turnId: string }
	| {
			readonly kind: 'refuse';
			readonly reason:
				| 'empty'
				| 'ask-too-long'
				| 'task-limit'
				| 'answer-in-progress'
				| 'committing'
				| 'unconfirmed';
	  };

/** What a page load finds in storage for this person and organization. */
export type RestoreResult =
	| { readonly kind: 'none' }
	/** A task saved as `working` comes back as interrupted (page-changed). */
	| { readonly kind: 'restored'; readonly task: AgentTask }
	| { readonly kind: 'discarded'; readonly reason: 'unreadable' | 'other-organization' };

/** The outcome of one read-compare-write of the task. */
export type TaskWriteOutcome =
	| { readonly kind: 'written'; readonly task: AgentTask }
	| {
			readonly kind: 'conflict';
			readonly winningTask: AgentTask;
			readonly message: typeof agentTaskConflictMessage;
	  }
	/** The task ended (in this or another tab); the write was dropped. */
	| { readonly kind: 'ended'; readonly taskId: string };

/** What storage holds right now, read without changing it. Unreadable data reads as none. */
export type AgentTaskSnapshot =
	| { readonly kind: 'none' }
	| { readonly kind: 'active'; readonly task: AgentTask }
	| { readonly kind: 'ended'; readonly taskId: string };

/**
 * The folded surface's one line (R5). `cardTitleFor` names a draft's card kind (the catalog's
 * declarations supply titles such as "New workspace").
 */
export function formatFoldedTaskLine(
	task: AgentTask | null,
	cardTitleFor: (cardKind: string) => string = (cardKind): string => cardKind,
): string {
	if (task === null) return 'Ask Switchboard · ⌘K';
	switch (task.state.kind) {
		case 'working':
		case 'committing':
			return 'Working…';
		case 'ready':
			return task.draft === null
				? 'Ready · ⌘K'
				: `Draft waiting · ${cardTitleFor(task.draft.cardKind)} · ⌘K`;
		case 'interrupted':
			return 'Interrupted · Retry · ⌘K';
		case 'unconfirmed':
			return 'Checking… · ⌘K';
		case 'no-longer-available':
			return 'No longer available · ⌘K';
	}
}
