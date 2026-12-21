import { buildValidatedAkpJwks, createAkpJwksCacheGuard } from '@agent-collaboration/sign-in-core';
import { expect, it, vi } from 'vitest';

import { kid, fixtureId, dbIdentity } from '#sign-in-test-support/signing-keys/signing-fixtures';
import { unitCustody } from '#sign-in-test-support/signing-keys/unit-custody';
it('binds published keys to identity, recovery stage and derived public bytes', async () => {
	const custody = await unitCustody();
	const unwrap = vi.spyOn(custody, 'unwrap');
	custody.state.dbIdentity = fixtureId(11);
	expect(await buildValidatedAkpJwks(custody)).toEqual({ ok: false, reason: 'recovery-required' });
	custody.state.dbIdentity = dbIdentity;
	custody.state.lifecycleMode = 'fenced';
	expect(await buildValidatedAkpJwks(custody)).toEqual({ ok: false, reason: 'fenced' });
	expect(unwrap).not.toHaveBeenCalled();
	custody.state.lifecycleMode = 'recovering';
	custody.state.recoveryStagedKid = kid;
	custody.key.slot = 'staged';
	const publish = (): ReturnType<typeof buildValidatedAkpJwks> =>
		buildValidatedAkpJwks({
			...custody,
			readFreshCustodySnapshot: async () => ({
				state: custody.state,
				keys: [custody.key, { ...custody.key, kid: fixtureId(5), slot: 'active' }],
			}),
		});
	expect(await publish()).toEqual({
		ok: true,
		cacheControl: 'public, max-age=60',
		document: {
			keys: [{ alg: 'ML-DSA-65', kty: 'AKP', use: 'sig', kid, pub: custody.key.publicKeyB64url }],
			key_set_order: { restore_epoch: 0, generation: 1 },
		},
	});
	expect(unwrap).toHaveBeenCalledTimes(1);
	custody.key.publicKeyB64url = 'AA';
	expect(await publish()).toEqual({ ok: false, reason: 'signing-key-tampered' });
});
it('excludes revoked and retired keys before unwrapping normal-mode JWKS rows', async () => {
	const custody = await unitCustody();
	const unwrap = vi.spyOn(custody, 'unwrap');
	const cleared = { ...custody.key, wrappedSeedB64url: null, kekId: null };
	const published = await buildValidatedAkpJwks({
		...custody,
		readFreshCustodySnapshot: async () => ({
			state: custody.state,
			keys: [
				{ ...cleared, kid: fixtureId(5), slot: 'revoked' },
				custody.key,
				{ ...cleared, kid: fixtureId(6), slot: 'retired' },
			],
		}),
	});
	if (!published.ok) throw new Error(published.reason);
	expect(published.document.keys.map((key) => key.kid)).toEqual([kid]);
	expect(unwrap).toHaveBeenCalledTimes(1);
});

it('rejects a bad set as a whole without refreshing, replacing or lowering the freshness floor', async () => {
	expect(() => createAkpJwksCacheGuard({ maxCacheAgeMs: 60001 })).toThrow();
	const cache = createAkpJwksCacheGuard();
	const published = await buildValidatedAkpJwks(await unitCustody());
	if (!published.ok) throw new Error(published.reason);
	const doc = published.document;
	const first = doc.keys[0];
	if (!first) throw new Error('missing key');
	const second = { ...first, kid: fixtureId(7) };
	expect(cache.accept(doc, 0).ok).toBe(true);
	for (const keys of [
		[],
		[first, first],
		[1, 2, 3, 4].map((num) => ({ ...first, kid: fixtureId(num) })),
		...[
			{ priv: 'hidden' },
			{ x: 'extra' },
			{ kty: 'RSA' },
			{ alg: 'EdDSA' },
			{ use: 'enc' },
			{ pub: 'AA' },
			{ kid: 'bad' },
		].map((changes) => [first, { ...second, ...changes }]),
	]) {
		expect(cache.accept({ ...doc, keys }, 100)).toEqual({ ok: false, reason: 'invalid-key-set' });
	}
	expect(cache.accept({ ...doc, keys: [second] }, 100)).toEqual({
		ok: false,
		reason: 'conflicting-key-set-at-same-order',
	});
	expect(cache.readFresh(60000)).toEqual({ ok: true, document: doc });
	expect(cache.readFresh(60001)).toEqual({ ok: false, reason: 'expired' });
	expect(cache.accept(doc, 60002).ok).toBe(true);
	expect(
		cache.accept({ ...doc, key_set_order: { generation: 0, restore_epoch: 1 } }, 60003).ok,
	).toBe(true);
	expect(cache.accept(doc, 60004)).toEqual({ ok: false, reason: 'regressive-key-set-order' });
});
