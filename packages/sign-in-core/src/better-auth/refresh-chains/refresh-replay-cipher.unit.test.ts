import { symmetricEncrypt } from 'better-auth/crypto';
import { expect, it } from 'vitest';

import {
	decryptRefreshReplay,
	encryptRefreshReplay,
} from '#sign-in-core/better-auth/refresh-chains/refresh-replay-cipher';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import {
	serializeRefreshReplay,
	type RefreshReplayEnvelope,
} from '#sign-in-core/refresh-chains/refresh-chain-store';
import { decodeSigningBytes, encodeSigningBytes } from '#sign-in-core/signing-keys/pq-crypto-port';

const { crypto } = globalThis;
const secret = 'test-only-replay-secret-'.repeat(2);
const id = uuid7Schema.parse('019a3dce-2000-7000-8000-000000000001');
const envelopes = {
	machine: {
		kind: 'machine',
		chainId: id,
		successorId: id,
		refreshToken: 'fixture-machine-successor',
		organizationId: id,
		enrollmentId: id,
	},
	'person-cli': {
		kind: 'person-cli',
		chainId: id,
		successorId: id,
		refreshToken: 'fixture-person-successor',
		organizationId: id,
		dpopJkt: 'fixture-thumbprint',
	},
} as const satisfies Record<RefreshReplayEnvelope['kind'], RefreshReplayEnvelope>;
const holderKinds = ['machine', 'person-cli'] as const;

it.each(holderKinds)('opens what it sealed for a %s, and seals it anew each time', async (kind) => {
	const envelope = envelopes[kind];

	const first = await encryptRefreshReplay(crypto, secret, envelope);
	const second = await encryptRefreshReplay(crypto, secret, envelope);

	expect(first).toMatch(/^v1:[A-Za-z0-9_-]+$/u);
	expect(second).not.toBe(first);
	for (const stored of [first, second])
		expect(await decryptRefreshReplay(crypto, secret, stored, kind)).toBe(
			serializeRefreshReplay(envelope),
		);
});

it('seals with AES-256-GCM under an HKDF-SHA-512 key, as a reader built apart from it opens', async () => {
	// Arrange: the stored format written out again from the design, sharing only base64url.
	const text = new TextEncoder();
	const context = 'switchboard/sign-in/refresh-replay/v1';
	const base = await crypto.subtle.importKey('raw', text.encode(secret), 'HKDF', false, [
		'deriveBits',
	]);
	const keyBits = await crypto.subtle.deriveBits(
		{
			name: 'HKDF',
			hash: 'SHA-512',
			salt: text.encode(context),
			info: text.encode('aes-256-gcm'),
		},
		base,
		256,
	);
	const key = await crypto.subtle.importKey('raw', keyBits, 'AES-GCM', false, ['decrypt']);
	const stored = await encryptRefreshReplay(crypto, secret, envelopes['person-cli']);
	const bytes = decodeSigningBytes(stored.slice('v1:'.length));

	const opened = await crypto.subtle.decrypt(
		{
			name: 'AES-GCM',
			iv: bytes.slice(0, 12),
			additionalData: text.encode(context + ':person-cli'),
			tagLength: 128,
		},
		key,
		bytes.slice(12),
	);

	expect(new TextDecoder().decode(opened)).toBe(serializeRefreshReplay(envelopes['person-cli']));
});

it.each(holderKinds)(
	'refuses a %s record under another secret or with any part changed',
	async (kind) => {
		const stored = await encryptRefreshReplay(crypto, secret, envelopes[kind]);
		const bytes = decodeSigningBytes(stored.slice('v1:'.length));
		// One flipped bit in the IV, in the sealed text and in the tag.
		const changed = [0, 12, bytes.length - 1].map((position) => {
			const copy = bytes.slice();
			copy[position] = (copy[position] ?? 0) ^ 1;
			return 'v1:' + encodeSigningBytes(copy);
		});
		const truncated = 'v1:' + encodeSigningBytes(bytes.slice(0, 27));

		await expect(decryptRefreshReplay(crypto, secret + 'x', stored, kind)).rejects.toThrow();
		for (const refused of [...changed, truncated, 'v1:', 'v1:not base64url'])
			await expect(decryptRefreshReplay(crypto, secret, refused, kind)).rejects.toThrow();
	},
);

it.each([
	['machine', 'person-cli'],
	['person-cli', 'machine'],
] as const)('refuses a %s record offered as a %s record', async (sealedFor, openedAs) => {
	const stored = await encryptRefreshReplay(crypto, secret, envelopes[sealedFor]);

	await expect(decryptRefreshReplay(crypto, secret, stored, openedAs)).rejects.toThrow();
});

it('opens a record the last release sealed for a machine, and never for a person', async () => {
	const data = JSON.stringify({ refreshToken: 'fixture-released-successor' });
	const released = await symmetricEncrypt({ key: secret, data });

	expect(released.startsWith('v1:')).toBe(false);
	expect(await decryptRefreshReplay(crypto, secret, released, 'machine')).toBe(data);
	await expect(decryptRefreshReplay(crypto, secret, released, 'person-cli')).rejects.toThrow(
		'Unsupported person CLI replay ciphertext format',
	);
});
