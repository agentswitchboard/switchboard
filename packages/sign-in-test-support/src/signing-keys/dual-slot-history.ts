import {
	sealSignInSigningSeed,
	createSignInSigningKeyCustody,
	createSwitchboardTokenSigner,
	epochMillisecondsSchema,
	identifyKek,
	encodeSigningBytes,
	requestDigest,
	signInSigningKeyState as state,
	signInKekGenerationReservations as quotas,
	signInKekDualSlotState as ledger,
	signInSigningKeys as keys,
	signInSigningKeyOperations as operations,
	createSignInStore,
	createCentralLinkClient,
	organization,
	organizationAuthorizationRevisions as revisions,
	reSignOrganizationsForKeyChange,
	organizationIdSchema,
	type SignInKekSlotEntry,
	type SignInPlatform,
	type SignInSigningKeyCustody,
	type SwitchboardTokenSigner,
} from '@agent-collaboration/sign-in-core';
import { dispatchSigningRecovery } from '@agent-collaboration/sign-in-core/better-auth';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

import type { ScenarioContext } from '#sign-in-test-support/signing-keys/custody-scenarios';
import {
	audiences,
	issued,
	webInput,
	profileExamples,
} from '#sign-in-test-support/signing-keys/profile-examples';

function check(value: unknown, message: string): asserts value {
	if (!value) throw new Error('Dual-slot history: ' + message);
}
const receipt = z.object({
	kind: z.string(),
	result: z
		.object({ kid: z.uuidv7() })
		.or(z.object({ oldDbIdentity: z.uuidv7() }).transform(() => ({ kid: '' })))
		.optional(),
	reason: z.string().optional(),
});
const id = (ordinal: number): string =>
	'019f0000-0000-7000-8000-' + String(ordinal).padStart(12, '0');
function material(generation: number): SignInKekSlotEntry {
	return {
		kek_id: id(generation),
		generation,
		key_b64url: encodeSigningBytes(new Uint8Array(32).fill(generation)),
	};
}
const revisionRow = (
	orgId: string,
	revisionState: 'active' | 'stopped' | 'deleted',
): typeof revisions.$inferInsert => ({
	id: orgId,
	state: revisionState,
	revision: 1,
	permissionPolicyDigest: 'a'.repeat(64),
	nextAttemptAt: 0,
	createdAt: 0,
	updatedAt: 0,
});

interface Journey {
	context: ScenarioContext;
	platform: SignInPlatform;
	custody: SignInSigningKeyCustody;
	signer: SwitchboardTokenSigner;
	kid: string;
}
async function reconciliation({ context, platform, signer, kid }: Journey): Promise<string> {
	const db = context.old.openDatabase();
	const store = createSignInStore({
		openDatabase: context.old.openDatabase,
		ownerEmail: 'owner@example.invalid',
		platform,
	});
	const statement = profileExamples[0];
	check(statement?.profile === 'organization-statement', 'statement profile');
	const sent = await signer.signToken(statement);
	check(sent.ok, 'signed statement');
	const org = organizationIdSchema.parse(statement.claims.sub);
	await db.insert(organization).values(
		[org, id(21), id(22), id(23), id(24), id(25)].map((value, index) => ({
			id: value,
			name: value,
			slug: value,
			createdAt: new Date(issued * 1000),
			fleetState: index === 1 || index === 3 ? 'ready' : 'settingUp',
			fleetStampSigningKeyId: index === 0 || index === 2 ? null : index === 1 ? kid : id(18),
		})),
	);
	const claimed = await store.organizationStamps.claimSentStamp({
		organizationId: org,
		statement: sent.token,
		signingKeyId: kid,
	});
	check(claimed.kind === 'available' && claimed.value, 'sent without a reply');
	const [beforeAnswer] = await db.select().from(keys).where(eq(keys.kid, kid));
	check(
		beforeAnswer?.maxStatementExpEpochSeconds === statement.claims.exp,
		'watermark before answer',
	);
	await db
		.insert(revisions)
		.values([revisionRow(id(23), 'stopped'), revisionRow(id(24), 'deleted')]);
	const run = (
		mode: 'recovery' | 'routine-retire',
	): ReturnType<typeof reSignOrganizationsForKeyChange> =>
		reSignOrganizationsForKeyChange(
			{
				...platform,
				organizations: store.organizations,
				stamps: store.organizationStamps,
				revisions: store.revisionDelivery,
				currentSigningKeyId: kid,
				startDeadline: () => ({ signal: new AbortController().signal, cancel: () => undefined }),
				sign: async () => {
					throw new Error('unexpected renewal');
				},
			},
			{ mode },
		);
	const routine = await run('routine-retire');
	check(
		routine.kind === 'unfinished' &&
			routine.organizations.length === 5 &&
			routine.organizations.filter((row) => row.kind === 'terminal-stopped-or-deleted').length ===
				2,
		'routine and terminal gates',
	);
	const recovery = await run('recovery');
	check(
		recovery.kind === 'complete' &&
			recovery.staleSettingUpOrganizationIds.length === 2 &&
			recovery.staleSettingUpOrganizationIds.includes(org),
		'stale setup report',
	);
	await db
		.update(organization)
		.set({ fleetStampSigningKeyId: id(18) })
		.where(eq(organization.id, id(21)));
	check((await run('recovery')).kind === 'unfinished', 'unfinished ready organization');
	return 'reconciliation';
}

