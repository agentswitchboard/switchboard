import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { ComposerTimerAdapter } from '../composer/stream-compiler';
import {
	createCardDeclarationRegistry,
	editDraftFieldByPerson,
	type TaskStreamFrame,
} from './declarations/index';
import {
	applyCompletedTaskAnswer,
	applyInterruptedTaskAnswer,
	beginTaskCommit,
	consumeTaskStream,
	createAgentTaskMemory,
	createAgentTaskStore,
	decideAgentAsk,
	retryInterruptedTaskTurn,
	settleTaskCommitOutcome,
	stopWorkingTurn,
	type AgentTask,
	type CompletedTaskAnswer,
	type TaskCommitOutcome,
	type TaskWriteOutcome,
} from './index';

const declarations = createCardDeclarationRegistry([
	{
		cardKind: 'workspace',
		title: 'Workspace',
		description: 'New workspace',
		fields: [
			{ fieldId: 'name', label: 'Name', valueSchema: z.string().min(1), secret: false },
			{ fieldId: 'private', label: 'Private', valueSchema: z.string(), secret: true },
		],
		actions: [{ actionId: 'create', label: 'Create', destructive: false, effect: 'commit' }],
	},
]);
const root = { type: 'root', mode: 'propose', drawerSize: null } as const;
const done = { type: 'done' } as const;
const card = { cardKind: 'workspace', targetRef: null, preparedActionId: 'create' };
const proposal = { type: 'propose-card', ...card };
const fill = { type: 'fill', fieldId: 'name', value: 'incoming' };
const reply = { type: 'reply', textDelta: 'partial' };
const frames: z.ZodType<TaskStreamFrame<string, string, never, string>> = z.discriminatedUnion(
	'type',
	[
		z.strictObject({ type: z.literal('root'), mode: z.literal('propose'), drawerSize: z.null() }),
		z.strictObject({
			type: z.literal('propose-card'),
			cardKind: z.string(),
			targetRef: z.null(),
			preparedActionId: z.string(),
		}),
		z.strictObject({ type: z.literal('reply'), textDelta: z.string() }),
		z.strictObject({ type: z.literal('fill'), fieldId: z.string(), value: z.string() }),
		z.strictObject({ type: z.literal('done') }),
	],
);

function lines(...values: readonly unknown[]): string {
	return values.map((value) => JSON.stringify(value)).join('\n') + '\n';
}
async function* chunks(text: string): AsyncGenerator<string> {
	yield text;
}

function id(index: number): string {
	return `019f0000-0000-7000-8000-${String(index).padStart(12, '0')}`;
}
function turnIdFactory(): () => string {
	let sequence = 0;
	return () => {
		sequence += 1;
		return id(sequence);
	};
}

const attempt = { actionId: 'create', attemptId: id(42) };
function working(sequence = 1): AgentTask {
	const turnId = id(sequence);
	return {
		taskId: id(sequence + 100),
		personId: 'person',
		organizationId: 'organization',
		revision: 0,
		state: { kind: 'working', turnId },
		turns: [{ turnId, ask: 'New workspace', reply: null }],
		draft: null,
		viewHandoff: null,
	};
}
function storeForTest(): ReturnType<typeof createAgentTaskStore> {
	return createAgentTaskStore({
		memory: createAgentTaskMemory(),
		personId: 'person',
		organizationId: 'organization',
	});
}
function written(result: TaskWriteOutcome): AgentTask {
	if (result.kind !== 'written') throw new Error(result.kind);
	return result.task;
}
function answer(name: string): CompletedTaskAnswer {
	return {
		complete: true,
		mode: 'propose',
		drawerSize: null,
		replyText: 'updated',
		proposedCard: card,
		fills: [{ fieldId: 'name', value: name }],
		sections: [],
		viewActions: [],
	};
}
function complete(task: AgentTask, name: string): AgentTask {
	if (task.state.kind !== 'working') throw new Error('Expected working');
	const result = applyCompletedTaskAnswer({
		task,
		turnId: task.state.turnId,
		answer: answer(name),
		declarations,
	});
	expect(result.kind).toBe('applied');
	return result.task;
}
function followUp(task: AgentTask, turnId: string): AgentTask {
	const decision = decideAgentAsk(task, '  call it release-lab  ', () => turnId);
	if (decision.kind !== 'send') throw new Error(decision.reason);
	return {
		...task,
		state: { kind: 'working', turnId: decision.turnId },
		turns: [...task.turns, { turnId: decision.turnId, ask: decision.request.prompt, reply: null }],
	};
}

