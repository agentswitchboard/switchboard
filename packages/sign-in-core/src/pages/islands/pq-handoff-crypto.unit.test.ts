import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { expect, it, vi } from 'vitest';

import {
	buildAeadKeyInfoV2,
	buildChallengeTranscriptV2,
	buildDeviceCodeTranscriptV2,
	buildEnvelopeAadV2,
	decodeStrictBase64,
	deriveAeadKeyBytesV2,
	deriveMachineSigningKid,
	encodeInt64Be,
	encryptAeadV2,
	sealOnboardingSecretForChallengeV2,
	verifySignedDeviceCodeChallengeV2,
	verifySealedHandoffChallenge,
	type SealedMachineHandoffChallengeV2,
	type SignedDeviceCodeChallengeV2,
	type PqHandoffCryptoPorts,
	type PqHandoffFailureReason,
} from './pq-handoff-crypto';

// Frozen Router vectors from 61ca0f6a2c73, onboarding_handoff_test.rs,
// transcript_hkdf_and_aead_match_independent_v2_vector. Repeated base64 pairs are literal runs.
const publicKeyVectorB64 = [
	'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',
	'b+ZNNwyIN7DLTVPsA8bPN2JX1MQ=',
].join('');

const deviceCodeVectorB64 = [
	'c3dpdGNoYm9hcmQub25ib2FyZGluZy5kZXZpY2UtY29kZS52MgACAAAAJDAxOGYwMDExLTIyMzMtNzQ0NC04NTU1LTY2',
	'Nzc4ODk5YWFiYgAAACQwMThmMDAxMS0yMjMzLTc0NDQtODU1NS02Njc3ODg5OWFhYmMAAAAGY2xhdWRlAAAAL21sZHNh',
	'NjUtc2hhNTEyLTAyZWZhYjg5NTgxYzBlNGEwYjk4MzlmMmY2N2U2NDkwAAAAHmh0dHBzOi8vZXhhbXBsZS5pbnZhbGlk',
	'L2RldmljZQAAAAlDT0RFLTEyMzQAAAAIAAABi8/laAA=',
].join('');

const keyInfoVectorB64 = [
	'c3dpdGNoYm9hcmQub25ib2FyZGluZy5hZWFkLWtleS52MgACAAAAL01MLUtFTS03NjgrTUwtRFNBLTY1K0hLREYtU0hB',
	'NTEyK0FFUy0yNTYtR0NNLXYyAAAAJDAxOGYwMDExLTIyMzMtNzQ0NC04NTU1LTY2Nzc4ODk5YWFiYgAAACQwMThmMDAx',
	'MS0yMjMzLTc0NDQtODU1NS02Njc3ODg5OWFhYmMAAAAGY2xhdWRlAAAEQC',
	'Ii'.repeat(725),
].join('');

