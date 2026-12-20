import {
	createVaultAdminOperatorTokenVerifier,
	vaultAdminActions,
	type VaultAdminExpectedScope,
	vaultAdminOperatorTokenClaimsSchema,
} from '@agent-collaboration/tool-access/contracts';
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { expect, it } from 'vitest';

import {
	admitVaultAdminOperatorCaller,
	decideVaultAdminOperatorClaims,
	vaultAdminOperatorMintRequestSchema,
} from '#sign-in-core/better-auth/vault-admin-operator-issuer';
import { epochMillisecondsSchema } from '#sign-in-core/contracts/sign-in-platform';
import type { SecondFactorConfirmation } from '#sign-in-core/second-factors/second-factor-step-up';

const issuer = 'https://auth.example.invalid';
const audience = 'https://vault-ops.example.invalid';
const sub = '019f0000-0000-7000-8000-00000000d241';
const sid = '019f0000-0000-7000-8000-00000000d240';
const jti = '019f0000-0000-7000-8000-00000000d243';

const settings = { testCases: 200, derandomize: true, database: hegel.Database.disabled };

it('admits exactly the generated policy and verifies every admitted signed scope', async (): Promise<void> => {
	const { privateKey, publicKey } = await generateKeyPair('ML-DSA-65');
	const key = {
		...(await exportJWK(publicKey)),
		kid: '01940000-0000-7000-8000-000000000001',
		use: 'sig',
		alg: 'ML-DSA-65',
	};
	const verified = new Set<string>();
	await hegel.testAsync(async (trial) => {
		const action = trial.draw(generators.sampledFrom(vaultAdminActions));
		const organizationId = trial.draw(
			generators.sampledFrom([
				'019f0000-0000-7000-8000-00000000d242',
				'019f0000-0000-7000-8000-00000000d243',
			]),
		);
		const scope: VaultAdminExpectedScope =
			action === 'can_retire_root' ? { action } : { action, organizationId };
		const request = vaultAdminOperatorMintRequestSchema.parse({ sid, sub, audience, ...scope });
		const isAllowedPerson = trial.draw(generators.booleans());
		const isAllowedAudience = trial.draw(generators.booleans());
		const sessionStatus = trial.draw(
			generators.sampledFrom(['live', 'expired', 'revoked'] as const),
		);
		const method = trial.draw(generators.sampledFrom(['app', 'passkey', 'recoveryCode'] as const));
		const kind = trial.draw(
			generators.sampledFrom(['confirmed', 'unconfirmed', 'missing'] as const),
		);
		const nowMs = trial.draw(
			generators.integers({ minValue: 1_890_000_000_000, maxValue: 1_900_000_000_000 }),
		);
		const age = trial.draw(
			generators.oneOf(
				generators.sampledFrom([-1, 0, 1, 59_999, 60_000, 60_001]),
				generators.integers({ minValue: -1000, maxValue: 301_000 }),
			),
		);
		const accessTokenSeconds = trial.draw(generators.integers({ minValue: 1, maxValue: 600 }));
		const at = epochMillisecondsSchema.parse(nowMs - age);
		const factorConfirmation: SecondFactorConfirmation | null =
			kind === 'missing' ? null : kind === 'confirmed' ? { kind, at, method } : { kind };
		const mutation = action !== 'inspect' && action !== 'can_retire_root';
		const expected =
			isAllowedPerson &&
			isAllowedAudience &&
			sessionStatus === 'live' &&
			(!mutation || (kind === 'confirmed' && method === 'passkey' && age >= 0 && age <= 60_000));
		const verifier = createVaultAdminOperatorTokenVerifier({
			issuer,
			audience,
			allowedPersonIds: [sub],
			now: () => nowMs,
			jwksUrl: new URL('/api/auth/jwks', issuer),
			jwksFetch: async () =>
				Response.json({ key_set_order: { restore_epoch: 0, generation: 1 }, keys: [key] }),
		});
		// Pair each generated combination with a live, allowed control so rare successes cannot disappear.
		async function verifyCase(control: boolean): Promise<void> {
			const admission = admitVaultAdminOperatorCaller(
				{
					allowedPersonIds: [control || isAllowedPerson ? sub : sid],
					allowedAudiences: [control || isAllowedAudience ? audience : issuer],
				},
				request,
			);
			const stamp = control
				? epochMillisecondsSchema.parse(nowMs - Math.min(60_000, Math.max(0, age)))
				: at;
			const decision = admission.ok
				? decideVaultAdminOperatorClaims({
						issuer,
						request,
						accessTokenSeconds,
						sessionStatus: control ? 'live' : sessionStatus,
						nowMs,
						jti,
						factorConfirmation: control
							? { kind: 'confirmed', method: 'passkey', at: stamp }
							: factorConfirmation,
					})
				: admission;
			expect(decision.ok).toBe(control || expected);
			if (!decision.ok) return;
			const claims = vaultAdminOperatorTokenClaimsSchema.parse(decision.claims);
			const iat = Math.floor(nowMs / 1000);
			const secondFactorAt = Math.floor(stamp / 1000);
			expect(claims.iat).toBe(iat);
			expect(claims.exp - iat).toBeGreaterThanOrEqual(1);
			expect(claims.exp - iat).toBeLessThanOrEqual(300);
			expect(claims.exp).toBe(
				Math.min(iat + accessTokenSeconds, iat + 300, mutation ? secondFactorAt + 300 : iat + 300),
			);
			expect(claims.second_factor_at).toBe(mutation ? secondFactorAt : undefined);
			expect(claims.second_factor_method).toBe(mutation ? 'passkey' : undefined);
			const token = await new SignJWT(claims)
				.setProtectedHeader({ alg: 'ML-DSA-65', typ: 'at+jwt', kid: key.kid })
				.sign(privateKey);
			expect((await verifier.verify(token, scope)).kind).toBe('verified');
			verified.add(action);
		}
		await verifyCase(false);
		await verifyCase(true);
	}, settings);
	expect(verified).toEqual(new Set(vaultAdminActions));
});
