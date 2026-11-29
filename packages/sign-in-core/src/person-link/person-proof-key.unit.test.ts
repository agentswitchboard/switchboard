import { calculateJwkThumbprint, compactVerify, decodeProtectedHeader, importJWK } from 'jose';
import { expect, it } from 'vitest';

import {
	createPersonProofKey,
	exportPersonProofPrivateJwk,
	personProofKeyThumbprint,
	importPersonProofKey,
	signTokenEndpointProof,
} from '#sign-in-core/person-link/person-proof-key';

const htu = 'https://sign-in.example.invalid/api/auth/oauth2/token';
const requestId = '019a3dce-2000-7000-8000-000000000009';

it('signs a token-endpoint proof: header {typ, alg, jwk}, claims {jti, htm, htu, iat}', async (): Promise<void> => {
	// Arrange
	const key = await createPersonProofKey(globalThis.crypto);
	// Act
	const proof = await signTokenEndpointProof(globalThis.crypto, {
		key,
		htu,
		requestId,
		issuedAtSeconds: 2_208_988_800,
	});
	// Assert: an independent JOSE library verifies it with the public key alone.
	const verified = await compactVerify(proof, await importJWK(key.publicJwk, 'ES256'));
	expect(decodeProtectedHeader(proof)).toEqual({
		typ: 'dpop+jwt',
		alg: 'ES256',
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
	const first = await createPersonProofKey(globalThis.crypto);
	const second = await createPersonProofKey(globalThis.crypto);
	await expect(personProofKeyThumbprint(globalThis.crypto, first)).resolves.toBe(
		await calculateJwkThumbprint(first.publicJwk, 'sha256'),
	);
	expect(await personProofKeyThumbprint(globalThis.crypto, first)).not.toBe(
		await personProofKeyThumbprint(globalThis.crypto, second),
	);
	// The private half stays inside WebCrypto: it cannot be exported to be logged or stored.
	expect(first.privateKey.extractable).toBe(false);
	await expect(globalThis.crypto.subtle.exportKey('jwk', first.privateKey)).rejects.toThrow();
});

it('an extractable key round-trips through its private JWK and signs as the same key', async (): Promise<void> => {
	// Arrange
	const original = await createPersonProofKey(globalThis.crypto, { extractable: true });
	// Act
	const privateJwk = await exportPersonProofPrivateJwk(globalThis.crypto, original);
	const restored = await importPersonProofKey(globalThis.crypto, privateJwk);
	const proof = await signTokenEndpointProof(globalThis.crypto, {
		key: restored,
		htu,
		requestId,
		issuedAtSeconds: 1,
	});
	// Assert: the same public key verifies it, and the restored key itself is not exportable.
	await expect(
		compactVerify(proof, await importJWK(original.publicJwk, 'ES256')),
	).resolves.toBeDefined();
	expect(restored.publicJwk).toEqual(original.publicJwk);
	expect(await personProofKeyThumbprint(globalThis.crypto, restored)).toBe(
		await personProofKeyThumbprint(globalThis.crypto, original),
	);
	expect(restored.privateKey.extractable).toBe(false);
	expect(decodeProtectedHeader(proof).jwk).toEqual(original.publicJwk);
	expect(Object.keys(privateJwk).toSorted()).toEqual(
		expect.arrayContaining(['crv', 'd', 'kty', 'x', 'y']),
	);
});

it('an import is non-extractable by default and extractable only when asked, for the Keychain store to save it again', async (): Promise<void> => {
	const privateJwk = await exportPersonProofPrivateJwk(
		globalThis.crypto,
		await createPersonProofKey(globalThis.crypto, { extractable: true }),
	);
	const signingOnly = await importPersonProofKey(globalThis.crypto, privateJwk);
	const rePersistable = await importPersonProofKey(globalThis.crypto, privateJwk, {
		extractable: true,
	});
	expect(signingOnly.privateKey.extractable).toBe(false);
	expect(rePersistable.privateKey.extractable).toBe(true);
	await expect(exportPersonProofPrivateJwk(globalThis.crypto, rePersistable)).resolves.toEqual(
		privateJwk,
	);
});
