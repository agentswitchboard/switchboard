import { handleComposerProxyRequest } from '@agent-collaboration/composer-proxy/worker';
import { SwitchboardTaskStreamFrameSchema } from '@agent-collaboration/switchboard-auth-ui/catalog';
import { consumeTaskStream } from '@agent-collaboration/switchboard-genui';
import { it, expect } from 'vitest';

import { makeGoldenRequest } from './eval/golden-intent-builders.js';

it('streams a flat provider clarification through the built worker into the client without inactive filters', async () => {
	// Keep the incoming wire independent of the eval encoder so a shared projection error fails here.
	const choices = [
		{
			targetKind: 'general',
			targetTitle: 'Machines',
			targetSubtitle: '',
			actionLabel: 'Show',
			destructive: false,
			refinedPrompt: 'Show enrolled machines',
		},
		{
			targetKind: 'approval',
			targetTitle: 'Approvals',
			targetSubtitle: 'Waiting',
			actionLabel: 'Review',
			destructive: false,
			refinedPrompt: 'Show pending approvals',
		},
	];
	const question = 'Which list?';
	const content = JSON.stringify({
		mode: 'clarify',
		drawerSize: '',
		reply: question,
		proposeCard: { cardKind: '', targetRef: '', preparedActionId: '' },
		fills: [],
		sections: [
			{
				kind: 'clarifyChoices',
				title: '',
				question,
				detail: '',
				emptyMessage: '',
				tone: '',
				approvalFilter: 'machine-login',
				boardFilter: '',
				liveness: '',
				workspaceId: '',
				machineId: '',
				columns: [],
				rows: [],
				items: [],
				entries: [],
				choices,
			},
		],
		viewActions: [],
	});
	const upstream = `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
	const request = new Request('https://composer-proxy.internal/compose', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(makeGoldenRequest(31, 'Machine reciews', { destination: 'machines' })),
	});
	const response = await handleComposerProxyRequest(
		request,
		{ OPENROUTER_API_KEY: 'offline' },
		{
			fetchImpl: async () =>
				new Response(upstream, { headers: { 'content-type': 'text/event-stream' } }),
		},
	);
	expect(response.status).toBe(200);
	if (!response.body) throw new Error('Missing task stream');
	const answer = await consumeTaskStream({
		stream: response.body,
		frameSchema: SwitchboardTaskStreamFrameSchema,
		hasExistingDraft: false,
	});
	if (answer.kind !== 'complete') throw new Error('Expected a complete clarification');
	expect(answer.answer.sections).toEqual([
		{
			kind: 'clarifyChoices',
			question,
			choices: [{ ...choices[0], targetSubtitle: null }, choices[1]],
		},
	]);
	expect(answer.answer.proposedCard).toBeNull();
	expect(answer.answer.viewActions).toEqual([]);
});
