import {
	createOrganizationStampStore,
	runtimeSlotsSchema,
	signInKekDualSlotState,
	signInKekRotationOperations,
	signInKekGenerationReservations,
	organization,
	organizationIdSchema,
	signInSigningKeys,
	signInSigningKeyState,
	validateAkpJwksDocument,
} from '@agent-collaboration/sign-in-core';
import { eq } from 'drizzle-orm';
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import { expect, it } from 'vitest';
import { z } from 'zod';

import {
	signingAdmin,
	type SigningHarness,
} from '#sign-in-test-support/signing-keys/admin-harness';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { mintedToken, mintWebToken } from '#sign-in-test-support/test-fixtures/direct-person-link';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { signInConfirmedPeopleBrowser } from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();
const next = (): string => controlledSignInIds.nextId();
const committed = z.object({ kind: z.literal('committed'), result: z.object({ kid: z.uuidv7() }) });
async function publication(
	host: SigningHarness,
): Promise<ReturnType<typeof validateAkpJwksDocument>> {
	const response = await host.auth('/api/auth/jwks');
	expect(response.status).toBe(200);
	return validateAkpJwksDocument(await response.json());
}
async function sealTwice(call: () => Promise<unknown>): Promise<string> {
	const { result } = committed.parse(await call());
	expect(await call()).toEqual({ kind: 'acknowledged-prior', result });
	return result.kid;
}

it('V11 publishes ordered ML-DSA-65 keys through OAuth discovery with OIDC disabled', async () => {
	const host = await startLocalAuthHarness();
	try {
		const discovery = await host.auth('/.well-known/oauth-authorization-server');
		expect(discovery.status).toBe(200);
		expect(await discovery.json()).toMatchObject({
			jwks_uri: new URL('/api/auth/jwks', host.issuer).href,
		});
		const document = await publication(host);
		expect(document.key_set_order).toEqual({ restore_epoch: 0, generation: 1 });
		expect(document.keys).toEqual([expect.objectContaining({ kty: 'AKP', alg: 'ML-DSA-65' })]);
		expect((await host.auth('/.well-known/openid-configuration')).status).toBe(404);
		expect((await host.auth('/api/auth/.well-known/openid-configuration')).status).toBe(404);
	} finally {
		await host.close();
	}
});

