import { expect, it, vi } from 'vitest';

import {
	assertNoDuplicateJsonObjectKeys,
	assertStrictAkpDpopProofEnvelope,
	maxDpopProofBytes,
} from '#sign-in-core/person-link/akp-dpop-proof';
import { encodeSigningBytes } from '#sign-in-core/signing-keys/pq-crypto-port';

const jwk = { alg: 'ML-DSA-65', kty: 'AKP', pub: encodeSigningBytes(new Uint8Array(1952)) };
const header = { typ: 'dpop+jwt', alg: 'ML-DSA-65', jwk };
const claims = {
	htm: 'POST',
	htu: 'https://issuer.invalid/token',
	jti: '019a3dce-2000-7000-8000-000000000001',
	iat: 1,
};
const mint = { ...claims, ath: 'binding' };
const signature = encodeSigningBytes(new Uint8Array(3309));

function segment(value: unknown): string {
	return encodeSigningBytes(
		new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)),
	);
}
function proof(protectedHeader: unknown, payload: unknown = claims): string {
	return [segment(protectedHeader), segment(payload), signature].join('.');
}
function token(value: string): void {
	assertStrictAkpDpopProofEnvelope(value, { mode: 'token' });
}

it('allows only the matching claim set for each endpoint', () => {
	token(proof(header));
	assertStrictAkpDpopProofEnvelope(proof(header, mint), { mode: 'mint' });
	expect(() => token(proof(header, mint))).toThrow();
	for (const payload of [claims, { ...mint, ath: '' }, { ...mint, foo: true }])
		expect(() =>
			assertStrictAkpDpopProofEnvelope(proof(header, payload), { mode: 'mint' }),
		).toThrow();
	for (const payload of [
		{ ...claims, foo: 1 },
		{ ...claims, iat: 1.5 },
		{ ...claims, jti: '' },
		{ ...claims, htu: '' },
		{ ...claims, htm: '' },
		'[]',
	])
		expect(() => token(proof(header, payload))).toThrow();
});

it.each([
	'priv',
	'd',
	'p',
	'q',
	'dp',
	'dq',
	'qi',
	'oth',
	'k',
	'kid',
	'use',
	'key_ops',
	'ext',
	'crv',
	'x',
	'y',
	'extra',
])('refuses an additional JWK or protected member %s', (field) => {
	expect(() => token(proof({ ...header, jwk: { ...jwk, [field]: true } }))).toThrow();
	expect(() => token(proof({ ...header, [field]: true }))).toThrow();
});

it('rejects algorithm confusion, wrong type, length and noncanonical trailing bits', () => {
	for (const alg of ['ES256', 'EdDSA', 'RS256', 'ML-DSA-44', undefined]) {
		expect(() => token(proof({ ...header, alg }))).toThrow();
		expect(() => token(proof({ ...header, jwk: { ...jwk, alg } }))).toThrow();
	}
	for (const pub of [
		jwk.pub.slice(0, -1) + 'B',
		jwk.pub + '=',
		encodeSigningBytes(new Uint8Array(1951)),
		encodeSigningBytes(new Uint8Array(1953)),
	]) {
		expect(() => token(proof({ ...header, jwk: { ...jwk, pub } }))).toThrow();
	}
	expect(() => token(proof({ ...header, typ: 'JWT' }))).toThrow();
	expect(() => token(proof({ ...header, jwk: { ...jwk, kty: 'EC' } }))).toThrow();
});

it('checks all compact segments, UTF-8 and the exact signature length', () => {
	const valid = proof(header);
	const malformed = encodeSigningBytes(new Uint8Array([255]));
	for (const value of [
		'',
		valid + ', ' + valid,
		valid + '.a',
		valid.slice(0, -4),
		valid + 'AAAA',
		valid + '=',
		valid.replace('.', '=.'),
		valid.replaceAll('.', '..'),
		[malformed, segment(claims), signature].join('.'),
		[segment(header), malformed, signature].join('.'),
	])
		expect(() => token(value)).toThrow();
});

it('scans both segments before JSON.parse collapses duplicate members', () => {
	const repeated = JSON.stringify(header).replace('"pub":', '"\\u0070ub":"first","pub":');
	const duplicateJwk = JSON.stringify(header).replace('"jwk":', '"jwk":{},"jwk":');
	const payload = JSON.stringify(claims).replace('"jti":', '"jti":"first","jti":');
	for (const value of [proof(repeated), proof(duplicateJwk), proof(header, payload)])
		expect(() => token(value)).toThrow('Duplicate JSON member');
});

it.each(['{"a":1,"b":2,"a":3}', '{"pub":"first","kty":"AKP","\\u0070ub":"second"}'])(
	'rejects non-adjacent duplicate names in %s',
	(text) => {
		expect(() => assertNoDuplicateJsonObjectKeys(text)).toThrow('Duplicate JSON member');
	},
);

it('caps bytes before splitting or decoding, including multibyte input', () => {
	expect(maxDpopProofBytes).toBe(12_288);
	const decode = vi.spyOn(globalThis, 'atob');
	try {
		for (const value of ['e30.e30.' + 'A'.repeat(12281), 'é'.repeat(6145)])
			expect(() => token(value)).toThrow('DPoP proof too large');
		expect(decode).not.toHaveBeenCalled();
		expect(() => token('e30.e30.' + 'A'.repeat(12280))).toThrow('Invalid signature length');
		expect(decode).toHaveBeenCalled();
	} finally {
		decode.mockRestore();
	}
});

it('rejects invalid JSON syntax and collisions at any depth', () => {
	for (const text of [
		'',
		'null',
		'[]',
		'{"x":01}',
		'{"x":1.}',
		'{"x":1e}',
		'{"x":+1}',
		'{"x":[1,]}',
		'{"x":true,}',
		'{"x":"\\q"}',
		'{"x":"\\u1"}',
		'{"x":"\n"}',
		'{}{}',
		'{',
		'{"x":[}',
		'{"x" 1}',
		'{"x":1 "y":2}',
		'{"x":[{"priv":1,"priv":2}]}',
		'{"😀":0,"\\ud83d\\ude00":1}',
		'{"a":1,"\\u0061":2}',
	])
		expect(() => assertNoDuplicateJsonObjectKeys(text)).toThrow();
	assertNoDuplicateJsonObjectKeys('{"x":' + '['.repeat(3000) + '{}' + ']'.repeat(3000) + '}');
});
