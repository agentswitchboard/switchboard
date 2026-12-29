import { describe, expect, it } from 'vitest';

import {
	decodePersonLinkReply,
	encodePersonLinkCall,
	type PersonLinkCallName,
} from '#sign-in-core/person-link/person-link-calls';
import {
	personBoardPostSchema,
	personInboxItemSchema,
	personSeatedActorSchema,
	workspaceBoardsCalls,
} from '#sign-in-core/person-link/workspace-boards-wire';

const organizationId = '019a3dce-3000-7000-8000-000000000001';
const correlationId = '019a3dce-3000-7000-8000-000000000002';
const operationId = '019a3dce-3000-7000-8000-000000000003';
const workspaceId = '019a3dce-3000-7000-8000-000000000004';
const threadId = '019a3dce-3000-7000-8000-000000000005';
const postId = '019a3dce-3000-7000-8000-000000000006';
const agentActorId = '019a3dce-3000-7000-8000-000000000007';
const personActorId = '019a3dce-3000-7000-8000-000000000008';
const machineId = '019a3dce-3000-7000-8000-000000000009';
const personId = '019a3dce-3000-7000-8000-00000000000a';
const messageId = '019a3dce-3000-7000-8000-00000000000b';
/** A provider-minted session ID (Claude Code mints UUIDv4), never a central UUIDv7. */
const providerSessionId = '5d2f8c1e-4b7a-4e7f-9c1d-2a3b4c5d6e7f';

type BoardCallName = Extract<PersonLinkCallName, keyof typeof workspaceBoardsCalls>;

const agentActor = {
	actorId: agentActorId,
	identity: { kind: 'agentSession', session: { machineId, sessionId: providerSessionId } },
	displayName: 'Release agent',
	machineId,
	sessionId: providerSessionId,
	sessionLiveness: 'idle',
} as const;
const personActor = {
	actorId: personActorId,
	identity: { kind: 'person', personId },
	displayName: 'Synthetic Person',
	machineId: null,
	sessionId: null,
	sessionLiveness: 'offline',
} as const;
const threadSummary = {
	workspaceId,
	threadId,
	title: 'Release checklist',
	state: 'active',
	postCount: 2,
	lastActivityAtMs: 1_796_000_000_010,
	lastPostAtMs: 1_796_000_000_000,
	lastPostPreview: 'Ready for **review**',
	seatedActors: [agentActor, personActor],
} as const;
const threadCursor = { lastActivityAtMs: threadSummary.lastActivityAtMs, threadId };
const historicalActor = { ...personActor, identity: { kind: 'unknown' } };
const post = {
	workspaceId,
	threadId,
	postId,
	authorActorId: agentActorId,
	authorIdentity: agentActor.identity,
	body: 'Ready for **review**\n\n- item',
	addressees: [personActorId],
	createdAtMs: 1_796_000_000_000,
} as const;
const inboxItem = {
	workspaceId,
	threadId,
	postId,
	authorActorId: agentActorId,
	authorIdentity: agentActor.identity,
	body: 'Please look',
	createdAtMs: 1_796_000_000_000,
	read: false,
} as const;

const validBodies: { readonly [Name in BoardCallName]: Readonly<Record<string, unknown>> } = {
	listWorkspaceThreads: { operationId, workspaceId, after: null, limit: 50 },
	listThreadPosts: {
		operationId,
		workspaceId,
		threadId,
		order: 'descending',
		cursor: null,
		limit: 100,
	},
	postToThread: { operationId, workspaceId, threadId, body: 'Looks good', addressees: [] },
	fetchPersonInbox: { operationId, workspaceId: null, after: postId, limit: 1 },
	sendPersonDirectNudge: {
		operationId,
		workspaceId,
		targetMachineId: machineId,
		targetSessionId: providerSessionId,
		body: 'Please rebase',
	},
};

const validAnswers: { readonly [Name in BoardCallName]: readonly unknown[] } = {
	listWorkspaceThreads: [
		{ threads: [threadSummary], next: threadCursor },
		{ threads: [{ ...threadSummary, seatedActors: [historicalActor] }], next: null },
		{
			threads: [{ ...threadSummary, lastPostAtMs: null, lastPostPreview: null, postCount: 0 }],
			next: null,
		},
	],
	listThreadPosts: [
		{ posts: [post], actors: [agentActor, personActor], nextCursor: null },
		{
			posts: [{ ...post, authorActorId: personActorId, authorIdentity: historicalActor.identity }],
			actors: [historicalActor],
			nextCursor: null,
		},
	],
	postToThread: [
		{ result: 'posted', postId },
		{ result: 'refused', reason: { kind: 'notPermitted' } },
		{ result: 'refused', reason: { kind: 'threadNotFound' } },
		{ result: 'refused', reason: { kind: 'threadArchived' } },
		{ result: 'refused', reason: { kind: 'requestIdReused' } },
		{ result: 'refused', reason: { kind: 'invalidAddressee' } },
	],
	fetchPersonInbox: [
		{ items: [inboxItem, { ...inboxItem, read: true }], next: postId },
		{
			items: [
				{ ...inboxItem, authorActorId: personActorId, authorIdentity: historicalActor.identity },
			],
			next: null,
		},
	],
	sendPersonDirectNudge: [
		{ result: 'delivered', messageId },
		{ result: 'refused', reason: { kind: 'sessionClosed' } },
		{ result: 'refused', reason: { kind: 'notPermitted' } },
		{ result: 'refused', reason: { kind: 'unknownSession' } },
		{ result: 'refused', reason: { kind: 'machineNotAllowed' } },
		{ result: 'refused', reason: { kind: 'requestIdReused' } },
	],
};

