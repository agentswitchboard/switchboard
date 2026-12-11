import { z } from 'zod';

import { decodeBase64Url, encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';

/**
 * The `MCP_VAULT_KEKS` key ring: one write key and any number of older read keys, each a
 * 256-bit key-encryption key identified by `kekId` and a monotonic `kekGen`. The ring lives in
 * Worker secrets or a Node keyfile, never in SQLite. Every working key is derived with
 * HKDF-SHA256 under a purpose label, so the same KEK never encrypts two kinds of data:
 *
 * - `org-wrap/v1|<org_id>`: wraps per-row DEKs for one organization;
 * - `oauth-state/v1` and `poll/v1`: seal the OAuth callback state and poll capabilities;
 * - `kek-verifier/v1`: keys the boot verifier HMAC.
 */
export interface VaultKek {
	readonly kekId: string;
	readonly kekGen: number;
	readonly keyMaterial: Uint8Array<ArrayBuffer>;
}

export interface VaultKekRing {
	readonly writeKey: VaultKek;
	readonly readKeys: readonly VaultKek[];
}

export type VaultSealingPurpose = 'oauth-state/v1' | 'poll/v1';

const kekByteLength = 32;
const hkdfSalt = encodeUtf8('switchboard-mcp-vault/hkdf-salt/v1');

const serializedKekSchema = z
	.object({
		kekId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/u),
		kekGen: z.number().int().min(1).max(0xffff_ffff),
		key: z.string().min(1),
	})
	.strict();

const serializedKekRingSchema = z
	.object({
		writeKey: serializedKekSchema,
		readKeys: z.array(serializedKekSchema).default([]),
	})
	.strict();

export type VaultKekRingParseResult =
	| { readonly ok: true; readonly keyRing: VaultKekRing }
	| { readonly ok: false; readonly reason: string };

function toVaultKek(serialized: z.infer<typeof serializedKekSchema>): VaultKek | string {
	const keyMaterial = decodeBase64Url(serialized.key);
	if (keyMaterial?.byteLength !== kekByteLength) {
		return `KEK ${serialized.kekId} must be ${kekByteLength} bytes of unpadded base64url`;
	}
	return { kekId: serialized.kekId, kekGen: serialized.kekGen, keyMaterial };
}

/** Parses the `MCP_VAULT_KEKS` JSON value. Generations and ids must be unique across the ring. */
export function parseVaultKekRing(serializedRing: string): VaultKekRingParseResult {
	let json: unknown;
	try {
		json = JSON.parse(serializedRing);
	} catch {
		return { ok: false, reason: 'MCP_VAULT_KEKS is not JSON' };
	}
	const parsed = serializedKekRingSchema.safeParse(json);
	if (!parsed.success) {
		return { ok: false, reason: `MCP_VAULT_KEKS is malformed: ${parsed.error.message}` };
	}
	const writeKey = toVaultKek(parsed.data.writeKey);
	if (typeof writeKey === 'string') {
		return { ok: false, reason: writeKey };
	}
	const readKeys: VaultKek[] = [];
	for (const serialized of parsed.data.readKeys) {
		const readKey = toVaultKek(serialized);
		if (typeof readKey === 'string') {
			return { ok: false, reason: readKey };
		}
		readKeys.push(readKey);
	}
	const allKeys = [writeKey, ...readKeys];
	if (
		new Set(allKeys.map((key) => key.kekGen)).size !== allKeys.length ||
		new Set(allKeys.map((key) => key.kekId)).size !== allKeys.length
	) {
		return { ok: false, reason: 'MCP_VAULT_KEKS repeats a kekGen or kekId' };
	}
	return { ok: true, keyRing: { writeKey, readKeys } };
}

/** The key for `kekGen`, from the write key or any read key; `null` when the ring lacks it. */
export function findVaultKek(keyRing: VaultKekRing, kekGen: number): VaultKek | null {
	if (keyRing.writeKey.kekGen === kekGen) {
		return keyRing.writeKey;
	}
	return keyRing.readKeys.find((key) => key.kekGen === kekGen) ?? null;
}

async function importHkdfBase(kek: VaultKek): Promise<CryptoKey> {
	return await crypto.subtle.importKey('raw', kek.keyMaterial, 'HKDF', false, ['deriveKey']);
}

interface HkdfSha256Parameters {
	readonly name: 'HKDF';
	readonly hash: 'SHA-256';
	readonly salt: Uint8Array<ArrayBuffer>;
	readonly info: Uint8Array<ArrayBuffer>;
}

function hkdfParameters(info: string): HkdfSha256Parameters {
	return { name: 'HKDF', hash: 'SHA-256', salt: hkdfSalt, info: encodeUtf8(info) };
}

/** HKDF-SHA256(KEK, org_id): the AES-256-GCM key that wraps one organization's row DEKs. */
export async function deriveOrganizationWrappingKey(
	kek: VaultKek,
	orgId: string,
): Promise<CryptoKey> {
	return await crypto.subtle.deriveKey(
		hkdfParameters(`org-wrap/v1|${orgId}`),
		await importHkdfBase(kek),
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt'],
	);
}

/** HKDF-SHA256(KEK, purpose): the AES-256-GCM key for sealed OAuth state or poll capabilities. */
export async function derivePurposeSealingKey(
	kek: VaultKek,
	purpose: VaultSealingPurpose,
): Promise<CryptoKey> {
	return await crypto.subtle.deriveKey(
		hkdfParameters(purpose),
		await importHkdfBase(kek),
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt'],
	);
}

/** HKDF-SHA256(KEK, "kek-verifier/v1"): the HMAC key behind `kek_verifier_v1`. */
export async function deriveKekVerifierKey(kek: VaultKek): Promise<CryptoKey> {
	return await crypto.subtle.deriveKey(
		hkdfParameters('kek-verifier/v1'),
		await importHkdfBase(kek),
		{ name: 'HMAC', hash: 'SHA-256', length: 256 },
		false,
		['sign', 'verify'],
	);
}
