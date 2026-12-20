import { base64url, compactVerify, errors, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { expect, it, vi } from 'vitest';

import { createAkpJwksFetcher } from '#tool-access/contracts/akp-jwks-fetcher';
import { createMcpTestIssuer } from '#tool-access/contracts/mcp-token-test-fixture';

it('refuses unknown and absent kids without refetching until the 30-second cooldown ends', async () => {
	const alg = 'ML-DSA-65';
	const original = await createMcpTestIssuer();
	const rotated = await generateKeyPair(alg);
	const kid = '01940000-0000-7000-8000-000000000005';
	const nextKey = { ...(await exportJWK(rotated.publicKey)), kid, alg, use: 'sig' };
	const jwksFetch = vi
		.fn(async () =>
			Response.json({ keys: [nextKey], key_set_order: { restore_epoch: 0, generation: 2 } }),
		)
		.mockImplementationOnce(original.options.jwksFetch);
	let now = 0;
	const fetcher = createAkpJwksFetcher({ ...original.options, jwksFetch, now: () => now });
	const verify = (token: string): Promise<unknown> =>
		compactVerify(token, fetcher, { algorithms: [alg] });
	const initialToken = await original.sign({});
	await verify(initialToken);

	now = 29_999;
	const misses = await Promise.all(
		Array.from({ length: 8 }, () =>
			original.sign({}, { kid: base64url.encode(crypto.getRandomValues(new Uint8Array(16))) }),
		),
	);
	const noKid = await new SignJWT({}).setProtectedHeader({ alg }).sign(rotated.privateKey);
	const rotatedToken = await new SignJWT({})
		.setProtectedHeader({ alg, kid })
		.sign(rotated.privateKey);
	await Promise.all(
		[...misses, noKid, rotatedToken].map(async (token) => {
			await expect(verify(token)).rejects.toBeInstanceOf(errors.JWKSNoMatchingKey);
		}),
	);
	await verify(initialToken);
	expect(jwksFetch).toHaveBeenCalledTimes(1);

	now = 30_000;
	await verify(rotatedToken);
	expect(jwksFetch).toHaveBeenCalledTimes(2);
});

it('shares a single cold JWKS fetch across concurrent signature checks', async () => {
	const { options, sign } = await createMcpTestIssuer();
	const token = await sign({});
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const jwksFetch = vi.fn(async () => {
		started.resolve();
		await release.promise;
		return options.jwksFetch();
	});
	const fetcher = createAkpJwksFetcher({ ...options, jwksFetch });
	const checks = Array.from({ length: 8 }, () =>
		compactVerify(token, fetcher, { algorithms: ['ML-DSA-65'] }),
	);
	await started.promise;
	release.resolve();
	const verified = await Promise.all(checks);
	expect(verified).toHaveLength(8);
	expect(jwksFetch).toHaveBeenCalledTimes(1);
});

it.each([-1, 0.5, Number.NaN, 60_001])(
	'rejects invalid key refetch cooldown %s',
	(cooldownDurationMs) => {
		expect(() =>
			createAkpJwksFetcher({ jwksUrl: new URL('https://issuer.invalid/jwks'), cooldownDurationMs }),
		).toThrow(new RangeError('Invalid key refetch cooldown'));
	},
);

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