const setupVector = {
	method: 'setup_token',
	authorizationUri: null,
	transcriptBytes: 1448,
	transcript: [
		'c3dpdGNoYm9hcmQub25ib2FyZGluZy5jaGFsbGVuZ2UudjIAAgAAAC9NTC1LRU0tNzY4K01MLURTQS02NStIS0RGLVNIQTUx',
		'MitBRVMtMjU2LUdDTS12MgAAACQwMThmMDAxMS0yMjMzLTc0NDQtODU1NS02Njc3ODg5OWFhYmIAAAAkMDE4ZjAwMTEtMjIz',
		'My03NDQ0LTg1NTUtNjY3Nzg4OTlhYWJjAAAABmNsYXVkZQAAAC9tbGRzYTY1LXNoYTUxMi0wMmVmYWI4OTU4MWMwZTRhMGI5',
		'ODM5ZjJmNjdlNjQ5MAAAAAtzZXR1cF90b2tlbgAAAAAAAAAIAAABi8/laAAAAASg',
		'ER'.repeat(789),
		'E=',
	].join(''),
	salt: 'u4kA/cVhglb7ruKWQW6JtKSK+kzq0rWutYfWnrpiyVbm5lMJY986oKQhBdAhOfrt/7aMTpQFRctgkDj7qG8+qw==',
	aadBytes: 2543,
	aad: [
		'c3dpdGNoYm9hcmQub25ib2FyZGluZy5lbnZlbG9wZS1hYWQudjIAAgAAAC9NTC1LRU0tNzY4K01MLURTQS02NStIS0RGLVNI',
		'QTUxMitBRVMtMjU2LUdDTS12MgAAACQwMThmMDAxMS0yMjMzLTc0NDQtODU1NS02Njc3ODg5OWFhYmIAAAAkMDE4ZjAwMTEt',
		'MjIzMy03NDQ0LTg1NTUtNjY3Nzg4OTlhYWJjAAAABmNsYXVkZQAAAC9tbGRzYTY1LXNoYTUxMi0wMmVmYWI4OTU4MWMwZTRh',
		'MGI5ODM5ZjJmNjdlNjQ5MAAAAAtzZXR1cF90b2tlbgAAAAAAAAAIAAABi8/laAAAAASg',
		'ER'.repeat(789),
		'EAAARA',
		'Ii'.repeat(725),
		'I=',
	].join(''),
	key: 'xqpbQMxFCbvp9KgRkL4BfrFRb0yDa5vTdGyUxMWS2EA=',
	sealed: 'PvbDiZxVPxw7dgUwArxDWi8YUpjP6Q==',
} as const;
const pasteVector = {
	method: 'browser_code_paste',
	authorizationUri:
		'https://sign-in.example/oauth/authorize?response_type=code&code_challenge=dmVjdG9y&code_challenge_method=S256&state=vector',
	transcriptBytes: 1577,
	transcript: [
		'c3dpdGNoYm9hcmQub25ib2FyZGluZy5jaGFsbGVuZ2UudjIAAgAAAC9NTC1LRU0tNzY4K01MLURTQS02NStIS0RGLVNIQTUx',
		'MitBRVMtMjU2LUdDTS12MgAAACQwMThmMDAxMS0yMjMzLTc0NDQtODU1NS02Njc3ODg5OWFhYmIAAAAkMDE4ZjAwMTEtMjIz',
		'My03NDQ0LTg1NTUtNjY3Nzg4OTlhYWJjAAAABmNsYXVkZQAAAC9tbGRzYTY1LXNoYTUxMi0wMmVmYWI4OTU4MWMwZTRhMGI5',
		'ODM5ZjJmNjdlNjQ5MAAAABJicm93c2VyX2NvZGVfcGFzdGUAAAB6aHR0cHM6Ly9zaWduLWluLmV4YW1wbGUvb2F1dGgvYXV0',
		'aG9yaXplP3Jlc3BvbnNlX3R5cGU9Y29kZSZjb2RlX2NoYWxsZW5nZT1kbVZqZEc5eSZjb2RlX2NoYWxsZW5nZV9tZXRob2Q9',
		'UzI1NiZzdGF0ZT12ZWN0b3IAAAAIAAABi8/laAAAAASg',
		'ER'.repeat(789),
		'E=',
	].join(''),
	salt: 'P90u0hS5pswWsKJEvSJeV6nKMYxcYgIlmBITomKT2kvFcge+6DwuOvJn4zxp4tZDNYyAl3Oh7Uy90onHPBwZNw==',
	aadBytes: 2672,
	aad: [
		'c3dpdGNoYm9hcmQub25ib2FyZGluZy5lbnZlbG9wZS1hYWQudjIAAgAAAC9NTC1LRU0tNzY4K01MLURTQS02NStIS0RGLVNI',
		'QTUxMitBRVMtMjU2LUdDTS12MgAAACQwMThmMDAxMS0yMjMzLTc0NDQtODU1NS02Njc3ODg5OWFhYmIAAAAkMDE4ZjAwMTEt',
		'MjIzMy03NDQ0LTg1NTUtNjY3Nzg4OTlhYWJjAAAABmNsYXVkZQAAAC9tbGRzYTY1LXNoYTUxMi0wMmVmYWI4OTU4MWMwZTRh',
		'MGI5ODM5ZjJmNjdlNjQ5MAAAABJicm93c2VyX2NvZGVfcGFzdGUAAAB6aHR0cHM6Ly9zaWduLWluLmV4YW1wbGUvb2F1dGgv',
		'YXV0aG9yaXplP3Jlc3BvbnNlX3R5cGU9Y29kZSZjb2RlX2NoYWxsZW5nZT1kbVZqZEc5eSZjb2RlX2NoYWxsZW5nZV9tZXRo',
		'b2Q9UzI1NiZzdGF0ZT12ZWN0b3IAAAAIAAABi8/laAAAAASg',
		'ER'.repeat(789),
		'EAAARA',
		'Ii'.repeat(725),
		'I=',
	].join(''),
	key: 'mP8L8Lu9NS+0hrBvESLKj2zl5lXsxuEMSQ5iV/GvsZg=',
	sealed: 'aLCDkOzcUtZTVP+CTuKEASbXyc9JMw==',
} as const;