const boardCallNames: readonly BoardCallName[] = [
	'listWorkspaceThreads',
	'listThreadPosts',
	'postToThread',
	'fetchPersonInbox',
	'sendPersonDirectNudge',
];

function replyFrame(call: BoardCallName, body: unknown): string {
	return JSON.stringify({
		kind: 'centralCallReply',
		correlationId,
		result: { kind: 'answered', reply: { call, envelope: { target: organizationId, body } } },
	});
}

function encodeBoardCall(call: BoardCallName, body: Readonly<Record<string, unknown>>): string {
	switch (call) {
		case 'listWorkspaceThreads':
			return encodePersonLinkCall({
				call,
				correlationId,
				organizationId,
				body: workspaceBoardsCalls.listWorkspaceThreads.body.parse(body),
			});
		case 'listThreadPosts':
			return encodePersonLinkCall({
				call,
				correlationId,
				organizationId,
				body: workspaceBoardsCalls.listThreadPosts.body.parse(body),
			});
		case 'postToThread':
			return encodePersonLinkCall({
				call,
				correlationId,
				organizationId,
				body: workspaceBoardsCalls.postToThread.body.parse(body),
			});
		case 'fetchPersonInbox':
			return encodePersonLinkCall({
				call,
				correlationId,
				organizationId,
				body: workspaceBoardsCalls.fetchPersonInbox.body.parse(body),
			});
		case 'sendPersonDirectNudge':
			return encodePersonLinkCall({
				call,
				correlationId,
				organizationId,
				body: workspaceBoardsCalls.sendPersonDirectNudge.body.parse(body),
			});
	}
}

