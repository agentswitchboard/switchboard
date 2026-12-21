import { createPrivateKey, createPublicKey } from 'node:crypto';

import { importJWK, jwtVerify } from 'jose';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { startCustodyHost } from '#sign-in-test-support/signing-keys/custody-host';
import { issued } from '#sign-in-test-support/signing-keys/profile-examples';

const legs = ['node', 'workerd'] as const;
const interopSchema = z.object({
	pub: z.string(),
	signature: z.string(),
	extractable: z.literal(false),
	verified: z.boolean(),
});
it('Node and workerd derive identical AKP bytes and verify each other', async () => {
	const node = await startCustodyHost('node');
	try {
		const worker = await startCustodyHost('workerd');
		try {
			const first = interopSchema.parse(await node.run({ kind: 'interop' }));
			const second = interopSchema.parse(
				await worker.run({ kind: 'interop', peer: first.signature }),
			);
			const last = interopSchema.parse(await node.run({ kind: 'interop', peer: second.signature }));
			expect(first.pub).toBe(second.pub);
			expect(Buffer.from(first.pub, 'base64url')).toHaveLength(1952);
			expect(Buffer.from(first.signature, 'base64url')).toHaveLength(3309);
			expect(Buffer.from(second.signature, 'base64url')).toHaveLength(3309);
			expect([second.verified, last.verified]).toEqual([true, true]);
		} finally {
			await worker.close();
		}
	} finally {
		await node.close();
	}
});
it.each(legs)(
	'proves retry isolation, emergency rotation, both retirement limits and two-database recovery on %s',
	async (leg) => {
		const host = await startCustodyHost(leg);
		try {
			async function rotate(track: 'other' | 'statement'): Promise<void> {
				expect(
					await host.run({ kind: 'rotation', track, lifetime: 100, emergency: true, rounds: 1 }),
				).toEqual({ track, emergencies: 1, generation: 7 });
			}
			await rotate('other');
			await rotate('statement');
			expect(await host.run({ kind: 'recovery', epoch: 3 })).toBe('recovered');
		} finally {
			await host.close();
		}
	},
);
it.each(legs)(
	'scans SQLite storage on %s at each custody boundary with a positive control',
	async (leg) => {
		const host = await startCustodyHost(leg);
		try {
			const seed = Buffer.from(Array.from({ length: 32 }, (_, index) => 31 + index));
			const der = Buffer.concat([
				Buffer.from('3034020100300b060960864801650304031204228020', 'hex'),
				seed,
			]);
			const synthetic = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
			const encoded = synthetic.export({ format: 'der', type: 'pkcs8' });
			const expanded = encoded.subarray(-4032);
			const rawPublic = createPublicKey(synthetic)
				.export({ format: 'der', type: 'spki' })
				.subarray(-1952);
			expect(
				expanded.length === 4032 && expanded.subarray(0, 32).equals(rawPublic.subarray(0, 32)),
			).toBe(true);
			// A private portion also catches SQLite overflow pages splitting the expanded key.
			const patterns = [
				seed,
				der,
				Buffer.from(seed.toString('base64url')),
				expanded,
				expanded.subarray(32, 64),
			];
			const result = z
				.object({
					token: z.string(),
					document: z.object({
						keys: z.tuple([
							z.object({ pub: z.string(), kty: z.literal('AKP'), alg: z.literal('ML-DSA-65') }),
						]),
					}),
				})
				.parse(await host.run({ kind: 'storage', step: 'issue' }));
			const key = await importJWK(result.document.keys[0], 'ML-DSA-65');
			const verified = await jwtVerify(result.token, key, {
				algorithms: ['ML-DSA-65'],
				currentDate: new Date(issued * 1000),
			});
			expect(verified.payload.aud).toBe('web');
			expect(await host.scan(patterns)).toEqual([false, false, false, false, false]);
			async function verifyStep(step: 'rewrap' | 'retire' | 'restart'): Promise<void> {
				if (step === 'restart') await host.restart();
				expect(await host.run({ kind: 'storage', step })).toBe(step);
				expect(await host.scan(patterns)).toEqual([false, false, false, false, false]);
			}
			await verifyStep('rewrap');
			await verifyStep('retire');
			await verifyStep('restart');
			expect(await host.run({ kind: 'storage', step: 'positive' })).toBe('positive');
			expect(await host.scan(patterns)).toEqual([true, false, false, false, false]);
		} finally {
			await host.close();
		}
	},
);
