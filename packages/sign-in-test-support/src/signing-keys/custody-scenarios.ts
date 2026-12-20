import {
	buildValidatedAkpJwks,
	organization,
	createAkpJwksCacheGuard,
	createSignInSigningKeyCustody,
	createSwitchboardTokenSigner,
	epochMillisecondsSchema,
	identifyKek,
	signInKekDualSlotState,
	signInKekGenerationReservations,
	signInKekRotationOperations,
	rewrapSignInSigningSeed,
	sealSignInSigningSeed,
	signInSigningKeys,
	signInSigningKeyState,
	signInSigningKeyOperations,
	encodeSigningBytes,
	decodeSigningBytes,
	type AtomicRunner,
	type SignInPqCrypto,
	type SignInDatabaseFactory,
	type CustodyOutcome,
} from '@agent-collaboration/sign-in-core';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

import {
	runDualSlotHistory,
	signedFixtureCalls,
} from '#sign-in-test-support/signing-keys/dual-slot-history';
import {
	audiences,
	issued,
	webInput,
	profileExamples,
} from '#sign-in-test-support/signing-keys/profile-examples';

export const scenarioSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('dual-slot'),
		history: z.enum([
			'planned',
			'intact',
			'restore',
			'reconciliation',
			'release',
			'staleControl',
			'bootstrap',
			'retained',
			'promotedRestore',
			'restoreOnly',
			'expired',
		]),
	}),
	z.strictObject({ kind: z.literal('interop'), peer: z.string().optional() }),
	z.strictObject({
		kind: z.literal('storage'),
		step: z.enum(['issue', 'rewrap', 'retire', 'restart', 'positive']),
	}),
	z.strictObject({
		kind: z.literal('rotation'),
		track: z.enum(['statement', 'other']),
		lifetime: z.int().min(1).max(300),
		emergency: z.boolean(),
		rounds: z.int().min(1).max(5),
	}),
	z.strictObject({ kind: z.literal('recovery'), epoch: z.int().nonnegative() }),
]);
export type Scenario = z.infer<typeof scenarioSchema>;
export interface DatabasePort {
	openDatabase: SignInDatabaseFactory;
	runAtomically: AtomicRunner;
}
export interface ScenarioContext {
	old: DatabasePort;
	restored: DatabasePort;
	pqCrypto: SignInPqCrypto;
}
const id = (num: number): string => '019f0000-0000-7000-8000-' + num.toString(16).padStart(12, '0');
const seed = (): Uint8Array<ArrayBuffer> =>
	Uint8Array.from({ length: 32 }, (_, index) => index + 31);
