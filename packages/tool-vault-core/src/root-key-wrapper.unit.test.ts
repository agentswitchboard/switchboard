import { afterEach, expect, it, vi } from 'vitest';

import { LocalKeyRingRootWrapper } from '#tool-vault-core/local-key-ring-root-wrapper';
import { parseRootKekRing, wrappedTenantKekSchema } from '#tool-vault-core/root-kek-ring';
import * as encoding from '#tool-vault-core/vault-byte-encoding';
import { encodeOrgKeyWrapAad } from '#tool-vault-core/vault-canonical-aad';
import { rootWrapFormatV1 } from '#tool-vault-core/vault-root-wrapper-port';
import { syntheticUuidV7 } from '#tool-vault-core/vault-store-test-fixture';
const root = {
	rootKeyRef: 'root-1',
	keyBase64Url: encoding.encodeBase64Url(new Uint8Array(32).fill(1)),
};
const old = { ...root, rootKeyRef: 'old', deactivatedAt: '2026-01-01T00:00:00Z' };
const ring = { activeRootKeyRef: root.rootKeyRef, keys: [root, old] };
const binding = {
	orgId: syntheticUuidV7(1),
	orgKeyId: 'key-1',
	vaultEnvironment: 'test',
	rootWrapFormat: rootWrapFormatV1,
};
const props = { ...binding, orgKeyGeneration: 1, plaintextTenantKek: new Uint8Array(32).fill(2) };
afterEach(() => {
	vi.restoreAllMocks();
});
it('refuses incomplete, ambiguous or malformed rings without reflecting key material', () => {
	for (const keys of [
		[],
		[old],
		[root, root],
		[{ ...root, deactivatedAt: old.deactivatedAt }],
		[root, { ...root, rootKeyRef: 'other' }],
		[root, { ...old, deactivatedAt: 'bad' }],
		[{ ...root, keyBase64Url: 'AA' }],
		[{ ...root, keyBase64Url: '!' }],
	]) {
		const result = parseRootKekRing(JSON.stringify({ ...ring, keys }));
		expect(result).toMatchObject({ ok: false, reason: 'root_key_ring_unavailable' });
		expect(JSON.stringify(result)).not.toContain(root.keyBase64Url);
	}
	for (const input of [undefined, '', '{']) expect(parseRootKekRing(input).ok).toBe(false);
	expect(parseRootKekRing(JSON.stringify(ring))).toEqual({ ok: true, ring });
});
it('pins root-org-wrap/v1 HKDF and authenticates every tenant binding', async () => {
	// Independent Node hkdfSync + createCipheriv vector.
	const wrapper = new LocalKeyRingRootWrapper(ring);
	vi.spyOn(encoding, 'randomBytes').mockReturnValueOnce(new Uint8Array(12).fill(8));
	const result = await wrapper.wrapTenantKek(props);
	if (!result.ok) throw new Error(result.reason);
	const { wrapped } = result;
	// Authenticate the actual ciphertext with the independently derived key. Production keys stay non-extractable.
	const expectedKey = await crypto.subtle.importKey(
		'raw',
		Buffer.from('a1a5e7a01dec7ebf17ae10dbf67e1cd8e7e748d3bc56b8e06103adbf83f3ca48', 'hex'),
		'AES-GCM',
		false,
		['decrypt'],
	);
	const opened = await crypto.subtle.decrypt(
		{
			name: 'AES-GCM',
			iv: Buffer.from(wrapped.iv, 'base64url'),
			additionalData: encodeOrgKeyWrapAad({ ...binding, ...wrapped }),
		},
		expectedKey,
		Buffer.from(wrapped.ciphertext, 'base64url'),
	);
	expect(new Uint8Array(opened)).toEqual(props.plaintextTenantKek);
	expect(Buffer.from(wrapped.ciphertext, 'base64url').toString('hex')).toBe(
		'ac72ff76c32c97b5e9091c161c81a8f9e1f059edf6ffe266fa7bd8aabf2ca69e28fd49348842d19fb54376d3ce37c8f6',
	);
	expect(await wrapper.unwrapTenantKek({ ...binding, wrapped })).toEqual({
		ok: true,
		plaintextTenantKek: props.plaintextTenantKek,
	});
	await Promise.all(
		[
			{ orgId: syntheticUuidV7(9) },
			{ vaultEnvironment: 'stage' },
			{ orgKeyId: 'key-2' },
			{ wrapped: { ...wrapped, orgKeyGeneration: 2 } },
			{ wrapped: { ...wrapped, rootKeyRef: 'old' } },
		].map(async (patch) => {
			expect(await wrapper.unwrapTenantKek({ ...binding, wrapped, ...patch })).toEqual({
				ok: false,
				reason: 'authentication_failed',
			});
		}),
	);
	await Promise.all(
		[{ iv: 'AA' }, { ciphertext: 'AA' }, { orgKeyGeneration: 0 }].map(async (patch) => {
			expect(
				await wrapper.unwrapTenantKek({ ...binding, wrapped: { ...wrapped, ...patch } }),
			).toEqual({ ok: false, reason: 'malformed' });
		}),
	);
	expect(
		await wrapper.unwrapTenantKek({ ...binding, wrapped: { ...wrapped, rootKeyRef: 'gone' } }),
	).toEqual({ ok: false, reason: 'root_key_missing' });
	const unsupported = { ...wrapped, rootProvider: 'aws_kms' };
	expect(wrappedTenantKekSchema.safeParse(unsupported).success).toBe(false);
	expect(await wrapper.unwrapTenantKek({ ...binding, wrapped: unsupported })).toEqual({
		ok: false,
		reason: 'unsupported_provider',
	});
	expect(await wrapper.wrapTenantKek({ ...props, rootProvider: 'aws_kms' })).toEqual({
		ok: false,
		reason: 'unsupported_provider',
	});
	expect(await wrapper.wrapTenantKek({ ...props, rootKeyRef: 'old' })).toEqual({
		ok: false,
		reason: 'root_key_not_active',
	});
	expect(wrapper.hasRootKey('cloudflare_secret', 'old')).toBe(true);
});
