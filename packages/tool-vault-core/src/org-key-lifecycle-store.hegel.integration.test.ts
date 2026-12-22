import * as hegel from '@hegeldev/hegel';
import * as gen from '@hegeldev/hegel/generators';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

import { LocalKeyRingRootWrapper } from '#tool-vault-core/local-key-ring-root-wrapper';
import {
	ensureActiveOrgKeyForWrite,
	initializeOrgKey,
	rotateOrgKey,
	retireOrgKey,
	isActiveOrgKey,
} from '#tool-vault-core/org-key-lifecycle-store';
import {
	type Fixture,
	type Slot,
	timestamp,
	rootEntry,
	binding,
	withFixture,
	currentKey,
	writeSecret,
	checkSecret,
	inspect,
	rotate,
} from '#tool-vault-core/org-key-lifecycle-test-fixture';
import { OrgKeyResolver } from '#tool-vault-core/org-key-resolver';
import { sweepOrgKeyRewrap } from '#tool-vault-core/org-key-rewrap-sweep';
import { encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';
import {
	sealVaultEnvelopeV2,
	openVaultEnvelopeV2,
} from '#tool-vault-core/vault-envelope-v2-crypto';
import {
	orgEncryptionKeys as keys,
	vaultCredentialsV2 as credentials,
	vaultOAuthCeremoniesV2 as ceremonies,
} from '#tool-vault-core/vault-sqlite-v2-schema';
import { orgB, syntheticUuidV7 as uuid } from '#tool-vault-core/vault-store-test-fixture';
it('installs nine named indexes and coalesces bootstrap, including competing resolvers', async () => {
	await withFixture(async (ctx) => {
		expect(
			ctx.connection
				.prepare(
					"SELECT name FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY name",
				)
				.pluck()
				.all(),
		).toEqual([
			'org_encryption_keys_state_idx',
			'vault_credentials_kek_gen_idx',
			'vault_credentials_pending_health_idx',
			'vault_oauth_ceremonies_active_exp_idx',
			'vault_oauth_ceremonies_pending_sync_idx',
			'vault_oauth_ceremonies_pkce_kek_gen_idx',
			'vault_oauth_ceremonies_result_kek_gen_idx',
			'vault_oauth_clients_kek_gen_idx',
			'vault_outbound_audit_recorded_at_idx',
		]);
		expect(inspect(ctx)).toEqual({ state: 'uninitialized' });
		const wraps = vi.spyOn(ctx.rootWrapper, 'wrapTenantKek');
		const calls = Array.from({ length: 10 }, () => currentKey(ctx));
		const all = await Promise.all([
			...calls,
			currentKey({ ...ctx, resolver: new OrgKeyResolver() }),
		]);
		expect(wraps).toHaveBeenCalledTimes(2);
		expect(new Set(all.map((key) => key.orgKeyId)).size).toBe(1);
		expect(ctx.database.select().from(keys).all()).toHaveLength(1);
		expect(await initializeOrgKey(ctx)).toEqual({ ok: false, reason: 'already_initialized' });
		expect(await ensureActiveOrgKeyForWrite({ ...ctx, orgId: orgB })).toEqual({
			ok: false,
			reason: 'org_mismatch',
		});
		ctx.resolver.invalidateAll();
		const unwraps = vi.spyOn(ctx.rootWrapper, 'unwrapTenantKek');
		await Promise.all(Array.from({ length: 10 }, () => currentKey(ctx)));
		expect(unwraps).toHaveBeenCalledTimes(1);
	});
});
it('rolls back a failed successor insert and admits only one competing rotation', async () => {
	await withFixture(async (ctx) => {
		expect(await initializeOrgKey(ctx)).toEqual({ ok: true, orgKeyGeneration: 1 });
		ctx.connection.exec(
			"CREATE TRIGGER block_next BEFORE INSERT ON org_encryption_keys BEGIN SELECT RAISE(ABORT,'blocked'); END",
		);
		await expect(rotateOrgKey({ ...ctx, expectedActiveGeneration: 1 })).rejects.toThrow('blocked');
		expect(
			ctx.database
				.select()
				.from(keys)
				.all()
				.map((row) => row.keyState),
		).toEqual(['active']);
		ctx.connection.exec('DROP TRIGGER block_next');
		const results = await Promise.all(
			[1, 1].map((expectedActiveGeneration) => rotateOrgKey({ ...ctx, expectedActiveGeneration })),
		);
		expect(results).toContainEqual({ ok: true, orgKeyGeneration: 2 });
		expect(results).toContainEqual({ ok: false, reason: 'stale_writer' });
	});
});
it('protects a staged gen-2 result beside gen-1 PKCE through a root swap and a 53-row sweep', async () => {
	await withFixture(async (ctx) => {
		await writeSecret(ctx, 'pkce');
		const key = await currentKey(ctx);
		const rotated = {
			...ctx,
			rootWrapper: new LocalKeyRingRootWrapper({
				activeRootKeyRef: 'next',
				keys: [rootEntry(3, 'next'), { ...rootEntry(1), deactivatedAt: timestamp }],
			}),
		};

		await Promise.all(
			Array.from({ length: 52 }, async (_, index) => {
				const accountId = uuid(index + 100);
				const sealedCredentialEnv = await sealVaultEnvelopeV2({
					orgKey: key,
					binding: { ...binding('credential'), rowId: accountId },
					plaintext: encodeUtf8(accountId),
				});
				ctx.database
					.insert(credentials)
					.values({
						accountId,
						accountGeneration: 1,
						credentialVersion: 1,
						healthSyncState: 'pending',
						pendingHealthProjection: 'active',
						updatedAt: timestamp,
						sealedCredentialEnv,
						kekGeneration: 1,
					})
					.run();
			}),
		);
		await rotate(ctx, 1);
		await writeSecret(ctx, 'result');
		await rotate(rotated, 2);
		expect(isActiveOrgKey(ctx.database, key)).toBe(false);
		expect(retireOrgKey({ ...rotated, orgKeyGeneration: 2 })).toEqual({
			ok: false,
			reason: 'rows_remaining',
			remaining: { credentials: 0, oauthClients: 0, ceremonies: 1 },
		});
		const before = ctx.transactions();
		expect(await sweepOrgKeyRewrap({ ...rotated, batchSize: 500 })).toEqual({
			ok: true,
			rewrapped: 53,
			changedRows: 0,
			nextCursor: null,
			unreadableRows: 0,
			completed: true,
		});
		expect(ctx.transactions()).toBe(before + 1);
		for (const orgKeyGeneration of [2, 1]) {
			expect(retireOrgKey({ ...rotated, orgKeyGeneration })).toEqual({
				ok: true,
				orgKeyGeneration,
			});
			expect(
				ctx.database.select().from(keys).where(eq(keys.orgKeyGeneration, orgKeyGeneration)).get(),
			).toMatchObject({ keyState: 'retired', retiredAt: timestamp, wrappedOrgKeyCiphertext: null });
		}
		const onlyNext = {
			...ctx,
			rootWrapper: new LocalKeyRingRootWrapper({
				activeRootKeyRef: 'next',
				keys: [rootEntry(3, 'next')],
			}),
		};
		await checkSecret(onlyNext, 'pkce', 3);
		await checkSecret(onlyNext, 'result', 3);
		const orgKey = await currentKey(onlyNext);
		await Promise.all(
			ctx.database
				.select()
				.from(credentials)
				.all()
				.map(async (row) => {
					if (!row.sealedCredentialEnv) throw new Error('lost credential');
					expect(
						await openVaultEnvelopeV2({
							orgKey,
							binding: { ...binding('credential'), rowId: row.accountId },
							envelopeBytes: row.sealedCredentialEnv,
						}),
					).toEqual({ ok: true, orgKeyGeneration: 3, plaintext: encodeUtf8(row.accountId) });
				}),
		);
	});
});
it('rejects a sweep whose target drains while the prior generation is unwrapping', async () => {
	await withFixture(async (ctx) => {
		const slots = ['credential', 'client', 'pkce', 'result'] as const;
		await Promise.all([
			writeSecret(ctx, 'credential'),
			writeSecret(ctx, 'client'),
			writeSecret(ctx, 'pkce'),
		]);
		await writeSecret(ctx, 'result');
		await rotate(ctx, 1);
		ctx.resolver.invalidateAll();
		const plainCtx = { ...ctx, resolver: new OrgKeyResolver() };
		const unwrapPaused = Promise.withResolvers<void>();
		const releaseUnwrap = Promise.withResolvers<void>();
		const { rootWrapper } = ctx;
		const sweepCtx: Fixture = {
			...ctx,
			rootWrapper: {
				activeProvider: rootWrapper.activeProvider,
				activeRootKeyRef: rootWrapper.activeRootKeyRef,
				hasRootKey: rootWrapper.hasRootKey.bind(rootWrapper),
				wrapTenantKek: rootWrapper.wrapTenantKek.bind(rootWrapper),
				async unwrapTenantKek(props) {
					if (props.wrapped.orgKeyGeneration === 1) {
						unwrapPaused.resolve();
						await releaseUnwrap.promise;
					}
					return await rootWrapper.unwrapTenantKek(props);
				},
			},
		};
		const sweepPromise = sweepOrgKeyRewrap({ ...sweepCtx, batchSize: 10 });
		await unwrapPaused.promise;
		try {
			expect(
				await rotateOrgKey({ ...plainCtx, expectedActiveGeneration: 2, nowMs: ctx.nowMs + 1000 }),
			).toEqual({ ok: true, orgKeyGeneration: 3 });
		} finally {
			releaseUnwrap.resolve();
		}
		expect(await sweepPromise).toEqual({ ok: false, reason: 'stale_writer' });
		await Promise.all(slots.map((slot) => checkSecret(plainCtx, slot, 1)));
		expect(await sweepOrgKeyRewrap({ ...plainCtx, batchSize: 10 })).toEqual({
			ok: true,
			completed: true,
			rewrapped: 3,
			nextCursor: null,
			unreadableRows: 0,
			changedRows: 0,
		});
		await Promise.all(slots.map((slot) => checkSecret(plainCtx, slot, 3)));
	});
});
it('a concurrent cancellation survives the sweep CAS and a later sweep finishes', async () => {
	await withFixture(async (ctx) => {
		await writeSecret(ctx, 'pkce');
		await writeSecret(ctx, 'result');
		await rotate(ctx, 1);
		await Promise.all(
			[0, 1.5, 501].map(async (batchSize) =>
				expect(await sweepOrgKeyRewrap({ ...ctx, batchSize })).toEqual({
					ok: false,
					reason: 'invalid_batch_size',
				}),
			),
		);
		const result = await sweepOrgKeyRewrap({
			...ctx,
			batchSize: 1,
			transactionSync<Result>(work: () => Result): Result {
				ctx.database
					.update(ceremonies)
					.set({ sealedResultEnv: null, resultKekGeneration: null, centralSyncState: 'cancelled' })
					.run();
				return ctx.transactionSync(work);
			},
		});
		expect(result).toEqual({
			ok: true,
			rewrapped: 0,
			changedRows: 1,
			nextCursor: null,
			unreadableRows: 0,
			completed: false,
		});
		expect(ctx.database.select().from(ceremonies).get()).toMatchObject({
			sealedResultEnv: null,
			pkceKekGeneration: 1,
		});
		expect(await sweepOrgKeyRewrap({ ...ctx, batchSize: 1 })).toMatchObject({
			ok: true,
			completed: true,
			rewrapped: 1,
		});
		await checkSecret(ctx, 'pkce', 2);
	});
});

interface LifecycleModel {
	readonly ctx: Fixture;
	active: number;
	readonly retired: Set<number>;
	readonly slots: Map<Slot, number>;
	readonly reached: Set<string>;
}
function countsFor(
	model: LifecycleModel,
	generation: number,
): { credentials: number; oauthClients: number; ceremonies: number } {
	const match = (slot: Slot): number => Number(model.slots.get(slot) === generation);
	return {
		credentials: match('credential'),
		oauthClients: match('client'),
		ceremonies: match('pkce') + match('result'),
	};
}
function checkRetirement(model: LifecycleModel, generation: number): void {
	const { ctx, active, retired } = model;
	const remaining = countsFor(model, generation);
	const result = retireOrgKey({ ...ctx, orgKeyGeneration: generation });
	if (generation > active) {
		expect(result).toEqual({ ok: false, reason: 'unknown_generation' });
	} else if (generation === active) {
		expect(result).toEqual({ ok: false, reason: 'key_is_active' });
	} else if (retired.has(generation)) {
		expect(result).toEqual({ ok: false, reason: 'already_retired' });
	} else if (remaining.credentials + remaining.oauthClients + remaining.ceremonies > 0) {
		expect(result).toEqual({ ok: false, reason: 'rows_remaining', remaining });
		if (model.slots.get('result') === generation && model.slots.get('pkce') !== generation)
			model.reached.add('split_result');
	} else {
		expect(result).toEqual({ ok: true, orgKeyGeneration: generation });
		retired.add(generation);
		expect(
			ctx.database.select().from(keys).where(eq(keys.orgKeyGeneration, generation)).get()
				?.wrappedOrgKeyCiphertext,
		).toBeNull();
	}
	model.reached.add(result.ok ? 'retired' : result.reason);
}

function assertModel(model: LifecycleModel): void {
	const summary = inspect(model.ctx);
	if (model.active === 0) {
		expect(summary).toEqual({ state: 'uninitialized' });
		return;
	}
	if (summary.state !== 'ready') throw new Error('Missing initialized key ring');
	expect(summary.generations).toHaveLength(model.active);
	expect(summary.generations.filter((row) => row.status === 'active')).toHaveLength(1);
	for (const [index, row] of summary.generations.entries()) {
		const generation = index + 1;
		const counts = countsFor(model, generation);
		const wrappedRecords = counts.credentials + counts.oauthClients + counts.ceremonies;
		const status =
			generation === model.active
				? 'active'
				: model.retired.has(generation)
					? 'retired'
					: wrappedRecords === 0
						? 'ready_to_retire'
						: 'draining';
		expect(row).toMatchObject({
			generationNumber: generation,
			status,
			counts,
			wrappedRecords,
			rewrapVersion: 1,
		});
	}
}

async function checkSurvivors(model: LifecycleModel): Promise<void> {
	await Promise.all(
		[...model.slots].map(([slot, generation]) => checkSecret(model.ctx, slot, generation)),
	);
}

const lifecycle: hegel.stateful.StateMachine<LifecycleModel> = {
	rules: {
		inspect(_tc, model) {
			assertModel(model);
			model.reached.add('inspect');
		},
		async firstWrite(_tc, model) {
			const [left, right] = await Promise.all([currentKey(model.ctx), currentKey(model.ctx)]);
			model.active = Math.max(1, model.active);
			expect(left.orgKeyGeneration).toBe(model.active);
			expect(right.orgKeyId).toBe(left.orgKeyId);
			model.reached.add('firstWrite');
		},
		async writeSecret(tc, model) {
			const slot = tc.draw(gen.sampledFrom(['client', 'credential', 'pkce'] as const));
			tc.assume(!model.slots.has(slot));
			await writeSecret(model.ctx, slot);
			model.active = Math.max(1, model.active);
			model.slots.set(slot, model.active);
			await checkSecret(model.ctx, slot, model.active);
			model.reached.add(slot);
		},
		async rotate(tc, model) {
			tc.assume(model.active > 0);
			await rotate(model.ctx, model.active);
			model.active += 1;
			model.reached.add('rotate');
		},
		async stageCeremonyResultOnNewerGen(tc, model) {
			tc.assume((model.slots.get('pkce') ?? Infinity) < model.active && !model.slots.has('result'));
			await writeSecret(model.ctx, 'result');
			model.slots.set('result', model.active);
			await checkSecret(model.ctx, 'result', model.active);
			model.reached.add('result');
		},
		async sweep(tc, model) {
			tc.assume(model.active > 0);
			const batchSize = tc.draw(
				gen.oneOf(
					gen.integers({ minValue: 1, maxValue: 3 }),
					gen.integers({ minValue: 1, maxValue: 500 }),
				),
			);
			const outdated = (slot: Slot): boolean => (model.slots.get(slot) ?? Infinity) < model.active;
			const rows: Slot[][] = [['credential'], ['client'], ['pkce', 'result']];
			const pending = rows.filter((slots) => slots.some(outdated));
			const before = model.ctx.transactions();
			const lastSlot = pending[batchSize - 1]?.[0];
			const nextCursor =
				pending.length > batchSize && lastSlot
					? {
							table: lastSlot === 'credential' ? 'credentials' : 'oauthClients',
							afterRowId: binding(lastSlot).rowId,
						}
					: null;
			const result = await sweepOrgKeyRewrap({ ...model.ctx, batchSize });
			expect(result).toEqual({
				ok: true,
				rewrapped: Math.min(pending.length, batchSize),
				completed: pending.length <= batchSize,
				nextCursor,
				unreadableRows: 0,
				changedRows: 0,
			});
			expect(model.ctx.transactions()).toBe(before + 1);
			for (const group of pending.slice(0, batchSize)) {
				for (const slot of group) if (outdated(slot)) model.slots.set(slot, model.active);
			}
			await checkSurvivors(model);
			if (pending.length > 0) model.reached.add('sweep');
		},
		retire(tc, model) {
			checkRetirement(model, tc.draw(gen.integers({ minValue: 1, maxValue: model.active + 1 })));
		},
		async readSecret(tc, model) {
			tc.assume(model.slots.size > 0);
			await checkSurvivors(model);
			model.reached.add('readSecret');
		},
		async wrongRootRing(tc, model) {
			tc.assume(model.active > 0);
			const rootWrapper = new LocalKeyRingRootWrapper({
				activeRootKeyRef: 'first',
				keys: [rootEntry(9)],
			});
			expect(await ensureActiveOrgKeyForWrite({ ...model.ctx, rootWrapper })).toEqual({
				ok: false,
				reason: 'authentication_failed',
			});
			model.reached.add('wrongRootRing');
		},
	},
	invariants: { generations: { alwaysCheck: true, check: (_tc, model) => assertModel(model) } },
};

it('models generation ownership across generated SQLite lifecycle histories', async () => {
	const reached = new Set<string>();
	let histories = 0;
	await hegel.testAsync(
		async (tc) => {
			await withFixture(async (ctx) => {
				const model: LifecycleModel = {
					ctx,
					active: 0,
					retired: new Set(),
					slots: new Map(),
					reached,
				};
				// Vary the initial state so a pending split-generation result is exercised even
				// when the generated sequence omits staging or performs a sweep first.
				if (tc.draw(gen.booleans())) {
					await writeSecret(ctx, 'pkce');
					model.slots.set('pkce', 1);
					await rotate(ctx, 1);
					await writeSecret(ctx, 'result');
					model.slots.set('result', 2);
					await rotate(ctx, 2);
					model.active = 3;
					checkRetirement(model, 2);
				}
				await hegel.stateful.runAsync(tc, lifecycle, model, { stepCount: 25 });
				ctx.resolver.invalidateAll();
				await checkSurvivors(model);
				histories += 1;
			});
		},
		{ testCases: 100, seed: 20261216, derandomize: true, database: hegel.Database.disabled },
	);
	expect(histories).toBeGreaterThanOrEqual(100);
	for (const transition of [
		'inspect',
		'firstWrite',
		'credential',
		'client',
		'pkce',
		'rotate',
		'result',
		'sweep',
		'split_result',
		'retired',
		'rows_remaining',
		'unknown_generation',
		'already_retired',
		'key_is_active',
		'readSecret',
		'wrongRootRing',
	]) {
		expect(reached.has(transition), transition).toBe(true);
	}
});
