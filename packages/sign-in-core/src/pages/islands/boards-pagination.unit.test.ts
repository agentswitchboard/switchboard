import { expect, it } from 'vitest';

import { scriptedBoardCentral } from './board-central-test-harness';
import {
	loadWorkspaceThreadsPage,
	loadPersonInboxPage,
	loadThreadPostsPage,
	loadThreadPostsThroughConfirmation,
	maxPostConfirmationDrainPages,
} from './boards-inbox-calls';
import { createOrganizationAdminLink } from './organization-admin-calls';
import { organizationId } from './organization-admin-test-harness';

const workspaceId = '019a3dce-7000-7000-8000-000000000002';
const threadId = '019a3dce-7000-7000-8000-000000000003';
const cursorA = '019a3dce-7000-7000-8000-000000000004';
const cursorB = '019a3dce-7000-7000-8000-000000000005';
const workspaces = [{ workspaceId, name: 'Research' }];

it('G3: refuses A -> B -> A cycles across explicit thread, inbox and post pages', async () => {
	let threads = 0;
	let inbox = 0;
	let posts = 0;
	const central = scriptedBoardCentral({
		organizationId,
		script: ({ request }) => {
			switch (request.call) {
				case 'listWorkspaceThreads':
					return {
						threads: [],
						next: { lastActivityAtMs: 10, threadId: ++threads === 2 ? cursorB : cursorA },
					};
				case 'fetchPersonInbox':
					return { items: [], next: ++inbox === 2 ? cursorB : cursorA };
				case 'listThreadPosts':
					return { posts: [], actors: [], nextCursor: ++posts === 2 ? cursorB : cursorA };
				default:
					throw new Error('Unexpected call ' + request.call);
			}
		},
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	const input = { link, nextId: central.ports.nextId, workspaces };
	const first = await loadWorkspaceThreadsPage(input);
	const second = await loadWorkspaceThreadsPage({ ...input, cursors: first.nextCursors });
	const third = await loadWorkspaceThreadsPage({ ...input, cursors: second.nextCursors });
	expect(third.threads).toEqual({
		kind: 'failed',
		message: 'Switchboard did not answer. Try again.',
	});
	expect(third.nextCursors.size).toBe(0);
	const inboxInput = { ...input, threads: [], seatedActors: [] };
	const firstInbox = await loadPersonInboxPage(inboxInput);
	if (!firstInbox.nextCursor) throw new Error('Missing first inbox cursor');
	const secondInbox = await loadPersonInboxPage({ ...inboxInput, cursor: firstInbox.nextCursor });
	if (!secondInbox.nextCursor) throw new Error('Missing second inbox cursor');
	expect(
		(await loadPersonInboxPage({ ...inboxInput, cursor: secondInbox.nextCursor })).inbox,
	).toEqual({ kind: 'failed', message: 'Switchboard did not answer. Try again.' });
	const postInput = { link, nextId: central.ports.nextId, workspaceId, threadId };
	const firstPosts = await loadThreadPostsPage(postInput);
	if (firstPosts.kind !== 'loaded' || !firstPosts.nextCursor)
		throw new Error('Missing first posts cursor');
	const secondPosts = await loadThreadPostsPage({
		...postInput,
		cursor: firstPosts.nextCursor.nextCursor,
		seenKeys: firstPosts.nextCursor.seenKeys,
	});
	if (secondPosts.kind !== 'loaded' || !secondPosts.nextCursor)
		throw new Error('Missing second posts cursor');
	expect(
		await loadThreadPostsPage({
			...postInput,
			cursor: secondPosts.nextCursor.nextCursor,
			seenKeys: secondPosts.nextCursor.seenKeys,
		}),
	).toEqual({ kind: 'failed', message: 'Switchboard did not answer. Try again.' });
	expect(central.sent).toHaveLength(9);
	link.close();
});

it('G4: rereads a full tail page and follows its new cursor across post 100 -> 101', async () => {
	const post = (index: number): object => ({
		workspaceId,
		threadId,
		postId: `019a3dce-7000-7000-8000-${index.toString(16).padStart(12, '0')}`,
		authorActorId: cursorA,
		authorIdentity: { kind: 'person', personId: cursorB },
		body: index === 101 ? 'Confirmed reply' : 'Opening and replies',
		addressees: [],
		createdAtMs: index,
	});
	const central = scriptedBoardCentral({
		organizationId,
		script: ({ request }) =>
			request.envelope.body['cursor'] === null
				? {
						posts: Array.from({ length: 100 }, (_, index) => post(index + 1)),
						actors: [],
						nextCursor: cursorA,
					}
				: { posts: [post(101)], actors: [], nextCursor: null },
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	const result = await loadThreadPostsThroughConfirmation({
		link,
		workspaceId,
		threadId,
		nextId: central.ports.nextId,
		startCursor: null,
	});
	if (result.kind !== 'loaded') throw new Error('Confirmation refresh failed');
	expect(result.posts).toHaveLength(101);
	expect(result.posts.at(-1)?.markdown).toBe('Confirmed reply');
	expect(result.lastFetchedCursor).toBe(cursorA);
	expect(result.nextCursor).toBeNull();
	expect(central.sent.map(({ request }) => request.envelope.body['cursor'])).toEqual([
		null,
		cursorA,
	]);
	link.close();
});

it('G4: caps a confirmation drain at twenty pages with its next cursor still usable', async () => {
	let pages = 0;
	const cursor = (index: number): string =>
		`019a3dce-7000-7000-8000-${index.toString(16).padStart(12, '0')}`;
	const central = scriptedBoardCentral({
		organizationId,
		script: () => ({ posts: [], actors: [], nextCursor: cursor(++pages) }),
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	const result = await loadThreadPostsThroughConfirmation({
		link,
		workspaceId,
		threadId,
		nextId: central.ports.nextId,
		startCursor: null,
	});
	expect(pages).toBe(maxPostConfirmationDrainPages);
	expect(result).toMatchObject({
		kind: 'loaded',
		nextCursor: { nextCursor: cursor(20) },
		lastFetchedCursor: cursor(19),
	});
	link.close();
});
