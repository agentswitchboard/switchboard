import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { scriptedBoardCentral } from '#sign-in-core/pages/islands/board-central-test-harness';
import {
	loadPersonInboxPage,
	loadThreadPostsPage,
	loadWorkspaceThreadsPage,
	mergeLoadedThreads,
	mergeInboxItems,
	appendThreadPosts,
} from '#sign-in-core/pages/islands/boards-inbox-calls';
import { createOrganizationAdminLink } from '#sign-in-core/pages/islands/organization-admin-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import {
	organizationId as scriptedOrganizationId,
	scriptedCentral,
	type ScriptedCentral,
	type ScriptedReply,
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
	lastPostAtMs: number,
	title = threadId === releaseThreadId ? 'Release checklist' : 'Docs pass',
): Record<string, unknown> {
	return {
		workspaceId,
		threadId,
		title,
		state: 'active',
		postCount: 3,
		lastActivityAtMs: lastPostAtMs,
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

const boardFault = 'Switchboard could not load this board. Refresh to try again.';
const centralFault: ScriptedReply = { kind: 'refuse', reason: { kind: 'centralFault' } };
const ops = { workspaceId: '019a3dce-7000-7000-8000-00000000000b', name: 'ops' };

function boardReader(reply: Parameters<typeof scriptedCentral>[0]['reply']): {
	readonly link: ReturnType<typeof createOrganizationAdminLink>;
	readonly nextId: () => string;
	readonly workspaces: typeof workspaces;
	readonly sent: ScriptedCentral['sent'];
} {
	const central = scriptedCentral({ reply });
	const link = createOrganizationAdminLink({
		organizationId: scriptedOrganizationId,
		ports: central.ports,
	});
	return { link, nextId: central.ports.nextId, workspaces, sent: central.sent };
}

describe('Boards & Inbox reads over the person link', () => {
	it('continues after a Central fault and keeps only complete workspaces and their actors', async () => {
		const reader = boardReader(({ body }) => {
			if (body['workspaceId'] === docsId) return centralFault;
			return {
				kind: 'answer',
				body: { threads: [thread(releaseThreadId, stagingId, 10)], next: null },
			};
		});
		const listed = await loadWorkspaceThreadsPage({
			...reader,
			workspaces: workspaces.toReversed(),
		});
		expect(listed.threads).toMatchObject({
			kind: 'loaded',
			value: [{ threadId: releaseThreadId }],
		});
		expect(listed.seatedActors).toEqual([builder]);
		expect(listed.failedWorkspaces).toEqual([
			{ workspaceId: docsId, workspaceName: 'docs', message: boardFault },
		]);
	});

	it('discards all pages of a looping workspace and counts an empty workspace as a success', async () => {
		const reader = boardReader(({ body }) => ({
			kind: 'answer',
			body:
				body['workspaceId'] === stagingId
					? {
							threads: [thread(releaseThreadId, stagingId, 10)],
							next: { lastActivityAtMs: 10, threadId: releaseThreadId },
						}
					: { threads: [], next: null },
		}));
		const first = await loadWorkspaceThreadsPage(reader);
		expect(first.threads.kind === 'loaded' && first.threads.value).toHaveLength(1);
		expect(await loadWorkspaceThreadsPage({ ...reader, cursors: first.nextCursors })).toEqual({
			threads: { kind: 'failed', message: 'Switchboard did not answer. Try again.' },
			nextCursors: new Map(),
			seatedActors: [],
			failedWorkspaces: [
				{
					workspaceId: stagingId,
					workspaceName: 'staging',
					message: 'Switchboard did not answer. Try again.',
				},
			],
		});
		expect(reader.sent).toHaveLength(3);
	});

	it('stops on lapsed authority and names every workspace left unread after a success', async () => {
		const reader = boardReader(({ body }) =>
			body['workspaceId'] === stagingId
				? {
						kind: 'answer',
						body: { threads: [thread(releaseThreadId, stagingId, 10)], next: null },
					}
				: { kind: 'refuse', reason: { kind: 'authorityLapsed', cause: 'expired' } },
		);
		const listed = await loadWorkspaceThreadsPage({ ...reader, workspaces: [...workspaces, ops] });
		expect(reader.sent).toHaveLength(2);
		expect(listed.threads).toMatchObject({
			kind: 'loaded',
			value: [{ threadId: releaseThreadId }],
		});
		expect(listed.failedWorkspaces).toEqual([
			{ workspaceId: docsId, workspaceName: 'docs', message: 'Sign in again to view this board.' },
			{
				workspaceId: ops.workspaceId,
				workspaceName: 'ops',
				message: 'Sign in again to view this board.',
			},
		]);
	});

	it('names the first three workspaces when every read fails for mixed reasons', async () => {
		const reader = boardReader(({ body }) =>
			body['workspaceId'] === stagingId
				? { kind: 'refuse', reason: { kind: 'notPermitted' } }
				: centralFault,
		);
		const listed = await loadWorkspaceThreadsPage({
			...reader,
			workspaces: [
				...workspaces,
				ops,
				{ workspaceId: '019a3dce-7000-7000-8000-00000000000c', name: 'design' },
			],
		});
		expect(listed.threads).toEqual({
			kind: 'failed',
			message: 'Couldn’t load threads for staging, docs, ops and 1 more. Refresh to try again.',
		});
		expect(listed.failedWorkspaces).toHaveLength(4);
	});

	it('falls back only on an initial aggregate fault and reads one page per workspace', async () => {
		const newerId = '019a3dce-7000-7000-8000-00000000000d';
		const item = {
			workspaceId: stagingId,
			threadId: releaseThreadId,
			postId,
			authorActorId: agentActorId,
			authorIdentity: builder.identity,
			body: 'First',
			createdAtMs: 30,
			read: false,
		};
		const reader = boardReader(({ body }) => {
			if (body['workspaceId'] === null) return centralFault;
			if (body['workspaceId'] === docsId) return centralFault;
			if (body['workspaceId'] === ops.workspaceId)
				return {
					kind: 'answer',
					body: {
						items: [
							{
								...item,
								workspaceId: ops.workspaceId,
								postId: newerId,
								body: 'Newer',
								createdAtMs: 40,
							},
						],
						next: null,
					},
				};
			return {
				kind: 'answer',
				body:
					body['after'] === null
						? { items: [item], next: postId }
						: { items: [{ ...item, body: 'Duplicate' }], next: null },
			};
		});
		const result = await loadPersonInboxPage({
			...reader,
			workspaces: [...workspaces, ops],
			threads: [],
			seatedActors: [],
		});
		expect(reader.sent.map(({ body }) => [body['workspaceId'], body['after']])).toEqual([
			[null, null],
			[stagingId, null],
			[docsId, null],
			[ops.workspaceId, null],
		]);
		expect(result.inbox).toMatchObject({
			kind: 'loaded',
			value: [
				{ postId: newerId, markdown: 'Newer' },
				{ postId, markdown: 'First' },
			],
		});
		expect(result.failedWorkspaces).toEqual([
			{ workspaceId: docsId, workspaceName: 'docs', message: boardFault },
		]);
	});

	it.each([
		{ reason: 'centralFault', scope: workspaces.slice(0, 1), message: boardFault },
		{ reason: 'wrongTarget', scope: workspaces, message: boardFault },
		{
			reason: 'notPermitted',
			scope: workspaces,
			message: 'You do not have permission to read this board.',
		},
	])(
		'does not fan out an aggregate $reason outside the multi-workspace fault case',
		async ({ reason, scope, message }) => {
			const reader = boardReader(() => ({ kind: 'refuse', reason: { kind: reason } }));
			const result = await loadPersonInboxPage({
				...reader,
				workspaces: scope,
				threads: [],
				seatedActors: [],
			});
			expect(reader.sent).toHaveLength(1);
			expect(result).toEqual({
				inbox: { kind: 'failed', message },
				failedWorkspaces: [],
				nextCursor: null,
			});
		},
	);

	it('stops the inbox fallback on a dropped link even after an empty successful page', async () => {
		const reader = boardReader(({ body }) => {
			if (body['workspaceId'] === null) return centralFault;
			if (body['workspaceId'] === stagingId)
				return { kind: 'answer', body: { items: [], next: null } };
			return { kind: 'close', code: 4104 };
		});
		const result = await loadPersonInboxPage({
			...reader,
			workspaces: [...workspaces, ops],
			threads: [],
			seatedActors: [],
		});
		expect(reader.sent).toHaveLength(3);
		expect(result.inbox).toEqual({ kind: 'loaded', value: [] });
		expect(result.failedWorkspaces.map(({ workspaceName }) => workspaceName)).toEqual([
			'docs',
			'ops',
		]);
	});
	it('explains a refused board read without exposing the wire reason', async () => {
		const central = scriptedCentral({
			reply: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
		});
		const link = createOrganizationAdminLink({
			organizationId: scriptedOrganizationId,
			ports: central.ports,
		});
		const listed = await loadWorkspaceThreadsPage({
			link,
			workspaces,
			nextId: central.ports.nextId,
		});
		expect(listed.threads).toEqual({
			kind: 'failed',
			message: 'You do not have permission to read this board.',
		});
		link.close();
	});

	it('lists each workspace’s threads, newest activity first, with seated agents’ addresses', async () => {
		// Arrange
		const central = centralAnswering();
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });

		// Act
		const listed = await loadWorkspaceThreadsPage({
			link,
			workspaces,
			nextId: central.ports.nextId,
		});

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
		const listed = await loadWorkspaceThreadsPage({
			link,
			workspaces,
			nextId: central.ports.nextId,
		});

		// Act
		const { inbox, failedWorkspaces } = await loadPersonInboxPage({
			link,
			workspaces,
			threads: listed.threads.kind === 'loaded' ? listed.threads.value : [],
			seatedActors: listed.seatedActors,
			nextId: central.ports.nextId,
		});

		// Assert
		expect(failedWorkspaces).toEqual([]);
		expect(central.sent).toHaveLength(3);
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
					author: { kind: 'person', label: `Person …${personId.slice(-8)}`, personId },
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
		const posts = await loadThreadPostsPage({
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
			nextCursor: null,
			posts: [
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

	it('G1/G2: stops at page one, then explicitly follows each cursor and merges pages', async () => {
		// Arrange: each read's first page names a cursor; its second page ends the read.
		const postCursor = '019a3dce-7000-7000-8000-0000000000c2';
		const inboxCursor = '019a3dce-7000-7000-8000-0000000000c3';
		const newerThreadId = '019a3dce-7000-7000-8000-0000000000d1';
		const threadCursor = { lastActivityAtMs: 50, threadId: newerThreadId };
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
							? {
									threads: [thread(newerThreadId, stagingId, 50, 'Newer thread')],
									next: threadCursor,
								}
							: { threads: [thread(releaseThreadId, stagingId, 10)], next: null };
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
		const listed = await loadWorkspaceThreadsPage({
			link,
			workspaces: stagingOnly,
			nextId: central.ports.nextId,
		});
		const posts = await loadThreadPostsPage({
			link,
			workspaceId: stagingId,
			threadId: releaseThreadId,
			nextId: central.ports.nextId,
		});
		const { inbox } = await loadPersonInboxPage({
			link,
			workspaces: stagingOnly,
			threads: listed.threads.kind === 'loaded' ? listed.threads.value : [],
			seatedActors: listed.seatedActors,
			nextId: central.ports.nextId,
		});

		expect(central.sent).toHaveLength(3);
		const moreThreads = await loadWorkspaceThreadsPage({
			link,
			workspaces: stagingOnly,
			nextId: central.ports.nextId,
			cursors: listed.nextCursors,
		});
		if (posts.kind !== 'loaded' || posts.nextCursor === null)
			throw new Error('Missing post cursor');
		const morePosts = await loadThreadPostsPage({
			link,
			workspaceId: stagingId,
			threadId: releaseThreadId,
			nextId: central.ports.nextId,
			cursor: posts.nextCursor.nextCursor,
			seenKeys: posts.nextCursor.seenKeys,
		});
		const inboxFirst = await loadPersonInboxPage({
			link,
			workspaces: stagingOnly,
			threads: [],
			seatedActors: [],
			nextId: central.ports.nextId,
		});
		if (!inboxFirst.nextCursor) throw new Error('Missing inbox cursor');
		const moreInbox = await loadPersonInboxPage({
			link,
			workspaces: stagingOnly,
			threads: [],
			seatedActors: [],
			nextId: central.ports.nextId,
			cursor: inboxFirst.nextCursor,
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
			['listThreadPosts', null],
			['fetchPersonInbox', null],
			['listWorkspaceThreads', threadCursor],
			['listThreadPosts', postCursor],
			['fetchPersonInbox', null],
			['fetchPersonInbox', inboxCursor],
		]);
		expect(
			listed.threads.kind === 'loaded' && moreThreads.threads.kind === 'loaded'
				? mergeLoadedThreads(listed.threads.value, moreThreads.threads.value).map(
						(item) => item.title,
					)
				: [],
		).toEqual(['Newer thread', 'Release checklist']);
		expect(
			morePosts.kind === 'loaded'
				? appendThreadPosts(posts.posts, morePosts.posts).map((item) => item.markdown)
				: [],
		).toEqual(['Older', 'Recent reply']);
		expect(
			inbox.kind === 'loaded' && moreInbox.inbox.kind === 'loaded'
				? mergeInboxItems(inbox.value, moreInbox.inbox.value).map((item) => item.postId)
				: [],
		).toEqual([newerPostId, postId]);
	});

	it('follows distinct cursors at the same millisecond and merges workspaces by activity then descending ID', async () => {
		const firstId = '019a3dce-7000-7000-8000-00000000000f';
		const olderId = '019a3dce-7000-7000-8000-000000000010';
		const first = { lastActivityAtMs: 50, threadId: firstId };
		const second = { lastActivityAtMs: 50, threadId: releaseThreadId };
		const pages = [
			{ threads: [{ ...thread(firstId, stagingId, 10), ...first }], next: first },
			{ threads: [{ ...thread(releaseThreadId, stagingId, 20), ...second }], next: second },
			{ threads: [thread(olderId, stagingId, 40)], next: null },
		];
		const reader = boardReader(({ body }) => ({
			kind: 'answer',
			body:
				body['workspaceId'] === stagingId
					? pages.shift()
					: { threads: [thread(docsThreadId, docsId, 50)], next: null },
		}));

		const listed = await loadWorkspaceThreadsPage(reader);
		const next = await loadWorkspaceThreadsPage({ ...reader, cursors: listed.nextCursors });
		const last = await loadWorkspaceThreadsPage({ ...reader, cursors: next.nextCursors });

		expect(reader.sent.map(({ body }) => body['after'])).toEqual([null, null, first, second]);
		expect({
			kind: 'loaded',
			value: mergeLoadedThreads(
				listed.threads.kind === 'loaded' ? listed.threads.value : [],
				mergeLoadedThreads(
					next.threads.kind === 'loaded' ? next.threads.value : [],
					last.threads.kind === 'loaded' ? last.threads.value : [],
				),
			),
		}).toMatchObject({
			kind: 'loaded',
			value: [
				first,
				{ threadId: docsThreadId, lastActivityAtMs: 50 },
				second,
				{ threadId: olderId, lastActivityAtMs: 40 },
			],
		});
	});

	it.each([
		{ displayName: '  Past contributor  ', label: 'Past contributor' },
		{ displayName: '   ', label: 'Unknown actor' },
	])(
		'maps a historical seat and author to display fields only ($label)',
		async ({ displayName, label }) => {
			const actor = {
				actorId: strangerActorId,
				identity: { kind: 'unknown' },
				displayName,
				machineId: null,
				sessionId: null,
				sessionLiveness: 'offline',
			};
			const reader = boardReader(({ call }) => ({
				kind: 'answer',
				body:
					call === 'listWorkspaceThreads'
						? {
								threads: [{ ...thread(releaseThreadId, stagingId, 10), seatedActors: [actor] }],
								next: null,
							}
						: {
								posts: [
									{
										workspaceId: stagingId,
										threadId: releaseThreadId,
										postId,
										authorActorId: strangerActorId,
										authorIdentity: actor.identity,
										body: 'Earlier post',
										addressees: [],
										createdAtMs: 10,
									},
								],
								actors: [actor],
								nextCursor: null,
							},
			}));

			const listed = await loadWorkspaceThreadsPage({
				...reader,
				workspaces: workspaces.slice(0, 1),
			});
			const result = await loadThreadPostsPage({
				...reader,
				workspaceId: stagingId,
				threadId: releaseThreadId,
			});

			expect(
				listed.threads.kind === 'loaded' && listed.threads.value[0]?.seatedActors,
			).toStrictEqual([{ kind: 'unknown', actorId: strangerActorId, displayName: label }]);
			expect(result.kind === 'loaded' && result.posts[0]?.author).toStrictEqual({
				kind: 'unknown',
				label,
			});
		},
	);

	it('fails a read whose continuation cursor repeats instead of asking for it forever', async () => {
		// Arrange
		const repeatingCursor = { lastActivityAtMs: 10, threadId: releaseThreadId };
		const central = scriptedBoardCentral({
			organizationId,
			script: () => ({
				threads: [thread(releaseThreadId, stagingId, 10)],
				next: repeatingCursor,
			}),
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });

		// Act
		const listed = await loadWorkspaceThreadsPage({
			link,
			workspaces: [{ workspaceId: stagingId, name: 'staging' }],
			nextId: central.ports.nextId,
		});

		const continuation = await loadWorkspaceThreadsPage({
			link,
			workspaces: [{ workspaceId: stagingId, name: 'staging' }],
			nextId: central.ports.nextId,
			cursors: listed.nextCursors,
		});

		// Assert
		expect(continuation.threads).toEqual({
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
		const listed = await loadWorkspaceThreadsPage({
			link,
			workspaces,
			nextId: central.ports.nextId,
		});

		// Assert
		expect(listed.threads).toEqual({
			kind: 'failed',
			message: 'Switchboard did not answer. Try again.',
		});
		expect(central.sent).toHaveLength(1);
	});
});
