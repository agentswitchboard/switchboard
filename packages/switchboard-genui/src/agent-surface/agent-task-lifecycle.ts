import type {
	AgentTask,
	AgentTaskInterruptionReason,
	AskDecision,
	CardDraft,
	TaskTurn,
} from './agent-task';
import {
	applyAgentFills,
	type CardDeclarationRegistry,
	type FillRejection,
} from './declarations/index';
import type { CompletedTaskAnswer } from './task-stream-assembler';

// Same UUIDv7 layout as the browser host's mintBrowserUuidV7. The host can inject its own factory.
function newTurnId(): string {
	const timestamp = Date.now().toString(16).padStart(12, '0');
	const random = crypto.getRandomValues(new Uint8Array(10));
	random[2] = ((random[2] ?? 0) & 63) | 128;
	const hex = Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('');
	return `${timestamp.slice(0, 8)}-${timestamp.slice(8)}-7${hex.slice(1, 4)}-${hex.slice(4, 8)}-${hex.slice(8)}`;
}

export function decideAgentAsk(
	task: AgentTask | null,
	rawPrompt: string,
	createId: () => string = newTurnId,
): AskDecision<{ readonly prompt: string }> {
	if (task?.state.kind === 'no-longer-available')
		return { kind: 'refuse', reason: 'no-longer-available' };
	const prompt = rawPrompt.trim();
	if (!prompt) return { kind: 'refuse', reason: 'empty' };
	if (prompt.length > 600) return { kind: 'refuse', reason: 'ask-too-long' };
	if (task !== null && task.turns.length >= 20) return { kind: 'refuse', reason: 'task-limit' };
	if (task?.state.kind === 'working') return { kind: 'refuse', reason: 'answer-in-progress' };
	if (task?.state.kind === 'committing' || task?.state.kind === 'unconfirmed')
		return { kind: 'refuse', reason: task.state.kind };
	return { kind: 'send', request: { prompt }, turnId: createId() };
}

export type ProposeCardResult =
	| { readonly kind: 'opened'; readonly cardKind: string }
	| { readonly kind: 'kept-current'; readonly reason: 'draft-already-open' }
	| { readonly kind: 'rejected'; readonly reason: 'unknown-card-kind' | 'unknown-target' };

export type TaskAnswerApplication =
	| { readonly kind: 'retired'; readonly task: AgentTask }
	| {
			readonly kind: 'applied';
			readonly task: AgentTask;
			readonly proposal: ProposeCardResult | null;
			readonly appliedFieldIds: readonly string[];
			readonly rejections: readonly FillRejection[];
	  };

function isWorkingTurn(task: AgentTask, turnId: string): boolean {
	return (
		task.state.kind === 'working' &&
		task.state.turnId === turnId &&
		task.turns.at(-1)?.turnId === turnId
	);
}

function replaceReply(task: AgentTask, turnId: string, reply: TaskTurn['reply']): TaskTurn[] {
	return task.turns.map((turn) => (turn.turnId === turnId ? { ...turn, reply } : turn));
}

/** Use the snapshot saved when the stream started. Its revision also retires pre-Retry writers. */
export function applyCompletedTaskAnswer(props: {
	readonly task: AgentTask;
	readonly turnId: string;
	readonly answer: CompletedTaskAnswer;
	readonly declarations: CardDeclarationRegistry;
}): TaskAnswerApplication {
	const { task, turnId, answer, declarations } = props;
	if (!isWorkingTurn(task, turnId)) return { kind: 'retired', task };
	let draft = task.draft;
	let proposal: ProposeCardResult | null = null;
	const card = answer.proposedCard;
	if (card !== null) {
		if (draft !== null) proposal = { kind: 'kept-current', reason: 'draft-already-open' };
		else {
			const declaration = declarations.get(card.cardKind);
			if (declaration === null) proposal = { kind: 'rejected', reason: 'unknown-card-kind' };
			else {
				draft = {
					cardKind: card.cardKind,
					targetRef: card.targetRef,
					fields: {},
					phase: 'ready',
					commitAttempt: null,
					lastCommitError: null,
					preparedActionId: declaration.actions.some(
						(action) => action.actionId === card.preparedActionId,
					)
						? card.preparedActionId
						: null,
				};
				proposal = { kind: 'opened', cardKind: card.cardKind };
			}
		}
	}
	const declaration = draft === null ? null : declarations.get(draft.cardKind);
	const fills =
		declaration !== null && draft !== null
			? applyAgentFills(declaration, draft, answer.fills)
			: null;
	if (draft !== null && fills !== null) draft = { ...draft, fields: fills.nextFields };
	return {
		kind: 'applied',
		proposal,
		task: {
			...task,
			draft,
			state: { kind: 'ready' },
			turns: replaceReply(task, turnId, { state: 'complete', text: answer.replyText }),
		},
		appliedFieldIds: fills?.appliedFieldIds ?? [],
		rejections:
			fills?.rejections ??
			answer.fills.map(({ fieldId }): FillRejection => ({ fieldId, reason: 'wrong-card-kind' })),
	};
}

