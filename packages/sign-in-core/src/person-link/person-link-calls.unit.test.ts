import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	callPersonLink,
	decodePersonLinkReply,
	encodePersonLinkCall,
	personLinkCalls,
	personLinkReconnectCloseCode,
	type PersonLinkCallName,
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

/** Preserve the producer's fifteen vectors separately from consumer lease cases. */
const approvalVectorsSchema = z.strictObject({
	ConsumerLeaseDecisions: z.array(z.string()).length(2),
	ApprovalListReply: z.array(z.string()).length(3),
	ApprovalReadReply: z.array(z.string()).length(4),
	ApprovalDecideReply: z.array(z.string()).length(8),
});
type ApprovalVectorFamily = keyof z.infer<typeof approvalVectorsSchema>;
type ApprovalCallName = Extract<
	PersonLinkCallName,
	'listPersonApprovals' | 'readPersonApproval' | 'decidePersonApproval'
>;

async function approvalVectors(): Promise<z.infer<typeof approvalVectorsSchema>> {
	const file = new URL(
		'../../contract-fixtures/central-approval-person/approval-person-reply-vectors.json',
		import.meta.url,
	);
	return approvalVectorsSchema.parse(JSON.parse(await readFile(file, 'utf8')));
}

function decodeApprovalAnswer(
	call: ApprovalCallName,
	body: unknown,
): ReturnType<typeof decodePersonLinkReply> {
	return decodePersonLinkReply({ call, correlationId, organizationId, text: reply(call, body) });
}

const requestId = '019a3dce-2000-7000-8000-000000000002';
const personId = '019a3dce-2000-7000-8000-000000000005';
/** The agent session that raised the request (central's `CentralSessionId`). */
const sessionId = '019a3dce-2000-7000-8000-000000000003';
const approvalWindow = { raisedAt: '2026-11-23T12:00:00Z', deadline: '2026-11-23T13:00:00.007Z' };