function controlledClock(): ComposerTimerAdapter & {
	advance: (ms: number) => void;
	pending: () => number;
} {
	let now = 0;
	const deadlines = new Map<() => void, number>();
	return {
		scheduleTimeout(callback, ms) {
			deadlines.set(callback, now + ms);
			return () => {
				deadlines.delete(callback);
			};
		},
		advance(ms) {
			now += ms;
			for (const [callback, due] of deadlines) {
				if (due <= now) {
					deadlines.delete(callback);
					callback();
				}
			}
		},
		pending: () => deadlines.size,
	};
}

describe('Task stream budgets and rollback', () => {
	it('requires root, proposal before a new draft fill, and exactly one terminal done', async () => {
		for (const invalid of [
			lines(done),
			lines(reply, root, done),
			lines(root, root, done),
			lines(root, fill, proposal, done),
			lines(root, done, reply),
			lines(root, { type: 'commit' }, done),
			lines(root, reply),
			lines(root) + '{',
			lines(root, { ...reply, textDelta: 'a'.repeat(4000) }, reply, done),
			lines(root, ...Array.from({ length: 255 }, () => ({ ...reply, textDelta: 'a' })), done),
			lines(root) + ' '.repeat(65537),
			(' '.repeat(65535) + '\n').repeat(8) + lines(root, done),
		]) {
			const result = await consumeTaskStream({
				stream: chunks(invalid),
				frameSchema: frames,
				hasExistingDraft: false,
			});
			expect(result).toMatchObject({ kind: 'interrupted', reason: 'cut-off' });
			expect(result).not.toHaveProperty('answer');
		}
		const valid = await consumeTaskStream({
			stream: chunks(lines(root, reply, proposal, fill, done)),
			frameSchema: frames,
			hasExistingDraft: false,
		});
		expect(valid).toEqual({
			kind: 'complete',
			frameCount: 5,
			answer: { ...answer('incoming'), replyText: 'partial' },
		});
		const atLimit = await consumeTaskStream({
			stream: chunks(
				lines(root, ...Array.from({ length: 254 }, () => ({ ...reply, textDelta: 'x' })), done),
			),
			frameSchema: frames,
			hasExistingDraft: false,
		});
		expect(atLimit).toMatchObject({
			kind: 'complete',
			frameCount: 256,
			answer: { replyText: 'x'.repeat(254) },
		});
	});

	it.each(['idle', 'total', 'eof', 'stop'] as const)(
		'drops incoming fills and retains the pre-ask draft on %s',
		async (scenario) => {
			const task = followUp(complete(working(), 'original'), id(2));
			const timer = controlledClock();
			const controller = new AbortController();
			const incoming = Promise.withResolvers<void>();
			const stream = new ReadableStream<Uint8Array>({
				start(source) {
					source.enqueue(new TextEncoder().encode(lines(root, reply, fill)));
					if (scenario === 'eof') source.close();
				},
			});
			const pending = consumeTaskStream({
				stream,
				signal: controller.signal,
				frameSchema: frames,
				timer,
				hasExistingDraft: true,
				onProgress: (preview) => {
					if (preview.fills.length > 0) incoming.resolve();
				},
			});
			await incoming.promise;
			if (scenario === 'idle') {
				timer.advance(14_999);
				expect(timer.pending()).toBe(2);
				timer.advance(1);
			}
			if (scenario === 'stop') controller.abort();
			if (scenario === 'total') timer.advance(60_000);
			const result = await pending;
			expect(timer.pending()).toBe(0);
			if (scenario === 'stop') expect(result).toEqual({ kind: 'aborted' });
			else
				expect(result).toMatchObject({
					kind: 'interrupted',
					reason: scenario === 'eof' ? 'cut-off' : 'stalled',
					partialReplyText: 'partial',
				});
			const next =
				result.kind === 'interrupted'
					? applyInterruptedTaskAnswer({ task, turnId: id(2), ...result })
					: stopWorkingTurn(task, id(2), 'partial');
			expect(next.draft).toEqual(task.draft);
			expect(next.turns.at(-1)?.reply).toEqual({ state: 'incomplete', text: 'partial' });
			expect(next.state.kind).toBe('interrupted');
		},
	);

	it('resets idle on a frame at 10s but stalls at 25s despite blank and partial bytes at 20s', async () => {
		const timer = controlledClock();
		const encoder = new TextEncoder();
		const stillReadingAt: number[] = [];
		async function* timedChunks(): AsyncGenerator<Uint8Array> {
			yield encoder.encode(lines(root));
			timer.advance(10_000);
			yield encoder.encode(lines(reply));
			timer.advance(5_000);
			yield encoder.encode('\n');
			stillReadingAt.push(15_000);
			timer.advance(5_000);
			yield encoder.encode('\n');
			yield encoder.encode('{"type":"do');
			timer.advance(4_999);
			yield encoder.encode('ne"}');
			stillReadingAt.push(24_999);
			timer.advance(1);
			// A reset on raw bytes would accept this final line instead of timing out.
			yield encoder.encode('\n');
		}
		const result = await consumeTaskStream({
			stream: timedChunks(),
			frameSchema: frames,
			timer,
			hasExistingDraft: false,
		});
		expect(stillReadingAt).toEqual([15_000, 24_999]);
		expect(result).toMatchObject({
			kind: 'interrupted',
			reason: 'stalled',
			partialReplyText: 'partial',
		});
		expect(timer.pending()).toBe(0);
	});

	it('expires at 60 seconds even when each new frame arrives within 15 seconds', async () => {
		const timer = controlledClock();
		async function* busy(): AsyncGenerator<string> {
			yield lines(root);
			for (let index = 0; index < 6; index += 1) {
				timer.advance(10000);
				yield lines(reply);
			}
			yield lines(done);
		}
		const result = await consumeTaskStream({
			stream: busy(),
			frameSchema: frames,
			timer,
			hasExistingDraft: false,
		});
		expect(result).toMatchObject({
			kind: 'interrupted',
			reason: 'stalled',
			partialReplyText: 'partial'.repeat(5),
		});
		expect(timer.pending()).toBe(0);
	});
});

