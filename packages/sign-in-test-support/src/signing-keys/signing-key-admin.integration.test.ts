import { organization, signInSigningKeys } from '@agent-collaboration/sign-in-core';
import {
	dispatchSigningRecovery,
	createOrganizationKeyChangeResign,
	createSignInSigningKeyAdmin,
	createSignInSigningServices,
	createSwitchboardJwtPlugin,
	type SignInHttpConfiguration,
} from '@agent-collaboration/sign-in-core/better-auth';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createFirstPartyWebFixture } from '#sign-in-test-support/core-tests/first-party-web-fixture';
import {
	operatorPins,
	signRecoveryCall,
} from '#sign-in-test-support/signing-keys/recovery-operator';
import { fixtureId } from '#sign-in-test-support/signing-keys/signing-fixtures';

type Admin = ReturnType<typeof createSignInSigningKeyAdmin>;
type Call = (admin: Admin) => Promise<unknown>;
async function concurrentRetry(
	configuration: SignInHttpConfiguration,
	call: Call,
): Promise<string> {
	const admin = createSignInSigningKeyAdmin(configuration);
	const read = configuration.signingKeys.readOperation.bind(configuration.signingKeys);
	const paused = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const spy = vi
		.spyOn(configuration.signingKeys, 'readOperation')
		.mockImplementationOnce(async (id) => {
			const prior = await read(id);
			paused.resolve();
			await release.promise;
			return prior;
		});
	const delayed = call(admin);
	try {
		await paused.promise;
		const winner = z
			.object({ kind: z.literal('committed'), result: z.object({ kid: z.uuidv7() }) })
			.parse(await call(admin));
		if (winner.kind !== 'committed' || !('kid' in winner.result))
			throw new Error('Concurrent request did not commit');
		const after = await admin.status();
		release.resolve();
		expect(await delayed).toEqual({ kind: 'acknowledged-prior', result: winner.result });
		expect(await admin.status()).toEqual(after);
		return winner.result.kid;
	} finally {
		release.resolve();
		spy.mockRestore();
	}
}
it('V11 returns the winning receipt after both seal attempts observed no operation', async () => {
	const fixture = await createFirstPartyWebFixture({ uninitializedSigningKeys: true });
	try {
		const original = fixture.configuration;
		const kid = await concurrentRetry(original, (admin) =>
			admin.initializeEmptyStore({ opId: fixtureId(20) }),
		);
		await concurrentRetry(original, (admin) =>
			admin.rewrap({ opId: fixtureId(21), expectedGen: 1, kid }),
		);
		await concurrentRetry(original, (admin) =>
			admin.stage({ opId: fixtureId(22), expectedGen: 1 }),
		);
		const admin = createSignInSigningKeyAdmin(original);
		expect((await admin.fenceOldDatabase({ opId: fixtureId(23), expectedGen: 2 })).kind).toBe(
			'committed',
		);
		const restored = {
			...original,
			...createSignInSigningServices({ ...original, expectedDbIdentity: fixtureId(26) }),
		};
		const store = restored.signingKeys.kekStore;
		const ledger = await store.readDualSlotState();
		if (ledger.phase === 'uninitialized') throw new Error('Missing ledger');
		expect(
			(
				await store.transition({
					kind: 'enterRecoveryFence',
					opId: fixtureId(27),
					predecessorOperationId: ledger.operationId,
					externalRecoveryEpoch: 1,
					slotLossAssessment: { kind: 'restore' },
					runtimeSlotProbeProof: await store.runtimeSlotIdentity(),
				})
			).kind,
		).toBe('committed');
		const action = 'beginRecovery';
		const payload = { opId: fixtureId(24), expectedGen: 2, attestedOldRestoreEpoch: 0 };
		const auth = signRecoveryCall({
			action,
			payload,
			targetId: fixtureId(26),
			now: restored.platform.clock.now(),
		});
		await concurrentRetry(restored, () =>
			dispatchSigningRecovery(
				{
					...restored,
					recoveryOperatorPublicKeys: operatorPins,
					reSign: createOrganizationKeyChangeResign(restored),
				},
				{ auth, action, payload },
			),
		);
	} finally {
		fixture.close();
	}
});

