import { createPersonTokenVerifier } from '@agent-collaboration/tool-access/contracts';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

import { createManagementVerifierCache } from '#worker-host/worker-bindings/management-verifier-cache';

const bindings = {
	SIGN_IN_ISSUER: 'https://issuer.example.test',
	MANAGEMENT_AUDIENCE: 'https://portal.example.test/management',
	SIGN_IN_JWKS_URL: 'https://issuer.example.test/jwks',
};

describe('management verifier cache', () => {
	it('reuses identical tuples, separates each field and evicts the oldest of eight entries', () => {
		const created: ReturnType<typeof createPersonTokenVerifier>[] = [];
		const verifierFor = createManagementVerifierCache({
			createVerifier: () => {
				const verifier: ReturnType<typeof createPersonTokenVerifier> = {
					verify: async () => ({ kind: 'refused', reason: 'malformed' }),
				};
				created.push(verifier);
				return verifier;
			},
		});
		const first = verifierFor(bindings);
		expect(verifierFor({ ...bindings })).toBe(first);
		for (const changed of [
			{ SIGN_IN_ISSUER: 'https://other.example.test' },
			{ MANAGEMENT_AUDIENCE: 'other-audience' },
			{ SIGN_IN_JWKS_URL: 'https://issuer.example.test/other-jwks' },
		])
			expect(verifierFor({ ...bindings, ...changed })).not.toBe(first);
		for (let index = 0; index < 4; index += 1)
			verifierFor({ ...bindings, MANAGEMENT_AUDIENCE: `audience-${index}` });
		expect(created).toHaveLength(8);
		expect(verifierFor(bindings)).toBe(first);
		const second = verifierFor({ ...bindings, SIGN_IN_ISSUER: 'https://other.example.test' });
		verifierFor({ ...bindings, MANAGEMENT_AUDIENCE: 'ninth-audience' });
		expect(verifierFor({ ...bindings, SIGN_IN_ISSUER: 'https://other.example.test' })).toBe(second);
		expect(verifierFor(bindings)).not.toBe(first);
		expect(created).toHaveLength(10);
	});

	it('validates every binding before cache lookup or construction', () => {
		let constructed = 0;
		const verifierFor = createManagementVerifierCache({
			createVerifier: (configuration) => {
				constructed += 1;
				return createPersonTokenVerifier(configuration);
			},
		});
		const first = verifierFor(bindings);
		for (const invalid of [
			{ SIGN_IN_ISSUER: 'invalid' },
			{ MANAGEMENT_AUDIENCE: '' },
			{ SIGN_IN_JWKS_URL: 'invalid' },
		])
			expect(() => verifierFor({ ...bindings, ...invalid })).toThrow();
		expect(constructed).toBe(1);
		expect(verifierFor(bindings)).toBe(first);
		for (const maxEntries of [0, -1, 0.5, Infinity])
			expect(() =>
				createManagementVerifierCache({ createVerifier: createPersonTokenVerifier, maxEntries }),
			).toThrow();
	});

	it('verifies two signed person tokens with one real JOSE JWKS fetch', async () => {
		const keyPair = await generateKeyPair('ML-DSA-65');
		const jwks = {
			key_set_order: { restore_epoch: 0, generation: 1 },
			keys: [
				{
					use: 'sig',
					...(await exportJWK(keyPair.publicKey)),
					kid: '01940000-0000-7000-8000-000000000004',
					alg: 'ML-DSA-65',
				},
			],
		};
		const nowSeconds = 1_800_000_000;
		let fetchCount = 0;
		const verifierFor = createManagementVerifierCache({
			createVerifier: (configuration) =>
				createPersonTokenVerifier({
					...configuration,
					now: () => nowSeconds * 1000,
					jwksFetch: async () => {
						fetchCount += 1;
						return Response.json(jwks);
					},
				}),
		});
		await ['first-person-token', 'second-person-token'].reduce<Promise<void>>(
			async (previous, tokenId) => {
				await previous;
				const token = await new SignJWT({
					iss: bindings.SIGN_IN_ISSUER,
					sub: 'fixture-person',
					aud: bindings.MANAGEMENT_AUDIENCE,
					exp: nowSeconds + 300,
					iat: nowSeconds,
					scope: 'tool-portal:management',
					client_id: 'fixture-cli',
					azp: 'fixture-cli',
					sid: 'fixture-session',
					jti: tokenId,
				})
					.setProtectedHeader({
						alg: 'ML-DSA-65',
						kid: '01940000-0000-7000-8000-000000000004',
						typ: 'at+jwt',
					})
					.sign(keyPair.privateKey);
				expect(await verifierFor(bindings).verify(token)).toMatchObject({
					kind: 'verified',
					proof: { subject: 'fixture-person' },
					freshness: { kind: 'signature' },
				});
			},
			Promise.resolve(),
		);
		expect(fetchCount).toBe(1);
	});
});
