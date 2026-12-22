// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { scriptedBoardCentral } from './board-central-test-harness';
import { firstOperationId as workspaceId, organizationId } from './organization-admin-test-harness';
import { WorkspaceBoardsPostCache } from './workspace-boards-post-cache';
import { WorkspaceBoardsTab } from './workspace-boards-tab';
import { until } from './workspace-members-test-harness';

const threadA = '019a3dce-2000-7000-8000-0000000000a1';
const threadB = '019a3dce-2000-7000-8000-0000000000a2';
const authorId = '019a3dce-2000-7000-8000-0000000000b1';
const cursor = '019a3dce-2000-7000-8000-0000000000b2';

function pageOfPosts(
	threadId: string,
	bodies: readonly string[],
	nextCursor: string | null = null,
): object {
	return {
		actors: [],
		nextCursor,
		posts: bodies.map((body, index) => ({
			workspaceId,
			threadId,
			postId: `019a3dce-2000-7000-8000-0000000000c${String(index)}`,
			authorActorId: authorId,
			authorIdentity: { kind: 'person', personId: authorId },
			body,
			addressees: [],
			createdAtMs: index + 1,
		})),
	};
}

async function selectThread(threadId: string): Promise<void> {
	const button = document.querySelector<HTMLButtonElement>(
		`[data-board-thread="${threadId}"] button`,
	);
	if (!button) throw new Error('Missing thread row');
	await act(async () => button.click());
}

function visiblePosts(): string {
	return Array.from(
		document.querySelectorAll('[data-board-post]'),
		(post) => post.textContent,
	).join(' ');
}

describe('selected thread', () => {
	let root: Root;
	afterEach(async () => {
		await act(async () => root.unmount());
		document.body.replaceChildren();
		vi.unstubAllGlobals();
	});

	async function mountBoards(read: (threadId: string, after: unknown) => unknown): Promise<void> {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		root = createRoot(document.body.appendChild(document.createElement('div')));
		const central = scriptedBoardCentral({
			organizationId,
			script: ({ request }) => {
				if (request.call === 'listWorkspaceThreads')
					return {
						threads: [threadA, threadB].map((threadId) => ({
							workspaceId,
							threadId,
							title: threadId === threadA ? 'Thread A' : 'Thread B',
							state: 'active',
							postCount: 1,
							lastActivityAtMs: 10,
							lastPostAtMs: 10,
							lastPostPreview: null,
							seatedActors: [],
						})),
						next: null,
					};
				if (request.call === 'fetchPersonInbox') return { items: [], next: null };
				const body = request.envelope.body;
				if (request.call !== 'listThreadPosts' || typeof body['threadId'] !== 'string')
					throw new Error('Unexpected Board request');
				return read(body['threadId'], body['cursor']);
			},
		});
		await act(async () =>
			root.render(
				createElement(WorkspaceBoardsTab, {
					organizationId,
					workspaces: [{ workspaceId, name: 'Research' }],
					ports: central.ports,
				}),
			),
		);
		await until('two threads', () => document.querySelectorAll('[data-board-thread]').length === 2);
	}

	it('shows A immediately on A → B → A, ignores late B, and refreshes A in place', async () => {
		const lateB = Promise.withResolvers<object>();
		const freshA = Promise.withResolvers<object>();
		let readsA = 0;
		await mountBoards((threadId) => {
			if (threadId === threadB) return lateB.promise;
			readsA += 1;
			return readsA === 1 ? pageOfPosts(threadA, ['Original']) : freshA.promise;
		});
		await selectThread(threadA);
		await until('first post', () => visiblePosts().includes('Original'));
		await selectThread(threadB);
		expect(document.querySelector('[aria-label="Loading posts"]')).not.toBeNull();
		await selectThread(threadA);
		expect(document.querySelector('[aria-label="Loading posts"]')).toBeNull();
		expect(visiblePosts()).toContain('Original');
		await act(async () => lateB.resolve(pageOfPosts(threadB, ['Unrelated'])));
		await until('queued A revalidation', () => readsA === 2);
		expect(visiblePosts()).not.toContain('Unrelated');
		expect(visiblePosts()).toContain('Original');
		await act(async () => freshA.resolve(pageOfPosts(threadA, ['Original', 'New reply'])));
		await until('new reply', () => visiblePosts().includes('New reply'));
		expect(document.querySelectorAll('[data-board-post]')).toHaveLength(2);
	});

	it('ignores an earlier A revalidation after a second A → B → A switch', async () => {
		const stale = Promise.withResolvers<object>();
		const latest = Promise.withResolvers<object>();
		let reads = 0;
		await mountBoards((threadId) => {
			if (threadId === threadB) return pageOfPosts(threadB, ['B']);
			reads += 1;
			if (reads === 1) return pageOfPosts(threadA, ['Cached']);
			return reads === 2 ? stale.promise : latest.promise;
		});
		await selectThread(threadA);
		await until('initial A', () => visiblePosts().includes('Cached'));
		await selectThread(threadB);
		await selectThread(threadA);
		await until('A refresh pending', () => reads === 2);
		await selectThread(threadB);
		await selectThread(threadA);
		await act(async () => stale.resolve(pageOfPosts(threadA, ['Obsolete'])));
		await until('next A refresh pending', () => reads === 3);
		expect(visiblePosts()).toContain('Cached');
		expect(visiblePosts()).not.toContain('Obsolete');
		await act(async () => latest.resolve(pageOfPosts(threadA, ['Current'])));
		await until('updated A', () => visiblePosts().includes('Current'));
		expect(visiblePosts()).not.toContain('Cached');
	});

	it('retains appended posts when revalidating the last page fails', async () => {
		const cursors: unknown[] = [];
		await mountBoards((threadId, after) => {
			if (threadId === threadB) return pageOfPosts(threadB, []);
			cursors.push(after);
			if (cursors.length === 1) return pageOfPosts(threadA, ['First'], cursor);
			if (cursors.length === 2) return pageOfPosts(threadA, ['First', 'Second']);
			return 'close';
		});
		await selectThread(threadA);
		const more = [...document.querySelectorAll('button')].find((button) =>
			button.textContent?.includes('Load more posts'),
		);
		if (!more) throw new Error('No continuation');
		await act(async () => more.click());
		await until('second page', () => visiblePosts().includes('Second'));
		await selectThread(threadB);
		await selectThread(threadA);
		expect(cursors).toEqual([null, cursor, cursor]);
		expect(visiblePosts()).toContain('First');
		expect(visiblePosts()).toContain('Second');
		expect(document.querySelector('[aria-label="Loading posts"]')).toBeNull();
	});
});

it('isolates workspaces, evicts the oldest of 51 threads and clears the rest', () => {
	const cache = new WorkspaceBoardsPostCache();
	const page = { posts: [], nextCursor: null, lastFetchedCursor: null };
	const first = { workspaceId, threadId: threadA };
	const second = { workspaceId: 'other', threadId: threadA };
	cache.record(first, page);
	expect(cache.read(second)).toBeUndefined();
	cache.record(second, page);
	for (let index = 0; index < 48; index += 1)
		cache.record({ workspaceId, threadId: String(index) }, page);
	expect(cache.read(first)).toEqual(page);
	cache.record({ workspaceId, threadId: threadB }, page);
	expect(cache.read(first)).toBeUndefined();
	expect(cache.read(second)).toEqual(page);
	cache.clear();
	expect(cache.read(second)).toBeUndefined();
});
