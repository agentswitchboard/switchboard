import { describe, expect, it } from 'vitest';

import { decodeUtf8, encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';
import {
	computeKekVerifierV1,
	openVaultEnvelopeV1,
	packVaultEnvelopeV1,
	rewrapVaultEnvelopeV1,
	sealVaultEnvelopeV1,
	unpackVaultEnvelopeV1,
	verifyKekVerifierV1,
	type VaultEnvelopeBinding,
} from '#tool-vault-core/vault-envelope-crypto';
import { deriveOrganizationWrappingKey } from '#tool-vault-core/vault-kek-ring';
import {
	accountLinear,
	orgA,
	orgB,
	syntheticKek,
	syntheticKeyRing,
} from '#tool-vault-core/vault-store-test-fixture';

const binding: VaultEnvelopeBinding = {
	orgId: orgA,
	rowId: accountLinear,
	rowGeneration: 3,
	rowVersion: 1,
};
const secret = encodeUtf8('{"accessToken":"linear-secret"}');

async function sealedForOrgA(): Promise<Uint8Array> {
	return await sealVaultEnvelopeV1({ keyRing: syntheticKeyRing(1), binding, plaintext: secret });
}

describe('packed v1 envelope', () => {
	it('round-trips under the same org, row, generation, version and key ring', async () => {
		// Act
		const opened = await openVaultEnvelopeV1({
			keyRing: syntheticKeyRing(1),
			binding,
			envelopeBytes: await sealedForOrgA(),
		});

		// Assert
		expect(opened.ok && decodeUtf8(opened.plaintext)).toBe('{"accessToken":"linear-secret"}');
	});

	it('refuses Org A ciphertext opened as Org B even with the identical key ring', async () => {
		// Act
		const opened = await openVaultEnvelopeV1({
			keyRing: syntheticKeyRing(1),
			binding: { ...binding, orgId: orgB },
			envelopeBytes: await sealedForOrgA(),
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'authentication_failed' });
	});

	it.each([
		['row id', { rowId: '01900000-0000-7000-8000-00000000acc2' }],
		['account generation', { rowGeneration: 4 }],
		['credential version', { rowVersion: 2 }],
	] as const)('refuses an envelope moved to another %s (AAD binding)', async (_label, change) => {
		// Act
		const opened = await openVaultEnvelopeV1({
			keyRing: syntheticKeyRing(1),
			binding: { ...binding, ...change },
			envelopeBytes: await sealedForOrgA(),
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'authentication_failed' });
	});

	it.each([
		['wrap iv', 'wrapIv'],
		['wrapped DEK tag', 'wrappedDek'],
		['data iv', 'dataIv'],
		['ciphertext tag', 'ciphertext'],
	] as const)('refuses a single flipped bit in the %s', async (_label, field) => {
		// Arrange
		const unpacked = unpackVaultEnvelopeV1(await sealedForOrgA());
		if (unpacked === null) throw new Error('fixture envelope did not unpack');
		const tampered = new Uint8Array(unpacked[field]);
		tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0x01;

		// Act
		const opened = await openVaultEnvelopeV1({
			keyRing: syntheticKeyRing(1),
			binding,
			envelopeBytes: packVaultEnvelopeV1({ ...unpacked, [field]: tampered }),
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'authentication_failed' });
	});

	it('refuses a ring whose key for the envelope generation has different key bytes', async () => {
		// Arrange: same kekGen and kekId, wrong material.
		const wrongRing = { writeKey: syntheticKek(1, 99), readKeys: [] };

		// Act
		const opened = await openVaultEnvelopeV1({
			keyRing: wrongRing,
			binding,
			envelopeBytes: await sealedForOrgA(),
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'authentication_failed' });
	});

	it('refuses an envelope from a generation the ring no longer holds', async () => {
		// Act
		const opened = await openVaultEnvelopeV1({
			keyRing: syntheticKeyRing(2),
			binding,
			envelopeBytes: await sealedForOrgA(),
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'unknown_key_generation' });
	});

	it('refuses truncated and non-v1 bytes as malformed', async () => {
		// Arrange
		const sealed = await sealedForOrgA();
		const versionTwo = new Uint8Array(sealed);
		versionTwo[0] = 2;

		// Act
		const truncated = await openVaultEnvelopeV1({
			keyRing: syntheticKeyRing(1),
			binding,
			envelopeBytes: sealed.subarray(0, 40),
		});
		const otherVersion = await openVaultEnvelopeV1({
			keyRing: syntheticKeyRing(1),
			binding,
			envelopeBytes: versionTwo,
		});

		// Assert
		expect(truncated).toEqual({ ok: false, reason: 'malformed' });
		expect(otherVersion).toEqual({ ok: false, reason: 'malformed' });
	});

	it('uses a fresh DEK and IVs for every seal of the same plaintext', async () => {
		// Act
		const first = unpackVaultEnvelopeV1(await sealedForOrgA());
		const second = unpackVaultEnvelopeV1(await sealedForOrgA());

		// Assert
		expect(first?.dataIv).not.toEqual(second?.dataIv);
		expect(first?.wrapIv).not.toEqual(second?.wrapIv);
		expect(first?.ciphertext).not.toEqual(second?.ciphertext);
	});

	it('wraps a different raw 32-byte DEK for every seal of the same plaintext', async () => {
		// Arrange: unwrap each DEK directly with the org wrap key and the contract's wrap AAD.
		const wrappingKey = await deriveOrganizationWrappingKey(syntheticKek(1), orgA);
		const wrapAdditionalData = encodeUtf8(`dek/v1|${orgA}|${accountLinear}|kek-1|1`);
		const unwrapDek = async (envelopeBytes: Uint8Array): Promise<Uint8Array> => {
			const unpacked = unpackVaultEnvelopeV1(envelopeBytes);
			if (unpacked === null) throw new Error('fixture envelope did not unpack');
			return new Uint8Array(
				await crypto.subtle.decrypt(
					{ name: 'AES-GCM', iv: unpacked.wrapIv, additionalData: wrapAdditionalData },
					wrappingKey,
					unpacked.wrappedDek,
				),
			);
		};

		// Act
		const firstDek = await unwrapDek(await sealedForOrgA());
		const secondDek = await unwrapDek(await sealedForOrgA());

		// Assert
		expect(firstDek.byteLength).toBe(32);
		expect(secondDek.byteLength).toBe(32);
		expect(firstDek).not.toEqual(secondDek);
	});

	it('re-wraps only the DEK onto the write key and keeps the payload ciphertext', async () => {
		// Arrange
		const sealed = await sealedForOrgA();
		const rotatedRing = syntheticKeyRing(2, [1]);

		// Act
		const rewrapped = await rewrapVaultEnvelopeV1({
			keyRing: rotatedRing,
			orgId: orgA,
			rowId: accountLinear,
			envelopeBytes: sealed,
		});
		const after = rewrapped.ok ? unpackVaultEnvelopeV1(rewrapped.envelopeBytes) : null;
		const openedWithNewKeyOnly = rewrapped.ok
			? await openVaultEnvelopeV1({
					keyRing: syntheticKeyRing(2),
					binding,
					envelopeBytes: rewrapped.envelopeBytes,
				})
			: null;

		// Assert
		expect(after?.kekGen).toBe(2);
		expect(after?.ciphertext).toEqual(unpackVaultEnvelopeV1(sealed)?.ciphertext);
		expect(openedWithNewKeyOnly?.ok && decodeUtf8(openedWithNewKeyOnly.plaintext)).toBe(
			'{"accessToken":"linear-secret"}',
		);
	});
});

describe('kek_verifier_v1', () => {
	it('verifies only the KEK and org that produced it', async () => {
		// Arrange
		const kek = syntheticKek(1);
		const verifier = await computeKekVerifierV1(kek, orgA);

		// Act
		const sameKey = await verifyKekVerifierV1(kek, orgA, verifier);
		const wrongKeyBytes = await verifyKekVerifierV1(syntheticKek(1, 77), orgA, verifier);
		const otherOrg = await verifyKekVerifierV1(kek, orgB, verifier);
		const otherGeneration = await verifyKekVerifierV1(syntheticKek(2, 1), orgA, verifier);

		// Assert
		expect(sameKey).toBe(true);
		expect(wrongKeyBytes).toBe(false);
		expect(otherOrg).toBe(false);
		expect(otherGeneration).toBe(false);
	});

	it('rejects a verifier with one altered MAC character', async () => {
		// Arrange
		const kek = syntheticKek(1);
		const verifier = await computeKekVerifierV1(kek, orgA);
		const altered = `${verifier.slice(0, -1)}${verifier.endsWith('A') ? 'B' : 'A'}`;

		// Act
		const accepted = await verifyKekVerifierV1(kek, orgA, altered);

		// Assert
		expect(accepted).toBe(false);
	});

	it.each(['rotation.key', 'kek_2026.v1-a', '.leading.and.trailing.', 'kek-1'])(
		'round-trips the accepted KEK id %s and still rejects wrong key bytes',
		async (kekId) => {
			// Arrange
			const kek = { ...syntheticKek(1), kekId };
			const verifier = await computeKekVerifierV1(kek, orgA);

			// Act
			const sameKey = await verifyKekVerifierV1(kek, orgA, verifier);
			const wrongKeyBytes = await verifyKekVerifierV1(
				{ ...syntheticKek(1, 77), kekId },
				orgA,
				verifier,
			);

			// Assert
			expect(verifier.split('.')).toHaveLength(4);
			expect(sameKey).toBe(true);
			expect(wrongKeyBytes).toBe(false);
		},
	);

	it('binds the verifier to the exact KEK id, not a look-alike with the same key bytes', async () => {
		// Arrange
		const verifier = await computeKekVerifierV1(
			{ ...syntheticKek(1), kekId: 'rotation.key' },
			orgA,
		);

		// Act
		const lookAlike = await verifyKekVerifierV1(
			{ ...syntheticKek(1), kekId: 'rotation-key' },
			orgA,
			verifier,
		);

		// Assert
		expect(lookAlike).toBe(false);
	});
});