const subtle = globalThis.crypto.subtle;
const utf8 = new TextEncoder();
const identity = {
	ceremonyId: '018f0011-2233-7444-8555-66778899aabb',
	machineId: '018f0011-2233-7444-8555-66778899aabc',
	harness: 'claude',
	kid: 'mldsa65-sha512-02efab89581c0e4a0b9839f2f67e6490',
	expiresAtMs: 1_700_000_000_000,
} as const;
const handoff = {
	...identity,
	method: 'setup_token',
	authorizationUri: null,
	algorithm: 'ML-KEM-768+ML-DSA-65+HKDF-SHA512+AES-256-GCM-v2',
} as const;
const device = {
	...identity,
	verificationUri: 'https://example.invalid/device',
	userCode: 'CODE-1234',
};
const expected = {
	pinnedMachinePublicKeyB64: publicKeyVectorB64,
	expectedMachineId: identity.machineId,
	expectedCeremonyId: identity.ceremonyId,
	expectedHarness: identity.harness,
	nowMs: identity.expiresAtMs - 1,
};
const machine = ml_dsa65.keygen(new Uint8Array(32).fill(7));
const vectorEk = new Uint8Array(1184).fill(17);
const vectorCiphertext = new Uint8Array(1088).fill(34);
type Encapsulation = ReturnType<NonNullable<PqHandoffCryptoPorts['encapsulate']>>;
type SealInput = Parameters<typeof sealOnboardingSecretForChallengeV2>[0];

function base64(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes));
}
function decode(value: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(value), (char: string): number => char.charCodeAt(0));
}

it('matches the frozen ML-DSA-65 public key and machine signing identifier', async (): Promise<void> => {
	expect(base64(machine.publicKey)).toBe(publicKeyVectorB64);
	expect(await deriveMachineSigningKid(machine.publicKey, subtle)).toBe(identity.kid);
});
it('matches the unchanged Rust device code transcript', (): void => {
	const deviceCode = buildDeviceCodeTranscriptV2(device);
	expect(deviceCode).toHaveLength(239);
	expect(base64(deviceCode)).toBe(deviceCodeVectorB64);
});

it.each([setupVector, pasteVector])(
	'matches the Rust v2 transcript, HKDF, AAD and ciphertext for $method',
	async (vector): Promise<void> => {
		const context = {
			...handoff,
			method: vector.method,
			authorizationUri: vector.authorizationUri,
		};
		const challengeTranscript = buildChallengeTranscriptV2(context, vectorEk);
		const keyInfo = buildAeadKeyInfoV2(context, vectorCiphertext);
		const aad = buildEnvelopeAadV2(context, vectorEk, vectorCiphertext);
		expect(challengeTranscript).toHaveLength(vector.transcriptBytes);
		expect(base64(challengeTranscript)).toBe(vector.transcript);
		expect(keyInfo).toHaveLength(1269);
		expect(base64(keyInfo)).toBe(keyInfoVectorB64);
		expect(aad).toHaveLength(vector.aadBytes);
		expect(base64(aad)).toBe(vector.aad);
		expect(base64(new Uint8Array(await subtle.digest('SHA-512', challengeTranscript)))).toBe(
			vector.salt,
		);
		const keyBytes = await deriveAeadKeyBytesV2({
			subtle,
			sharedSecret: new Uint8Array(32).fill(51),
			challengeTranscript,
			keyInfo,
		});
		expect(base64(keyBytes)).toBe(vector.key);
		const ciphertext = await encryptAeadV2({
			subtle,
			keyBytes,
			nonce: new Uint8Array(12).fill(68),
			aad,
			plaintext: utf8.encode('vector'),
		});
		expect(base64(ciphertext)).toBe(vector.sealed);
	},
);

