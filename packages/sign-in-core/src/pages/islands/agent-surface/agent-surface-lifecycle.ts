import {
	switchboardCardDeclarationRegistry,
	type SwitchboardSection,
	type DetailDrawerSize,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	type AgentSurfaceEnumerableStorage,
	type AgentTask,
	type AgentTaskStore,
	applyCompletedTaskAnswer,
	applyInterruptedTaskAnswer,
	decideAgentAsk,
	editDraftFieldByPerson,
	retryInterruptedTaskTurn,
	stopWorkingTurn,
	type TaskWriteOutcome,
} from '@agent-collaboration/switchboard-genui';
import { useRef, useState, useCallback, useSyncExternalStore, type RefObject } from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';

import { usableLocalStorage } from '../browser-storage';
import { noSnapshot } from '../island-subscriptions';
import {
	buildAgentAskRequest,
	createLiveComposeAskTransport,
	type AgentAskTransport,
	type AgentPreview,
} from './agent-ask-transport';
import { dispatchAgentViewAction } from './agent-surface-view-actions';
import { useCurrentAgentLocation } from './use-agent-location';

/** Longest ask the surface sends (the task request's prompt limit). */
export const MAX_AGENT_ASK_LENGTH = 600;
/** Most turns one task keeps. */
export const MAX_AGENT_TASK_TURNS = 20;

/**
 * `window.localStorage` for the surface placement, or null where the browser denies it (the
 * placement then lasts in memory). Tasks never use it (D20).
 */
export function browserAgentSurfaceStorage(): AgentSurfaceEnumerableStorage | null {
	return usableLocalStorage();
}

export { clearAgentSurfaceForPerson } from './agent-surface-sign-out';

/** A refused ask is retained only for Retry. It cannot consume the last slot of a new ask. */
function priorTurnsForAsk(task: AgentTask): AgentTask['turns'] {
	const { state, turns } = task;
	return state.kind === 'interrupted' && state.reason === 'rate-limited'
		? turns.filter((turn) => turn.turnId !== state.turnId)
		: turns;
}

/** The ask the person sent, as a new turn awaiting its answer. */
export function appendAskTurn(task: AgentTask, turnId: string, ask: string): AgentTask {
	return {
		...task,
		state: { kind: 'working', turnId },
		turns: [...priorTurnsForAsk(task), { turnId, ask, reply: null }],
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
		default:
			return outcome satisfies never;
	}
}

/**
 * The task a scope opens with when the person comes back to this organization (folded, R6, R7): the
 * one memory kept for it, a task left mid-answer as interrupted, and a draft whose target is gone
 * marked no longer available. Null when there is none.
 */
export function restoreScopeTask(
	store: AgentTaskStore,
	isTargetAvailable: ((targetRef: string) => boolean) | undefined,
): AgentTask | null {
	const restored = store.restore();
	if (restored.kind !== 'restored') return null;
	const { task } = restored;
	const targetRef = task.draft?.targetRef ?? null;
	const targetGone =
		targetRef !== null &&
		isTargetAvailable !== undefined &&
		!isTargetAvailable(targetRef) &&
		task.state.kind !== 'no-longer-available';
	if (!targetGone) return task;
	const outcome = store.saveTask(markNoLongerAvailable(task));
	return outcome.kind === 'written' ? outcome.task : task;
}

/** The task with one draft field set by the person (its revision unchanged). */
export function editDraftField(task: AgentTask, fieldId: string, value: string): AgentTask | null {
	if (
		task.draft?.phase !== 'ready' ||
		(task.state.kind !== 'ready' && task.state.kind !== 'interrupted')
	)
		return null;
	return {
		...task,
		draft: {
			...task.draft,
			fields: editDraftFieldByPerson(task.draft.fields, fieldId, value),
		},
	};
}

