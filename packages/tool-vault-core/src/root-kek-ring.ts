import { z } from 'zod';

import { decodeBase64Url, encodeBase64Url, encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';

export const rootProviderV1Schema = z.literal('cloudflare_secret');
export type RootProviderV1 = z.infer<typeof rootProviderV1Schema>;
export const rootKeyRefSchema = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/u);
export const vaultEnvironmentSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u);
export const orgKeyGenerationSchema = z.number().int().min(1).max(0xffff_ffff);
export const wrappedTenantKekSchema = z.strictObject({
	rootProvider: rootProviderV1Schema,
	rootKeyRef: rootKeyRefSchema,
	orgKeyGeneration: orgKeyGenerationSchema,
	iv: z.string().min(1),
	ciphertext: z.string().min(1),
});
export type WrappedTenantKek = z.infer<typeof wrappedTenantKekSchema>;
export const rootKekEntrySchema = z.strictObject({
	rootKeyRef: rootKeyRefSchema,
	keyBase64Url: z.string().min(1),
	deactivatedAt: z.iso.datetime({ offset: false }).optional(),
});
export type RootKekEntry = z.infer<typeof rootKekEntrySchema>;
export function decodeCanonicalBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
	const bytes = decodeBase64Url(text);
	return bytes !== null && encodeBase64Url(bytes) === text ? bytes : null;
}
export const rootKekRingSchema = z
	.strictObject({
		activeRootKeyRef: rootKeyRefSchema,
		keys: z.array(rootKekEntrySchema).min(1).readonly(),
	})
	.refine((ring) => {
		const seen = new Set<string>();
		for (const entry of ring.keys) {
			if (
				seen.has(entry.rootKeyRef) ||
				(entry.rootKeyRef === ring.activeRootKeyRef) !== (entry.deactivatedAt === undefined)
			)
				return false;
			if (entry.deactivatedAt !== undefined && !/T\d\d:\d\d:\d\d/u.test(entry.deactivatedAt))
				return false;
			seen.add(entry.rootKeyRef);
			const bytes = decodeCanonicalBase64Url(entry.keyBase64Url);
			bytes?.fill(0);
			if (bytes?.length !== 32) return false;
		}
		return seen.has(ring.activeRootKeyRef);
	});
export type RootKekRing = z.infer<typeof rootKekRingSchema>;
export type ParseRootKekRingResult =
	| { readonly ok: true; readonly ring: RootKekRing }
	| { readonly ok: false; readonly reason: 'root_key_ring_unavailable'; readonly detail: string };
export function parseRootKekRing(serialized: string | undefined): ParseRootKekRingResult {
	try {
		const parsed = rootKekRingSchema.safeParse(JSON.parse(serialized ?? ''));
		if (parsed.success) return { ok: true, ring: parsed.data };
	} catch {
		// Neither JSON parser errors nor schema diagnostics may carry key material out.
	}
	return {
		ok: false,
		reason: 'root_key_ring_unavailable',
		detail: 'Missing or invalid root key ring',
	};
}

export async function deriveVaultAesKey(
	base: CryptoKey,
	salt: string,
	info: string,
): Promise<CryptoKey> {
	return await crypto.subtle.deriveKey(
		{ name: 'HKDF', hash: 'SHA-512', salt: encodeUtf8(salt), info: encodeUtf8(info) },
		base,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt'],
	);
}
export async function derivePlatformSealingKey(
	entry: RootKekEntry,
	purpose: 'root-org-wrap/v1' | 'platform-cap/oauth-state/v2' | 'platform-cap/poll/v2',
	vaultEnvironment: string,
): Promise<CryptoKey> {
	vaultEnvironmentSchema.parse(vaultEnvironment);
	const bytes = decodeCanonicalBase64Url(entry.keyBase64Url);
	if (bytes?.length !== 32) throw new Error('Invalid root key');
	try {
		const base = await crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey']);
		return await deriveVaultAesKey(
			base,
			'switchboard-mcp-vault/hkdf-sha512/v2',
			`${purpose}|${vaultEnvironment}`,
		);
	} finally {
		bytes.fill(0);
	}
}
