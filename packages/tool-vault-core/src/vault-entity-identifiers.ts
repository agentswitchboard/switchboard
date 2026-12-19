import { z } from 'zod';

/**
 * Every MCP entity primary key is a canonical lowercase UUIDv7 (program design §2, D10),
 * validated wherever it crosses into the Vault: sealed payloads, store entry points and the
 * outbound guard. Non-entity values (provider subjects, tool names, principals, poll tokens,
 * root key references, JSON-RPC ids and the `'org'` metadata slot) are not UUIDs and are not checked here.
 */
const canonicalUuidV7Pattern =
	/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export const canonicalUuidV7Schema = z
	.string()
	.regex(canonicalUuidV7Pattern, 'expected a canonical lowercase UUIDv7');

export function isCanonicalUuidV7(value: string): boolean {
	return canonicalUuidV7Pattern.test(value);
}

/** True when every supplied entity id is a canonical lowercase UUIDv7 (`null` means absent). */
export function areCanonicalUuidV7s(values: readonly (string | null)[]): boolean {
	return values.every((value) => value === null || isCanonicalUuidV7(value));
}

/** A fresh canonical lowercase UUIDv7: 48-bit Unix milliseconds, then 74 random bits. */
export function createUuidV7(nowMs: number): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	let milliseconds = Math.max(0, Math.floor(nowMs));
	for (let index = 5; index >= 0; index -= 1) {
		bytes[index] = milliseconds % 256;
		milliseconds = Math.floor(milliseconds / 256);
	}
	bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
	bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The shared refusal for an entity id that is not a canonical lowercase UUIDv7. */
export type InvalidEntityIdentifier = { readonly ok: false; readonly reason: 'invalid_identifier' };

export const invalidEntityIdentifier: InvalidEntityIdentifier = {
	ok: false,
	reason: 'invalid_identifier',
};
