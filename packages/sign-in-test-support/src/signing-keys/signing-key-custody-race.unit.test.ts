import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
	createSignInSigningKeyCustody,
	MAX_RESERVATIONS_PER_KEK_GENERATION,
	sealSignInSigningSeed,
	signInSchema,
	type AtomicRunner,
} from '@agent-collaboration/sign-in-core';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	dbIdentity,
	fixtureId,
	entry,
	kid,
	pqCrypto,
	wrap,
} from '#sign-in-test-support/signing-keys/signing-fixtures';
import { platform } from '#sign-in-test-support/signing-keys/unit-custody';

function custodyOptions(
	sqlite: Database.Database,
): Parameters<typeof createSignInSigningKeyCustody>[0] {
	const database = drizzle(sqlite, { schema: signInSchema });
	migrate(database, {
		migrationsFolder: fileURLToPath(new URL('../../../sign-in-core/drizzle', import.meta.url)),
	});
	const runAtomically: AtomicRunner = async (statements) => {
		const execute = sqlite.transaction(() =>
			statements.map((statement) => z.array(z.unknown()).parse(statement.all())),
		);
		return { kind: 'committed', rows: execute.immediate() };
	};
	return {
		openFreshPrimaryDatabase: () => database,
		platform: { ...createWebSignInCapabilities(platform.clock), runAtomically },
		expectedDbIdentity: dbIdentity,
		slots: { slotA: entry },
		pqCrypto,
	};
}

it('persists the SHA-512 hex digest of the canonical operation bytes', async () => {
	const sqlite = new Database(':memory:');
	try {
		const options = custodyOptions(sqlite);
		const custody = createSignInSigningKeyCustody(options);
		expect((await custody.kekStore.initializeDualSlot(fixtureId(100))).kind).toBe('committed');
		const sealedSeed = await wrap(new Uint8Array(32).fill(2));
		const opId = fixtureId(5);
		expect((await custody.genesis({ opId, sealedSeed })).kind).toBe('committed');
		expect((await custody.readFreshCustodySnapshot()).state).toMatchObject({
			minKekGeneration: 1,
			recoveryAttemptCount: 0,
			updatedAt: platform.clock.now(),
		});
		expect(
			await custody.genesis({ opId, sealedSeed, adminRequestFingerprint: 'e'.repeat(128) }),
		).toEqual({ kind: 'operation-id-reused' });

		// The flat request fields are in canonical lexical order, independent of the store serializer.
		const bytes = JSON.stringify({
			attestedOldRestoreEpoch: null,
			envelope: sealedSeed.row.wrappedSeedB64url,
			expectedDbIdentity: dbIdentity,
			expectedGen: null,
			expectedOldEnvelope: null,
			kid,
			kind: 'genesis',
		});
		const stored = sqlite
			.prepare('SELECT request_fingerprint FROM sign_in_signing_key_operations WHERE op_id = ?')
			.get(opId);
		const fingerprint = z
			.object({ request_fingerprint: z.string() })
			.parse(stored).request_fingerprint;
		expect(fingerprint).toMatch(/^[0-9a-f]{128}$/u);
		expect(fingerprint).toBe(createHash('sha512').update(bytes, 'utf8').digest('hex'));
	} finally {
		sqlite.close();
	}
});