async function release(
	{ context, platform, custody, kid }: Journey,
	control: boolean,
): Promise<string> {
	const stale = await custody.readFreshCustodySnapshot();
	check(stale.state, 'snapshot');
	const replica = context.restored.openDatabase();
	await replica.delete(keys);
	await replica.delete(state);
	await replica.insert(state).values(stale.state);
	await replica.insert(keys).values([...stale.keys]);
	const memoized = context.old.openDatabase();
	const reader = control
		? createSignInSigningKeyCustody({
				expectedDbIdentity: custody.expectedDbIdentity,
				slots: { slotA: material(1) },
				pqCrypto: context.pqCrypto,
				platform,
				openFreshPrimaryDatabase: () => memoized,
			})
		: custody;
	const { pqCrypto } = context;
	const signer = createSwitchboardTokenSigner({
		platform,
		custody: reader,
		audiences,
		pqCrypto: {
			...pqCrypto,
			async signMlDsa65(key, bytes) {
				const signature = await pqCrypto.signMlDsa65(key, bytes);
				check(
					(await custody.revoke({ kid, opId: id(70), expectedGen: 1 })).kind === 'committed',
					'revoke at signing barrier',
				);
				return signature;
			},
		},
	});
	const result = await signer.signToken(webInput);
	if (control) {
		check(result.ok, 'memoized session would release');
		return 'staleControl';
	}
	check(!result.ok && result.reason === 'signing-key-revoked-or-fenced', 'primary release');
	return 'release';
}
export async function runDualSlotHistory(
	context: ScenarioContext,
	history: string,
): Promise<string> {
	const { old, pqCrypto } = context;
	const db = old.openDatabase();
	let nowSeconds = issued;
	const platform: SignInPlatform = {
		...createWebSignInCapabilities({ now: () => epochMillisecondsSchema.parse(nowSeconds * 1000) }),
		runAtomically: old.runAtomically,
		log: () => undefined,
		requestLimiter: { allow: async () => ({ kind: 'allowed' }) },
		centralClient: createCentralLinkClient({
			fetch: async () => new Response(null, { status: 503 }),
		}),
	};
	const next = (): string => platform.ids.nextId();
	const slots: { slotA?: SignInKekSlotEntry; slotB?: SignInKekSlotEntry } = { slotA: material(1) };
	const make = (expectedDbIdentity: string): SignInSigningKeyCustody =>
		createSignInSigningKeyCustody({
			expectedDbIdentity,
			pqCrypto,
			platform,
			openFreshPrimaryDatabase: old.openDatabase,
			slots,
		});
	let custody = make(id(10));
	const call = await signedFixtureCalls({
		getCustody: () => custody,
		database: old,
		pqCrypto,
		platform,
	});
	async function apply(
		action: string,
		fields: Record<string, unknown> = {},
		expected = 'committed',
	): Promise<string> {
		const result = receipt.parse(await call(action, { opId: next(), ...fields }));
		check(result.kind === expected, [action, expected, result.kind, result.reason].join(' '));
		return result.result?.kid ?? '';
	}
	async function rotate(
		kind: string,
		fields: Record<string, unknown> = {},
		expected = 'committed',
	): Promise<void> {
		const current = await custody.kekStore.readDualSlotState();
		const predecessorOperationId = current.phase === 'uninitialized' ? null : current.operationId;
		const result = z
			.object({ kind: z.string(), reason: z.string().optional() })
			.parse(await call('transition', { kind, predecessorOperationId, opId: next(), ...fields }));
		check(result.kind === expected, [kind, expected, result.kind, result.reason].join(' '));
		if (kind === 'completeRecovery' && expected === 'guard-rejected')
			check(result.reason === 'IncompleteInventory', 'wrong recovery inventory refusal');
	}
	const probe = (): ReturnType<typeof custody.kekStore.runtimeSlotIdentity> =>
		custody.kekStore.runtimeSlotIdentity();
	const kid = await apply('initializeEmptyStore');
	const sign = (): SwitchboardTokenSigner =>
		createSwitchboardTokenSigner({ custody, platform, audiences, pqCrypto });
	const signer = sign();
	const journey = { context, platform, custody, signer, kid };
	if (history === 'reconciliation') return reconciliation(journey);
	if (history === 'release' || history === 'staleControl')
		return release(journey, history === 'staleControl');
	const previous = await signer.signToken(webInput);
	check(previous.ok, 'initial token');
	const finish = async (expected = 'committed'): Promise<void> =>
		rotate(
			'completeRecovery',
			{
				verifiedInventoryComplete: true,
				verifiedIssuanceAndReconciliation: true,
				runtimeSlotProbeProof: await probe(),
			},
			expected,
		);
	const writerLoss = async (): Promise<void> =>
		rotate('enterRecoveryFence', {
			externalRecoveryEpoch: 1,
			slotLossAssessment: { kind: 'writer' },
			runtimeSlotProbeProof: await probe(),
		});
	const identity = await identifyKek('slotB', material(2), pqCrypto);
	if (history === 'restore') {
		await db.update(state).set({ restoreEpoch: 3 });
		await apply('fenceOldDatabase', { expectedGen: 1 });
		custody = make(id(11));
		delete slots.slotA;
		await writerLoss();
		await rotate('bindRecoverySlot', { identity });
		slots.slotB = material(2);
		await apply('beginRecovery', { expectedGen: 1, attestedOldRestoreEpoch: 2 }, 'guard-rejected');
		const staged = await apply('beginRecovery', { expectedGen: 1, attestedOldRestoreEpoch: 4 });
		delete slots.slotB;
		await rotate('abandonFailedRecoverySlot', {
			failedGeneration: 2,
			identity: await identifyKek('slotA', material(3), pqCrypto),
			runtimeSlotProbeProof: await probe(),
			oppositeLiveRows: 0,
		});
		slots.slotA = material(3);
		const replacement = await apply('replaceRecoveryStage', {
			expectedGen: 2,
			failedStagedKid: staged,
		});
		const snapshot = await custody.readFreshCustodySnapshot();
		const failed = snapshot.keys.find((row) => row.kid === staged);
		check(
			failed?.slot === 'revoked' && failed.wrappedSeedB64url === null && failed.kekId === null,
			'failed stage erased',
		);
		check(
			snapshot.state?.recoveryAttemptCount === 1 &&
				snapshot.state.minKekGeneration === 3 &&
				snapshot.state.restoreEpoch === 5,
			'replacement ordering',
		);
		await apply('completeRecovery', { expectedGen: 3, stagedKid: replacement });
		check((await sign().signToken(webInput)).ok, 'replacement signs');
		await finish();
		return history;
	}
	const deploy = { singleVersion: true, versionId: 'fixture-version' };
	const operation = next();
	await apply('rewrap', { opId: operation, kid, expectedGen: 1 });
	const [original] = await db.select().from(operations).where(eq(operations.opId, operation));
	const [start] = await db.select().from(ledger);
	check(
		start &&
			original?.adminRequestFingerprint ===
				(await requestDigest(pqCrypto, {
					operationKind: 'rewrap',
					rotationId: start.operationId,
					dbIdentity: id(10),
					keySetGeneration: 1,
					kid,
					sourceKekId: id(1),
					destKekId: id(1),
					destKekFingerprint: start.writeFingerprint,
				})),
		'bound fingerprint',
	);
	await rotate('beginPrepare', { identity });
	slots.slotB = material(2);
	await rotate('promoteWriter', { deploymentSingleVersionProof: deploy }, 'guard-rejected');
	const promote = async (): Promise<void> =>
		rotate('promoteWriter', {
			deploymentSingleVersionProof: deploy,
			runtimeSlotProbeProof: await probe(),
		});
	if (history === 'planned') {
		const delayed = createSignInSigningKeyCustody({
			slots,
			expectedDbIdentity: id(10),
			pqCrypto,
			openFreshPrimaryDatabase: old.openDatabase,
			platform: {
				...platform,
				runAtomically: async (group) => {
					await promote();
					await rotate('installWriteBarrier');
					return old.runAtomically(group);
				},
			},
		});
		const opId = next();
		const stale = await delayed.stage({
			opId,
			expectedGen: 1,
			sealedSeed: await sealSignInSigningSeed({
				kid: next(),
				dbIdentity: id(10),
				pqCrypto,
				authorizedWriteSlot: material(1),
			}),
		});
		check(
			stale.kind === 'guard-rejected' && !(await custody.readOperation(opId)),
			'prepared write crossed barrier',
		);
		const [oldQuota] = await db.select().from(quotas).where(eq(quotas.kekGeneration, 1));
		check(oldQuota?.reservationsCommitted === 2, 'refused write changed quota');
	} else await promote();
	await apply('rewrap', { opId: operation, kid, expectedGen: 1 }, 'operation-id-reused');
	if (history === 'intact') {
		const statement = profileExamples[0];
		check(statement?.profile === 'organization-statement', 'statement profile');
		const ready = id(80);
		const pending = id(81);
		const signStamp = async (orgId: string): Promise<string> => {
			const signed = await signer.signToken({
				...statement,
				claims: { ...statement.claims, sub: orgId, organization_id: orgId },
			});
			check(signed.ok && signed.kid === kid, 'statement under the future grace key');
			return signed.token;
		};
		const readyStamp = await signStamp(ready);
		const pendingStamp = await signStamp(pending);
		const lost = await apply('stage', { expectedGen: 1 });
		await apply('activate', { expectedGen: 2, stagedKid: lost });
		delete slots.slotB;
		await writerLoss();
		await rotate('bindRecoverySlot', {
			identity: await identifyKek('slotB', material(3), pqCrypto),
		});
		slots.slotB = material(3);
		await apply('rewrap', { expectedGen: 3, kid });
		await apply('revoke', { expectedGen: 3, kid: lost });
		await apply('stage', { expectedGen: 4 }, 'guard-rejected');
		await apply('beginRecovery', { expectedGen: 4, attestedOldRestoreEpoch: 1 }, 'guard-rejected');
		const newKid = await apply('stageRecoveryReplacement', { expectedGen: 4 });
		await apply('activate', { stagedKid: newKid, expectedGen: 5 });
		const fresh = await signer.signToken(webInput);
		check(
			fresh.ok &&
				fresh.kid === newKid &&
				(await signer.verifyToken({ profile: webInput.profile, token: previous.token })).ok,
			'grace verifies after recovery',
		);
		const status = await call('status', {});
		const counts = z
			.object({ envelopesByKekGeneration: z.record(z.string(), z.int()) })
			.parse(status).envelopesByKekGeneration;
		check(
			counts['1'] === 0 && counts['2'] === 0 && counts['3'] === 2,
			'counts reflect both surviving keys',
		);
		const rows = z
			.object({
				keys: z.array(
					z.object({
						slot: z.string(),
						kid: z.string(),
						kekId: z.string().nullable(),
						kekGeneration: z.number().nullable(),
					}),
				),
			})
			.parse(status).keys;
		check(
			rows.some(
				(row) =>
					row.kid === kid && row.slot === 'grace' && row.kekId === id(3) && row.kekGeneration === 3,
			) && rows.filter((row) => row.slot === 'revoked').length === 1,
			'grace preserved',
		);
		check(!/wrappedSeed|key_b64url/u.test(JSON.stringify(status)), 'nonsecret status');
		delete slots.slotA;

		const stopped = id(82);
		const deleted = id(83);
		const orgIds = [ready, pending, stopped, deleted];
		await db.insert(organization).values(
			orgIds.map((orgId) => ({
				id: orgId,
				name: orgId,
				slug: orgId,
				createdAt: new Date(issued * 1000),
				fleetState: orgId === pending ? 'settingUp' : 'ready',
				fleetStampSigningKeyId: orgId === ready ? lost : kid,
			})),
		);
		await db
			.insert(revisions)
			.values([revisionRow(stopped, 'stopped'), revisionRow(deleted, 'deleted')]);
		// The runner presents a complete inventory even while the database disagrees.
		await finish('guard-rejected');
		await db.insert(revisions).values(revisionRow(ready, 'active'));
		await finish('guard-rejected');
		await db
			.update(organization)
			.set({ fleetStampSigningKeyId: newKid, fleetStampSent: readyStamp })
			.where(eq(organization.id, ready));
		await finish('guard-rejected');
		check(
			(await custody.kekStore.readDualSlotState()).phase === 'recoveryFenced',
			'premature recovery',
		);
		await db.update(organization).set({ fleetStampSent: null }).where(eq(organization.id, ready));
		await finish();
		check((await custody.kekStore.readDualSlotState()).phase === 'steady', 'recovery still fenced');

		// The same setup stamp that can survive recovery must block routine retirement.
		const snapshot = await custody.readFreshCustodySnapshot();
		const grace = snapshot.keys.find((row) => row.kid === kid);
		check(grace?.slot === 'grace' && snapshot.state?.lifecycleMode === 'normal', 'expected grace');
		nowSeconds = grace.maxOtherExpEpochSeconds + 30;
		check(nowSeconds < grace.maxStatementExpEpochSeconds + 30, 'statement protection expired');
		const expectedGen = snapshot.state.keySetGeneration;
		async function blockedRetirement(): Promise<void> {
			const outcome = await custody.retire({ opId: next(), kid, expectedGen });
			check(
				outcome.kind === 'guard-rejected' && outcome.reason === 'stale-or-ineligible',
				'live stamp must block retirement',
			);
		}
		await blockedRetirement();
		await db.insert(revisions).values(revisionRow(pending, 'active'));
		await blockedRetirement();
		await db
			.update(organization)
			.set({ fleetStampSigningKeyId: null, fleetStampSent: pendingStamp })
			.where(eq(organization.id, pending));
		await blockedRetirement();
		await db.update(revisions).set({ state: 'stopped' }).where(eq(revisions.id, pending));
		const retired = await custody.retire({ opId: next(), kid, expectedGen });
		check(retired.kind === 'committed', 'terminal stamps must permit early retirement');
		const [tombstone] = await db.select().from(keys).where(eq(keys.kid, kid));
		check(
			tombstone?.slot === 'retired' && tombstone.statementReSignVerifiedAt === nowSeconds * 1000,
			'early retirement not recorded',
		);
		await db.delete(revisions).where(inArray(revisions.id, orgIds));
		await db.delete(organization).where(inArray(organization.id, orgIds));
		return history;
	}
	await rotate('startSweep');
	const complete = { cursor: null, remainingOldRows: 0 };
	await rotate('completeSweep', complete, 'guard-rejected');
	await apply('rewrap', { expectedGen: 1, kid });
	await rotate('completeSweep', complete);
	delete slots.slotA;
	await rotate('finalizeRetirement', {
		deploymentSingleVersionProof: deploy,
		runtimeSlotProbeProof: await probe(),
	});
	const [quota] = await db.select().from(quotas).where(eq(quotas.kekGeneration, 2));
	check(quota?.reservationsCommitted === 1, 'one rewrap');
	await db
		.update(quotas)
		.set({ reservationsCommitted: 268435455 })
		.where(eq(quotas.kekGeneration, 2));
	await apply('rewrap', { expectedGen: 1, kid });
	const exhausted = receipt.parse(await call('rewrap', { opId: next(), expectedGen: 1, kid }));
	check(exhausted.reason === 'KekQuotaExhausted', 'quota limit');
	const [last] = await db.select().from(quotas).where(eq(quotas.kekGeneration, 2));
	check(last?.reservationsCommitted === 268435456, 'no quota overspend');
	return history;
}

