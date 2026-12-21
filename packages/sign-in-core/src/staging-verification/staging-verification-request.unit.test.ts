import { expect, it } from 'vitest';

import { parseStagingVerificationSecret } from '#sign-in-core/contracts/staging-verification-secret';
import {
	decideStagingVerificationRequest,
	stagingVerificationOffering,
	stagingVerificationOwnerSessionPath,
} from '#sign-in-core/staging-verification/staging-verification-request';

const secret = 'test-staging-secret-'.repeat(2);
const issuer = 'http://localhost:9000';

function unexpectedCryptoOperation(): never {
	throw new Error('Unexpected crypto operation');
}

function stagingRequest(): Request {
	return new Request(issuer + stagingVerificationOwnerSessionPath, {
		method: 'POST',
		headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
		body: '{}',
	});
}

it('checks the full staging bearer against the cached SHA-512 digest', async (): Promise<void> => {
	const offering = stagingVerificationOffering({
		configuration: { issuer, stagingVerificationEntry: { kind: 'enabled' } },
		crypto,
		authSecret: 'separate-auth-secret',
		secret: parseStagingVerificationSecret(secret),
	});
	if (offering.kind !== 'offered') throw new Error('Expected loopback offering');
	const expected = new Uint8Array(
		await crypto.subtle.digest('SHA-512', new TextEncoder().encode(secret)),
	);
	expect(await offering.expectedSecretDigest()).toEqual(expected);
	expect(
		await decideStagingVerificationRequest({
			request: stagingRequest(),
			crypto,
			expectedSecretDigest: offering.expectedSecretDigest,
		}),
	).toEqual({ kind: 'admitted' });
	await Promise.all(
		[
			expected.with(0, (expected[0] ?? 0) ^ 1),
			expected.with(63, (expected[63] ?? 0) ^ 1),
			expected.slice(0, 32),
			new Uint8Array([...expected, 0]),
		].map(async (digest: Uint8Array): Promise<void> => {
			const incoming = stagingRequest();
			expect(
				await decideStagingVerificationRequest({
					request: incoming,
					crypto,
					expectedSecretDigest: async () => digest,
				}),
			).toEqual({ kind: 'refused', refusal: { kind: 'credential-refused' } });
			expect(incoming.bodyUsed).toBe(false);
		}),
	);
});

it('refuses even matching digests when both have the wrong length', async (): Promise<void> => {
	const short = new Uint8Array(32);

	const decision = await decideStagingVerificationRequest({
		request: stagingRequest(),
		crypto: {
			subtle: {
				digest: async () => short.buffer,
				generateKey: unexpectedCryptoOperation,
				sign: unexpectedCryptoOperation,
				exportKey: unexpectedCryptoOperation,
				importKey: unexpectedCryptoOperation,
			},
		},
		expectedSecretDigest: async () => short,
	});
	expect(decision).toEqual({ kind: 'refused', refusal: { kind: 'credential-refused' } });
});
