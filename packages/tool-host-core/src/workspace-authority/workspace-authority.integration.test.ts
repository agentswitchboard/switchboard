import { describe, expect, it } from 'vitest';

import type { WorkspaceAuthorityStore } from '#tool-host-core/workspace-authority/models/workspace-authority-store';
import { createVolatileAuthorityStore } from '#tool-host-core/workspace-authority/volatile-authority-store';
import { createWorkspaceAuthority } from '#tool-host-core/workspace-authority/workspace-authority';

const clock = { nowMs: () => 100 };

function countingStore(): {
	readonly store: WorkspaceAuthorityStore;
	readonly counts: {
		reads: string[];
		lists: number;
		listed: number;
		deletes: string[];
		writes: number;
	};
	readonly reset: () => void;
} {
	const retained = createVolatileAuthorityStore();
	const counts = {
		reads: new Array<string>(),
		lists: 0,
		listed: 0,
		deletes: new Array<string>(),
		writes: 0,
	};
	const store: WorkspaceAuthorityStore = {
		...retained,
		transaction: (decide) =>
			retained.transaction((storage) =>
				decide({
					read: async (key) => {
						counts.reads.push(key);
						return storage.read(key);
					},
					write: async (key, value) => {
						counts.writes += 1;
						await storage.write(key, value);
					},
					delete: async (keys) => {
						counts.deletes.push(...(typeof keys === 'string' ? [keys] : keys));
						await storage.delete(keys);
					},
					list: async (options) => {
						counts.lists += 1;
						const rows = await storage.list(options);
						counts.listed += rows.size;
						return rows;
					},
				}),
			),
	};
	return {
		store,
		counts,
		reset: () => {
			counts.reads.length = 0;
			counts.lists = 0;
			counts.listed = 0;
			counts.deletes.length = 0;
			counts.writes = 0;
		},
	};
}