export async function signedFixtureCalls({
	getCustody,
	database,
	pqCrypto,
	platform,
}: {
	getCustody: () => SignInSigningKeyCustody;
	database: ScenarioContext['old'];
	pqCrypto: ScenarioContext['pqCrypto'];
	platform: Pick<SignInPlatform, 'clock' | 'ids' | 'log'>;
}): Promise<(action: string, payload: Record<string, unknown>) => Promise<unknown>> {
	const privateKey = await pqCrypto.importMlDsa65Seed(new Uint8Array(32).fill(70));
	const pin = {
		keyId: id(71),
		publicKeyB64url: encodeSigningBytes(await pqCrypto.deriveMlDsa65PublicKey(privateKey)),
	};
	return async function call(action: string, payload: Record<string, unknown>): Promise<unknown> {
		const issuedAtMs = platform.clock.now();
		const body = {
			opId: payload.opId ?? platform.ids.nextId(),
			domain: 'sign-in',
			environment: 'fixture',
			targetId: getCustody().expectedDbIdentity,
			action,
			payloadSha512: await requestDigest(pqCrypto, payload),
			issuedAtMs,
			expiresAtMs: issuedAtMs + 120000,
			signerKeyId: pin.keyId,
		};
		const transcript =
			'switchboard/recovery-auth/v1\0' + JSON.stringify(body, Object.keys(body).toSorted());
		const auth = {
			...body,
			signatureB64url: encodeSigningBytes(
				await pqCrypto.signMlDsa65(privateKey, new TextEncoder().encode(transcript)),
			),
		};
		return dispatchSigningRecovery(
			{
				signingKeys: getCustody(),
				openFreshPrimaryDatabase: database.openDatabase,
				pqCrypto,
				platform,
				recoveryOperatorPublicKeys: [pin],
				reSign: async () => {
					throw new Error('Central is offline');
				},
			},
			{ action, payload, auth },
		);
	};
}
