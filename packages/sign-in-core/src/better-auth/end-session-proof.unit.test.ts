import { SignJWT, decodeProtectedHeader } from 'jose';
import { expect, it } from 'vitest';

import {
	mintEndSessionProof,
	verifyEndSessionProof,
} from '#sign-in-core/better-auth/end-session-proof';

const issuer = 'https://auth.example.invalid';
const key = 'synthetic-dedicated-end-session-key-'.repeat(2);
const now = 2_208_988_800_000;
const sid = '019f0000-0000-7000-8000-00000000d240';
const sub = '019f0000-0000-7000-8000-00000000d241';
const jti = '019f0000-0000-7000-8000-00000000d242';
const claims = { iss: issuer, aud: issuer, sid, sub, jti, iat: now / 1000, exp: now / 1000 + 60 };

it('issues a dedicated sixty-second HMAC proof and refuses it at the expiry boundary', async () => {
	const proof = await mintEndSessionProof({ issuer, key, sid, sub, jti, now });
	expect(decodeProtectedHeader(proof)).toEqual({
		alg: 'HS256',
		typ: 'switchboard-end-session+jwt',
	});
	expect(await verifyEndSessionProof({ proof, issuer, key, now })).toEqual({
		kind: 'verified',
		claims,
	});
	expect(await verifyEndSessionProof({ proof, issuer, key, now: now + 60_000 })).toEqual({
		kind: 'refused',
	});
	expect(
		await verifyEndSessionProof({ proof, issuer, key: 'other-dedicated-key-'.repeat(4), now }),
	).toEqual({ kind: 'refused' });
});

it.each([
	{ alg: 'HS384', typ: 'switchboard-end-session+jwt', payload: claims },
	{ alg: 'HS256', typ: 'JWT', payload: claims },
	{
		alg: 'HS256',
		typ: 'switchboard-end-session+jwt',
		payload: { ...claims, iss: 'https://app.example.invalid' },
	},
	{
		alg: 'HS256',
		typ: 'switchboard-end-session+jwt',
		payload: { ...claims, aud: 'https://app.example.invalid' },
	},
	{
		alg: 'HS256',
		typ: 'switchboard-end-session+jwt',
		payload: { ...claims, exp: claims.iat + 61 },
	},
	{ alg: 'HS256', typ: 'switchboard-end-session+jwt', payload: { ...claims, iat: claims.iat + 1 } },
	{ alg: 'HS256', typ: 'switchboard-end-session+jwt', payload: { ...claims, jti: '' } },
])('refuses a signed proof outside its dedicated profile %j', async ({ alg, typ, payload }) => {
	const proof = await new SignJWT(payload)
		.setProtectedHeader({ alg, typ })
		.sign(new TextEncoder().encode(key));
	expect(await verifyEndSessionProof({ proof, issuer, key, now })).toEqual({ kind: 'refused' });
});