it('V11 and V13 replay sealed operations and recover a fenced snapshot under a new identity', async () => {
	const original = await startLocalAuthHarness({
		turnstileSecret: 'published-test',
		uninitializedSigningKeys: true,
	});
	try {
		const admin = signingAdmin(original);
		const genesis = { opId: next() };
		expect((await original.auth('/api/auth/jwks')).status).toBe(503);
		const kid = await sealTwice(() => admin.initializeEmptyStore(genesis));
		const rewrap = { opId: next(), kid, expectedGen: 1 };
		expect(await sealTwice(() => admin.rewrap(rewrap))).toBe(kid);
		expect(await admin.rewrap({ ...rewrap, kid: next() })).toEqual({ kind: 'operation-id-reused' });
		const stage = { opId: next(), expectedGen: 1 };
		expect(await admin.stage({ ...stage, ...genesis })).toEqual({ kind: 'operation-id-reused' });
		await sealTwice(() => admin.stage(stage));
		expect(await admin.stage({ ...stage, expectedGen: 2 })).toEqual({
			kind: 'operation-id-reused',
		});
		const before = await publication(original);
		expect(before.keys).toHaveLength(2);
		const keys = await original.database.select().from(signInSigningKeys);
		const state = await original.database.select().from(signInSigningKeyState);
		expect(keys).toHaveLength(2);
		expect(await admin.fenceOldDatabase({ opId: next(), expectedGen: 2 })).toMatchObject({
			kind: 'committed',
		});
		expect((await original.auth('/api/auth/jwks')).status).toBe(503);
		expect(await admin.revoke({ opId: next(), expectedGen: 2, kid })).toMatchObject({
			kind: 'guard-rejected',
		});
		const restoredId = next();
		const restored = await startLocalAuthHarness({
			turnstileSecret: 'published-test',
			uninitializedSigningKeys: true,
			signingDbIdentity: restoredId,
		});
		try {
			await restored.database.insert(signInSigningKeyState).values(state);
			await restored.database.insert(signInSigningKeys).values(keys);
			const recovery = signingAdmin(restored, restoredId);
			const [ledger] = await original.database.select().from(signInKekDualSlotState);
			if (!ledger) throw new Error('Missing ledger');
			await restored.database.insert(signInKekDualSlotState).values(ledger);
			await restored.database
				.insert(signInKekRotationOperations)
				.values(await original.database.select().from(signInKekRotationOperations));
			await restored.database
				.insert(signInKekGenerationReservations)
				.values(await original.database.select().from(signInKekGenerationReservations));
			expect(
				await recovery.transition({
					kind: 'enterRecoveryFence',
					opId: next(),
					predecessorOperationId: ledger.operationId,
					externalRecoveryEpoch: 1,
					slotLossAssessment: { kind: 'restore' },
					runtimeSlotProbeProof: runtimeSlotsSchema.parse(await recovery.runtimeSlotIdentity()),
				}),
			).toMatchObject({ kind: 'committed' });
			const issue = (): Promise<Response> =>
				restored.auth('/__auth-proof/organization-statement', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ organizationId: next() }),
				});
			expect((await issue()).status).toBe(503);
			expect((await restored.auth('/api/auth/jwks')).status).toBe(503);
			const begin = {
				opId: next(),
				expectedGen: 2,
				attestedOldRestoreEpoch: before.key_set_order.restore_epoch,
			};
			const stagedKid = await sealTwice(() => recovery.beginRecovery(begin));
			expect(await recovery.beginRecovery({ ...begin, attestedOldRestoreEpoch: 10 })).toEqual({
				kind: 'operation-id-reused',
			});
			expect(await recovery.beginRecovery({ ...begin, opId: next() })).toEqual({
				kind: 'already-staged',
				kid: stagedKid,
			});
			expect((await issue()).status).toBe(503);
			const staged = await publication(restored);
			expect(staged.keys.map((key) => key.kid)).toEqual([stagedKid]);
			expect(staged.key_set_order.restore_epoch).toBeGreaterThan(
				before.key_set_order.restore_epoch,
			);
			expect(await recovery.completeRecovery({ opId: next(), expectedGen: 3, stagedKid })).toEqual({
				kind: 'committed',
				result: { kid: stagedKid },
			});
			expect((await publication(restored)).key_set_order).toEqual({
				restore_epoch: 1,
				generation: 4,
			});
			const issued = await issue();
			expect(issued.status).toBe(200);
			const { statement } = z.object({ statement: z.string() }).parse(await issued.json());
			expect(decodeProtectedHeader(statement)).toMatchObject({ alg: 'ML-DSA-65', kid: stagedKid });
			expect(await recovery.status()).toMatchObject({ state: { lifecycleMode: 'normal' } });
			expect(
				(await restored.database.select().from(signInSigningKeys))
					.map((key) => key.slot)
					.toSorted(),
			).toEqual(['active', 'revoked', 'revoked']);
			expect(await admin.status()).toMatchObject({ state: { lifecycleMode: 'fenced' } });
		} finally {
			await restored.close();
		}
	} finally {
		await original.close();
	}
});