export function applyInterruptedTaskAnswer(props: {
	readonly task: AgentTask;
	readonly turnId: string;
	readonly reason: AgentTaskInterruptionReason;
	readonly partialReplyText: string;
}): AgentTask {
	const { task, turnId, reason, partialReplyText } = props;
	if (!isWorkingTurn(task, turnId)) return task;
	return {
		...task,
		state: { kind: 'interrupted', turnId, reason },
		turns: replaceReply(task, turnId, {
			state: 'incomplete',
			text: partialReplyText.slice(0, 4000),
		}),
	};
}

/** The host aborts the stream's signal and saves this transition. Cancel instead calls endTask. */
export function stopWorkingTurn(
	task: AgentTask,
	turnId: string,
	partialReplyText: string,
): AgentTask {
	return applyInterruptedTaskAnswer({ task, turnId, reason: 'cut-off', partialReplyText });
}

export function retryInterruptedTaskTurn(task: AgentTask): AgentTask | null {
	if (task.state.kind !== 'interrupted' || task.turns.at(-1)?.turnId !== task.state.turnId)
		return null;
	const { turnId } = task.state;
	return { ...task, state: { kind: 'working', turnId }, turns: replaceReply(task, turnId, null) };
}

export function beginTaskCommit(
	task: AgentTask,
	attempt: NonNullable<CardDraft['commitAttempt']>,
): AgentTask | null {
	if (task.state.kind !== 'ready' || task.draft?.phase !== 'ready') return null;
	return {
		...task,
		state: { kind: 'committing' },
		draft: { ...task.draft, phase: 'committing', commitAttempt: attempt, lastCommitError: null },
	};
}

// Structural input from the host's CardCommitPort. The host narrows page names to its catalog.
export type TaskCommitOutcome =
	| { readonly kind: 'committed' }
	| { readonly kind: 'rejected'; readonly message: string; readonly nextAttemptNeedsNewId: boolean }
	| { readonly kind: 'unconfirmed' }
	| { readonly kind: 'target-gone' }
	| { readonly kind: 'needs-page'; readonly page: string };

export type TaskCommitSettlement =
	| { readonly kind: 'end'; readonly taskId: string }
	| { readonly kind: 'save'; readonly task: AgentTask }
	| { readonly kind: 'retired' };

export function settleTaskCommitOutcome(
	task: AgentTask,
	outcome: TaskCommitOutcome,
): TaskCommitSettlement {
	const { draft } = task;
	if (
		(task.state.kind !== 'committing' && task.state.kind !== 'unconfirmed') ||
		draft === null ||
		draft.commitAttempt === null
	)
		return { kind: 'retired' };
	switch (outcome.kind) {
		case 'committed':
			return { kind: 'end', taskId: task.taskId };
		case 'unconfirmed':
			return {
				kind: 'save',
				task: {
					...task,
					state: { kind: 'unconfirmed' },
					draft: { ...draft, phase: 'unconfirmed' },
				},
			};
		case 'target-gone':
			return {
				kind: 'save',
				task: {
					...task,
					state: { kind: 'no-longer-available' },
					draft: { ...draft, phase: 'no-longer-available', commitAttempt: null },
				},
			};
		case 'rejected':
			return {
				kind: 'save',
				task: {
					...task,
					state: { kind: 'ready' },
					draft: {
						...draft,
						phase: 'ready',
						lastCommitError: outcome.message.slice(0, 500),
						commitAttempt: outcome.nextAttemptNeedsNewId ? null : draft.commitAttempt,
					},
				},
			};
		case 'needs-page':
			return {
				kind: 'save',
				task: {
					...task,
					state: { kind: 'ready' },
					draft: { ...draft, phase: 'ready', commitAttempt: null },
					viewHandoff: { page: outcome.page, action: { kind: 'go-to-page', page: outcome.page } },
				},
			};
	}
}
