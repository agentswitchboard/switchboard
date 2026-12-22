import { z } from 'zod';

import { decodeSigningBytes } from '#sign-in-core/signing-keys/pq-crypto-port';

export const maxDpopProofBytes = 12_288;
const ML_DSA_65_SIGNATURE_BYTES = 3_309;
const headerSchema = z.strictObject({
	typ: z.literal('dpop+jwt'),
	alg: z.literal('ML-DSA-65'),
	jwk: z.strictObject({ alg: z.literal('ML-DSA-65'), kty: z.literal('AKP'), pub: z.string() }),
});
const tokenClaims = z.strictObject({
	jti: z.string().min(1),
	htm: z.string().min(1),
	htu: z.string().min(1),
	iat: z.number().int(),
});
const mintClaims = tokenClaims.extend({ ath: z.string().min(1) });

type JsonContainer =
	| { readonly closing: '}'; readonly names: Set<string> }
	| { readonly closing: ']' };
const escapes = new Map([
	['"', '"'],
	['\\', '\\'],
	['/', '/'],
	['b', '\b'],
	['f', '\f'],
	['n', '\n'],
	['r', '\r'],
	['t', '\t'],
]);

/** Scan before parsing can collapse repeated names. An explicit stack handles deep arrays
 * without consuming the runtime call stack. */
export function assertNoDuplicateJsonObjectKeys(utf8Json: string): void {
	let offset = 0;
	const stack: JsonContainer[] = [];
	const primitive = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/uy;
	function invalid(): never {
		throw new SyntaxError('Invalid JSON object');
	}
	function whitespace(): void {
		while (offset < utf8Json.length && ' \t\r\n'.includes(utf8Json.charAt(offset))) offset++;
	}
	function take(character: string): boolean {
		if (utf8Json[offset] !== character) return false;
		offset++;
		return true;
	}
	function readString(): string {
		if (!take('"')) invalid();
		let decoded = '';
		while (offset < utf8Json.length) {
			if (take('"')) return decoded;
			if (!take('\\')) {
				if (utf8Json.charCodeAt(offset) < 32) invalid();
				decoded += utf8Json.charAt(offset++);
			} else if (take('u')) {
				const hex = utf8Json.slice(offset, offset + 4);
				if (!/^[0-9a-fA-F]{4}$/u.test(hex)) invalid();
				// Each escape names one UTF-16 code unit, including either surrogate.
				decoded += String.fromCharCode(Number.parseInt(hex, 16));
				offset += 4;
			} else {
				const escaped = escapes.get(utf8Json.charAt(offset++));
				if (escaped === undefined) invalid();
				decoded += escaped;
			}
		}
		return invalid();
	}
	function readValue(): void {
		if (take('{')) stack.push({ closing: '}', names: new Set() });
		else if (take('[')) stack.push({ closing: ']' });
		else if (utf8Json[offset] === '"') readString();
		else {
			primitive.lastIndex = offset;
			if (!primitive.test(utf8Json)) invalid();
			offset = primitive.lastIndex;
		}
	}

	whitespace();
	if (utf8Json[offset] !== '{') invalid();
	readValue();
	let first = true;
	while (stack.length > 0) {
		const container = stack.at(-1);
		if (!container) invalid();
		whitespace();
		if (take(container.closing)) {
			stack.pop();
			first = false;
			continue;
		}
		if (!first && !take(',')) invalid();
		whitespace();
		if (container.closing === '}') {
			const name = readString();
			if (container.names.has(name)) throw new SyntaxError('Duplicate JSON member');
			container.names.add(name);
			whitespace();
			if (!take(':')) invalid();
			whitespace();
		}
		readValue();
		first = stack.at(-1) !== container;
	}
	whitespace();
	if (offset !== utf8Json.length) invalid();
}

/** Better Auth still checks the signature, binding, target, time and replay. */
export function assertStrictAkpDpopProofEnvelope(
	proof: string,
	options: { readonly mode: 'token' | 'mint' },
): void {
	if (typeof proof !== 'string' || !proof || proof.includes(','))
		throw new Error('Expected one DPoP proof');
	if (new TextEncoder().encode(proof).byteLength > maxDpopProofBytes)
		throw new Error('DPoP proof too large');
	const parts = proof.split('.');
	const [header, claims, signature] = parts;
	if (parts.length !== 3 || !header || !claims || !signature)
		throw new Error('Invalid compact proof');
	const headerBytes = decodeSigningBytes(header);
	const claimBytes = decodeSigningBytes(claims);
	if (decodeSigningBytes(signature).length !== ML_DSA_65_SIGNATURE_BYTES)
		throw new Error('Invalid signature length');
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	const headerText = decoder.decode(headerBytes);
	const claimText = decoder.decode(claimBytes);
	assertNoDuplicateJsonObjectKeys(headerText);
	assertNoDuplicateJsonObjectKeys(claimText);
	const { jwk } = headerSchema.parse(JSON.parse(headerText));
	if (decodeSigningBytes(jwk.pub).length !== 1_952)
		throw new Error('Invalid AKP public key length');
	(options.mode === 'mint' ? mintClaims : tokenClaims).parse(JSON.parse(claimText));
}