describe('Task lifecycle (V8)', () => {
	it('refuses a new ask after the target disappears and lets Cancel end the task', () => {
		const store = storeForTest();
		const pressing = beginTaskCommit(complete(working(), 'original'), attempt);
		if (!pressing) throw new Error('Press refused');
		const saved = written(store.startTask(pressing));
		const outcome = settleTaskCommitOutcome(saved, { kind: 'target-gone' });
		if (outcome.kind !== 'save') throw new Error('Lost unavailable task');
		const unavailable = written(store.saveTask(outcome.task));
		expect(unavailable.state.kind).toBe('no-longer-available');
		expect(decideAgentAsk(unavailable, 'Try again', () => id(2))).toEqual({
			kind: 'refuse',
			reason: 'no-longer-available',
		});
		expect(store.read()).toEqual({ kind: 'active', task: unavailable });
		store.endTask(unavailable.taskId);
		expect(store.read()).toEqual({ kind: 'ended', taskId: unavailable.taskId });
		expect(store.restore()).toEqual({ kind: 'none' });
	});

	it('keeps one draft, rejects undeclared actions and individual invalid fills, and refuses ask 21', () => {
		const result = applyCompletedTaskAnswer({
			task: working(),
			turnId: id(1),
			declarations,
			answer: {
				...answer('first'),
				proposedCard: { ...card, preparedActionId: 'invented' },
				fills: [
					{ fieldId: 'private', value: 'x' },
					{ fieldId: 'unknown', value: 'x' },
					{ fieldId: 'name', value: 'first' },
					{ fieldId: 'name', value: '' },
				],
			},
		});
		expect(result).toMatchObject({
			kind: 'applied',
			proposal: { kind: 'opened', cardKind: 'workspace' },
			appliedFieldIds: ['name'],
			rejections: [
				{ fieldId: 'private', reason: 'secret-field' },
				{ fieldId: 'unknown', reason: 'unknown-field' },
				{ fieldId: 'name', reason: 'invalid-value' },
			],
		});
		expect(result.task.draft?.preparedActionId).toBeNull();
		const next = applyCompletedTaskAnswer({
			task: followUp(result.task, id(2)),
			turnId: id(2),
			declarations,
			answer: { ...answer('release-lab'), proposedCard: { ...card, cardKind: 'other' } },
		});
		expect(next).toMatchObject({
			kind: 'applied',
			proposal: { kind: 'kept-current', reason: 'draft-already-open' },
		});
		expect(next.task.draft).toEqual({
			...result.task.draft,
			fields: { name: { value: 'release-lab', filledBy: 'agent' } },
		});
		expect(next.task.turns.map((turn) => turn.ask)).toEqual([
			'New workspace',
			'call it release-lab',
		]);
		let task = next.task;
		for (let index = 3; index <= 20; index += 1)
			task = complete(followUp(task, id(index)), 'existing');
		expect(task.turns).toHaveLength(20);
		const createId = turnIdFactory();
		expect(decideAgentAsk(task, 'again', createId)).toEqual({
			kind: 'refuse',
			reason: 'task-limit',
		});
		expect(decideAgentAsk(null, ' ', createId)).toEqual({ kind: 'refuse', reason: 'empty' });
		expect(decideAgentAsk(null, 'a'.repeat(601), createId)).toEqual({
			kind: 'refuse',
			reason: 'ask-too-long',
		});
		expect(decideAgentAsk(null, 'a'.repeat(600), createId)).toEqual({
			kind: 'send',
			turnId: id(1),
			request: { prompt: 'a'.repeat(600) },
		});
	});

	it('retires the old stream across Stop, a person edit, same-id Retry, Cancel and a new task', () => {
		const store = storeForTest();
		const original = written(store.startTask(followUp(complete(working(), 'original'), id(2))));
		const stopped = written(store.saveTask(stopWorkingTurn(original, id(2), 'partial')));
		expect(stopped.state).toEqual({ kind: 'interrupted', turnId: id(2), reason: 'cut-off' });
		expect(stopped.draft).toEqual(original.draft);
		expect(
			applyCompletedTaskAnswer({
				task: stopped,
				turnId: id(2),
				answer: answer('late'),
				declarations,
			}).kind,
		).toBe('retired');
		if (!stopped.draft) throw new Error('Stop discarded draft');
		const edited = written(
			store.saveTask({
				...stopped,
				draft: {
					...stopped.draft,
					fields: editDraftFieldByPerson(stopped.draft.fields, 'name', 'edited'),
				},
			}),
		);
		const retry = retryInterruptedTaskTurn(edited);
		if (!retry) throw new Error('Retry was refused');
		const current = written(store.saveTask(retry));
		expect(current.turns).toEqual(original.turns);
		expect(current.state).toEqual(original.state);
		expect(store.saveTask(complete(original, 'late')).kind).toBe('conflict');
		expect(store.read()).toMatchObject({
			kind: 'active',
			task: { draft: { fields: { name: { value: 'edited', filledBy: 'person' } } } },
		});
		store.endTask(current.taskId);
		expect(store.read()).toEqual({ kind: 'ended', taskId: current.taskId });
		expect(store.saveTask(complete(current, 'late')).kind).toBe('ended');
		const newer = written(store.startTask(working(3)));
		expect(store.saveTask(complete(current, 'late')).kind).toBe('conflict');
		expect(store.read()).toEqual({ kind: 'active', task: newer });
	});

	it('restores a saved press as unconfirmed and requires settlement before another press or ask', () => {
		const store = storeForTest();
		const pressing = beginTaskCommit(complete(working(), 'ready'), attempt);
		if (!pressing) throw new Error('Press refused');
		const saved = written(store.startTask(pressing));
		const restored = store.restore();
		if (restored.kind !== 'restored') throw new Error('Lost attempt');
		const checking = restored.task;
		expect(checking).toEqual({
			...saved,
			revision: 1,
			state: { kind: 'unconfirmed' },
			draft: { ...saved.draft, phase: 'unconfirmed' },
		});
		expect(beginTaskCommit(checking, attempt)).toBeNull();
		expect(decideAgentAsk(checking, 'again', turnIdFactory())).toEqual({
			kind: 'refuse',
			reason: 'unconfirmed',
		});
		expect(store.saveTask(saved).kind).toBe('conflict');
		for (const nextAttemptNeedsNewId of [true, false]) {
			expect(
				settleTaskCommitOutcome(checking, {
					kind: 'rejected',
					message: 'taken',
					nextAttemptNeedsNewId,
				}),
			).toMatchObject({
				kind: 'save',
				task: {
					state: { kind: 'ready' },
					draft: {
						lastCommitError: 'taken',
						commitAttempt: nextAttemptNeedsNewId ? null : attempt,
					},
				},
			});
		}
		expect(
			settleTaskCommitOutcome(checking, { kind: 'needs-page', page: 'security' }),
		).toMatchObject({
			kind: 'save',
			task: { viewHandoff: { page: 'security', action: { kind: 'go-to-page', page: 'security' } } },
		});
		expect(settleTaskCommitOutcome(checking, { kind: 'committed' })).toEqual({
			kind: 'end',
			taskId: saved.taskId,
		});
	});
});

