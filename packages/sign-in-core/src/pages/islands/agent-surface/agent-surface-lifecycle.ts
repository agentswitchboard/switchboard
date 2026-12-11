import {
	clearAgentSurfaceKeysForPerson,
	type AgentSurfaceEnumerableStorage,
	type AgentTask,
	type AgentTaskStore,
	type CardDraft,
	type TaskWriteOutcome,
} from '@agent-collaboration/switchboard-genui';

/** Longest ask the surface sends (the task request's prompt limit). */
export const MAX_AGENT_ASK_LENGTH = 600;
/** Most turns one task keeps. */
export const MAX_AGENT_TASK_TURNS = 20;

/** `window.localStorage`, or null where the browser denies it (the store then keeps memory). */
export function browserAgentSurfaceStorage(): AgentSurfaceEnumerableStorage | null {
	try {
		return typeof window === 'undefined' ? null : window.localStorage;
	} catch {
		return null;
	}
}

/**
 * Removes every agent task, exchange, draft and placement the person left in this browser, in
 * every organization (R7). Called on sign-out, before the person leaves the page.
 */
export function clearAgentSurfaceForPerson(
	storage: AgentSurfaceEnumerableStorage | null,
	personId: string,
	knownOrganizationIds: readonly string[] = [],
): void {
	if (storage === null) return;
	clearAgentSurfaceKeysForPerson(storage, personId, knownOrganizationIds);
}

/** The ask the person sent, as a new turn awaiting its answer. */
export function appendAskTurn(task: AgentTask, turnId: string, ask: string): AgentTask {
	return {
		...task,
		state: { kind: 'working', turnId },
		turns: [...task.turns, { turnId, ask, reply: null }],
	};
}

/** Retry resends the interrupted turn under the same turn id, its partial reply dropped. */
export function retryInterruptedTurn(task: AgentTask): AgentTask | null {
	if (task.state.kind !== 'interrupted') return null;
	const { turnId } = task.state;
	return {
		...task,
		state: { kind: 'working', turnId },
		turns: task.turns.map((turn) => (turn.turnId === turnId ? { ...turn, reply: null } : turn)),
	};
}

/** What arrived for one answer while it streamed: shown, not yet applied. */
export interface IncomingAnswer {
	readonly turnId: string;
	readonly replyText: string;
	readonly fills: ReadonlyMap<string, string>;
	readonly proposedCard: { readonly cardKind: string; readonly targetRef: string | null } | null;
}

export function emptyIncomingAnswer(turnId: string): IncomingAnswer {
	return { turnId, replyText: '', fills: new Map(), proposedCard: null };
}

function newDraft(cardKind: string, targetRef: string | null): CardDraft {
	return {
		cardKind,
		targetRef,
		fields: {},
		phase: 'ready',
		preparedActionId: null,
		commitAttempt: null,
		lastCommitError: null,
	};
}

/**
 * The task once its answer is done: the reply complete, a proposed card opened when there is no
 * draft yet (one draft per task), and fills applied to the draft as filled by the agent.
 */
export function applyCompletedAnswer(
	task: AgentTask,
	incoming: IncomingAnswer,
): { readonly task: AgentTask; readonly filledFieldIds: readonly string[] } {
	let draft = task.draft;
	if (draft === null && incoming.proposedCard !== null) {
		draft = newDraft(incoming.proposedCard.cardKind, incoming.proposedCard.targetRef);
	}
	const filledFieldIds: string[] = [];
	if (draft !== null && incoming.fills.size > 0) {
		const fields = { ...draft.fields };
		for (const [fieldId, value] of incoming.fills) {
			fields[fieldId] = { value: value.slice(0, 2000), filledBy: 'agent' };
			filledFieldIds.push(fieldId);
		}
		draft = { ...draft, fields };
	}
	return {
		task: {
			...task,
			state: { kind: 'ready' },
			draft,
			turns: task.turns.map((turn) =>
				turn.turnId === incoming.turnId
					? { ...turn, reply: { state: 'complete', text: incoming.replyText.slice(0, 4000) } }
					: turn,
			),
		},
		filledFieldIds,
	};
}

/** An answer that broke off: its partial reply kept as incomplete, its fills dropped. */
export function interruptAnswer(task: AgentTask, incoming: IncomingAnswer): AgentTask {
	return {
		...task,
		state: { kind: 'interrupted', turnId: incoming.turnId, reason: 'cut-off' },
		turns: task.turns.map((turn) =>
			turn.turnId === incoming.turnId
				? { ...turn, reply: { state: 'incomplete', text: incoming.replyText.slice(0, 4000) } }
				: turn,
		),
	};
}

/** A restored draft whose target is gone: shown as no longer available, with Cancel. */
export function markNoLongerAvailable(task: AgentTask): AgentTask {
	return {
		...task,
		state: { kind: 'no-longer-available' },
		draft: task.draft === null ? null : { ...task.draft, phase: 'no-longer-available' },
	};
}

/** "Agent filled Name and Description" (R8). */
export function describeAgentFilledFields(labels: readonly string[]): string {
	if (labels.length === 0) return '';
	if (labels.length === 1) return `Agent filled ${labels[0] ?? ''}`;
	const leading = labels.slice(0, -1).join(', ');
	return `Agent filled ${leading} and ${labels[labels.length - 1] ?? ''}`;
}

/** What the host keeps after a write: the task to show, and whether another tab won. */
export type HostTaskResolution =
	| { readonly kind: 'task'; readonly task: AgentTask; readonly updatedElsewhere: boolean }
	| { readonly kind: 'ended' };

export function resolveWriteOutcome(outcome: TaskWriteOutcome): HostTaskResolution {
	switch (outcome.kind) {
		case 'written':
			return { kind: 'task', task: outcome.task, updatedElsewhere: false };
		case 'conflict':
			return { kind: 'task', task: outcome.winningTask, updatedElsewhere: true };
		case 'ended':
			return { kind: 'ended' };
	}
}

export interface SerializedTaskWriter {
	/**
	 * Queues one write: `derive` runs only after every earlier write has saved and been settled, so
	 * it reads the task (and revision) the previous write left. `settle` runs before the next write
	 * is derived. Returns null when `derive` has nothing to write.
	 */
	readonly write: (
		derive: () => AgentTask | null,
		settle: (outcome: TaskWriteOutcome) => void,
	) => Promise<TaskWriteOutcome | null>;
}

/**
 * Serializes this tab's own writes so each is derived from the task the previous one wrote (a
 * person typing quickly never conflicts with themself). Another tab's write still conflicts.
 */
export function createSerializedTaskWriter(store: AgentTaskStore): SerializedTaskWriter {
	let tail: Promise<unknown> = Promise.resolve();
	return {
		write: (derive, settle): Promise<TaskWriteOutcome | null> => {
			const run = tail.then(async (): Promise<TaskWriteOutcome | null> => {
				const next = derive();
				if (next === null) return null;
				const outcome = await store.saveTask(next);
				settle(outcome);
				return outcome;
			});
			tail = run.catch((): void => {});
			return run;
		},
	};
}

/** The task with one draft field set by the person (its revision unchanged). */
export function editDraftField(task: AgentTask, fieldId: string, value: string): AgentTask | null {
	if (task.draft === null || task.state.kind === 'working') return null;
	return {
		...task,
		draft: {
			...task.draft,
			fields: { ...task.draft.fields, [fieldId]: { value, filledBy: 'person' } },
		},
	};
}
