import type { ComposeSendRequest } from '@agent-collaboration/switchboard-ui/compose-draft';
import { describe, expect, it } from 'vitest';

import {
	scriptedBoardCentral,
	type BoardCentralScript,
} from '#sign-in-core/pages/islands/board-central-test-harness';
import {
	organizationId as adminOrganizationId,
	scriptedCentral as scriptedAdminCentral,
} from '#sign-in-core/pages/islands/organization-admin-test-harness';
import { createPersonLinkComposeSender } from '#sign-in-core/pages/islands/person-link-compose-sender';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organizationId = organizationIdSchema.parse('019a3dce-4000-7000-8000-000000000001');
const workspaceId = '019a3dce-4000-7000-8000-000000000002';
const threadId = '019a3dce-4000-7000-8000-000000000003';
const machineId = '019a3dce-4000-7000-8000-000000000004';
const operationId = '019a3dce-4000-7000-8000-000000000005';
const postId = '019a3dce-4000-7000-8000-000000000006';
const messageId = '019a3dce-4000-7000-8000-000000000007';
/** A provider-minted session ID: the nudge carries it unchanged. */
const providerSessionId = 'claude-session-5d2f8c1e';

function scriptedCentral(script: BoardCentralScript): ReturnType<typeof scriptedBoardCentral> {
	return scriptedBoardCentral({ organizationId, script });
}

const boardReply: ComposeSendRequest = {
	operationId,
	target: { kind: 'boardThread', workspaceId, threadId },
	markdown: 'Ready for **review**\n\n- item',
};
const directNudge: ComposeSendRequest = {
	operationId,
	target: { kind: 'directNudge', workspaceId, machineId, sessionId: providerSessionId },
	markdown: 'Please rebase onto main.',
};

describe('person-link compose sender', () => {
	it('posts a Board reply with the request’s own operation ID and confirms on `posted`', async () => {
		// Arrange
		const central = scriptedCentral(() => ({ result: 'posted', postId }));
		const send = createPersonLinkComposeSender({ organizationId, ports: central.ports });

		// Act
		const result = await send(boardReply);

		// Assert
		expect(result).toEqual({ kind: 'confirmed' });
		expect(central.sent.map((frame) => frame.request)).toEqual([
			{
				call: 'postToThread',
				envelope: {
					target: organizationId,
					body: {
						operationId,
						workspaceId,
						threadId,
						body: boardReply.markdown,
						addressees: [],
					},
				},
			},
		]);
	});

	it('nudges the exact session with the request’s operation ID and confirms on `delivered`', async () => {
		// Arrange
		const central = scriptedCentral(() => ({ result: 'delivered', messageId }));
		const send = createPersonLinkComposeSender({ organizationId, ports: central.ports });

		// Act
		const result = await send(directNudge);

		// Assert
		expect(result).toEqual({ kind: 'confirmed' });
		expect(central.sent.map((frame) => frame.request)).toEqual([
			{
				call: 'sendPersonDirectNudge',
				envelope: {
					target: organizationId,
					body: {
						operationId,
						workspaceId,
						targetMachineId: machineId,
						targetSessionId: providerSessionId,
						body: directNudge.markdown,
					},
				},
			},
		]);
	});

	it.each([
		{ request: boardReply, kind: 'notPermitted', words: /can’t post/u },
		{ request: boardReply, kind: 'threadNotFound', words: /not in this workspace/u },
		{ request: boardReply, kind: 'threadArchived', words: /archived/u },
		{ request: boardReply, kind: 'requestIdReused', words: /Edit it to send again/u },
		{ request: boardReply, kind: 'invalidAddressee', words: /can’t be addressed/u },
		{ request: directNudge, kind: 'sessionClosed', words: /session is closed/u },
		{ request: directNudge, kind: 'notPermitted', words: /can’t nudge/u },
		{ request: directNudge, kind: 'unknownSession', words: /session is not known/u },
		{ request: directNudge, kind: 'machineNotAllowed', words: /Mac is not allowed/u },
		{ request: directNudge, kind: 'requestIdReused', words: /Edit it to send again/u },
	])(
		'reports central’s $kind refusal of a $request.target.kind as refused',
		async ({ request, kind, words }) => {
			// Arrange
			const central = scriptedCentral(() => ({ result: 'refused', reason: { kind } }));
			const send = createPersonLinkComposeSender({ organizationId, ports: central.ports });

			// Act
			const result = await send(request);

			// Assert
			expect(result).toMatchObject({ kind: 'failed', failure: 'refused' });
			expect(result.kind === 'failed' ? result.message : '').toMatch(words);
		},
	);

	it.each([boardReply, directNudge])(
		'reports centralFault as uncertain and retries $target.kind with the same ID',
		async (request) => {
			const central = scriptedAdminCentral({
				reply: ({ call }) => {
					if (central.sent.length === 1)
						return { kind: 'refuse', reason: { kind: 'centralFault' } };
					return {
						kind: 'answer',
						body:
							call === 'postToThread'
								? { result: 'posted', postId }
								: { result: 'delivered', messageId },
					};
				},
			});
			const send = createPersonLinkComposeSender({
				organizationId: adminOrganizationId,
				ports: central.ports,
			});

			const first = await send(request);
			expect(central.sent).toHaveLength(1);
			const retry = await send(request);

			expect(first).toEqual({
				kind: 'failed',
				failure: 'uncertain',
				message: expect.stringMatching(/did not confirm.*safe to send again/iu),
			});
			expect(retry).toEqual({ kind: 'confirmed' });
			expect(central.sent.map(({ body }) => body['operationId'])).toEqual([
				operationId,
				operationId,
			]);
		},
	);

	it('keeps a notPermitted link refusal distinct from an uncertain delivery', async () => {
		const central = scriptedAdminCentral({
			reply: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
		});
		const send = createPersonLinkComposeSender({
			organizationId: adminOrganizationId,
			ports: central.ports,
		});
		expect(await send(boardReply)).toEqual({
			kind: 'failed',
			failure: 'refused',
			message: 'Switchboard refused the call (notPermitted).',
		});
	});

	it('reports a link that dropped as uncertain and repeats the same operation ID on retry', async () => {
		// Arrange
		let answers = 0;
		const central = scriptedCentral(() => {
			answers += 1;
			return answers === 1 ? 'close' : { result: 'posted', postId };
		});
		const send = createPersonLinkComposeSender({ organizationId, ports: central.ports });

		// Act
		const first = await send(boardReply);
		const retry = await send(boardReply);

		// Assert
		expect(first).toMatchObject({ kind: 'failed', failure: 'uncertain' });
		expect(retry).toEqual({ kind: 'confirmed' });
		expect(central.sent.map((frame) => frame.request.envelope.body['operationId'])).toEqual([
			operationId,
			operationId,
		]);
	});

	it.each(['bell\u0007', 'é'.repeat(32 * 1024 + 1)])(
		'refuses text central would refuse without sending a frame %#',
		async (markdown) => {
			// Arrange
			const central = scriptedCentral(() => ({ result: 'posted', postId }));
			const send = createPersonLinkComposeSender({ organizationId, ports: central.ports });

			// Act
			const result = await send({ ...boardReply, markdown });

			// Assert
			expect(result).toMatchObject({ kind: 'failed', failure: 'refused' });
			expect(central.sent).toEqual([]);
		},
	);
});