it('checks the stored task against the state table after every generated operation', () => {
	const reached = new Set<string>();
	const endings: Record<'commit' | 'reject' | 'uncertain' | 'gone' | 'handoff', TaskCommitOutcome> =
		{
			commit: { kind: 'committed' },
			reject: { kind: 'rejected', message: 'taken', nextAttemptNeedsNewId: true },
			uncertain: { kind: 'unconfirmed' },
			gone: { kind: 'target-gone' },
			handoff: { kind: 'needs-page', page: 'security' },
		};
	hegel.test(
		(tc) => {
			const store = storeForTest();
			let phase: AgentTask['state']['kind'] | 'empty' = 'empty';
			let count = 0;
			let name: string | null = null;
			let sequence = 0;
			let turnId = '';
			const steps = tc.draw(
				generators.arrays(
					generators.sampledFrom([
						'ask',
						'done',
						'fail',
						'stop',
						'retry',
						'cancel',
						'press',
						'restore',
						'commit',
						'reject',
						'uncertain',
						'gone',
						'handoff',
						'stall',
						'focus',
					] as const),
					{ minSize: 1, maxSize: 50 },
				),
			);
			type StepOperation = (typeof steps)[number];
			for (const drawn of steps) {
				const snapshot = store.read();
				const task = snapshot.kind === 'active' ? snapshot.task : null;
				const before: string = phase;
				// Start each fresh history with a real ask. Bias unrelated draws toward reachable actions.
				const operation: StepOperation =
					task === null
						? 'ask'
						: phase === 'working' &&
							  ['commit', 'reject', 'press', 'handoff', 'gone', 'uncertain'].includes(drawn)
							? 'done'
							: phase === 'ready' && ['commit', 'reject', 'gone', 'uncertain'].includes(drawn)
								? 'press'
								: drawn;
				if (operation === 'ask') {
					sequence += 1;
					const decision = decideAgentAsk(task, 'New workspace', () => id(sequence));
					if (phase === 'no-longer-available') {
						expect(decision).toEqual({ kind: 'refuse', reason: 'no-longer-available' });
						expect(store.read()).toEqual(snapshot);
						reached.add('refuse:no-longer-available');
					} else if (
						count >= 20 ||
						phase === 'working' ||
						phase === 'committing' ||
						phase === 'unconfirmed'
					) {
						expect(decision).toEqual({
							kind: 'refuse',
							reason:
								count >= 20 ? 'task-limit' : phase === 'working' ? 'answer-in-progress' : phase,
						});
						expect(store.read()).toEqual(snapshot);
					} else {
						turnId = id(sequence);
						expect(decision).toEqual({
							kind: 'send',
							request: { prompt: 'New workspace' },
							turnId,
						});
						if (task === null) written(store.startTask(working(sequence)));
						else written(store.saveTask(followUp(task, turnId)));
						count += 1;
						phase = 'working';
					}
				} else if (task === null) throw new Error('Missing active task');
				else if (operation === 'cancel') {
					store.endTask(task.taskId);
					expect(store.read()).toEqual({ kind: 'ended', taskId: task.taskId });
					phase = 'empty';
					count = 0;
					name = null;
				} else if (operation === 'focus' || operation === 'restore') {
					store.restore();
					if (phase === 'working') phase = 'interrupted';
					else if (phase === 'committing') phase = 'unconfirmed';
				} else if (operation === 'done' && phase === 'working') {
					name = `workspace-${sequence}`;
					written(store.saveTask(complete(task, name)));
					phase = 'ready';
				} else if (
					(operation === 'stop' || operation === 'fail' || operation === 'stall') &&
					phase === 'working'
				) {
					const next =
						operation === 'stop'
							? stopWorkingTurn(task, turnId, 'partial')
							: applyInterruptedTaskAnswer({
									task,
									turnId,
									reason: operation === 'stall' ? 'stalled' : 'refused',
									partialReplyText: 'partial',
								});
					written(store.saveTask(next));
					expect(next.turns.at(-1)?.reply).toEqual({ state: 'incomplete', text: 'partial' });
					phase = 'interrupted';
				} else if (operation === 'retry') {
					const retry = retryInterruptedTaskTurn(task);
					if (phase !== 'interrupted') expect(retry).toBeNull();
					else {
						if (!retry) throw new Error('Retry refused');
						written(store.saveTask(retry));
						phase = 'working';
					}
				} else if (operation === 'press') {
					const pressing = beginTaskCommit(task, attempt);
					if (phase !== 'ready') expect(pressing).toBeNull();
					else {
						if (!pressing) throw new Error('Commit refused');
						written(store.saveTask(pressing));
						phase = 'committing';
					}
				} else if (
					(phase === 'committing' || phase === 'unconfirmed') &&
					(operation === 'commit' ||
						operation === 'reject' ||
						operation === 'uncertain' ||
						operation === 'gone' ||
						operation === 'handoff')
				) {
					const outcome = settleTaskCommitOutcome(task, endings[operation]);
					if (operation === 'commit') {
						expect(outcome).toEqual({ kind: 'end', taskId: task.taskId });
						store.endTask(task.taskId);
						phase = 'empty';
						count = 0;
						name = null;
					} else {
						if (outcome.kind !== 'save') throw new Error('Lost settlement');
						written(store.saveTask(outcome.task));
						phase =
							operation === 'uncertain'
								? 'unconfirmed'
								: operation === 'gone'
									? 'no-longer-available'
									: 'ready';
					}
				} else continue;
				const actual = store.read();
				if (phase === 'empty') expect(actual).toEqual({ kind: 'ended', taskId: task?.taskId });
				else {
					if (actual.kind !== 'active') throw new Error('Lost task');
					expect(actual.task.state.kind).toBe(phase);
					expect(actual.task.turns.length).toBe(count);
					expect(count).toBeLessThanOrEqual(20);
					expect(actual.task.turns.at(-1)?.turnId).toBe(turnId);
					if (phase === 'working') expect(actual.task.turns.at(-1)?.reply).toBeNull();
					if (name === null) expect(actual.task.draft).toBeNull();
					else
						expect(actual.task.draft).toMatchObject({
							cardKind: 'workspace',
							fields: { name: { value: name, filledBy: 'agent' } },
							phase: phase === 'working' || phase === 'interrupted' ? 'ready' : phase,
						});
					if (phase === 'unconfirmed' || phase === 'committing')
						expect(actual.task.draft?.commitAttempt).toEqual(attempt);
				}
				reached.add(`${before}/${operation}`);
			}
		},
		{ testCases: 300, seed: 20261212, derandomize: true, database: hegel.Database.disabled },
	);
	expect(reached.has('refuse:no-longer-available')).toBe(true);
	for (const path of [
		'empty/ask',
		'working/ask',
		'working/done',
		'working/fail',
		'working/stall',
		'working/stop',
		'working/cancel',
		'working/restore',
		'interrupted/retry',
		'ready/ask',
		'ready/press',
		'committing/restore',
		'committing/ask',
		'unconfirmed/press',
		'unconfirmed/ask',
	]) {
		expect(reached.has(path), path).toBe(true);
	}
	for (const action of Object.keys(endings)) {
		expect(
			reached.has(`committing/${action}`) || reached.has(`unconfirmed/${action}`),
			action,
		).toBe(true);
	}
});