describe('organization authority over an atomic volatile store in plain Node', () => {
	it('refuses stored null metadata without committing a token', async () => {
		const store = createVolatileAuthorityStore();
		await store.write('approval-use-meta', null);
		const authority = createWorkspaceAuthority({ store, clock, cap: 1024 });
		await expect(authority.consumeApprovalToken('fresh', 200)).rejects.toThrow();
		expect(await store.read('approval-use:fresh')).toBeUndefined();
		expect(await store.read('approval-use-meta')).toBeNull();
	});
	it('does constant work around 200 live tokens and refuses replay with one read', async () => {
		const { store, counts, reset } = countingStore();
		const authority = createWorkspaceAuthority({ store, clock, cap: 100_000 });
		await Promise.all(
			Array.from({ length: 200 }, async (_, index) => {
				expect(await authority.consumeApprovalToken(`live-${index}`, 200)).toEqual({ ok: true });
			}),
		);
		reset();
		expect(await authority.consumeApprovalToken('fresh', 200)).toEqual({ ok: true });
		expect(counts.reads).toEqual(['approval-use:fresh', 'approval-use-meta']);
		expect(counts.lists).toBe(1);
		expect(counts.listed).toBe(0);
		expect(counts.writes).toBe(3);
		reset();
		expect(await authority.consumeApprovalToken('live-42', 300)).toEqual({
			ok: false,
			reason: 'replayed',
		});
		expect(counts).toEqual({
			reads: ['approval-use:live-42'],
			lists: 0,
			listed: 0,
			deletes: [],
			writes: 0,
		});
	});

	it.each([
		{ cap: 10_000, listCalls: 1, deletedKeys: 4 },
		{ cap: 55, listCalls: 1, deletedKeys: 4 },
		{ cap: 11, listCalls: 3, deletedKeys: 10 },
	])('reclaims only the batches needed under cap $cap', async ({ cap, listCalls, deletedKeys }) => {
		const { store, counts, reset } = countingStore();
		let nowMs = 100;
		const seed = createWorkspaceAuthority({ store, clock: { nowMs: () => nowMs }, cap: 10_000 });
		await Promise.all(
			Array.from({ length: 5 }, async (_, index) => {
				expect(await seed.consumeApprovalToken(`seed-${index}`, 200)).toEqual({ ok: true });
			}),
		);
		nowMs = 300;
		reset();
		const authority = createWorkspaceAuthority({
			store,
			clock: { nowMs: () => nowMs },
			cap,
			pruneBatchLimit: 2,
		});
		expect(await authority.consumeApprovalToken('final', 400)).toEqual({ ok: true });
		expect(counts.lists).toBe(listCalls);
		expect(counts.deletes).toHaveLength(deletedKeys);
		expect(await store.read('approval-use-meta')).toEqual({
			totalBytes: (5 - deletedKeys / 2) * 12 + 11,
			count: 6 - deletedKeys / 2,
		});
	});

	it('keeps storage untouched on genuinely live capacity exhaustion', async () => {
		const { store, counts, reset } = countingStore();
		const authority = createWorkspaceAuthority({ store, clock, cap: 11 });
		expect(await authority.consumeApprovalToken('first', 200)).toEqual({ ok: true });
		reset();
		expect(await authority.consumeApprovalToken('other', 200)).toEqual({
			ok: false,
			reason: 'replay-cache-full',
		});
		expect(counts.writes).toBe(0);
		expect(counts.deletes).toEqual([]);
		expect(await store.read('approval-use-meta')).toEqual({ totalBytes: 11, count: 1 });
	});

	it.each(['write', 'delete'] as const)(
		'rolls back both deletions and writes after a staged %s failure',
		async (failure) => {
			const store = createVolatileAuthorityStore();
			let nowMs = 100;
			const seed = createWorkspaceAuthority({ store, clock: { nowMs: () => nowMs }, cap: 1024 });
			await seed.consumeApprovalToken('expired', 200);
			const before = await store.list({ limit: 100 });
			nowMs = 300;
			const failureStore: WorkspaceAuthorityStore = {
				...store,
				transaction: (decide) =>
					store.transaction((storage) =>
						decide({
							...storage,
							write: async (key, value) => {
								await storage.write(key, value);
								if (failure === 'write') throw new Error('staged failure');
							},
							delete: async (keys) => {
								await storage.delete(keys);
								if (failure === 'delete') throw new Error('staged failure');
							},
						}),
					),
			};
			const authority = createWorkspaceAuthority({
				store: failureStore,
				clock: { nowMs: () => nowMs },
				cap: 1024,
			});
			await expect(authority.consumeApprovalToken('fresh', 400)).rejects.toThrow('staged failure');
			expect(await store.list({ limit: 100 })).toEqual(before);
			expect(
				await createWorkspaceAuthority({
					store,
					clock: { nowMs: () => nowMs },
					cap: 1024,
				}).consumeApprovalToken('fresh', 400),
			).toEqual({ ok: true });
		},
	);
	it('commits first use and admission through the same exported authority used by the adapter', async () => {
		const store = createVolatileAuthorityStore();
		const authority = createWorkspaceAuthority({ store, clock, cap: 1024 });
		expect((await authority.readMembership('sender')) !== null).toBe(false);
		await authority.setMembership('sender', 'fixture');
		expect(await store.read('member:sender')).toEqual({ state: 'member', persona: 'fixture' });
		expect((await authority.readMembership('sender')) !== null).toBe(true);
		expect(await authority.consumeApprovalToken('sender:token', 200)).toEqual({ ok: true });
		expect(await store.read('approval-use:sender:token')).toEqual({ expiresAtMs: 200, bytes: 18 });
		expect(await store.read('approval-uses-v1')).toBeUndefined();
		expect(await authority.consumeApprovalToken('sender:token', 300)).toEqual({
			ok: false,
			reason: 'replayed',
		});
	});

	it('allows exactly one of two simultaneous first-use decisions', async () => {
		const store = createVolatileAuthorityStore();
		const authority = createWorkspaceAuthority({ store, clock, cap: 1024 });
		const results = await Promise.all([
			authority.consumeApprovalToken('sender:token', 200),
			authority.consumeApprovalToken('sender:token', 200),
		]);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, reason: 'replayed' }]);
		expect(await store.read('approval-use:sender:token')).toEqual({ expiresAtMs: 200, bytes: 18 });
	});

	it('returns no success when the awaited write throws and rolls back all staged writes', async () => {
		const store = createVolatileAuthorityStore();
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const failureStore: WorkspaceAuthorityStore = {
			...store,
			transaction: (decide) =>
				store.transaction((storage) =>
					decide({
						read: storage.read,
						list: storage.list,
						delete: storage.delete,
						write: async (key, value) => {
							await storage.write(key, value);
							entered.resolve();
							await release.promise;
							throw new Error('controlled write failure');
						},
					}),
				),
		};
		const authority = createWorkspaceAuthority({ store: failureStore, clock, cap: 1024 });
		let succeeded = false;
		const decision = authority.consumeApprovalToken('sender:token', 200).then(
			(result) => {
				succeeded = result.ok;
				return 'success';
			},
			(error: unknown) => (error instanceof Error ? error.message : 'unknown'),
		);
		await entered.promise;
		try {
			expect(succeeded).toBe(false);
		} finally {
			release.resolve();
		}
		expect(await decision).toBe('controlled write failure');
		expect(succeeded).toBe(false);
		expect(await store.read('approval-uses-v1')).toBeUndefined();
		expect(
			await createWorkspaceAuthority({ store, clock, cap: 1024 }).consumeApprovalToken(
				'sender:token',
				200,
			),
		).toEqual({ ok: true });
	});
});