it.each(['generation', 'epoch'])('binds the fence receipt to the committed %s', async (change) => {
	const sqlite = new Database(':memory:');
	try {
		const options = custodyOptions(sqlite);
		const custody = createSignInSigningKeyCustody(options);
		expect((await custody.kekStore.initializeDualSlot(fixtureId(100))).kind).toBe('committed');
		const sealedSeed = await wrap(new Uint8Array(32).fill(2));
		expect((await custody.genesis({ opId: fixtureId(5), sealedSeed })).kind).toBe('committed');
		const afterSnapshot: AtomicRunner = async (statements) => {
			if (change === 'generation') {
				const staged = await sealSignInSigningSeed({
					kid: fixtureId(4),
					dbIdentity,
					pqCrypto,
					authorizedWriteSlot: entry,
				});
				const result = await custody.stage({
					opId: fixtureId(6),
					expectedGen: 1,
					sealedSeed: staged,
				});
				if (result.kind !== 'committed') throw new Error('Concurrent stage failed');
			} else {
				sqlite.prepare('UPDATE sign_in_signing_key_state SET restore_epoch = 1 WHERE id = 1').run();
			}
			return options.platform.runAtomically(statements);
		};
		const writer = createSignInSigningKeyCustody({
			...options,
			platform: { ...options.platform, runAtomically: afterSnapshot },
		});
		const request = { opId: fixtureId(7), expectedGen: change === 'generation' ? 2 : 1 };
		const outcome = await writer.fenceOldDatabase(request);
		const snapshot = await custody.readFreshCustodySnapshot();
		if (change === 'epoch') {
			expect(outcome).toEqual({ kind: 'guard-rejected', reason: 'stale-or-ineligible' });
			expect(snapshot.state).toMatchObject({
				lifecycleMode: 'normal',
				restoreEpoch: 1,
				keySetGeneration: 1,
			});
			expect(
				sqlite
					.prepare('SELECT op_id FROM sign_in_signing_key_operations WHERE op_id = ?')
					.get(request.opId),
			).toBeUndefined();
		} else {
			const result = {
				oldDbIdentity: dbIdentity,
				fencedAt: platform.clock.now(),
				lastRestoreEpoch: 0,
				lastKeySetGeneration: request.expectedGen,
			};
			expect(outcome).toEqual({ kind: 'committed', result });
			expect(snapshot.state).toMatchObject({ lifecycleMode: 'fenced', keySetGeneration: 2 });
			expect(await custody.fenceOldDatabase(request)).toEqual({
				kind: 'acknowledged-prior',
				result,
			});
		}
	} finally {
		sqlite.close();
	}
});

it('reports committed activation when revocation removes the active key after the snapshot', async () => {
	const sqlite = new Database(':memory:');
	try {
		const options = custodyOptions(sqlite);
		const { runAtomically } = options.platform;
		const custody = createSignInSigningKeyCustody(options);
		expect((await custody.kekStore.initializeDualSlot(fixtureId(100))).kind).toBe('committed');
		const stagedKid = fixtureId(4);
		const initial = await wrap(new Uint8Array(32).fill(2));
		const staged = await sealSignInSigningSeed({
			kid: stagedKid,
			dbIdentity,
			pqCrypto,
			authorizedWriteSlot: entry,
		});
		expect((await custody.genesis({ opId: fixtureId(5), sealedSeed: initial })).kind).toBe(
			'committed',
		);
		expect(await custody.stage({ opId: fixtureId(6), expectedGen: 1, sealedSeed: staged })).toEqual(
			{ kind: 'committed', result: { kid: stagedKid } },
		);

		// The activation batch is prepared against generation 2, then runs at generation 3.
		let activationCounts: number[] = [];
		const afterSnapshot: AtomicRunner = async (statements) => {
			const revoked = await custody.revoke({ opId: fixtureId(7), expectedGen: 2, kid });
			if (revoked.kind !== 'committed') throw new Error('Concurrent revocation failed');
			const result = await runAtomically(statements);
			if (result.kind === 'committed') activationCounts = result.rows.map((rows) => rows.length);
			return result;
		};
		const writer = createSignInSigningKeyCustody({
			...options,
			platform: { ...options.platform, runAtomically: afterSnapshot },
		});
		const activation = await writer.activate({ opId: fixtureId(8), expectedGen: 3, stagedKid });

		expect(activationCounts).toEqual([1, 0, 1, 1]);
		const snapshot = await custody.readFreshCustodySnapshot();
		expect(snapshot.state?.keySetGeneration).toBe(4);
		expect(snapshot.keys.find((row) => row.kid === kid)?.slot).toBe('revoked');
		expect(snapshot.keys.find((row) => row.kid === stagedKid)?.slot).toBe('active');
		expect(activation).toEqual({ kind: 'committed', result: { kid: stagedKid } });
	} finally {
		sqlite.close();
	}
});