function signedChallenge(
	ek: Uint8Array,
	signingKey: Uint8Array = machine.secretKey,
	kid: string = identity.kid,
): SealedMachineHandoffChallengeV2 {
	const context = { ...handoff, kid };
	return {
		...context,
		ephemeralMlKem768EkB64: base64(ek),
		mlDsa65SignatureB64: base64(ml_dsa65.sign(buildChallengeTranscriptV2(context, ek), signingKey)),
	};
}

it('seals the Rust vector through the public port and wipes the shared secret', async (): Promise<void> => {
	const sharedSecret = new Uint8Array(32).fill(51);
	const ports: PqHandoffCryptoPorts = {
		subtle,
		getRandomValues: <T extends ArrayBufferView>(array: T): T => {
			new Uint8Array(array.buffer, array.byteOffset, array.byteLength).fill(68);
			return array;
		},
		encapsulate: (ek: Uint8Array): Encapsulation => {
			expect(ek).toEqual(vectorEk);
			return { cipherText: vectorCiphertext, sharedSecret };
		},
	};
	const result = await sealOnboardingSecretForChallengeV2({
		...expected,
		challenge: signedChallenge(vectorEk),
		secret: 'vector',
		ports,
	});
	expect(result).toEqual({
		ok: true,
		envelope: {
			ceremonyId: identity.ceremonyId,
			algorithm: handoff.algorithm,
			kemCiphertextB64: base64(vectorCiphertext),
			nonceB64: 'RERERERERERERERE',
			aeadCiphertextB64: setupVector.sealed,
		},
	});
	expect(sharedSecret).toEqual(new Uint8Array(32));
});

it('matches native Web Crypto HKDF-SHA512 where the host supports the info length', async (): Promise<void> => {
	const sharedSecret = new Uint8Array(32).fill(51);
	const challengeTranscript = decode(setupVector.transcript);
	const keyInfo = utf8.encode('short info for native HKDF comparison');
	const ikm = await subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveBits']);
	const native = await subtle.deriveBits(
		{
			name: 'HKDF',
			hash: 'SHA-512',
			salt: await subtle.digest('SHA-512', challengeTranscript),
			info: keyInfo,
		},
		ikm,
		256,
	);
	expect(
		await deriveAeadKeyBytesV2({ subtle, sharedSecret, challengeTranscript, keyInfo }),
	).toEqual(new Uint8Array(native));
});

it('opens a real handoff with fresh ML-DSA and ML-KEM keys at the UTF-8 byte limit', async (): Promise<void> => {
	const signing = ml_dsa65.keygen();
	const kem = ml_kem768.keygen();
	const kid = await deriveMachineSigningKid(signing.publicKey, subtle);
	const challenge = signedChallenge(kem.publicKey, signing.secretKey, kid);
	const secret = 'π'.repeat(32768);
	const result = await sealOnboardingSecretForChallengeV2({
		...expected,
		challenge,
		pinnedMachinePublicKeyB64: base64(signing.publicKey),
		secret,
	});
	if (!result.ok) throw Error(result.reason);
	const { envelope } = result;
	const ciphertext = decode(envelope.kemCiphertextB64);
	const sharedSecret = ml_kem768.decapsulate(ciphertext, kem.secretKey);
	const keyBytes = await deriveAeadKeyBytesV2({
		subtle,
		sharedSecret,
		challengeTranscript: buildChallengeTranscriptV2(challenge, kem.publicKey),
		keyInfo: buildAeadKeyInfoV2(challenge, ciphertext),
	});
	const key = await subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
	const decrypted = await subtle.decrypt(
		{
			name: 'AES-GCM',
			iv: decode(envelope.nonceB64),
			additionalData: buildEnvelopeAadV2(challenge, kem.publicKey, ciphertext),
			tagLength: 128,
		},
		key,
		decode(envelope.aeadCiphertextB64),
	);
	expect(new TextDecoder('utf-8', { fatal: true }).decode(decrypted)).toBe(secret);
});

