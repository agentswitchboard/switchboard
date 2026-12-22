import { calculateJwkThumbprint, compactVerify, decodeProtectedHeader, importJWK } from 'jose';
import { expect, it } from 'vitest';

import {
	createPersonProofKey,
	bindPersonProofCrypto,
	personProofKeyThumbprint,
	importPersonProofKeyFromSeedBytes,
	signTokenEndpointProof,
} from '#sign-in-core/person-link/person-proof-key';

const proofCrypto = bindPersonProofCrypto(globalThis.crypto);
const htu = 'https://sign-in.example.invalid/api/auth/oauth2/token';
const requestId = '019a3dce-2000-7000-8000-000000000009';

it('signs a token-endpoint proof: header {typ, alg, jwk}, claims {jti, htm, htu, iat}', async (): Promise<void> => {
	// Arrange
	const key = await createPersonProofKey(proofCrypto);
	// Act
	const proof = await signTokenEndpointProof(proofCrypto, {
		key,
		htu,
		requestId,
		issuedAtSeconds: 2_208_988_800,
	});
	// Assert: an independent JOSE library verifies it with the public key alone.
	const verified = await compactVerify(proof, await importJWK(key.publicJwk, 'ML-DSA-65'));
	expect(decodeProtectedHeader(proof)).toEqual({
		typ: 'dpop+jwt',
		alg: 'ML-DSA-65',
		jwk: key.publicJwk,
	});
	expect(JSON.parse(new TextDecoder().decode(verified.payload))).toEqual({
		jti: requestId,
		htm: 'POST',
		htu,
		iat: 2_208_988_800,
	});
});

it('the thumbprint is RFC 7638 and every key is distinct and unexportable', async (): Promise<void> => {
	const first = await createPersonProofKey(proofCrypto);
	const second = await createPersonProofKey(proofCrypto);
	await expect(personProofKeyThumbprint(proofCrypto, first)).resolves.toBe(
		await calculateJwkThumbprint(first.publicJwk, 'sha256'),
	);
	expect(await personProofKeyThumbprint(proofCrypto, first)).not.toBe(
		await personProofKeyThumbprint(proofCrypto, second),
	);
	// The private half stays inside WebCrypto: it cannot be exported to be logged or stored.
	expect(first.privateKey.extractable).toBe(false);
	await expect(globalThis.crypto.subtle.exportKey('jwk', first.privateKey)).rejects.toThrow();
});

it('matches the cross-language seed vector and verifies with only the derived public key', async () => {
	const seed = new Uint8Array(32).fill(7);
	const key = await importPersonProofKeyFromSeedBytes(proofCrypto, seed);
	expect(key.privateKey.extractable).toBe(false);
	expect(Object.keys(key.publicJwk)).toEqual(['alg', 'kty', 'pub']);
	expect(key.publicJwk.pub).toHaveLength(2603);
	expect(Buffer.from(key.publicJwk.pub, 'base64url')).toHaveLength(1952);
	expect(await personProofKeyThumbprint(proofCrypto, key)).toBe(
		'e6Z96eT_vmFBoPYfx8wJ1B6r6stkERsYhS4iadvZec4',
	);
	const proof = await signTokenEndpointProof(proofCrypto, {
		key,
		htu,
		requestId,
		issuedAtSeconds: 1,
	});
	expect(Buffer.from(proof.split('.')[2] ?? '', 'base64url')).toHaveLength(3309);
	await expect(
		compactVerify(proof, await importJWK(key.publicJwk, 'ML-DSA-65')),
	).resolves.toBeDefined();
	for (const size of [31, 33])
		await expect(
			importPersonProofKeyFromSeedBytes(proofCrypto, new Uint8Array(size)),
		).rejects.toThrow('32-byte');
});

it('clears ephemeral seed bytes on success and import failure', async () => {
	const seed = new Uint8Array(32).fill(7);
	const crypto = { ...proofCrypto, randomBytes: () => seed };
	await createPersonProofKey(crypto);
	expect(seed).toEqual(new Uint8Array(32));
	seed.fill(7);
	await expect(
		createPersonProofKey({
			...crypto,
			importMlDsa65Seed: async () => {
				throw new Error('failed');
			},
		}),
	).rejects.toThrow('failed');
	expect(seed).toEqual(new Uint8Array(32));
});

it('explains the required runtime before trying to use an older WebCrypto', () => {
	expect(() =>
		bindPersonProofCrypto({
			subtle: { digest: (algorithm, data) => globalThis.crypto.subtle.digest(algorithm, data) },
			getRandomValues: (bytes) => bytes,
		}),
	).toThrow(
		'Switchboard Owner CLI requires Node.js >=24.7.0 with WebCrypto ML-DSA-65 support (subtle.getPublicKey).',
	);
});
