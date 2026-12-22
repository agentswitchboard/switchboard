import { afterEach, expect, it, vi } from 'vitest';

import { importNonExtractableOrgHkdfKey } from '#tool-vault-core/org-key-resolver';
import * as encoding from '#tool-vault-core/vault-byte-encoding';
import { encodeDekWrapAad } from '#tool-vault-core/vault-canonical-aad';
import {
	rewrapVaultEnvelopeV2,
	sealVaultEnvelopeV2,
	openVaultEnvelopeV2,
	packVaultEnvelopeV2,
	unpackVaultEnvelopeV2,
} from '#tool-vault-core/vault-envelope-v2-crypto';
import { syntheticUuidV7 } from '#tool-vault-core/vault-store-test-fixture';
const binding = {
	orgId: syntheticUuidV7(1),
	rowId: 'row-1',
	rowGeneration: 2,
	rowVersion: 3,
	vaultEnvironment: 'test',
};
afterEach(() => {
	vi.restoreAllMocks();
});
it('pins the Tier-3 wrap and packed bytes and rejects every binding change', async () => {
	// Independent Node hkdfSync + createCipheriv vector.
	const orgKey = {
		orgKeyId: 'key-1',
		orgKeyGeneration: 1,
		hkdfBaseKey: await importNonExtractableOrgHkdfKey(new Uint8Array(32).fill(2)),
	};
	const raw = new Uint8Array(32).fill(3);
	vi.spyOn(encoding, 'randomBytes')
		.mockReturnValueOnce(raw)
		.mockReturnValueOnce(new Uint8Array(12).fill(4))
		.mockReturnValueOnce(new Uint8Array(12).fill(5));
	const plaintext = encoding.encodeUtf8('payload');
	const envelopeBytes = await sealVaultEnvelopeV2({ orgKey, binding, plaintext });
	expect(raw).toEqual(new Uint8Array(32));
	expect(encoding.encodeHex(envelopeBytes)).toBe(
		'0200000001056b65792d31040404040404040404040404a875bdb1869a0f2045322af5c98478ca0ded80ff17a5078044273339e8fcf41de8ebdfd168bce8d369d66d505491fc3b0505050505050505050505056643a608ddbd734679574f6c88182af423da9dc44bca18',
	);
	const fields = unpackVaultEnvelopeV2(envelopeBytes);
	if (!fields) throw new Error('missing envelope');
	expect(encoding.encodeHex(fields.wrappedDek)).toBe(
		'a875bdb1869a0f2045322af5c98478ca0ded80ff17a5078044273339e8fcf41de8ebdfd168bce8d369d66d505491fc3b',
	);
	const expectedKey = await crypto.subtle.importKey(
		'raw',
		Buffer.from('ba0ddc6fd2e31644f2d0a3c676e9e25d2ea397b28352a642869243b47bbc3b15', 'hex'),
		'AES-GCM',
		false,
		['decrypt'],
	);
	const opened = await crypto.subtle.decrypt(
		{
			name: 'AES-GCM',
			iv: fields.wrapIv,
			additionalData: encodeDekWrapAad({ ...binding, ...orgKey }),
		},
		expectedKey,
		fields.wrappedDek,
	);
	expect(new Uint8Array(opened)).toEqual(new Uint8Array(32).fill(3));
	expect(packVaultEnvelopeV2(fields)).toEqual(envelopeBytes);
	expect(await openVaultEnvelopeV2({ orgKey, binding, envelopeBytes })).toMatchObject({
		ok: true,
		plaintext,
	});
	await Promise.all(
		[
			{ orgId: 'other' },
			{ rowId: 'other' },
			{ rowGeneration: 3 },
			{ rowVersion: 4 },
			{ vaultEnvironment: 'stage' },
		].map(async (patch) => {
			expect(
				await openVaultEnvelopeV2({ orgKey, binding: { ...binding, ...patch }, envelopeBytes }),
			).toEqual({ ok: false, reason: 'authentication_failed' });
		}),
	);
	await Promise.all(
		[
			envelopeBytes.with(0, 3),
			envelopeBytes.with(4, 0),
			envelopeBytes.with(5, 0),
			envelopeBytes.with(5, 65),
			envelopeBytes.with(6, 255),
			envelopeBytes.slice(0, 98),
		].map(async (broken) => {
			expect(await openVaultEnvelopeV2({ orgKey, binding, envelopeBytes: broken })).toEqual({
				ok: false,
				reason: 'malformed',
			});
		}),
	);
});

it('zeroes the unwrapped DEK even when packing the replacement fails', async () => {
	const sourceKey = {
		orgKeyId: 'original',
		orgKeyGeneration: 1,
		hkdfBaseKey: await importNonExtractableOrgHkdfKey(new Uint8Array(32).fill(2)),
	};
	const envelopeBytes = await sealVaultEnvelopeV2({
		orgKey: sourceKey,
		binding,
		plaintext: new Uint8Array(0),
	});
	const targetKey = { ...sourceKey, orgKeyId: 'a'.repeat(65), orgKeyGeneration: 2 };
	const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
	await expect(
		rewrapVaultEnvelopeV2({ binding, sourceKey, targetKey, envelopeBytes }),
	).rejects.toThrow('Malformed v2 envelope');
	const unwrapped = decrypt.mock.settledResults[0];
	if (unwrapped?.type !== 'fulfilled') throw new Error('Expected the DEK to be unwrapped');
	expect(new Uint8Array(unwrapped.value)).toEqual(new Uint8Array(32));
});

it('opens v2 and refuses the v1 envelope by version before decryption or rewrap', async (): Promise<void> => {
	const orgKey = {
		orgKeyId: 'key-1',
		orgKeyGeneration: 1,
		hkdfBaseKey: await importNonExtractableOrgHkdfKey(new Uint8Array(32).fill(2)),
	};
	const plaintext = encoding.encodeUtf8('payload');
	const packed = await sealVaultEnvelopeV2({ orgKey, binding, plaintext });
	expect(packed[0]).toBe(2);
	expect(await openVaultEnvelopeV2({ orgKey, binding, envelopeBytes: packed })).toMatchObject({
		ok: true,
		plaintext,
	});
	const envelopeBytes = packed.with(0, 1);
	const refused = { ok: false, reason: 'unsupported_version' };
	expect(await openVaultEnvelopeV2({ orgKey, binding, envelopeBytes })).toEqual(refused);
	expect(
		await rewrapVaultEnvelopeV2({ sourceKey: orgKey, targetKey: orgKey, binding, envelopeBytes }),
	).toEqual(refused);
});