function signDevice(): SignedDeviceCodeChallengeV2 {
	return {
		...device,
		mlDsa65SignatureB64: base64(ml_dsa65.sign(decode(deviceCodeVectorB64), machine.secretKey)),
	};
}
const corruptSignature = base64(new Uint8Array(3309));
it('verifies an independently encoded signed device code', async (): Promise<void> => {
	expect(await verifySignedDeviceCodeChallengeV2({ ...expected, challenge: signDevice() })).toEqual(
		{ ok: true, kid: identity.kid },
	);
});
it.each([
	[{ ceremonyId: 'another' }, 'ceremony-mismatch'],
	[{ machineId: 'another' }, 'machine-mismatch'],
	[{ harness: 'grok' }, 'harness-mismatch'],
	[{ kid: 'another' }, 'kid-mismatch'],
	[{ verificationUri: 'https://example.invalid/changed' }, 'invalid-signature'],
	[{ userCode: 'OTHER' }, 'invalid-signature'],
	[{ expiresAtMs: identity.expiresAtMs + 1 }, 'invalid-signature'],
	[{ expiresAtMs: Number.MAX_SAFE_INTEGER + 1 }, 'invalid-timestamp'],
	[{ mlDsa65SignatureB64: corruptSignature }, 'invalid-signature'],
	[{ mlDsa65SignatureB64: 'AA==' }, 'invalid-signature'],
] as const)(
	'refuses device code change %#',
	async (
		change: Partial<SignedDeviceCodeChallengeV2>,
		reason: PqHandoffFailureReason,
	): Promise<void> => {
		expect(
			await verifySignedDeviceCodeChallengeV2({
				...expected,
				challenge: { ...signDevice(), ...change },
			}),
		).toEqual({ ok: false, reason });
	},
);

it.each([identity.expiresAtMs, identity.expiresAtMs + 1])(
	'refuses both paths at and after expiry %i',
	async (nowMs: number): Promise<void> => {
		const refusal = { ok: false, reason: 'ceremony-expired' };
		expect(
			await verifySignedDeviceCodeChallengeV2({ ...expected, nowMs, challenge: signDevice() }),
		).toEqual(refusal);
		expect(
			await sealOnboardingSecretForChallengeV2({
				...expected,
				nowMs,
				challenge: signedChallenge(vectorEk),
				secret: 'sample',
			}),
		).toEqual(refusal);
	},
);
it.each([
	[{ expectedMachineId: 'another' }, 'machine-mismatch'],
	[{ expectedHarness: 'cursor' }, 'harness-mismatch'],
	[{ expectedCeremonyId: 'another' }, 'ceremony-mismatch'],
	[{ pinnedMachinePublicKeyB64: 'AA==' }, 'invalid-key'],
	[{ pinnedMachinePublicKeyB64: publicKeyVectorB64 + '\n' }, 'invalid-key'],
	[{ nowMs: NaN }, 'invalid-timestamp'],
	[{ secret: '' }, 'invalid-secret'],
	[{ secret: '\ud800' }, 'invalid-secret'],
	[{ secret: 'π'.repeat(32768) + 'x' }, 'invalid-secret'],
] as const)(
	'rejects bad caller input %# before encapsulation',
	async (change: Partial<SealInput>, reason: PqHandoffFailureReason): Promise<void> => {
		const encapsulate = vi.fn(ml_kem768.encapsulate);
		const result = await sealOnboardingSecretForChallengeV2({
			...expected,
			challenge: signedChallenge(vectorEk),
			secret: 'sample',
			...change,
			ports: { encapsulate },
		});
		expect(result).toEqual({ ok: false, reason });
		expect(encapsulate).not.toHaveBeenCalled();
	},
);