it('V11 rejects signing overrides and preserves the requested TTL on the injected clock', async () => {
	const fixture = await createFirstPartyWebFixture();
	try {
		const { configuration, signingKeys, tokenSigner, platform, isWorkspaceResourceAudience } =
			fixture.configuration;
		const plugin = createSwitchboardJwtPlugin({
			configuration,
			custody: signingKeys,
			signer: tokenSigner,
			clock: platform.clock,
			isWorkspaceResourceAudience,
		});
		const claims = {
			iss: configuration.issuer,
			aud: 'https://app.example.invalid',
			sub: fixture.sub,
			sid: fixture.sid,
			iat: 1,
			exp: 181,
			scope: 'web:session',
			client_id: 'app-web',
			azp: 'app-web',
			jti: fixtureId(51),
		};
		const header = { typ: 'at+jwt' };
		const sign = plugin.options.jwt.sign;
		const signed = await sign(claims, header);
		const iat = Math.floor(platform.clock.now() / 1000);
		expect(await tokenSigner.verifyToken({ profile: 'web-session', token: signed })).toMatchObject({
			ok: true,
			claims: { ...claims, iat, exp: iat + 180 },
		});
		await expect(sign(claims, header, { signingAlgorithm: 'EdDSA' })).rejects.toThrow();
		await expect(sign(claims, header, { signingKeyId: fixtureId(50) })).rejects.toThrow();
		await expect(sign(claims, { ...header, kid: fixtureId(50) })).rejects.toThrow();
		await expect(sign(claims, { ...header, alg: 'EdDSA' })).rejects.toThrow();
		await expect(sign(claims, { typ: 'JWT' })).rejects.toThrow();
		await expect(sign({ ...claims, aud: 'unknown' }, header)).rejects.toThrow();
	} finally {
		fixture.close();
	}
});

it.each(['app', 'recoveryCode', 'passkey'])(
	'V11 signs management confirmation %s with its canonical method',
	async (method) => {
		const fixture = await createFirstPartyWebFixture();
		try {
			const { tokenSigner, platform, configuration } = fixture.configuration;
			const iat = Math.floor(platform.clock.now() / 1000);
			const claims = {
				sub: fixture.sub,
				sid: fixture.sid,
				iss: configuration.issuer,
				aud: configuration.managementAudience,
				iat,
				exp: iat + 300,
				client_id: 'owner',
				azp: 'owner',
				scope: 'tool-portal:management',
				jti: fixtureId(80),
				organization_id: configuration.organizationIds[0],
				second_factor_at: iat - 5,
				second_factor_method: method,
			};
			const profile = 'management-access';
			const result = await tokenSigner.signToken({ profile, claims });
			if (!result.ok) throw new Error(result.reason);
			expect(await tokenSigner.verifyToken({ profile, token: result.token })).toMatchObject({
				ok: true,
				claims,
			});
			expect(
				await tokenSigner.signToken({
					profile,
					claims: { ...claims, second_factor_at: undefined },
				}),
			).toEqual({ ok: false, reason: 'invalid-claims' });
			expect(await tokenSigner.signToken({ profile, claims: { ...claims, scope: '' } })).toEqual({
				ok: false,
				reason: 'invalid-claims',
			});
		} finally {
			fixture.close();
		}
	},
);

it('uses the stored grace watermark and ignores an earlier caller value', async () => {
	const fixture = await createFirstPartyWebFixture();
	try {
		const { configuration, database } = fixture;
		const admin = createSignInSigningKeyAdmin(configuration);
		const grace = (await admin.status()).keys.find((row) => row.slot === 'active');
		if (!grace) throw new Error('Expected active signer');
		const now = Math.floor(configuration.platform.clock.now() / 1000);
		const stage = await admin.stage({ opId: fixtureId(310), expectedGen: 1 });
		if (stage.kind !== 'committed' || !('kid' in stage.result))
			throw new Error('Expected staged signer');
		expect(
			(await admin.activate({ opId: fixtureId(311), expectedGen: 2, stagedKid: stage.result.kid }))
				.kind,
		).toBe('committed');
		await database
			.update(organization)
			.set({ fleetState: 'settingUp', fleetStampSigningKeyId: grace.kid });
		const setExpiry = async (exp: number): Promise<void> => {
			await database
				.update(signInSigningKeys)
				.set({ maxStatementExpEpochSeconds: exp })
				.where(eq(signInSigningKeys.kid, grace.kid));
		};
		await setExpiry(now - 29);
		expect(
			await admin.reSignOrganizationsForKeyChange({ retiredKeyMaxStatementExpEpochSeconds: 0 }),
		).toMatchObject({ kind: 'unfinished', organizations: [{ kind: 'unfinished' }] });
		await setExpiry(now - 30);
		expect(await admin.reSignOrganizationsForKeyChange()).toMatchObject({
			kind: 'complete',
			organizations: [{ kind: 'statement-expired' }],
		});
	} finally {
		fixture.close();
	}
});
