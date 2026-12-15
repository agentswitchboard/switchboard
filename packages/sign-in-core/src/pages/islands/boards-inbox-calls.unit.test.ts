import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { scriptedBoardCentral } from '#sign-in-core/pages/islands/board-central-test-harness';
import {
	loadPersonInbox,
	loadThreadPosts,
	loadWorkspaceThreads,
} from '#sign-in-core/pages/islands/boards-inbox-calls';
import { createOrganizationAdminLink } from '#sign-in-core/pages/islands/organization-admin-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import {
	organizationId as scriptedOrganizationId,
	scriptedCentral,
} from './organization-admin-test-harness';

const organizationId = organizationIdSchema.parse('019a3dce-7000-7000-8000-000000000001');
const stagingId = '019a3dce-7000-7000-8000-000000000002';
const docsId = '019a3dce-7000-7000-8000-000000000003';
const releaseThreadId = '019a3dce-7000-7000-8000-000000000004';
const docsThreadId = '019a3dce-7000-7000-8000-000000000005';
const agentActorId = '019a3dce-7000-7000-8000-000000000006';
const strangerActorId = '019a3dce-7000-7000-8000-000000000007';
const machineId = '019a3dce-7000-7000-8000-000000000008';
const personId = '019a3dce-7000-7000-8000-000000000009';
const postId = '019a3dce-7000-7000-8000-00000000000a';
const workspaces = [
	{ workspaceId: stagingId, name: 'staging' },
	{ workspaceId: docsId, name: 'docs' },
];
const builder = {
	actorId: agentActorId,
	identity: { kind: 'agentSession', session: { machineId, sessionId: 'claude-session-builder' } },
	displayName: 'builder-agent',
	machineId,
	sessionId: 'claude-session-builder',
	sessionLiveness: 'idle',
} as const;

function thread(
	threadId: string,
	workspaceId: string,
	lastPostAtMs: number | null,
	title = threadId === releaseThreadId ? 'Release checklist' : 'Docs pass',
): unknown {
	return {
		workspaceId,
		threadId,
		title,
		state: 'active',
		postCount: 3,
		lastPostAtMs,
		lastPostPreview: null,
		seatedActors: threadId === releaseThreadId ? [builder] : [],
	};
}

function centralAnswering(): ReturnType<typeof scriptedBoardCentral> {
	return scriptedBoardCentral({
		organizationId,
		script: (frame) => {
			const body = frame.request.envelope.body;
			switch (frame.request.call) {
				case 'listWorkspaceThreads':
					return body['workspaceId'] === stagingId
						? { threads: [thread(releaseThreadId, stagingId, 10)], next: null }
						: { threads: [thread(docsThreadId, docsId, 20)], next: null };
				case 'fetchPersonInbox':
					return {
						items: [
							{
								workspaceId: stagingId,
								threadId: releaseThreadId,
								postId,
								authorActorId: agentActorId,
								authorIdentity: builder.identity,
								body: 'Please **review**',
								createdAtMs: 30,
								read: false,
							},
							{
								workspaceId: stagingId,
								threadId: releaseThreadId,
								postId,
								authorActorId: strangerActorId,
								authorIdentity: { kind: 'person', personId },
								body: 'FYI',
								createdAtMs: 31,
								read: true,
							},
						],
						next: null,
					};
				case 'listThreadPosts':
					return {
						posts: [
							{
								workspaceId: stagingId,
								threadId: releaseThreadId,
								postId,
								authorActorId: agentActorId,
								authorIdentity: builder.identity,
								body: 'Done',
								addressees: [],
								createdAtMs: 40,
							},
						],
						actors: [{ ...builder, sessionLiveness: 'active' }],
						nextCursor: null,
					};
				default:
					throw new Error(`Unexpected call ${frame.request.call}`);
			}
		},
	});
}

