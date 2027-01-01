// @vitest-environment jsdom
import { notifyManager, defaultScheduler } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { scriptedBoardCentral } from './board-central-test-harness';
import * as composeNudge from './live-compose-nudge';
import type { PersonLinkCallPorts } from './organization-admin-calls';
import {
	firstOperationId as workspaceId,
	organizationId,
	scriptedCentral,
} from './organization-admin-test-harness';
import {
	createPersonLinkStore,
	PersonLinkStoreProvider,
	type PersonLinkStore,
} from './person-link-store';
import { WorkspaceBoardsTab } from './workspace-boards-tab';
import { until } from './workspace-members-test-harness';

const threadA = '019a3dce-2000-7000-8000-0000000000a1';
const threadB = '019a3dce-2000-7000-8000-0000000000a2';
const authorId = '019a3dce-2000-7000-8000-0000000000b1';
const cursor = '019a3dce-2000-7000-8000-0000000000b2';

function pageOfPosts(
	threadId: string,
	bodies: readonly string[],
	{
		nextCursor = null,
		offset = 0,
	}: { readonly nextCursor?: string | null; readonly offset?: number } = {},
): object {
	return {
		actors: [],
		nextCursor,
		posts: bodies.map((body, index) => ({
			workspaceId,
			threadId,
			postId: `019a3dce-2000-7000-8000-0000000000c${String(index + offset)}`,
			authorActorId: authorId,
			authorIdentity: { kind: 'person', personId: authorId },
			body,
			addressees: [],
			createdAtMs: index + offset + 1,
		})),
	};
}

function threadList(): object {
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
}