describe('workspace Boards and direct nudge person-link wire', () => {
	it.each(boardCallNames)('encodes %s under its exact central call name', (call) => {
		const body = validBodies[call];
		expect(JSON.parse(encodeBoardCall(call, body))).toEqual({
			kind: 'callCentral',
			correlationId,
			request: { call, envelope: { target: organizationId, body } },
		});
	});

	it.each(boardCallNames)('decodes every answer variant of %s unchanged', (call) => {
		for (const answer of validAnswers[call]) {
			expect(
				decodePersonLinkReply({
					call,
					correlationId,
					organizationId,
					text: replyFrame(call, answer),
				}),
			).toEqual({ kind: 'answered', answer });
		}
	});

	it.each([
		threadId,
		{ threadId },
		{ lastActivityAtMs: 1 },
		{ ...threadCursor, lastActivityAtMs: 1.5 },
		{ ...threadCursor, lastActivityAtMs: Number.MAX_SAFE_INTEGER + 1 },
		{ ...threadCursor, threadId: providerSessionId },
		{ ...threadCursor, extra: true },
	])('rejects a malformed thread cursor on both sides of the call %#', (cursor) => {
		const { body, answer } = workspaceBoardsCalls.listWorkspaceThreads;
		expect(body.safeParse({ ...validBodies.listWorkspaceThreads, after: cursor }).success).toBe(
			false,
		);
		expect(answer.safeParse({ threads: [], next: cursor }).success).toBe(false);
	});

	it('accepts listThreadPosts without an order, as central defaults it to ascending', () => {
		const { order: _omitted, ...withoutOrder } = validBodies.listThreadPosts;
		expect(workspaceBoardsCalls.listThreadPosts.body.safeParse(withoutOrder).success).toBe(true);
		expect(
			workspaceBoardsCalls.listThreadPosts.body.safeParse({ ...withoutOrder, order: null }).success,
		).toBe(true);
	});

	const optionalFields: Record<BoardCallName, readonly string[]> = {
		listWorkspaceThreads: ['after'],
		listThreadPosts: ['order', 'cursor'],
		fetchPersonInbox: ['workspaceId', 'after'],
		postToThread: [],
		sendPersonDirectNudge: [],
	};

	it.each(boardCallNames)(
		'rejects extra keys and allows only Central’s optional fields to be absent in %s bodies',
		(call) => {
			const schema = workspaceBoardsCalls[call].body;
			const body = validBodies[call];
			expect(schema.safeParse({ ...body, extra: true }).success).toBe(false);
			for (const field of Object.keys(body)) {
				const { [field]: _removed, ...missing } = body;
				expect(schema.safeParse(missing).success, `${call} without ${field}`).toBe(
					optionalFields[call].includes(field),
				);
			}
		},
	);

	it.each([
		['listWorkspaceThreads', { limit: 0 }],
		['listWorkspaceThreads', { limit: 101 }],
		['listWorkspaceThreads', { operationId: operationId.toUpperCase() }],
		['listWorkspaceThreads', { workspaceId: providerSessionId }],
		['listThreadPosts', { order: 'newestFirst' }],
		['postToThread', { body: '' }],
		['postToThread', { body: 'é'.repeat(32 * 1024 + 1) }],
		['postToThread', { body: 'bell\u0007' }],
		['postToThread', { addressees: [personId.toUpperCase()] }],
		['fetchPersonInbox', { workspaceId: undefined }],
		['sendPersonDirectNudge', { targetSessionId: '' }],
		['sendPersonDirectNudge', { targetSessionId: 'nul\u0000id' }],
		['sendPersonDirectNudge', { targetSessionId: 'é'.repeat(2049) }],
		['sendPersonDirectNudge', { targetMachineId: providerSessionId }],
	] as const)('rejects a malformed %s body %#', (call, change) => {
		expect(
			workspaceBoardsCalls[call].body.safeParse({ ...validBodies[call], ...change }).success,
		).toBe(false);
	});

	it('keeps post text as sent, with line feeds and tabs, up to 65 536 UTF-8 bytes', () => {
		const body = { ...validBodies.postToThread, body: `${'é'.repeat(32 * 1024 - 1)}\n\t` };
		expect(workspaceBoardsCalls.postToThread.body.parse(body)).toEqual(body);
	});

	it.each([
		{ ...agentActor, sessionLiveness: 'busy' },
		{ ...agentActor, machineId: undefined },
		{ ...agentActor, identity: { kind: 'agentSession', session: { machineId } } },
		{
			...agentActor,
			identity: {
				kind: 'agentSession',
				session: { machineId, sessionId: 'x', endpoint: 'claude' },
			},
		},
		{ ...personActor, identity: { kind: 'person', personId, displayName: 'extra' } },
		{ ...personActor, identity: { kind: 'bot', personId } },
		{ ...historicalActor, identity: { kind: 'unknown', personId } },
		{ ...personActor, extra: true },
	])('rejects a malformed seated actor %#', (actor) => {
		expect(personSeatedActorSchema.safeParse(actor).success).toBe(false);
	});

	it.each([
		{ ...post, body: '' },
		{ ...post, createdAtMs: 1.5 },
		{ ...post, addressees: ['not-a-uuid'] },
		{ ...post, authorIdentity: { kind: 'person' } },
		{ ...post, authorIdentity: { kind: 'unknown', session: agentActor.identity.session } },
		{ ...post, editedAtMs: 1 },
	])('rejects a malformed post %#', (candidate) => {
		expect(personBoardPostSchema.safeParse(candidate).success).toBe(false);
	});

	it.each([
		{ ...inboxItem, authorIdentity: { kind: 'unknown', personId } },
		{ ...inboxItem, read: 'no' },
		{ ...inboxItem, addressees: [] },
		{ ...inboxItem, read: undefined },
	])('rejects a malformed inbox item %#', (candidate) => {
		expect(personInboxItemSchema.safeParse(candidate).success).toBe(false);
	});

	it.each([
		['listWorkspaceThreads', { threads: [threadSummary] }],
		[
			'listWorkspaceThreads',
			{ threads: [{ ...threadSummary, lastActivityAtMs: undefined }], next: null },
		],
		[
			'listWorkspaceThreads',
			{ threads: [{ ...threadSummary, lastActivityAtMs: 1.5 }], next: null },
		],
		['listWorkspaceThreads', { threads: [{ ...threadSummary, title: '   ' }], next: null }],
		['listWorkspaceThreads', { threads: [{ ...threadSummary, state: 'resolved' }], next: null }],
		['listWorkspaceThreads', { threads: [{ ...threadSummary, postCount: -1 }], next: null }],
		[
			'listWorkspaceThreads',
			{ threads: [{ ...threadSummary, lastPostPreview: undefined }], next: null },
		],
		['listThreadPosts', { posts: [post], actors: [], next: null }],
		['listThreadPosts', { posts: [post], actors: [] }],
		['postToThread', { result: 'posted', postId, messageId }],
		['postToThread', { result: 'refused', reason: 'notPermitted' }],
		['postToThread', { result: 'refused', reason: { kind: 'unknownSession' } }],
		['postToThread', { result: 'delivered', messageId }],
		['fetchPersonInbox', { items: [], next: null, unreadCount: 0 }],
		['sendPersonDirectNudge', { result: 'delivered' }],
		['sendPersonDirectNudge', { result: 'refused', reason: { kind: 'threadArchived' } }],
		['sendPersonDirectNudge', { result: 'refused', reason: { kind: 'notPermitted', detail: 'x' } }],
	] as const)(
		'reports a %s answer that breaks central’s shape as a protocol violation %#',
		(call, answer) => {
			expect(
				decodePersonLinkReply({
					call,
					correlationId,
					organizationId,
					text: replyFrame(call, answer),
				}),
			).toEqual({ kind: 'protocol-violation', detail: 'answer shape' });
		},
	);
});