const primary = {
	kek_id: id(1),
	generation: 1,

	key_b64url: encodeSigningBytes(new Uint8Array(32).fill(9)),
};
const secondary = {
	kek_id: id(2),
	generation: 2,

	key_b64url: encodeSigningBytes(new Uint8Array(32).fill(10)),
};
function check(ok: unknown, label: string): asserts ok {
	if (!ok) throw new Error('Custody scenario failed: ' + label);
}
function committed(outcome: CustodyOutcome): void {
	check(outcome.kind === 'committed', 'commit returned ' + outcome.kind);
}
async function clearTables(port: DatabasePort): Promise<void> {
	const database = port.openDatabase();
	await database.delete(signInKekDualSlotState);
	await database.delete(signInKekGenerationReservations);
	await database.delete(signInKekRotationOperations);
	await database.delete(signInSigningKeyOperations);
	await database.delete(signInSigningKeys);
	await database.delete(signInSigningKeyState);
}
async function interop(port: SignInPqCrypto, peer?: string): Promise<unknown> {
	const privateKey = await port.importMlDsa65Seed(seed());
	const publicBytes = await port.deriveMlDsa65PublicKey(privateKey);
	const key = await port.importMlDsa65PublicKey(publicBytes);
	const data = new TextEncoder().encode('switchboard-pq-interop');
	const signature = await port.signMlDsa65(privateKey, data);
	return {
		pub: encodeSigningBytes(publicBytes),
		signature: encodeSigningBytes(signature),
		extractable: privateKey.extractable,
		verified: peer !== undefined && (await port.verifyMlDsa65(key, decodeSigningBytes(peer), data)),
	};
}
export async function executeScenario(
	context: ScenarioContext,
	scenario: Scenario,
): Promise<unknown> {
	const { old, restored, pqCrypto } = context;
	if (scenario.kind === 'interop') return interop(pqCrypto, scenario.peer);
	if (scenario.kind !== 'storage' || scenario.step === 'issue') await clearTables(old);
	if (scenario.kind === 'dual-slot') return runDualSlotHistory(context, scenario.history);
	let now = issued;
	let opened = 0;
	const measured: SignInPqCrypto = {
		...pqCrypto,
		async decryptAes256Gcm(input) {
			opened++;
			return pqCrypto.decryptAes256Gcm(input);
		},
	};
	const caps = createWebSignInCapabilities({
		now: () => epochMillisecondsSchema.parse(now * 1000),
	});
	let batchCounts: number[] = [];
	const runAtomically: AtomicRunner = async (group) => {
		const outcome = await old.runAtomically(group);
		if (outcome.kind === 'committed') batchCounts = outcome.rows.map((rows) => rows.length);
		return outcome;
	};
	const platform = { ...caps, runAtomically };
	const slots: { slotA: typeof primary; slotB?: typeof secondary } = { slotA: primary };
	if (scenario.kind === 'storage' && scenario.step !== 'issue' && scenario.step !== 'rewrap')
		slots.slotB = secondary;
	const make = (
		database: DatabasePort,
		identity: string,
	): ReturnType<typeof createSignInSigningKeyCustody> =>
		createSignInSigningKeyCustody({
			openFreshPrimaryDatabase: database.openDatabase,
			platform: database === old ? platform : { ...caps, runAtomically: database.runAtomically },
			expectedDbIdentity: identity,
			pqCrypto: measured,
			slots,
		});
	const custody = make(old, id(3));
	const signer = createSwitchboardTokenSigner({ custody, pqCrypto, audiences, platform });
	const seal = (key: number, identity = id(3)): ReturnType<typeof sealSignInSigningSeed> =>
		sealSignInSigningSeed({
			kid: id(key),
			dbIdentity: identity,
			pqCrypto,
			authorizedWriteSlot: slots.slotB ?? primary,
			seed: key === 5 ? seed() : new Uint8Array(32).fill(key),
		});
	const next = caps.ids.nextId;
	const read = (): ReturnType<typeof custody.readFreshCustodySnapshot> =>
		custody.readFreshCustodySnapshot();
	if (scenario.kind === 'storage' && scenario.step !== 'issue') {
		const first = (await read()).keys.find((row) => row.kid === id(5));
		check(first, 'missing durable key');
		if (scenario.step === 'rewrap') {
			check(first.wrappedSeedB64url, 'original envelope');
			const ledger = await custody.kekStore.readDualSlotState();
			check(ledger.phase === 'steady', 'steady at prepare');
			const prepare = next();
			check(
				(
					await custody.kekStore.transition({
						kind: 'beginPrepare',
						opId: prepare,
						predecessorOperationId: ledger.operationId,
						identity: await identifyKek('slotB', secondary, pqCrypto),
					})
				).kind === 'committed',
				'prepare',
			);
			slots.slotB = secondary;
			check(
				(
					await custody.kekStore.transition({
						kind: 'promoteWriter',
						opId: next(),
						predecessorOperationId: prepare,
						deploymentSingleVersionProof: { singleVersion: true, versionId: 'fixture' },
						runtimeSlotProbeProof: await custody.kekStore.runtimeSlotIdentity(),
					})
				).kind === 'committed',
				'promote',
			);
			const rewrapped = await rewrapSignInSigningSeed({
				row: first,
				pqCrypto,
				expectedDbIdentity: custody.expectedDbIdentity,
				authorizedWriteSlot: secondary,
				bindings: await custody.kekStore.bindings(),
				readableIdentities: [ledger.writeIdentity],
			});
			check(rewrapped.ok, 'verified seed rewrap');
			committed(
				await custody.rewrap({
					opId: next(),
					expectedGen: 1,
					expectedOldEnvelope: first.wrappedSeedB64url,
					sealedSeed: rewrapped.sealedSeed,
				}),
			);
			const snapshot = await read();
			check(
				snapshot.keys[0]?.kekId === secondary.kek_id &&
					snapshot.keys[0].publicKeyB64url === first.publicKeyB64url &&
					snapshot.keys[0].wrappedSeedB64url !== first.wrappedSeedB64url &&
					snapshot.state?.keySetGeneration === 1,
				'rewrap preserves order',
			);
			check((await signer.signToken(webInput)).ok, 'rewrapped signing');
		} else if (scenario.step === 'retire') {
			committed(await custody.stage({ opId: next(), expectedGen: 1, sealedSeed: await seal(6) }));
			committed(await custody.activate({ opId: next(), expectedGen: 2, stagedKid: id(6) }));
			now += 330;
			committed(await custody.retire({ opId: next(), expectedGen: 3, kid: id(5) }));
		} else if (scenario.step === 'restart') {
			check(
				first.slot === 'retired' && first.kekId === null && first.wrappedSeedB64url === null,
				'tombstone after restart',
			);
			const token = await signer.signToken(webInput);
			check(token.ok && token.kid === id(6), 'reopened signer');
		} else {
			const database = old.openDatabase();
			await database.run(sql`CREATE TABLE proof_plaintext (material BLOB)`);
			await database.run(sql`INSERT INTO proof_plaintext VALUES (${seed()})`);
		}
		return scenario.step;
	}
	const uninitialized = await signer.signToken(webInput);
	check(!uninitialized.ok && uninitialized.reason === 'uninitialized', 'explicit genesis');
	check((await custody.kekStore.initializeDualSlot(next())).kind === 'committed', 'initialize');
	const initial = { opId: next(), sealedSeed: await seal(5) };
	committed(await custody.genesis(initial));
	const before = await buildValidatedAkpJwks(custody);
	check(before.ok, 'initial JWKS');
	const specimen =
		scenario.kind === 'rotation' && scenario.track === 'statement' ? profileExamples[0] : webInput;
	check(specimen, 'profile fixture');
	const duration = scenario.kind === 'rotation' ? scenario.lifetime : 300;
	const signed = await signer.signToken({
		...specimen,
		claims: { ...specimen.claims, exp: issued + duration },
	});
	check(signed.ok, 'issue');
	const verify = (): ReturnType<typeof signer.verifyToken> =>
		signer.verifyToken({ profile: specimen.profile, token: signed.token });
	check((await verify()).ok, 'fresh verification');
	if (scenario.kind === 'storage') return { token: signed.token, document: before.document };
	if (scenario.kind === 'recovery') {
		await clearTables(restored);
		const bookmark = await read();
		check(bookmark.state, 'bookmark state');
		const cloned = restored.openDatabase();
		const late = { opId: next(), expectedGen: 1, sealedSeed: await seal(6) };
		// Hold a fully prepared batch so the database, not a preflight read, must reject it.
		const pending = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const delayedWriter = make(
			{
				openDatabase: old.openDatabase,
				runAtomically: async (group) => {
					pending.resolve();
					await release.promise;
					return runAtomically(group);
				},
			},
			id(3),
		);
		const pendingStage = delayedWriter.stage(late);
		await Promise.race([
			pending.promise,
			pendingStage.then(() => {
				throw new Error('Stage never reached the batch');
			}),
		]);
		const fenced = await custody.fenceOldDatabase({ opId: next(), expectedGen: 1 });
		check(
			fenced.kind === 'committed' &&
				'oldDbIdentity' in fenced.result &&
				fenced.result.lastKeySetGeneration === 1 &&
				fenced.result.lastRestoreEpoch === 0 &&
				fenced.result.oldDbIdentity === id(3) &&
				fenced.result.fencedAt === issued * 1000,
			'fence receipt',
		);
		release.resolve();
		check(
			(await pendingStage).kind === 'guard-rejected' && batchCounts.join() === '0,0,0,0',
			'late fenced batch',
		);
		check(
			!(await signer.signToken(webInput)).ok &&
				!(await verify()).ok &&
				!(await buildValidatedAkpJwks(custody)).ok,
			'fenced operations',
		);
		const recovered = make(restored, id(4));
		await cloned.insert(signInSigningKeyState).values(bookmark.state);
		await cloned.insert(signInSigningKeys).values([...bookmark.keys]);
		await cloned
			.insert(signInKekDualSlotState)
			.values(await old.openDatabase().select().from(signInKekDualSlotState));
		await cloned
			.insert(signInKekRotationOperations)
			.values(await old.openDatabase().select().from(signInKekRotationOperations));
		await cloned
			.insert(signInKekGenerationReservations)
			.values(await old.openDatabase().select().from(signInKekGenerationReservations));
		const initialized = await recovered.kekStore.readDualSlotState();
		check(initialized.phase === 'steady', 'restored ledger');
		check(
			(
				await recovered.kekStore.transition({
					kind: 'enterRecoveryFence',
					opId: next(),
					predecessorOperationId: initialized.operationId,
					externalRecoveryEpoch: 1,
					slotLossAssessment: { kind: 'restore' },
					runtimeSlotProbeProof: await recovered.kekStore.runtimeSlotIdentity(),
				})
			).kind === 'committed',
			'recovery fence',
		);
		const newSigner = createSwitchboardTokenSigner({
			custody: recovered,
			pqCrypto,
			platform,
			audiences,
		});
		const opensBefore = opened;
		for (const result of [
			await newSigner.signToken(webInput),
			await newSigner.verifyToken({ profile: webInput.profile, token: signed.token }),
			await buildValidatedAkpJwks(recovered),
		]) {
			check(!result.ok && result.reason === 'recovery-required', 'identity before unwrap');
		}
		check(opensBefore === opened, 'no old unwrap');
		let activeCustody = recovered;
		const signedCall = await signedFixtureCalls({
			getCustody: () => activeCustody,
			database: restored,
			pqCrypto,
			platform: { ...platform, log: () => undefined },
		});
		const begin = { opId: next(), expectedGen: 1, attestedOldRestoreEpoch: scenario.epoch };
		const {
			result: { kid: stagedKid },
		} = z
			.object({ kind: z.literal('committed'), result: z.object({ kid: z.uuidv7() }) })
			.parse(await signedCall('beginRecovery', begin));
		const resumed = make(restored, id(4));
		activeCustody = resumed;
		const resume = z
			.object({ kind: z.literal('already-staged'), kid: z.uuidv7() })
			.parse(await signedCall('beginRecovery', { ...begin, opId: next(), expectedGen: 2 }));
		check(resume.kid === stagedKid, 'resume existing key');
		const staged = await buildValidatedAkpJwks(resumed);
		check(
			staged.ok && staged.document.keys.length === 1 && staged.document.keys[0]?.kid === stagedKid,
			'only recovery key',
		);
		check(!(await newSigner.signToken(webInput)).ok, 'recovering refuses issuance');
		committed(await resumed.completeRecovery({ opId: next(), expectedGen: 2, stagedKid }));
		const after = await buildValidatedAkpJwks(resumed);
		check(
			after.ok &&
				after.document.key_set_order.restore_epoch === scenario.epoch + 1 &&
				after.document.key_set_order.generation === 3,
			'new order',
		);
		const guard = createAkpJwksCacheGuard();
		check(
			guard.accept(after.document, 0).ok && !guard.accept(before.document, 1).ok,
			'restore dominance',
		);
		check(
			(await newSigner.signToken(webInput)).ok && (await read()).state?.lifecycleMode === 'fenced',
			'database isolation',
		);
		return 'recovered';
	}
	const stage = { opId: next(), expectedGen: 1, sealedSeed: await seal(6) };
	const stale = await custody.stage({ ...stage, expectedGen: 0 });
	check(stale.kind === 'guard-rejected' && batchCounts.join() === '0,0,0,0', 'stale guard');
	const droppedReply = make(
		{
			openDatabase: old.openDatabase,
			runAtomically: async (group) => {
				const result = await runAtomically(group);
				if (result.kind === 'committed') throw new Error('Reply lost after commit');
				return result;
			},
		},
		id(3),
	);
	check(
		(await droppedReply.stage(stage)).kind === 'failed' && batchCounts.join() === '1,1,1,1',
		'commit before lost reply',
	);
	const staged = await buildValidatedAkpJwks(custody);
	check(
		staged.ok && staged.document.keys.map((key) => key.kid).join() === [id(5), id(6)].join(),
		'staged publication',
	);
	const guard = createAkpJwksCacheGuard();
	check(guard.accept(staged.document, 0).ok, 'accept staged');
	const delayed = guard.accept(before.document, 1);
	check(!delayed.ok && delayed.reason === 'regressive-key-set-order', 'delayed pre-stage set');
	const retry = await custody.stage(stage);
	check(
		retry.kind === 'acknowledged-prior' && batchCounts.join() === '0,0,0,0',
		'lost-reply retry',
	);
	check(
		(await custody.stage({ ...stage, sealedSeed: await seal(7) })).kind === 'operation-id-reused' &&
			batchCounts.join() === '0,0,0,0',
		'different request',
	);
	committed(await custody.activate({ opId: next(), stagedKid: id(6), expectedGen: 2 }));
	check((await verify()).ok, 'grace verifies');
	const grace = (await read()).keys.find((key) => key.slot === 'grace');
	check(
		grace &&
			grace.maxOtherExpEpochSeconds === (scenario.track === 'other' ? issued + duration : 0) &&
			grace.maxStatementExpEpochSeconds ===
				(scenario.track === 'statement' ? issued + duration : 0),
		'independent maxima',
	);
	const busy = await custody.stage({ opId: next(), expectedGen: 3, sealedSeed: await seal(8) });
	check(busy.kind === 'guard-rejected' && busy.reason === 'RotationBusy', 'rotation busy');
	let generation = 3;
	if (scenario.emergency) {
		const rounds = scenario.rounds;
		async function exerciseEmergency(i: number): Promise<void> {
			const current = (await read()).keys.find((key) => key.slot === 'active');
			check(current, 'active before emergency');
			const token = await signer.signToken(webInput);
			check(token.ok, 'emergency specimen');
			committed(
				await custody.revoke({ opId: next(), kid: current.kid, expectedGen: generation++ }),
			);
			const revoked = await signer.verifyToken({ profile: webInput.profile, token: token.token });
			check(!revoked.ok && revoked.reason === 'signing-key-unavailable', 'revocation immediate');
			committed(
				await custody.stage({
					opId: next(),
					expectedGen: generation++,
					sealedSeed: await seal(10 + i),
				}),
			);
			committed(
				await custody.activate({ opId: next(), expectedGen: generation++, stagedKid: id(10 + i) }),
			);
			check((await verify()).ok, 'grace survived emergency');
			if (i + 1 < rounds) await exerciseEmergency(i + 1);
		}
		await exerciseEmergency(0);
	}
	// An unadvanced organization keeps the statement watermark binding.
	if (scenario.track === 'statement')
		await old
			.openDatabase()
			.insert(organization)
			.values({
				id: id(99),
				name: 'Pending',
				slug: 'pending',
				fleetState: 'settingUp',
				fleetStampSigningKeyId: id(5),
				createdAt: new Date(issued * 1000),
			});
	now = issued + duration + 29;
	const retire = { opId: next(), kid: id(5), expectedGen: generation };
	check((await custody.retire(retire)).kind === 'guard-rejected', 'protected watermark');
	now++;
	committed(await custody.retire(retire));
	if (scenario.track === 'statement')
		await old
			.openDatabase()
			.delete(organization)
			.where(sql`id=${id(99)}`);
	const retired = (await read()).keys.find((key) => key.kid === id(5));
	check(
		retired?.slot === 'retired' && retired.wrappedSeedB64url === null && retired.kekId === null,
		'cleared grace',
	);
	return {
		track: scenario.track,
		emergencies: scenario.emergency ? scenario.rounds : 0,
		generation: (await read()).state?.keySetGeneration,
	};
}