it.each([
	[{ algorithm: handoff.algorithm.replace('-v2', '-v1') }, 'unsupported-algorithm'],
	[{ kid: 'another' }, 'kid-mismatch'],
	[{ ephemeralMlKem768EkB64: base64(new Uint8Array(1184)) }, 'invalid-signature'],
	[{ ephemeralMlKem768EkB64: 'AQ==' }, 'invalid-key'],
	[{ method: 'native_api_key' }, 'invalid-signature'],
	[{ authorizationUri: 'https://example.test/' }, 'invalid-challenge'],
	[{ expiresAtMs: identity.expiresAtMs + 1 }, 'invalid-signature'],
	[{ expiresAtMs: 0 }, 'invalid-timestamp'],
	[{ mlDsa65SignatureB64: corruptSignature }, 'invalid-signature'],
] as const)(
	'rejects changed handoff field %# before encapsulation',
	async (
		change: Partial<SealedMachineHandoffChallengeV2>,
		reason: PqHandoffFailureReason,
	): Promise<void> => {
		const encapsulate = vi.fn(ml_kem768.encapsulate);
		const result = await sealOnboardingSecretForChallengeV2({
			...expected,
			challenge: { ...signedChallenge(vectorEk), ...change },
			secret: 'sample',
			ports: { encapsulate },
		});
		expect(result).toEqual({ ok: false, reason });
		expect(encapsulate).not.toHaveBeenCalled();
	},
);
it('authenticates the exact browser sign-in address before sealing', async (): Promise<void> => {
	const context = {
		...handoff,
		method: 'browser_code_paste',
		authorizationUri: 'https://Sign-In.example:443/auth?state=%2f',
	} as const;
	const challenge = {
		...context,
		ephemeralMlKem768EkB64: base64(vectorEk),
		mlDsa65SignatureB64: base64(
			ml_dsa65.sign(buildChallengeTranscriptV2(context, vectorEk), machine.secretKey),
		),
	};
	const verify = (
		authorizationUri: string | null,
	): ReturnType<typeof verifySealedHandoffChallenge> =>
		verifySealedHandoffChallenge({ ...expected, challenge: { ...challenge, authorizationUri } });
	expect(await verify(context.authorizationUri)).toEqual({ ok: true, kid: identity.kid });
	const invalidSignature = { ok: false, reason: 'invalid-signature' };
	expect(await verify('https://other.example/auth?state=%2f')).toEqual(invalidSignature);
	expect(await verify('https://sign-in.example/auth?state=%2f')).toEqual(invalidSignature);
	const invalidChallenge = { ok: false, reason: 'invalid-challenge' };
	expect(await verify(null)).toEqual(invalidChallenge);
	expect(await verify('')).toEqual(invalidChallenge);
});

it('rejects a foreign signature even when the claimed kid matches the pin', async (): Promise<void> => {
	const challenge = signedChallenge(vectorEk, ml_dsa65.keygen().secretKey);
	expect(
		await sealOnboardingSecretForChallengeV2({ ...expected, challenge, secret: 'sample' }),
	).toEqual({ ok: false, reason: 'invalid-signature' });
});
it('wipes the shared secret on failed encryption setup without disclosing provider errors', async (): Promise<void> => {
	const sharedSecret = new Uint8Array(32).fill(7);
	const ports: PqHandoffCryptoPorts = {
		encapsulate: (): Encapsulation => ({ cipherText: vectorCiphertext, sharedSecret }),
		getRandomValues: (): never => {
			throw Error('provider detail');
		},
	};
	expect(
		await sealOnboardingSecretForChallengeV2({
			...expected,
			challenge: signedChallenge(vectorEk),
			secret: 'sample',
			ports,
		}),
	).toEqual({ ok: false, reason: 'crypto-unavailable' });
	expect(sharedSecret).toEqual(new Uint8Array(32));
});

it.each([false, true])(
	'wipes the actual AES input buffer after encryption (failure=%s)',
	async (fail: boolean): Promise<void> => {
		const encryption = vi.spyOn(subtle, 'encrypt');
		try {
			if (fail) encryption.mockRejectedValueOnce(new Error('encryption failed'));
			const kem = ml_kem768.keygen();
			const result = await sealOnboardingSecretForChallengeV2({
				...expected,
				challenge: signedChallenge(kem.publicKey),
				secret: 'π',
				ports: { subtle },
			});
			if (fail) expect(result).toEqual({ ok: false, reason: 'crypto-unavailable' });
			else expect(result.ok).toBe(true);
			expect(encryption).toHaveBeenCalledTimes(1);
			expect(encryption.mock.calls[0]?.[2]).toEqual(Uint8Array.of(0, 0));
		} finally {
			encryption.mockRestore();
		}
	},
);

it('rejects noncanonical and oversized base64 and unsafe expiry encodings', (): void => {
	expect(decodeStrictBase64('AQ==', 1)).toEqual(Uint8Array.of(1));
	for (const value of ['A Q==', 'AQ==\n', 'AQ', 'AQ=', 'AR==', 'AQ===', '_A==', 'AQA=', '!!!='])
		expect(() => decodeStrictBase64(value, 1)).toThrow();
	for (const value of [0, -1, 1.2, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
		expect(() => encodeInt64Be(value)).toThrow();
	expect(encodeInt64Be(Number.MAX_SAFE_INTEGER)).toEqual(
		Uint8Array.of(0, 31, 255, 255, 255, 255, 255, 255),
	);
});