it('V12 re-signs a ready organization before the old statement expires', async () => {
	const host = await startLocalAuthHarness();
	try {
		const admin = signingAdmin(host);
		host.centralProvisioning.replyWith('provisioned');
		await signInConfirmedPeopleBrowser({ harness: host, email: 'owner@example.invalid' });
		const organizationId = organizationIdSchema.parse(await ensureLocalOwnerOrganization(host));
		await host.settleDeferredWork();
		const { token } = mintedToken(
			await mintWebToken({ issuer: host.issuer, organizationId, cookie: host.cookie() }),
		);
		const kid = z.uuidv7().parse(decodeProtectedHeader(token).kid);
		const [org] = await host.database
			.select()
			.from(organization)
			.where(eq(organization.id, organizationId));
		if (!org) throw new Error('Expected a provisioned organization');
		expect(org.fleetState).toBe('ready');
		expect(org.fleetStampSigningKeyId).toBe(kid);
		const stage = committed.parse(await admin.stage({ opId: next(), expectedGen: 1 }));
		const stagedKid = stage.result.kid;
		expect(await admin.activate({ opId: next(), expectedGen: 2, stagedKid })).toMatchObject({
			kind: 'committed',
		});
		expect(await admin.reSignOrganizationsForKeyChange()).toMatchObject({
			kind: 'complete',
			organizations: [{ organizationId, kind: 'current-key' }],
		});
		const replacement = host.centralProvisioning.sends.at(-1);
		if (!replacement) throw new Error('Expected a replacement statement');
		const published = await publication(host);
		const verified = await jwtVerify(
			replacement.organizationStatement,
			createLocalJWKSet({ keys: [...published.keys] }),
			{
				algorithms: ['ML-DSA-65'],
				issuer: host.issuer,
				typ: 'fleet-organization-stamp+jwt',
				currentDate: new Date(host.currentHostClockMs()),
			},
		);
		expect(verified.protectedHeader.kid).toBe(stagedKid);
		expect(verified.payload).toMatchObject({
			organization_id: organizationId,
			replaces: org.fleetStampDigest,
		});
		const [grace] = await host.database
			.select()
			.from(signInSigningKeys)
			.where(eq(signInSigningKeys.kid, kid));
		if (!grace) throw new Error('Missing grace key');
		expect(grace.maxOtherExpEpochSeconds).toBe(decodeJwt(token).exp);
		const retire = { opId: next(), kid, expectedGen: 3 };
		expect(await admin.retire(retire)).toMatchObject({ kind: 'guard-rejected' });
		const milliseconds = (grace.maxOtherExpEpochSeconds + 30) * 1000;
		expect(grace.maxStatementExpEpochSeconds).toBeGreaterThan(milliseconds / 1000 + 119 * 86400);
		expect(
			(
				await host.auth('/__auth-proof/set-clock', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ milliseconds }),
				})
			).status,
		).toBe(200);
		expect(await admin.retire(retire)).toMatchObject({ kind: 'committed' });
		expect((await publication(host)).keys.map((key) => key.kid)).toEqual([stagedKid]);
	} finally {
		await host.close();
	}
});
it('V12 serializes retirement against statement advancement and refuses retired claims', async () => {
	const host = await startLocalAuthHarness();
	try {
		const admin = signingAdmin(host);
		const kid = z.uuidv7().parse((await publication(host)).keys[0]?.kid);
		const organizationId = organizationIdSchema.parse(next());
		const milliseconds = controlledSignInClock.now();
		const expires = Math.floor(milliseconds / 1000) + 10368000;
		await host.database
			.update(signInSigningKeys)
			.set({ maxStatementExpEpochSeconds: expires })
			.where(eq(signInSigningKeys.kid, kid));
		const stagedKid = committed.parse(await admin.stage({ opId: next(), expectedGen: 1 })).result
			.kid;
		expect(await admin.activate({ opId: next(), expectedGen: 2, stagedKid })).toMatchObject({
			kind: 'committed',
		});
		const retire = { opId: next(), expectedGen: 3, kid };
		await host.database.insert(organization).values({
			id: organizationId,
			name: 'Retirement fixture',
			slug: 'retire',
			createdAt: new Date(milliseconds),
			fleetStampExpiresAt: expires,
		});
		const ready = { fleetState: 'ready', fleetStampSent: null, fleetStampSigningKeyId: stagedKid };
		async function hold(patch: Partial<typeof organization.$inferInsert>): Promise<void> {
			await host.database
				.update(organization)
				.set({ ...ready, ...patch })
				.where(eq(organization.id, organizationId));
			const held = z.object({ kind: z.string() }).parse(await admin.retire(retire));
			expect(held.kind).toBe('guard-rejected');
		}
		await hold({ fleetState: 'settingUp', fleetStampSigningKeyId: kid });
		await hold({ fleetStampSent: 'in-flight' });
		await hold({ fleetStampSigningKeyId: null, fleetStampSent: 'unconfirmed' });
		await hold({ fleetStampSigningKeyId: kid });
		await host.database.update(organization).set(ready).where(eq(organization.id, organizationId));
		expect(await admin.retire(retire)).toMatchObject({ kind: 'committed' });
		const [retired] = await host.database
			.select()
			.from(signInSigningKeys)
			.where(eq(signInSigningKeys.kid, kid));
		expect(retired?.statementReSignVerifiedAt).toBe(milliseconds);
		const stamps = createOrganizationStampStore(() => host.database);
		const claimed = await stamps.claimSentStamp({
			organizationId,
			statement: 'late',
			signingKeyId: kid,
		});
		expect(claimed).toEqual({ kind: 'available', value: false });
		expect(await admin.revoke({ opId: next(), expectedGen: 4, kid: stagedKid })).toMatchObject({
			kind: 'committed',
		});
		expect(
			await stamps.claimSentStamp({ organizationId, statement: 'late', signingKeyId: stagedKid }),
		).toEqual({ kind: 'available', value: false });
	} finally {
		await host.close();
	}
});
