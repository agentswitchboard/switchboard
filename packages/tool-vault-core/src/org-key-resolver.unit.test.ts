import { expect, it, vi } from 'vitest';

import {
	OrgKeyResolver,
	importNonExtractableOrgHkdfKey,
	type OrgKeyResolveResult,
} from '#tool-vault-core/org-key-resolver';
async function makeKey(name: string): Promise<OrgKeyResolveResult> {
	const raw = new Uint8Array(32).fill(4);
	const hkdfBaseKey = await importNonExtractableOrgHkdfKey(raw);
	expect(raw).toEqual(new Uint8Array(32));
	expect(hkdfBaseKey).toMatchObject({
		extractable: false,
		algorithm: { name: 'HKDF' },
		usages: ['deriveKey'],
	});
	return { ok: true, key: { orgKeyId: name, orgKeyGeneration: 1, hkdfBaseKey } };
}
it('clears even an invalid buffer on failure', async () => {
	const bad = new Uint8Array(31).fill(9);
	await expect(importNonExtractableOrgHkdfKey(bad)).rejects.toThrow();
	expect(bad).toEqual(new Uint8Array(31));
});
for (const kind of ['generation', 'bootstrap']) {
	it(`coalesces ten cold ${kind} requests and isolates a replacement flight`, async () => {
		const resolver = new OrgKeyResolver();
		const resolve = (load: () => Promise<OrgKeyResolveResult>): Promise<OrgKeyResolveResult> =>
			kind === 'bootstrap' ? resolver.resolveBootstrap(load) : resolver.resolveGeneration(1, load);
		const old = Promise.withResolvers<OrgKeyResolveResult>();
		const current = Promise.withResolvers<OrgKeyResolveResult>();
		const load = vi.fn(() => old.promise);
		const burst = Promise.all(Array.from({ length: 10 }, () => resolve(load)));
		await Promise.resolve();
		expect(load).toHaveBeenCalledTimes(1);
		resolver.invalidateAll();
		const replacement = resolve(() => current.promise);
		const stale = await makeKey('stale');
		old.resolve(stale);
		expect(await burst).toEqual(Array.from({ length: 10 }, () => stale));
		const another = resolve(load);
		const fresh = await makeKey('fresh');
		current.resolve(fresh);
		expect(await replacement).toEqual(fresh);
		expect(await another).toEqual(fresh);
		expect(await resolver.resolveGeneration(1, load)).toEqual(fresh);
		expect(load).toHaveBeenCalledTimes(1);
	});
	it(`retries ${kind} after errors and stale writers, and respects missing-key invalidation`, async () => {
		const resolver = new OrgKeyResolver();
		const resolve = (load: () => Promise<OrgKeyResolveResult>): Promise<OrgKeyResolveResult> =>
			kind === 'bootstrap' ? resolver.resolveBootstrap(load) : resolver.resolveGeneration(1, load);
		await expect(
			resolve(() => {
				throw new Error('sync');
			}),
		).rejects.toThrow('sync');
		await expect(resolve(() => Promise.reject(new Error('rejected')))).rejects.toThrow('rejected');
		expect(await resolve(async () => ({ ok: false, reason: 'stale_writer' }))).toEqual({
			ok: false,
			reason: 'stale_writer',
		});
		expect(await resolve(async () => ({ ok: false, reason: 'root_key_missing' }))).toEqual({
			ok: false,
			reason: 'root_key_missing',
		});
		if (kind === 'generation') {
			expect(await resolve(() => makeKey('premature'))).toEqual({
				ok: false,
				reason: 'root_key_missing',
			});
			resolver.invalidateAll();
		}
		expect(await resolve(() => makeKey('retried'))).toMatchObject({
			ok: true,
			key: { orgKeyId: 'retried' },
		});
	});
}