describe('Boards & Inbox reads over the person link', () => {
	it('explains a refused board read without exposing the wire reason', async () => {
		const central = scriptedCentral({
			reply: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
		});
		const link = createOrganizationAdminLink({
			organizationId: scriptedOrganizationId,
			ports: central.ports,
		});
		const listed = await loadWorkspaceThreads({ link, workspaces, nextId: central.ports.nextId });
		expect(listed.threads).toEqual({
			kind: 'failed',
			message: 'You do not have permission to read this board.',
		});
		link.close();
	});

	it('lists each workspace’s threads, newest post first, with seated agents’ addresses', async () => {
		// Arrange
		const central = centralAnswering();
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });

		// Act
		const listed = await loadWorkspaceThreads({ link, workspaces, nextId: central.ports.nextId });

		// Assert
		expect(central.sent.map((frame) => frame.request.call)).toEqual([
			'listWorkspaceThreads',
			'listWorkspaceThreads',
		]);
		for (const frame of central.sent) {
			expect(frame.request.envelope.body).toMatchObject({ after: null, limit: 100 });
			expect(z.uuidv7().safeParse(frame.request.envelope.body['operationId']).success).toBe(true);
		}
		expect(listed.threads.kind === 'loaded' ? listed.threads.value : []).toMatchObject([
			{ threadId: docsThreadId, workspaceName: 'docs', seatedActors: [] },
			{
				threadId: releaseThreadId,
				workspaceName: 'staging',
				seatedActors: [
					{
						kind: 'agentSession',
						displayName: 'builder-agent',
						machineId,
						sessionId: 'claude-session-builder',
						liveness: 'idle',
					},
				],
			},
		]);
	});

	it('names inbox authors from seated actors, else from their identity, with workspace and thread', async () => {
		// Arrange
		const central = centralAnswering();
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const listed = await loadWorkspaceThreads({ link, workspaces, nextId: central.ports.nextId });

		// Act
		const inbox = await loadPersonInbox({
			link,
			workspaces,
			threads: listed.threads.kind === 'loaded' ? listed.threads.value : [],
			seatedActors: listed.seatedActors,
			nextId: central.ports.nextId,
		});

		// Assert
		expect(central.sent.at(-1)?.request).toMatchObject({
			call: 'fetchPersonInbox',
			envelope: { body: { workspaceId: null, after: null, limit: 100 } },
		});
		expect(inbox).toEqual({
			kind: 'loaded',
			value: [
				{
					workspaceId: stagingId,
					workspaceName: 'staging',
					threadId: releaseThreadId,
					threadTitle: 'Release checklist',
					postId,
					author: {
						kind: 'agentSession',
						label: 'builder-agent',
						machineId,
						sessionId: 'claude-session-builder',
						liveness: 'idle',
					},
					markdown: 'Please **review**',
					createdAtMs: 30,
					read: false,
				},
				expect.objectContaining({
					author: { kind: 'person', label: `Person …${personId.slice(-8)}` },
					read: true,
				}),
			],
		});
	});

	it('reads a thread’s posts oldest first and names authors from that page’s actors', async () => {
		// Arrange
		const central = centralAnswering();
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });

		// Act
		const posts = await loadThreadPosts({
			link,
			workspaceId: stagingId,
			threadId: releaseThreadId,
			nextId: central.ports.nextId,
		});

		// Assert
		expect(central.sent[0]?.request.envelope.body).toMatchObject({
			workspaceId: stagingId,
			threadId: releaseThreadId,
			order: 'ascending',
			cursor: null,
			limit: 100,
		});
		expect(posts).toEqual({
			kind: 'loaded',
			value: [
				{
					postId,
					author: {
						kind: 'agentSession',
						label: 'builder-agent',
						machineId,
						sessionId: 'claude-session-builder',
						liveness: 'active',
					},
					markdown: 'Done',
					createdAtMs: 40,
				},
			],
		});
	});

	it('follows each read’s continuation cursor so threads, posts and inbox items past page one show', async () => {
		// Arrange: each read's first page names a cursor; its second, newer page ends the read.
		const threadCursor = '019a3dce-7000-7000-8000-0000000000c1';
		const postCursor = '019a3dce-7000-7000-8000-0000000000c2';
		const inboxCursor = '019a3dce-7000-7000-8000-0000000000c3';
		const newerThreadId = '019a3dce-7000-7000-8000-0000000000d1';
		const newerPostId = '019a3dce-7000-7000-8000-0000000000d2';
		const inboxItem = (itemPostId: string, createdAtMs: number): unknown => ({
			workspaceId: stagingId,
			threadId: releaseThreadId,
			postId: itemPostId,
			authorActorId: agentActorId,
			authorIdentity: builder.identity,
			body: 'Please review',
			createdAtMs,
			read: false,
		});
		const post = (pagePostId: string, body: string, createdAtMs: number): unknown => ({
			workspaceId: stagingId,
			threadId: releaseThreadId,
			postId: pagePostId,
			authorActorId: agentActorId,
			authorIdentity: builder.identity,
			body,
			addressees: [],
			createdAtMs,
		});
		const central = scriptedBoardCentral({
			organizationId,
			script: (frame) => {
				const body = frame.request.envelope.body;
				switch (frame.request.call) {
					case 'listWorkspaceThreads':
						return body['after'] === null
							? { threads: [thread(releaseThreadId, stagingId, 10)], next: threadCursor }
							: { threads: [thread(newerThreadId, stagingId, 50, 'Newer thread')], next: null };
					case 'listThreadPosts':
						return body['cursor'] === null
							? { posts: [post(postId, 'Older', 40)], actors: [builder], nextCursor: postCursor }
							: {
									posts: [post(newerPostId, 'Recent reply', 60)],
									actors: [builder],
									nextCursor: null,
								};
					case 'fetchPersonInbox':
						return body['after'] === null
							? { items: [inboxItem(postId, 30)], next: inboxCursor }
							: { items: [inboxItem(newerPostId, 70)], next: null };
					default:
						throw new Error(`Unexpected call ${frame.request.call}`);
				}
			},
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const stagingOnly = [{ workspaceId: stagingId, name: 'staging' }];

		// Act
		const listed = await loadWorkspaceThreads({
			link,
			workspaces: stagingOnly,
			nextId: central.ports.nextId,
		});
		const posts = await loadThreadPosts({
			link,
			workspaceId: stagingId,
			threadId: releaseThreadId,
			nextId: central.ports.nextId,
		});
		const inbox = await loadPersonInbox({
			link,
			workspaces: stagingOnly,
			threads: listed.threads.kind === 'loaded' ? listed.threads.value : [],
			seatedActors: listed.seatedActors,
			nextId: central.ports.nextId,
		});

		// Assert
		expect(
			central.sent.map((frame) => [
				frame.request.call,
				'after' in frame.request.envelope.body
					? frame.request.envelope.body['after']
					: frame.request.envelope.body['cursor'],
			]),
		).toEqual([
			['listWorkspaceThreads', null],
			['listWorkspaceThreads', threadCursor],
			['listThreadPosts', null],
			['listThreadPosts', postCursor],
			['fetchPersonInbox', null],
			['fetchPersonInbox', inboxCursor],
		]);
		expect(
			listed.threads.kind === 'loaded' ? listed.threads.value.map((item) => item.title) : [],
		).toEqual(['Newer thread', 'Release checklist']);
		expect(posts.kind === 'loaded' ? posts.value.map((item) => item.markdown) : []).toEqual([
			'Older',
			'Recent reply',
		]);
		expect(inbox.kind === 'loaded' ? inbox.value.map((item) => item.postId) : []).toEqual([
			postId,
			newerPostId,
		]);
	});

	it('fails a read whose continuation cursor repeats instead of asking for it forever', async () => {
		// Arrange
		const repeatingCursor = '019a3dce-7000-7000-8000-0000000000c4';
		const central = scriptedBoardCentral({
			organizationId,
			script: () => ({
				threads: [thread(releaseThreadId, stagingId, 10)],
				next: repeatingCursor,
			}),
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });

		// Act
		const listed = await loadWorkspaceThreads({
			link,
			workspaces: [{ workspaceId: stagingId, name: 'staging' }],
			nextId: central.ports.nextId,
		});

		// Assert
		expect(listed.threads).toEqual({
			kind: 'failed',
			message: 'Switchboard did not answer. Try again.',
		});
		expect(central.sent).toHaveLength(2);
	});

	it('reports a link that dropped as a failed read the person can retry', async () => {
		// Arrange
		const central = scriptedBoardCentral({ organizationId, script: () => 'close' });
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });

		// Act
		const listed = await loadWorkspaceThreads({ link, workspaces, nextId: central.ports.nextId });

		// Assert
		expect(listed.threads).toEqual({
			kind: 'failed',
			message: 'Switchboard did not answer. Try again.',
		});
		expect(central.sent).toHaveLength(1);
	});
});