/** A provider approval this person decided, with every option lifetime central names. */
const providerApprovalView = {
	kind: 'providerApproval',
	requestId,
	sessionId,
	offer: {
		title: 'Run the migration',
		description: null,
		subject: 'pnpm db:migrate',
		options: [
			{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
			{
				id: 2,
				label: 'Allow this turn',
				effect: 'allow',
				lasts: { kind: 'thisTurn', kept: 'nowhere' },
			},
			{
				id: 3,
				label: 'Allow this session',
				effect: 'allow',
				lasts: { kind: 'thisSession', kept: 'agentMemory' },
			},
			{
				id: 4,
				label: 'Always allow',
				effect: 'allow',
				lasts: { kind: 'keptUntilChanged', kept: 'agentSettingsFile' },
			},
			{ id: 5, label: 'Decline', effect: 'decline', lasts: { kind: 'notVerified' } },
			{ id: 6, label: 'Stop', effect: 'abort', lasts: { kind: 'thisRequest' } },
		],
	},
	state: {
		kind: 'ended',
		ending: { kind: 'giver', decision: { by: { kind: 'person', personId }, answer: 2 } },
		endedAt: '2026-11-23T12:15:00.007Z',
		delivery: { kind: 'receivedByHolder' },
	},
	window: approvalWindow,
};

/** A waiting provider question with each of central's five field kinds. */
const providerQuestionView = {
	kind: 'providerQuestion',
	requestId,
	sessionId,
	offer: {
		prompt: 'Configure the release',
		fields: [
			{ kind: 'text', fieldId: 1, label: 'Notes', description: null, required: false },
			{ kind: 'number', fieldId: 2, label: 'Replicas', description: 'How many', required: true },
			{ kind: 'boolean', fieldId: 3, label: 'Dry run', description: null, required: true },
			{
				kind: 'singleChoice',
				fieldId: 4,
				label: 'Region',
				description: null,
				required: true,
				options: [
					{ optionId: 1, label: 'East' },
					{ optionId: 2, label: 'West' },
				],
			},
			{
				kind: 'multiChoice',
				fieldId: 5,
				label: 'Targets',
				description: null,
				required: false,
				selection: {
					options: [
						{ optionId: 1, label: 'Web' },
						{ optionId: 2, label: 'Worker' },
						{ optionId: 3, label: 'Cron' },
					],
					min: 1,
					max: null,
				},
			},
		],
	},
	state: { kind: 'waiting', status: 'passedOn' },
	window: approvalWindow,
};

describe("central's person approval reply vectors", () => {
	it.each<{ readonly family: ApprovalVectorFamily; readonly call: ApprovalCallName }>([
		{ family: 'ConsumerLeaseDecisions', call: 'decidePersonApproval' },
		{ family: 'ApprovalListReply', call: 'listPersonApprovals' },
		{ family: 'ApprovalReadReply', call: 'readPersonApproval' },
		{ family: 'ApprovalDecideReply', call: 'decidePersonApproval' },
	])(
		'decodes every $family vector as the $call answer, field for field',
		async ({ family, call }) => {
			// Arrange
			const vectors = (await approvalVectors())[family];

			// Act
			const decoded = vectors.map((text) => decodeApprovalAnswer(call, JSON.parse(text)));

			// Assert: nothing is dropped, renamed or defaulted on the way in.
			expect(decoded).toStrictEqual(
				vectors.map((text): unknown => ({ kind: 'answered', answer: JSON.parse(text) })),
			);
		},
	);

	it('pins all fifteen vectors, both timestamp spellings and every decide reply kind', async () => {
		// Act
		const vectors = await approvalVectors();
		const decideKinds = vectors.ApprovalDecideReply.map(
			(text) => z.object({ kind: z.string() }).parse(JSON.parse(text)).kind,
		);

		// Assert
		expect(
			vectors.ApprovalListReply.length +
				vectors.ApprovalReadReply.length +
				vectors.ApprovalDecideReply.length,
		).toBe(15);
		expect(vectors.ApprovalListReply.some((text) => text.includes('T13:00:00Z'))).toBe(true);
		expect(vectors.ApprovalListReply.some((text) => text.includes('T13:00:00.007Z'))).toBe(true);
		expect(new Set(decideKinds)).toStrictEqual(
			new Set([
				'savedDecision',
				'alreadyDecided',
				'tooLate',
				'invalid',
				'notVisible',
				'operationConflict',
			]),
		);
	});

	it("keeps central's agent sessionId on every listed view and every request view", async () => {
		// Arrange
		const vectors = await approvalVectors();

		// Act
		const listedSessionIds = vectors.ApprovalListReply.flatMap((text): readonly string[] => {
			const listed = decodePersonLinkReply({
				call: 'listPersonApprovals',
				correlationId,
				organizationId,
				text: reply('listPersonApprovals', JSON.parse(text)),
			});
			return listed.kind === 'answered'
				? listed.answer.items.map((item) => item.sessionId)
				: [listed.kind];
		});
		const viewSessionIds = vectors.ApprovalReadReply.flatMap((text): readonly string[] => {
			const read = decodePersonLinkReply({
				call: 'readPersonApproval',
				correlationId,
				organizationId,
				text: reply('readPersonApproval', JSON.parse(text)),
			});
			if (read.kind !== 'answered') return [read.kind];
			return read.answer.kind === 'request' ? [read.answer.view.sessionId] : [];
		});

		// Assert: both non-empty pages and all three request views name the producer's session.
		expect(listedSessionIds).toStrictEqual([sessionId, sessionId]);
		expect(viewSessionIds).toStrictEqual([sessionId, sessionId, sessionId]);
	});
});

it('decodes a decided provider approval and a waiting five-field provider question view', () => {
	// Act
	const approval = decodeApprovalAnswer('readPersonApproval', {
		kind: 'request',
		view: providerApprovalView,
	});
	const question = decodeApprovalAnswer('readPersonApproval', {
		kind: 'request',
		view: providerQuestionView,
	});

	// Assert
	expect(approval).toStrictEqual({
		kind: 'answered',
		answer: { kind: 'request', view: providerApprovalView },
	});
	expect(question).toStrictEqual({
		kind: 'answered',
		answer: { kind: 'request', view: providerQuestionView },
	});
});

it.each<{ readonly name: string; readonly call: ApprovalCallName; readonly body: unknown }>([
	{
		name: 'an unknown field on a list page',
		call: 'listPersonApprovals',
		body: { kind: 'page', items: [], next: null, total: 0 },
	},
	{
		name: 'a list page without its required null cursor',
		call: 'listPersonApprovals',
		body: { kind: 'page', items: [] },
	},
	{
		name: 'a listed timestamp without an offset',
		call: 'listPersonApprovals',
		body: {
			kind: 'page',
			next: null,
			items: [
				{ ...providerApprovalView, window: { ...approvalWindow, raisedAt: '2026-11-23T12:00:00' } },
			],
		},
	},
	{
		name: 'a retired RequestSummary',
		call: 'listPersonApprovals',
		body: {
			kind: 'page',
			next: null,
			items: [
				{
					requestId,
					sessionId,
					kind: 'providerApproval',
					state: { kind: 'waiting' },
					...approvalWindow,
				},
			],
		},
	},
	{
		name: 'an unknown field on a listed view',
		call: 'listPersonApprovals',
		body: { kind: 'page', next: null, items: [{ ...providerQuestionView, extra: true }] },
	},
	{
		name: 'a provider approval waiting without its status',
		call: 'readPersonApproval',
		body: { kind: 'request', view: { ...providerApprovalView, state: { kind: 'waiting' } } },
	},
	{
		name: 'an unknown field on a question field',
		call: 'readPersonApproval',
		body: {
			kind: 'request',
			view: {
				...providerQuestionView,
				offer: {
					prompt: 'Configure',
					fields: [
						{
							kind: 'text',
							fieldId: 1,
							label: 'Notes',
							description: null,
							required: false,
							placeholder: 'Anything else',
						},
					],
				},
			},
		},
	},
	{
		name: 'an unknown field on notVisible',
		call: 'readPersonApproval',
		body: { kind: 'notVisible', reason: 'hidden' },
	},
	{
		name: 'an unknown field on tooLate',
		call: 'decidePersonApproval',
		body: { kind: 'tooLate', at: approvalWindow.deadline },
	},
	{
		name: 'an invalid reason central does not name',
		call: 'decidePersonApproval',
		body: { kind: 'invalid', reason: { kind: 'invalidAnswer', reason: { kind: 'tooLong' } } },
	},
])('refuses $name as a protocol violation', ({ call, body }) => {
	// Act and Assert
	expect(decodeApprovalAnswer(call, body)).toStrictEqual({
		kind: 'protocol-violation',
		detail: 'answer shape',
	});
});

describe('D120 retired the unproven call request kind', () => {
	const legacyUnprovenCallAnswer = { kind: 'unprovenCall', decision: 'allow' };
	const legacyUnprovenCallView = {
		kind: 'unprovenCall',
		requestId,
		sessionId,
		offer: { operation: { kind: 'endSessionForGood', sessionId: personId } },
		state: { kind: 'waiting' },
		window: approvalWindow,
	};

	it.each<{ readonly name: string; readonly call: ApprovalCallName; readonly body: unknown }>([
		{
			name: 'a listed unprovenCall summary',
			call: 'listPersonApprovals',
			body: {
				kind: 'page',
				next: null,
				items: [
					{
						requestId,
						sessionId,
						kind: 'unprovenCall',
						state: { kind: 'waiting' },
						raisedAt: approvalWindow.raisedAt,
						deadline: approvalWindow.deadline,
					},
				],
			},
		},
		{
			name: 'an unprovenCall request view',
			call: 'readPersonApproval',
			body: { kind: 'request', view: legacyUnprovenCallView },
		},
		{
			name: 'a saved unprovenCall answer',
			call: 'decidePersonApproval',
			body: {
				kind: 'savedDecision',
				decision: { by: { kind: 'person', personId }, answer: legacyUnprovenCallAnswer },
			},
		},
	])('refuses $name on decode as a protocol violation', ({ call, body }) => {
		// Act and Assert
		expect(decodeApprovalAnswer(call, body)).toStrictEqual({
			kind: 'protocol-violation',
			detail: 'answer shape',
		});
	});

	it('refuses to send an unprovenCall answer to central', () => {
		// Act
		const decided = personLinkCalls.decidePersonApproval.body.safeParse({
			requestId,
			operationId,
			answer: legacyUnprovenCallAnswer,
		});

		// Assert
		expect(decided.success).toBe(false);
	});
});

it('encodes a one-tap decision exactly and refuses an option outside 1 to 255', () => {
	// Act
	const frame = encodePersonLinkCall({
		call: 'decidePersonApproval',
		correlationId,
		organizationId,
		body: { requestId, operationId, answer: { kind: 'approval', optionId: 2 } },
	});

	// Assert
	expect(JSON.parse(frame)).toStrictEqual({
		kind: 'callCentral',
		correlationId,
		request: {
			call: 'decidePersonApproval',
			envelope: {
				target: organizationId,
				body: { requestId, operationId, answer: { kind: 'approval', optionId: 2 } },
			},
		},
	});
	const encodeOption = (optionId: number): string =>
		encodePersonLinkCall({
			call: 'decidePersonApproval',
			correlationId,
			organizationId,
			body: { requestId, operationId, answer: { kind: 'approval', optionId } },
		});
	expect(encodeOption(255)).toContain('"optionId":255');
	expect(() => encodeOption(0)).toThrow();
	expect(() => encodeOption(256)).toThrow();
});

describe("central's agent sessionId on the person approval calls (v0.1.195)", () => {
	it.each([0, 101, 1.5, null])('rejects list limit %s', (limit) => {
		expect(
			personLinkCalls.listPersonApprovals.body.safeParse({ filter: 'all', limit }).success,
		).toBe(false);
	});

	/** The same wire object as a central before v0.1.195 wrote it: no `sessionId`. */
	function withoutSessionId(
		wire: Readonly<Record<string, unknown>>,
	): Readonly<Record<string, unknown>> {
		return Object.fromEntries(Object.entries(wire).filter(([key]) => key !== 'sessionId'));
	}

	it.each<{
		readonly name: string;
		readonly call: ApprovalCallName;
		readonly wire: Readonly<Record<string, unknown>>;
		readonly answerWith: (wire: Readonly<Record<string, unknown>>) => unknown;
	}>([
		{
			name: 'a listed question',
			call: 'listPersonApprovals',
			wire: providerQuestionView,
			answerWith: (item) => ({ kind: 'page', items: [item], next: null }),
		},
		{
			name: 'a provider approval view',
			call: 'readPersonApproval',
			wire: providerApprovalView,
			answerWith: (view) => ({ kind: 'request', view }),
		},
		{
			name: 'a provider question view',
			call: 'readPersonApproval',
			wire: providerQuestionView,
			answerWith: (view) => ({ kind: 'request', view }),
		},
	])(
		'decodes $name with its sessionId and refuses it without one as a protocol violation',
		({ call, wire, answerWith }) => {
			// Act
			const withSession = decodeApprovalAnswer(call, answerWith(wire));
			const withoutSession = decodeApprovalAnswer(call, answerWith(withoutSessionId(wire)));

			// Assert
			expect(withSession).toStrictEqual({ kind: 'answered', answer: answerWith(wire) });
			expect(withoutSession).toStrictEqual({
				kind: 'protocol-violation',
				detail: 'answer shape',
			});
		},
	);

	it('sends a list scoped to one agent session with its sessionId and an unscoped list without one', () => {
		// Act
		const scoped = encodePersonLinkCall({
			call: 'listPersonApprovals',
			correlationId,
			organizationId,
			body: { filter: 'waiting', sessionId, limit: 100 },
		});
		const unscoped = encodePersonLinkCall({
			call: 'listPersonApprovals',
			correlationId,
			organizationId,
			body: { filter: 'all' },
		});

		// Assert
		expect(JSON.parse(scoped)).toStrictEqual({
			kind: 'callCentral',
			correlationId,
			request: {
				call: 'listPersonApprovals',
				envelope: { target: organizationId, body: { filter: 'waiting', sessionId, limit: 100 } },
			},
		});
		expect(JSON.parse(unscoped)).toStrictEqual({
			kind: 'callCentral',
			correlationId,
			request: {
				call: 'listPersonApprovals',
				envelope: { target: organizationId, body: { filter: 'all' } },
			},
		});
		expect(() =>
			encodePersonLinkCall({
				call: 'listPersonApprovals',
				correlationId,
				organizationId,
				body: { filter: 'waiting', sessionId: 'not-a-central-session' },
			}),
		).toThrow();
	});
});

it.each(['NaN', '1e3', '-0', '01', '1.', '.5', '1'.repeat(41)])(
	'refuses invalid QuestionNumber spelling %s on both encode and decode',
	(badNumber) => {
		const answer = {
			kind: 'question' as const,
			answer: {
				kind: 'answered' as const,
				fields: [{ fieldId: 1, value: { kind: 'number' as const, value: badNumber } }],
			},
		};
		expect(() =>
			encodePersonLinkCall({
				call: 'decidePersonApproval',
				correlationId,
				organizationId,
				body: { requestId, operationId, answer },
			}),
		).toThrow();
		expect(
			decodeApprovalAnswer('decidePersonApproval', {
				kind: 'savedDecision',
				decision: { by: { kind: 'person', personId }, answer },
			}),
		).toStrictEqual({
			kind: 'protocol-violation',
			detail: 'answer shape',
		});
	},
);

describe('workspace governance calls (0028) on the person link', () => {
	const workspaceId = '019a3dce-2000-7000-8000-0000000000c1';
	const memberRecord = {
		membershipId: '019a3dce-2000-7000-8000-0000000000e1',
		workspaceId,
		personId,
		role: 'workspaceOperator',
		state: 'active',
		addedVia: 'joinRequestApproved',
		addedByPersonId: personId,
		createdAt: '2026-12-06T10:00:00Z',
		updatedAt: '2026-12-06T10:00:00Z',
	};

	it('encodes a role change as `workspaceMembership` with the camelCase role', () => {
		// Act
		const frame = encodePersonLinkCall({
			call: 'workspaceMembership',
			correlationId,
			organizationId,
			body: {
				operation: 'updateMemberRole',
				operationId,
				workspaceId,
				targetPersonId: personId,
				role: 'workspaceManager',
			},
		});

		// Assert
		expect(JSON.parse(frame)).toStrictEqual({
			kind: 'callCentral',
			correlationId,
			request: {
				call: 'workspaceMembership',
				envelope: {
					target: organizationId,
					body: {
						operation: 'updateMemberRole',
						operationId,
						workspaceId,
						targetPersonId: personId,
						role: 'workspaceManager',
					},
				},
			},
		});
	});

	it('decodes a member answer and a standing-changed join-request decision', () => {
		// Act
		const member = decodePersonLinkReply({
			call: 'workspaceMembership',
			correlationId,
			organizationId,
			text: reply('workspaceMembership', { result: 'member', membership: memberRecord }),
		});
		const decision = {
			result: 'decided',
			request: {
				joinRequestId: '019a3dce-2000-7000-8000-0000000000f1',
				workspaceId,
				requesterPersonId: personId,
				requestedRole: 'workspaceOperator',
				note: null,
				state: 'declined',
				resolutionReason: 'requesterStandingChanged',
				decidedByPersonId: personId,
				decidedAt: '2026-12-06T10:00:00Z',
				expiresAt: '2026-12-13T10:00:00Z',
				createdAt: '2026-12-06T09:00:00Z',
				updatedAt: '2026-12-06T10:00:00Z',
			},
			membership: null,
		};
		const decided = decodePersonLinkReply({
			call: 'workspaceJoinRequest',
			correlationId,
			organizationId,
			text: reply('workspaceJoinRequest', decision),
		});

		// Assert
		expect(member).toStrictEqual({
			kind: 'answered',
			answer: { result: 'member', membership: memberRecord },
		});
		expect(decided).toStrictEqual({ kind: 'answered', answer: decision });
	});

	it('decodes each listed workspace with every caller membership, and refuses a bare workspace', () => {
		// Arrange
		const decodeListing = (body: unknown): ReturnType<typeof decodePersonLinkReply> =>
			decodePersonLinkReply({
				call: 'listOrganizationWorkspaces',
				correlationId,
				organizationId,
				text: reply('listOrganizationWorkspaces', body),
			});
		const listing = {
			workspaces: (
				['activeManager', 'activeOperator', 'activeMember', 'joinPending', 'notMember'] as const
			).map((callerMembership) => ({ workspace, callerMembership })),
			next: null,
		};

		// Act and Assert
		expect(decodeListing(listing)).toStrictEqual({ kind: 'answered', answer: listing });
		// The pre-0028 shape, an unnamed membership and an extra field are no answer at all.
		for (const body of [
			{ workspaces: [workspace], next: null },
			{ workspaces: [{ workspace, callerMembership: 'pending' }], next: null },
			{ workspaces: [{ workspace, callerMembership: 'notMember', role: 'x' }], next: null },
			{ workspaces: [{ workspace }], next: null },
		])
			expect(decodeListing(body)).toStrictEqual({
				kind: 'protocol-violation',
				detail: 'answer shape',
			});
	});

	it("refuses the UI's role spelling on the wire, both ways", () => {
		// Act and Assert
		expect(
			personLinkCalls.workspaceMembership.body.safeParse({
				operation: 'addMember',
				operationId,
				workspaceId,
				targetPersonId: personId,
				role: 'workspace_operator',
			}).success,
		).toBe(false);
		expect(
			decodePersonLinkReply({
				call: 'workspaceMembership',
				correlationId,
				organizationId,
				text: reply('workspaceMembership', {
					result: 'member',
					membership: { ...memberRecord, role: 'workspace_operator' },
				}),
			}),
		).toStrictEqual({ kind: 'protocol-violation', detail: 'answer shape' });
	});
});

it.each(['0', '-42.5', '100', '0.007'])(
	'accepts valid QuestionNumber decimal spelling %s on both encode and decode',
	(validNumber) => {
		const answer = {
			kind: 'question' as const,
			answer: {
				kind: 'answered' as const,
				fields: [{ fieldId: 1, value: { kind: 'number' as const, value: validNumber } }],
			},
		};
		const encoded = encodePersonLinkCall({
			call: 'decidePersonApproval',
			correlationId,
			organizationId,
			body: { requestId, operationId, answer },
		});
		expect(JSON.parse(encoded)).toMatchObject({
			kind: 'callCentral',
			request: { call: 'decidePersonApproval' },
		});
		expect(
			decodeApprovalAnswer('decidePersonApproval', {
				kind: 'savedDecision',
				decision: { by: { kind: 'person', personId }, answer },
			}),
		).toStrictEqual({
			kind: 'answered',
			answer: {
				kind: 'savedDecision',
				decision: { by: { kind: 'person', personId }, answer },
			},
		});
	},
);

it('rejects the retired lease limit reply at the grant decoder', () => {
	const call = 'grantApprovalLease';
	const text = reply(call, { kind: 'leaseLimitReached' });
	const result = decodePersonLinkReply({ call, correlationId, organizationId, text });
	expect(result).toStrictEqual({ kind: 'protocol-violation', detail: 'answer shape' });
});

it('checks lease requests and replies at the Person Link boundary', () => {
	const target = { kind: 'workspaceRoot', workspaceId: organizationId };
	const grant = { target, durationPreset: '8h', operationId };
	const view = {
		target,
		durationPreset: grant.durationPreset,
		approvalGrantLeaseId: requestId,
		workspaceId: organizationId,
		issuerPersonId: personId,
		grantedAt: approvalWindow.raisedAt,
		hardExpiresAt: approvalWindow.deadline,
		state: 'active',
		endedAt: null,
		endedReason: null,
		armedRunCount: 1,
	};

	for (const [call, body, answer] of [
		['grantApprovalLease', grant, { kind: 'granted', lease: view }],
		[
			'revokeApprovalLease',
			{ approvalGrantLeaseId: requestId, operationId },
			{
				kind: 'revoked',
				lease: {
					...view,
					state: 'revoked',
					endedReason: 'revokedByPerson',
					endedAt: approvalWindow.deadline,
				},
			},
		],
		[
			'listApprovalLeases',
			{ includeEnded: true, limit: 50 },
			{ kind: 'page', items: [view], next: null },
		],
	] as const) {
		const decode = (value: unknown): ReturnType<typeof decodePersonLinkReply> =>
			decodePersonLinkReply({ call, correlationId, organizationId, text: reply(call, value) });
		expect(personLinkCalls[call].body.safeParse(body).success).toBe(true);
		expect(personLinkCalls[call].body.safeParse({ ...body, extra: true }).success).toBe(false);
		expect(decode(answer)).toStrictEqual({ kind: 'answered', answer });
		expect(decode({ ...answer, extra: true })).toMatchObject({ kind: 'protocol-violation' });
	}
	for (const change of [
		{ durationPreset: '2h' },
		{ target: { ...target, kind: 'child' } },
		{ target: { ...target, sessionId } },
	])
		expect(personLinkCalls.grantApprovalLease.body.safeParse({ ...grant, ...change }).success).toBe(
			false,
		);
	for (const change of [
		{ state: 'renewed' },
		{ endedReason: 'invalid' },
		{ extra: true },
		{ durationPreset: '2h' },
	])
		expect(
			personLinkCalls.listApprovalLeases.answer.safeParse({
				kind: 'page',
				items: [{ ...view, ...change }],
				next: null,
			}).success,
		).toBe(false);
	const by = {
		kind: 'approvalLease',
		issuerPersonId: personId,
		approvalGrantLeaseId: requestId,
		targetKind: 'topSession',
	};
	for (const change of [{ extra: true }, { targetKind: 'delegate' }, { issuerPersonId: '' }])
		expect(
			decodeApprovalAnswer('decidePersonApproval', {
				kind: 'alreadyDecided',
				by: { ...by, ...change },
				at: approvalWindow.deadline,
			}),
		).toMatchObject({ kind: 'protocol-violation' });
});
