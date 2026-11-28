import { expect, it } from 'vitest';

import {
	callPersonLink,
	decodePersonLinkReply,
	encodePersonLinkCall,
	personLinkReconnectCloseCode,
	type PersonLinkSocket,
	type PersonLinkSocketEvent,
} from '#sign-in-core/person-link/person-link-calls';

const organizationId = '019a3dce-2000-7000-8000-000000000001';
const correlationId = '019a3dce-2000-7000-8000-000000000002';
const operationId = '019a3dce-2000-7000-8000-000000000003';
const workspace = {
	workspaceId: operationId,
	name: 'Workspace from the person link',
	description: '',
	state: 'active',
};

/** A reply in the exact shape central's `centralCallReply` codec writes. */
function reply(call: string, body: unknown, from: string = correlationId): string {
	return JSON.stringify({
		kind: 'centralCallReply',
		correlationId: from,
		result: { kind: 'answered', reply: { call, envelope: { target: organizationId, body } } },
	});
}

function scriptedSocket(events: readonly PersonLinkSocketEvent[]): {
	readonly socket: PersonLinkSocket;
	readonly sent: readonly string[];
} {
	const sent: string[] = [];
	const queue = [...events];
	return {
		sent,
		socket: {
			send: (text: string): void => {
				sent.push(text);
			},
			next: async (): Promise<PersonLinkSocketEvent> => {
				const event = queue.shift();
				if (event === undefined) throw new Error('the scripted socket has no more frames');
				return event;
			},
		},
	};
}

it('encodes a create as central decodes it: named body inside the typed envelope', () => {
	// Act
	const frame = encodePersonLinkCall({
		call: 'createOrganizationWorkspace',
		correlationId,
		organizationId,
		body: { operationId, name: workspace.name, description: '' },
	});

	// Assert
	expect(JSON.parse(frame)).toStrictEqual({
		kind: 'callCentral',
		correlationId,
		request: {
			call: 'createOrganizationWorkspace',
			envelope: {
				target: organizationId,
				body: { operationId, name: workspace.name, description: '' },
			},
		},
	});
});

it('answers a created workspace and a second-factor refusal with their exact shapes', async () => {
	// Arrange
	const { socket, sent } = scriptedSocket([
		{ kind: 'text', text: reply('createOrganizationWorkspace', { result: 'created', workspace }) },
	]);

	// Act
	const created = await callPersonLink({
		socket,
		call: 'createOrganizationWorkspace',
		correlationId,
		organizationId,
		body: { operationId, name: workspace.name, description: '' },
	});
	const refused = decodePersonLinkReply({
		call: 'createOrganizationWorkspace',
		correlationId,
		organizationId,
		text: reply('createOrganizationWorkspace', {
			result: 'refused',
			reason: { kind: 'secondFactorRequired', withinSeconds: 900 },
		}),
	});

	// Assert
	expect(sent).toHaveLength(1);
	expect(created).toStrictEqual({ kind: 'answered', answer: { result: 'created', workspace } });
	expect(refused).toStrictEqual({
		kind: 'answered',
		answer: { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } },
	});
});

it('separates a link refusal, a reconnect close and every malformed reply', async () => {
	// Arrange
	const decode = (text: string): ReturnType<typeof decodePersonLinkReply> =>
		decodePersonLinkReply({
			call: 'lookupOrganizationWorkspace',
			correlationId,
			organizationId,
			text,
		});
	const { socket } = scriptedSocket([{ kind: 'closed', code: personLinkReconnectCloseCode }]);

	// Act
	const closed = await callPersonLink({
		socket,
		call: 'lookupOrganizationWorkspace',
		correlationId,
		organizationId,
		body: { workspaceId: operationId },
	});

	// Assert
	expect(closed).toStrictEqual({ kind: 'reconnect', code: 4104 });
	expect(
		decode(
			JSON.stringify({
				kind: 'centralCallReply',
				correlationId,
				result: { kind: 'refused', reason: { kind: 'wrongTarget' } },
			}),
		),
	).toStrictEqual({ kind: 'refused', reason: { kind: 'wrongTarget' } });
	for (const [text, detail] of [
		['not json', 'reply is not JSON'],
		[reply('lookupOrganizationWorkspace', { result: 'absent' }, operationId), 'reply correlation'],
		[
			reply('createOrganizationWorkspace', { result: 'absent' }),
			'reply names another call or organization',
		],
		[reply('lookupOrganizationWorkspace', { result: 'absent', extra: 1 }), 'answer shape'],
		[
			reply('lookupOrganizationWorkspace', {
				result: 'found',
				workspace: { ...workspace, state: 'gone' },
			}),
			'answer shape',
		],
	] as const) {
		expect(decode(text)).toStrictEqual({ kind: 'protocol-violation', detail });
	}
});

it('refuses to encode a body central would reject', () => {
	// Act and Assert
	expect(() =>
		encodePersonLinkCall({
			call: 'listOrganizationWorkspaces',
			correlationId,
			organizationId,
			body: { operationId, after: null, limit: 101 },
		}),
	).toThrow();
});
