import {
	applyInterruptedTaskAnswer,
	retryInterruptedTaskTurn,
	type AgentTask,
} from '@agent-collaboration/switchboard-genui';
import { expect, it } from 'vitest';

import { buildAgentAskRequest } from './agent-ask-transport';
import { appendAskTurn } from './agent-surface-lifecycle';

const refusedId = '019f0000-0000-7000-8000-000000000003';
const nextId = '019f0000-0000-7000-8000-000000000004';
const ready: AgentTask = {
	taskId: '019f0000-0000-7000-8000-000000000001',
	personId: 'person',
	organizationId: 'organization',
	revision: 1,
	state: { kind: 'ready' },
	turns: [
		{
			turnId: '019f0000-0000-7000-8000-000000000002',
			ask: 'First',
			reply: { state: 'complete', text: 'Ready' },
		},
	],
	draft: {
		cardKind: 'createWorkspace',
		fields: { name: { value: 'lab', filledBy: 'person' } },
		targetRef: null,
		phase: 'ready',
		preparedActionId: null,
		commitAttempt: null,
		lastCommitError: null,
	},
	viewHandoff: null,
};

function interrupted(reason: 'rate-limited' | 'cut-off'): AgentTask {
	return applyInterruptedTaskAnswer({
		task: appendAskTurn(ready, refusedId, 'Refused ask'),
		turnId: refusedId,
		reason,
		partialReplyText: '',
	});
}

it('replaces only the rate-limited turn when a different ask starts (R16)', () => {
	const next = appendAskTurn(interrupted('rate-limited'), nextId, 'Different ask');
	expect(next.turns).toEqual([
		...ready.turns,
		{ turnId: nextId, ask: 'Different ask', reply: null },
	]);
	expect(next.draft).toEqual(ready.draft);
	expect(buildAgentAskRequest(next, nextId)?.turns).toEqual([{ ask: 'First', replyText: 'Ready' }]);
	const cutOff = interrupted('cut-off');
	expect(appendAskTurn(cutOff, nextId, 'Different ask').turns.slice(0, -1)).toEqual(cutOff.turns);
});

it('retries the exact refused prompt and turn id without appending a second ask (R16)', () => {
	const retry = retryInterruptedTaskTurn(interrupted('rate-limited'));
	if (!retry) throw new Error('A rate-limited turn must be retryable');
	expect(retry.state).toEqual({ kind: 'working', turnId: refusedId });
	expect(retry.turns).toEqual([
		...ready.turns,
		{ turnId: refusedId, ask: 'Refused ask', reply: null },
	]);
	expect(buildAgentAskRequest(retry, refusedId)).toMatchObject({
		turnId: refusedId,
		prompt: 'Refused ask',
		turns: [{ ask: 'First', replyText: 'Ready' }],
	});
});