interface ExchangeOptions {
	readonly onRevealBoardTarget: (() => void) | undefined;
	readonly navigation: SignedInNavigationState;
	readonly taskRef: RefObject<AgentTask | null>;
	readonly store: AgentTaskStore;
	readonly transport: AgentAskTransport | undefined;
	readonly createId: () => string;
	readonly navigate: (href: string) => void;
	readonly applyWrite: (result: TaskWriteOutcome) => void;
	readonly announce: (text: string) => void;
	readonly notice: (text: string | null) => void;
	readonly labelFor: ((kind: string, id: string) => string) | undefined;
}

interface ActiveStream {
	readonly controller: AbortController;
	readonly task: AgentTask;
	readonly turnId: string;
	preview: AgentPreview | null;
}

export interface AgentDetailDrawerState {
	readonly title: string;
	readonly size: DetailDrawerSize;
	readonly replyText: string;
	readonly sections: readonly SwitchboardSection[];
	readonly hasDraftCard: boolean;
	readonly open: boolean;
}

export function useAgentExchange(options: ExchangeOptions): {
	readonly send: (text: string) => boolean;
	readonly retry: () => void;
	readonly stop: () => void;
	readonly retire: () => void;
	readonly preview: AgentPreview | null;
	readonly sections: readonly SwitchboardSection[];
	readonly detailDrawer: AgentDetailDrawerState | null;
	readonly closeDetailDrawer: () => void;
	readonly reopenDetailDrawer: () => void;
	readonly limitReached: boolean;
} {
	const { store, taskRef, announce, notice, applyWrite, createId, navigation } = options;
	const location = useCurrentAgentLocation();
	const active = useRef<ActiveStream | null>(null);
	const [preview, setPreview] = useState<AgentPreview | null>(null);
	const [sections, setSections] = useState<readonly SwitchboardSection[]>([]);
	const [detailDrawer, setDetailDrawer] = useState<AgentDetailDrawerState | null>(null);
	const [limitReached, setLimitReached] = useState(false);
	const abort = useCallback((): void => {
		const retiring = active.current;
		active.current = null;
		retiring?.controller.abort();
	}, []);
	const subscribeExchange = useCallback(() => abort, [abort]);
	useSyncExternalStore(subscribeExchange, noSnapshot, noSnapshot);

	function retire(): void {
		abort();
		setPreview(null);
		setSections([]);
		setDetailDrawer(null);
		setLimitReached(false);
	}
	function stop(): void {
		const stream = active.current;
		if (!stream) return;
		retire();
		applyWrite(
			store.saveTask(stopWorkingTurn(stream.task, stream.turnId, stream.preview?.replyText ?? '')),
		);
	}

	async function runAnswer(task: AgentTask, turnId: string): Promise<void> {
		const request = buildAgentAskRequest(task, turnId);
		if (!request) return;
		retire();
		const stream: ActiveStream = { task, turnId, controller: new AbortController(), preview: null };
		active.current = stream;
		const page = location();
		const transport =
			options.transport ??
			(page === null
				? null
				: createLiveComposeAskTransport({
						location: page,
						organizationName: navigation.activeOrganization.organizationName,
						viewerRole: navigation.activeOrganization.role === 'owner' ? 'owner' : 'member',
						declarations: switchboardCardDeclarationRegistry,
					}));
		const result =
			transport === null
				? null
				: await transport(request, stream.controller.signal, (incoming) => {
						if (active.current !== stream) return;
						stream.preview = incoming;
						setPreview(incoming);
					}).catch(() => null);
		if (active.current !== stream) return;
		active.current = null;
		setPreview(null);
		if (result?.kind === 'aborted') return;
		if (result?.kind !== 'complete') {
			const outcome = store.saveTask(
				applyInterruptedTaskAnswer({
					task,
					turnId,
					reason: result?.reason ?? 'refused',
					partialReplyText: result?.partialReplyText ?? stream.preview?.replyText ?? '',
				}),
			);
			applyWrite(outcome);
			if (outcome.kind === 'written')
				notice(result?.message ?? 'Switchboard couldn’t get a reply. Try again.');
			return;
		}
		const applied = applyCompletedTaskAnswer({
			task,
			turnId,
			answer: result.answer,
			declarations: switchboardCardDeclarationRegistry,
		});
		if (applied.kind === 'retired') return;
		const outcome = store.saveTask(applied.task);
		applyWrite(outcome);
		if (outcome.kind !== 'written') return;
		const { answer } = result;
		if (answer.mode === 'detail-drawer') {
			setDetailDrawer({
				title: answer.sections.find((section) => 'title' in section)?.title ?? 'Details',
				size: answer.drawerSize ?? 'md',
				replyText: answer.replyText,
				sections: answer.sections,
				hasDraftCard: answer.proposedCard !== null || applied.task.draft !== null,
				open: true,
			});
		} else setSections(answer.sections);
		if (applied.proposal?.kind === 'kept-current')
			notice('Finish or cancel the current draft before opening another.');
		if (applied.proposal?.kind === 'rejected' || applied.rejections.length)
			notice('The agent couldn’t fill some fields.');
		const kind = applied.task.draft?.cardKind ?? '';
		const fields = switchboardCardDeclarationRegistry.get(kind)?.fields;
		const labels = applied.appliedFieldIds.map(
			(id) =>
				options.labelFor?.(kind, id) ?? fields?.find((field) => field.fieldId === id)?.label ?? id,
		);
		announce(labels.length ? describeAgentFilledFields(labels) : 'Answer ready');
		const current = location();
		if (!current || page?.page !== current.page) return;
		for (const action of result.answer.viewActions) {
			const dispatched = dispatchAgentViewAction(action, {
				location: current,
				navigation,
				navigate: options.navigate,
			});
			if (dispatched === 'unavailable') notice('You can’t open that view here.');
			if (dispatched === 'applied' && action.kind === 'go-to-page') break;
			if (
				dispatched === 'applied' &&
				'itemKind' in action &&
				(action.itemKind === 'thread' ||
					(action.itemKind === 'live-agent' && action.kind === 'open-detail'))
			)
				options.onRevealBoardTarget?.();
		}
	}
	function send(text: string): boolean {
		const task = taskRef.current;
		const decision = decideAgentAsk(
			task === null ? null : { ...task, turns: priorTurnsForAsk(task) },
			text,
			createId,
		);
		if (decision.kind === 'refuse') {
			if (decision.reason === 'task-limit') setLimitReached(true);
			return false;
		}
		const {
			turnId,
			request: { prompt },
		} = decision;
		const outcome =
			task === null
				? store.startTask({
						taskId: createId(),
						state: { kind: 'working', turnId },
						turns: [{ turnId, ask: prompt, reply: null }],
						draft: null,
						viewHandoff: null,
					})
				: store.saveTask(appendAskTurn(task, turnId, prompt));
		applyWrite(outcome);
		if (outcome.kind !== 'written') return false;
		void runAnswer(outcome.task, turnId);
		return true;
	}
	function retry(): void {
		const task = taskRef.current;
		if (!task) return;
		const retried = retryInterruptedTaskTurn(task);
		if (!retried) return;
		const outcome = store.saveTask(retried);
		applyWrite(outcome);
		if (outcome.kind === 'written' && outcome.task.state.kind === 'working')
			void runAnswer(outcome.task, outcome.task.state.turnId);
	}
	return {
		send,
		retry,
		stop,
		retire,
		preview,
		sections: preview?.mode === 'detail-drawer' ? [] : (preview?.sections ?? sections),
		detailDrawer,
		closeDetailDrawer: () => setDetailDrawer((item) => item && { ...item, open: false }),
		reopenDetailDrawer: () => setDetailDrawer((item) => item && { ...item, open: true }),
		limitReached,
	};
}