async function loadMorePosts(): Promise<void> {
	const more = [...document.querySelectorAll('button')].find((button) =>
		button.textContent?.includes('Load more posts'),
	);
	if (!more) throw new Error('No continuation');
	await act(async () => more.click());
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
		notifyManager.setScheduler(defaultScheduler);
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	async function mountBoards(
		read: (threadId: string, after: unknown) => unknown,
	): Promise<() => Promise<void>> {
		const central = scriptedBoardCentral({
			organizationId,
			script: ({ request }) => {
				if (request.call === 'listWorkspaceThreads') return threadList();
				if (request.call === 'fetchPersonInbox') return { items: [], next: null };
				const body = request.envelope.body;
				if (request.call !== 'listThreadPosts' || typeof body['threadId'] !== 'string')
					throw new Error('Unexpected Board request');
				return read(body['threadId'], body['cursor']);
			},
		});
		return mountWithPorts(central.ports);
	}
	async function mountWithPorts(
		ports: PersonLinkCallPorts,
		store: PersonLinkStore | null = null,
	): Promise<() => Promise<void>> {
		notifyManager.setScheduler(queueMicrotask);
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		root = createRoot(document.body.appendChild(document.createElement('div')));
		const renderBoards = async (): Promise<void> => {
			await act(async () =>
				root.render(
					createElement(
						PersonLinkStoreProvider,
						{ value: store },
						createElement(WorkspaceBoardsTab, {
							organizationId,
							workspaces: [{ workspaceId, name: 'Research' }],
							ports,
						}),
					),
				),
			);
		};
		await renderBoards();
		await until('two threads', () => document.querySelectorAll('[data-board-thread]').length === 2);
		return renderBoards;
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
			if (cursors.length === 1) return pageOfPosts(threadA, ['First'], { nextCursor: cursor });
			if (cursors.length === 2) return pageOfPosts(threadA, ['Second', 'Deleted'], { offset: 1 });
			if (cursors.length === 3) return 'close';
			return pageOfPosts(threadA, ['Updated'], { offset: 1 });
		});
		await selectThread(threadA);
		await loadMorePosts();
		await until('second page', () => visiblePosts().includes('Second'));
		await selectThread(threadB);
		await selectThread(threadA);
		expect(cursors).toEqual([null, cursor, cursor]);
		expect(visiblePosts()).toContain('First');
		expect(visiblePosts()).toContain('Second');
		expect(visiblePosts()).toContain('Deleted');
		expect(document.querySelector('[aria-label="Loading posts"]')).toBeNull();
		const notice = document.querySelector('[data-board-posts-stale]');
		expect(notice?.getAttribute('role')).toBe('status');
		expect(notice?.textContent).toContain("Couldn't refresh — showing posts from earlier.");
		const retry = notice?.querySelector('button');
		if (!retry) throw new Error('No retry control');
		expect(retry.textContent).toBe('Retry');
		await act(async () => retry.click());
		await until('updated last page', () => visiblePosts().includes('Updated'));
		// The reconnect joins Retry, then reads the last page once more to cover the gap.
		expect(cursors).toEqual([null, cursor, cursor, cursor, cursor]);
		expect(visiblePosts()).toContain('First');
		expect(visiblePosts()).not.toContain('Second');
		expect(visiblePosts()).not.toContain('Deleted');
		expect(document.querySelector('[data-board-posts-stale]')).toBeNull();
	});

	it('preserves pages fetched during confirmation when the last page is revalidated', async () => {
		const openComposer = vi.fn<composeNudge.ComposeNudgeControls['openComposer']>();
		const controls = vi
			.spyOn(composeNudge, 'useComposeNudge')
			.mockReturnValue({ openComposer, lastConfirmedBoardPost: null, setBottomSlot: vi.fn() });
		let confirmed = false;
		let tailReads = 0;
		const refresh = await mountBoards((threadId, after) => {
			if (threadId === threadB) return pageOfPosts(threadB, []);
			if (!confirmed) return pageOfPosts(threadA, ['Opening']);
			if (after === null)
				return pageOfPosts(threadA, ['Opening', 'Earlier reply'], { nextCursor: cursor });
			tailReads += 1;
			return pageOfPosts(threadA, [tailReads === 1 ? 'Confirmed' : 'Revalidated'], { offset: 2 });
		});
		await selectThread(threadA);
		expect(visiblePosts()).toContain('Opening');
		confirmed = true;
		controls.mockReturnValue({
			openComposer,
			lastConfirmedBoardPost: { workspaceId, threadId: threadA, operationId: cursor },
			setBottomSlot: vi.fn(),
		});
		await refresh();
		await until('confirmed reply', () => visiblePosts().includes('Confirmed'));
		expect(visiblePosts()).toContain('Earlier reply');
		await selectThread(threadB);
		await selectThread(threadA);
		expect(visiblePosts()).toContain('Revalidated');
		expect(visiblePosts()).toContain('Earlier reply');
		expect(visiblePosts()).toContain('Opening');
		expect(visiblePosts()).not.toContain('Confirmed');
	});

	it('drops deleted posts when the first page is revalidated', async () => {
		let first = true;
		await mountBoards((threadId) => {
			if (threadId === threadB) return pageOfPosts(threadB, []);
			const bodies = first ? ['Original', 'Removed'] : ['Edited'];
			first = false;
			return pageOfPosts(threadA, bodies);
		});
		await selectThread(threadA);
		expect(visiblePosts()).toContain('Removed');
		await selectThread(threadB);
		await selectThread(threadA);
		expect(visiblePosts()).toContain('Edited');
		expect(visiblePosts()).not.toContain('Removed');
	});

	it.each(['selection', 'pagination', 'confirmation'] as const)(
		'evicts A on a late %s refusal without changing the selected B',
		async (source) => {
			const refusal = Promise.withResolvers<void>();
			const fresh = Promise.withResolvers<void>();
			let readsA = 0;
			const central = scriptedCentral({
				reply: ({ call, body }) => {
					if (call === 'listWorkspaceThreads') return { kind: 'answer', body: threadList() };
					if (call === 'fetchPersonInbox')
						return { kind: 'answer', body: { items: [], next: null } };
					if (call !== 'listThreadPosts') throw new Error('Unexpected call');
					if (body['threadId'] === threadB)
						return { kind: 'answer', body: pageOfPosts(threadB, ['Other thread']) };
					readsA += 1;
					if (readsA === 2) return { kind: 'refuse', reason: { kind: 'notPermitted' } };
					return {
						kind: 'answer',
						body: pageOfPosts(threadA, [readsA === 1 ? 'Revoked post' : 'Fresh post'], {
							nextCursor: cursor,
						}),
					};
				},
				holdReply: ({ body }) => {
					if (body['threadId'] !== threadA) return undefined;
					if (readsA === 2) return refusal.promise;
					return readsA === 3 ? fresh.promise : undefined;
				},
			});
			const openComposer = vi.fn<composeNudge.ComposeNudgeControls['openComposer']>();
			const controls = vi
				.spyOn(composeNudge, 'useComposeNudge')
				.mockReturnValue({ openComposer, lastConfirmedBoardPost: null, setBottomSlot: vi.fn() });
			const renderBoards = await mountWithPorts(central.ports);
			await selectThread(threadB);
			await selectThread(threadA);
			expect(visiblePosts()).toContain('Revoked post');
			if (source === 'selection') {
				await selectThread(threadB);
				await selectThread(threadA);
			} else if (source === 'pagination') await loadMorePosts();
			else {
				controls.mockReturnValue({
					openComposer,
					lastConfirmedBoardPost: { workspaceId, threadId: threadA, operationId: cursor },
					setBottomSlot: vi.fn(),
				});
				await renderBoards();
			}
			await until('A read awaiting refusal', () => readsA === 2);
			await selectThread(threadB);
			expect(visiblePosts()).toContain('Other thread');
			await act(async () => refusal.resolve());
			expect(visiblePosts()).toContain('Other thread');
			expect(document.body.textContent).not.toContain(
				'You do not have permission to read this board.',
			);
			await selectThread(threadA);
			await until('A read awaiting fresh access', () => readsA === 3);
			expect(visiblePosts()).not.toContain('Revoked post');
			expect(document.querySelector('[aria-label="Loading posts"]')).not.toBeNull();
			await act(async () => fresh.resolve());
			await until('fresh A', () => visiblePosts().includes('Fresh post'));
		},
	);

	it.each([
		{
			reason: { kind: 'notPermitted' },
			message: 'You do not have permission to read this board.',
			pagination: false,
		},
		{
			reason: { kind: 'authorityLapsed', cause: 'expired' },
			message: 'Sign in again to view this board.',
			pagination: false,
		},
		{
			reason: { kind: 'sessionProofNotAccepted' },
			message: 'Sign in again to view this board.',
			pagination: false,
		},
		{
			reason: { kind: 'notPermitted' },
			message: 'You do not have permission to read this board.',
			pagination: true,
		},
	])(
		'evicts cached posts on $reason.kind (pagination=$pagination)',
		async ({ reason, message, pagination }) => {
			let reads = 0;
			const release = Promise.withResolvers<void>();
			const central = scriptedCentral({
				reply: ({ call, body }) => {
					if (call === 'listWorkspaceThreads') return { kind: 'answer', body: threadList() };
					if (call === 'fetchPersonInbox')
						return { kind: 'answer', body: { items: [], next: null } };
					if (call !== 'listThreadPosts') throw new Error('Unexpected call');
					if (body['threadId'] === threadB)
						return { kind: 'answer', body: pageOfPosts(threadB, []) };
					reads += 1;
					if (reads === 2) return { kind: 'refuse', reason };
					return {
						kind: 'answer',
						body: pageOfPosts(threadA, [reads === 1 ? 'Restricted' : 'Fresh'], {
							nextCursor: cursor,
						}),
					};
				},
				holdReply: ({ body }) =>
					body['threadId'] === threadA && reads === 3 ? release.promise : undefined,
			});
			await mountWithPorts(central.ports);
			await selectThread(threadA);
			expect(visiblePosts()).toContain('Restricted');
			if (pagination) await loadMorePosts();
			else {
				await selectThread(threadB);
				await selectThread(threadA);
			}
			expect(document.body.textContent).toContain(message);
			expect(visiblePosts()).toBe('');
			expect(document.querySelector('[data-board-posts-stale]')).toBeNull();
			await selectThread(threadB);
			await selectThread(threadA);
			expect(reads).toBe(3);
			expect(document.querySelector('[aria-label="Loading posts"]')).not.toBeNull();
			expect(visiblePosts()).toBe('');
			await act(async () => release.resolve());
			await until('fresh access', () => visiblePosts().includes('Fresh'));
			expect(visiblePosts()).not.toContain('Restricted');
		},
	);
	it('clears the mounted reader and protected queries when reopening the link reports signed-out', async () => {
		const central = scriptedCentral({
			reply: ({ call }) => {
				if (call === 'listWorkspaceThreads') return { kind: 'answer', body: threadList() };
				if (call === 'fetchPersonInbox') return { kind: 'answer', body: { items: [], next: null } };
				if (call === 'listThreadPosts')
					return { kind: 'answer', body: pageOfPosts(threadA, ['Protected post']) };
				throw new Error('Unexpected read');
			},
		});
		const ports: PersonLinkCallPorts = {
			nextId: central.ports.nextId,
			openPersonLink: async (id) =>
				central.linksOpened() === 0 ? central.ports.openPersonLink(id) : { kind: 'signed-out' },
		};
		const store = createPersonLinkStore({ organizationId, ports });
		const prefix = ['central', store.getSnapshot().sessionGeneration, organizationId];
		await mountWithPorts(ports, store);
		await selectThread(threadA);
		await until('protected post', () => visiblePosts().includes('Protected post'));
		const client = store.queryClient;
		const loadedCalls = client
			.getQueriesData({ queryKey: prefix })
			.filter(([, data]) => data !== undefined)
			.map(([key]) => key[3]);
		expect(loadedCalls).toEqual(
			expect.arrayContaining(['listWorkspaceThreads', 'fetchPersonInbox', 'listThreadPosts']),
		);

		await act(async () => {
			await store.link.renewLink();
			await client.invalidateQueries({ queryKey: [...prefix, 'listThreadPosts'] });
		});

		expect(store.getSnapshot().status).toBe('signed-out');
		expect(client.getQueriesData({ queryKey: prefix })).toEqual([]);
		expect(visiblePosts()).toBe('');
		expect(document.body.textContent).not.toContain('Protected post');
		expect(document.querySelector('[data-board-posts-stale]')).toBeNull();
	});
});
