import { compactVerify, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { expect, it, vi } from 'vitest';

import { createAkpJwksFetcher } from '#tool-access/contracts/akp-jwks-fetcher';

it('V12 keeps the high water mark after expiry and refuses an entire invalid key set', async () => {
	const alg = 'ML-DSA-65';
	const kid = '019f0000-0000-7000-8000-000000000021';
	const pair = await generateKeyPair(alg);
	const key = { ...(await exportJWK(pair.publicKey)), kid, alg, use: 'sig' };
	const token = await new SignJWT({ sub: 'fixture' })
		.setProtectedHeader({ alg, kid })
		.sign(pair.privateKey);
	let now = 100;
	const document = { keys: [key], key_set_order: { generation: 2, restore_epoch: 1 } };
	let response: unknown = document;
	const jwksFetch = vi.fn(async () => Response.json(response));
	const fetcher = createAkpJwksFetcher({
		jwksUrl: new URL('https://issuer.invalid/jwks'),
		jwksFetch,
		now: () => now,
	});
	const verify = (): Promise<unknown> => compactVerify(token, fetcher, { algorithms: [alg] });
	await verify();
	now += 60000;
	await verify();
	expect(jwksFetch).toHaveBeenCalledTimes(1);
	now++;
	response = { ...document, key_set_order: { restore_epoch: 0, generation: 100 } };
	await expect(verify()).rejects.toThrow('regressive-key-set-order');
	response = { ...document, keys: [{ ...key, pub: 'A'.repeat(2603) }] };
	await expect(verify()).rejects.toThrow('conflicting-key-set-at-same-order');
	const more = [2, 3, 4].map((n) => ({ ...key, kid: kid.slice(0, -1) + n }));
	await Promise.all(
		[
			[key, key],
			[key, ...more],
			[key, { ...more[0], kty: 'OKP' }],
		].map(async (keys) => {
			const getKey = createAkpJwksFetcher({
				jwksUrl: new URL('https://issuer.invalid/jwks'),
				jwksFetch: async () => Response.json({ ...document, keys }),
				now: () => now,
			});
			await expect(compactVerify(token, getKey, { algorithms: [alg] })).rejects.toThrow(
				'invalid-key-set',
			);
		}),
	);
	response = { ...document, key_set_order: { restore_epoch: 1, generation: 3 } };
	await verify();
	expect(jwksFetch).toHaveBeenCalledTimes(4);
});
