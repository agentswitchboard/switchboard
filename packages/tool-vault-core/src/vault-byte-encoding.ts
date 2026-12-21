/** Web-standard byte helpers shared by the envelope, capability and digest modules. */

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function encodeUtf8(text: string): Uint8Array<ArrayBuffer> {
	return utf8Encoder.encode(text);
}

/** Decodes strict UTF-8; returns `null` for malformed bytes instead of replacement characters. */
export function decodeUtf8(bytes: Uint8Array): string | null {
	try {
		return utf8Decoder.decode(bytes);
	} catch {
		return null;
	}
}

export function concatenateBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
	const length = parts.reduce((total, part) => total + part.byteLength, 0);
	const joined = new Uint8Array(length);
	let offset = 0;
	for (const part of parts) {
		joined.set(part, offset);
		offset += part.byteLength;
	}
	return joined;
}

/** Copies into a fresh ArrayBuffer-backed array, as WebCrypto requires. */
export function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	const copied = new Uint8Array(bytes.byteLength);
	copied.set(bytes);
	return copied;
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
	return crypto.getRandomValues(new Uint8Array(length));
}

export function encodeBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

/** Decodes unpadded base64url; returns `null` for anything else. */
export function decodeBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
	if (!/^[A-Za-z0-9_-]*$/u.test(text) || text.length % 4 === 1) {
		return null;
	}
	const padded = text
		.replaceAll('-', '+')
		.replaceAll('_', '/')
		.padEnd(Math.ceil(text.length / 4) * 4, '=');
	let binary: string;
	try {
		binary = atob(padded);
	} catch {
		return null;
	}
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

export function encodeHex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Compares two strings in time that depends only on their lengths, never on where they first
 * differ. Used for person and digest comparisons on authenticated payloads.
 */
export function constantTimeTextEqual(left: string, right: string): boolean {
	const leftBytes = encodeUtf8(left);
	const rightBytes = encodeUtf8(right);
	const length = Math.max(leftBytes.byteLength, rightBytes.byteLength);
	let difference = leftBytes.byteLength ^ rightBytes.byteLength;
	for (let index = 0; index < length; index += 1) {
		difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
	}
	return difference === 0;
}

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	return encodeHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

export async function sha512Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	return encodeHex(new Uint8Array(await crypto.subtle.digest('SHA-512', bytes)));
}