it.each(['floor', 'quota'] as const)(
	'refuses a prepared stage if the KEK %s changes before commit',
	async (change) => {
		const sqlite = new Database(':memory:');
		try {
			const options = custodyOptions(sqlite);
			const custody = createSignInSigningKeyCustody(options);
			expect((await custody.kekStore.initializeDualSlot(fixtureId(100))).kind).toBe('committed');
			expect(
				(
					await custody.genesis({
						opId: fixtureId(5),
						sealedSeed: await wrap(new Uint8Array(32).fill(2)),
					})
				).kind,
			).toBe('committed');
			const writer = createSignInSigningKeyCustody({
				...options,
				platform: {
					...options.platform,
					runAtomically: async (group) => {
						// Change only the predicate being tested, after preflight and before SQLite sees the claim.
						if (change === 'quota')
							sqlite
								.prepare(
									'UPDATE sign_in_kek_generation_reservations SET reservations_committed=268435456',
								)
								.run();
						else
							sqlite
								.prepare('UPDATE sign_in_kek_dual_slot_state SET write_floor_generation=2')
								.run();
						return options.platform.runAtomically(group);
					},
				},
			});
			const opId = fixtureId(6);
			const outcome = await writer.stage({
				opId,
				expectedGen: 1,
				sealedSeed: await sealSignInSigningSeed({
					kid: fixtureId(4),
					dbIdentity,
					pqCrypto,
					authorizedWriteSlot: entry,
				}),
			});
			expect(outcome).toEqual({
				kind: 'guard-rejected',
				reason: change === 'quota' ? 'KekQuotaExhausted' : 'stale-or-ineligible',
			});
			expect(await custody.readOperation(opId)).toBeUndefined();
			expect((await custody.readFreshCustodySnapshot()).keys.map((row) => row.kid)).toEqual([kid]);
			expect(
				sqlite
					.prepare('SELECT reservations_committed FROM sign_in_kek_generation_reservations')
					.get(),
			).toEqual({ reservations_committed: change === 'quota' ? 268435456 : 1 });
		} finally {
			sqlite.close();
		}
	},
);

it('acknowledges the winning duplicate when another attempt consumes the last reservation', async () => {
	const sqlite = new Database(':memory:');
	const resume = Promise.withResolvers<void>();
	try {
		const options = custodyOptions(sqlite);
		const first = createSignInSigningKeyCustody(options);
		const late = createSignInSigningKeyCustody(options);
		expect((await first.kekStore.initializeDualSlot(fixtureId(100))).kind).toBe('committed');
		expect(
			(
				await first.genesis({
					opId: fixtureId(5),
					sealedSeed: await wrap(new Uint8Array(32).fill(2)),
				})
			).kind,
		).toBe('committed');
		const limit = MAX_RESERVATIONS_PER_KEK_GENERATION;
		sqlite
			.prepare('UPDATE sign_in_kek_generation_reservations SET reservations_committed=?')
			.run(limit - 1);
		const stagedKid = fixtureId(8);
		const request = {
			opId: fixtureId(6),
			expectedGen: 1,
			sealedSeed: await sealSignInSigningSeed({
				kid: stagedKid,
				dbIdentity,
				pqCrypto,
				authorizedWriteSlot: entry,
			}),
		};
		const paused = Promise.withResolvers<void>();
		const read = late.kekStore.readDualSlotState.bind(late.kekStore);
		vi.spyOn(late.kekStore, 'readDualSlotState').mockImplementationOnce(async () => {
			const ledger = await read();
			paused.resolve();
			await resume.promise;
			return ledger;
		});
		const duplicate = late.stage(request);
		await Promise.race([
			paused.promise,
			duplicate.then(() => {
				throw new Error('Duplicate did not reach preflight');
			}),
		]);
		const winner = await first.stage(request);
		resume.resolve();
		const replay = await duplicate;
		expect(winner).toEqual({ kind: 'committed', result: { kid: stagedKid } });
		expect(replay).toEqual({ kind: 'acknowledged-prior', result: { kid: stagedKid } });
		expect(await first.stage({ ...request, opId: fixtureId(7) })).toEqual({
			kind: 'guard-rejected',
			reason: 'KekQuotaExhausted',
		});
		expect(await first.stage({ ...request, expectedGen: 2 })).toEqual({
			kind: 'operation-id-reused',
		});
		expect(
			sqlite
				.prepare('SELECT reservations_committed FROM sign_in_kek_generation_reservations')
				.all(),
		).toEqual([{ reservations_committed: limit }]);
		expect((await first.readFreshCustodySnapshot()).state?.keySetGeneration).toBe(2);
	} finally {
		resume.resolve();
		sqlite.close();
	}
});
