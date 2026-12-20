import {
	isSealedSignInSeed,
	parseSignInDualSlotBindings,
	identifyKek,
	rewrapSignInSigningSeed,
	sealSignInSigningSeed,
	unwrapAndDeriveSignInKey,
	signInUnwrapStages,
	type SignInPqCrypto,
} from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import {
	entry,
	readingKeys,
	dbIdentity,
	fixtureId,
	kid,
	pqCrypto,
	wrap,
} from '#sign-in-test-support/signing-keys/signing-fixtures';
const vector =
	'AQEkMDE5ZjAwMDAtMDAwMC03MDAwLTgwMDAtMDAwMDAwMDAwMDAxBAQEBAQEBAQEBAQE7aNZQpu6uUulTpy-kleugHca66UuLuc2yYH_v8E6uRciNRGnver3PSFFY4SSyPgP';
it('seals the independent AES-GCM vector and clears input even on failure', async () => {
	const seed = new Uint8Array(32).fill(2);
	const sealed = await wrap(seed);
	expect(sealed.row.wrappedSeedB64url).toBe(vector);
	expect(seed).toEqual(new Uint8Array(32));
	expect(isSealedSignInSeed(sealed)).toBe(true);
	for (const fake of [
		seed,
		vector,
		{ row: sealed.row },
		Object.create(Object.getPrototypeOf(sealed)),
	])
		expect(isSealedSignInSeed(fake)).toBe(false);
	seed.fill(2);
	await expect(
		wrap(seed, {
			...pqCrypto,
			encryptAes256Gcm: async () => {
				throw new Error('unavailable');
			},
		}),
	).rejects.toThrow();
	expect(seed).toEqual(new Uint8Array(32));
});
it('rotates a verified envelope without requiring the caller to supply or recover the seed', async () => {
	const { row } = await sealSignInSigningSeed({
		kid,
		dbIdentity,
		pqCrypto,
		authorizedWriteSlot: entry,
	});
	const next = {
		...entry,
		generation: 2,
		kek_id: fixtureId(4),
		key_b64url: Buffer.alloc(32, 7).toString('base64url'),
	};
	const rotating = await parseSignInDualSlotBindings({ slotA: entry, slotB: next }, pqCrypto);
	const newOnly = await parseSignInDualSlotBindings({ slotB: next }, pqCrypto);
	const readableIdentities = [
		await identifyKek('slotA', entry, pqCrypto),
		await identifyKek('slotB', next, pqCrypto),
	];
	const opened: Uint8Array[] = [];
	let writes = 0;
	const port: SignInPqCrypto = {
		...pqCrypto,
		async decryptAes256Gcm(input) {
			const bytes = await pqCrypto.decryptAes256Gcm(input);
			opened.push(bytes);
			return bytes;
		},
		async encryptAes256Gcm(input) {
			writes++;
			return pqCrypto.encryptAes256Gcm(input);
		},
	};
	const input = {
		row,
		expectedDbIdentity: dbIdentity,
		pqCrypto: port,
		bindings: rotating,
		readableIdentities,
		authorizedWriteSlot: next,
	};
	const result = await rewrapSignInSigningSeed(input);
	if (!result.ok) throw new Error(result.reason);
	expect(result.stages).toEqual(signInUnwrapStages);
	expect(isSealedSignInSeed(result.sealedSeed)).toBe(true);
	const rotated = result.sealedSeed.row;
	expect(rotated).toMatchObject({
		kid,
		dbIdentity,
		kekId: next.kek_id,
		publicKeyB64url: row.publicKeyB64url,
	});
	expect(rotated.wrappedSeedB64url).not.toBe(row.wrappedSeedB64url);
	const verified = await unwrapAndDeriveSignInKey({
		row: rotated,
		expectedDbIdentity: dbIdentity,
		pqCrypto,
		bindings: newOnly,
		readableIdentities,
	});
	expect(verified.ok).toBe(true);
	expect(
		await rewrapSignInSigningSeed({ ...input, bindings: newOnly, readableIdentities }),
	).toMatchObject({
		ok: false,
		reason: 'kek-unavailable',
		failedStage: 'kek-lookup-attempted',
	});
	const mismatched = { ...row, publicKeyB64url: Buffer.alloc(1952).toString('base64url') };
	expect(await rewrapSignInSigningSeed({ ...input, row: mismatched })).toEqual({
		ok: false,
		reason: 'signing-key-tampered',
		failedStage: 'public-key-compared',
		stages: signInUnwrapStages,
	});
	expect(writes).toBe(1);
	expect(opened).toHaveLength(2);
	for (const bytes of opened) expect(bytes.every((byte) => byte === 0)).toBe(true);
});

const slots = (slotB: unknown): ReturnType<typeof parseSignInDualSlotBindings> =>
	parseSignInDualSlotBindings({ slotA: entry, slotB }, pqCrypto);

it('rejects legacy roles, malformed key material and collisions without disclosing bytes', async () => {
	const read = { ...entry, generation: 2, kek_id: fixtureId(4) };
	expect((await slots(read)).slotB.kind).toBe('present');
	await Promise.all(
		[
			[],
			[read],
			[entry, entry],
			{ ...read, kek_id: entry.kek_id },
			{ ...read, generation: 1 },
			...[
				{ role: 'read' },
				{ role: 'write' },
				{ extra: true },
				{ generation: 0 },
				{ generation: 0x1_0000_0000 },
				{ key_b64url: 'A'.repeat(42) + 'B' },
				{ key_b64url: 'AAAA' },
				{ key_b64url: entry.key_b64url + '=' },
				{ kek_id: entry.kek_id.toUpperCase() },
			].map((change) => ({ ...read, ...change })),
		].map(async (value) => {
			const { slotB } = await slots(value);
			expect(slotB.kind).toBe('malformed');
			expect(JSON.stringify(slotB)).not.toContain(entry.key_b64url);
		}),
	);
});
it('stops at the first failed stage and wipes decrypted bytes', async () => {
	const { row } = await wrap(new Uint8Array(32).fill(2));
	const altered = (index: number): string => {
		const bytes = Buffer.from(row.wrappedSeedB64url, 'base64url');
		bytes[index] = 0;
		return bytes.toString('base64url');
	};
	const stages = [
		'row-scope-checked',
		'length-checked',
		'fixed-header-checked',
		'header-kek-id-parsed',
		'row-kek-id-matched',
		'aad-built',
		'kek-lookup-attempted',
		'aead-opened',
		'key-derived',
		'public-key-compared',
	];
	expect(signInUnwrapStages).toEqual(stages);
	let opened: Uint8Array<ArrayBuffer> | undefined;
	const port: SignInPqCrypto = {
		...pqCrypto,
		async decryptAes256Gcm(input) {
			opened = await pqCrypto.decryptAes256Gcm(input);
			return opened;
		},
	};
	const input = { row, pqCrypto: port, ...(await readingKeys()), expectedDbIdentity: dbIdentity };
	expect(await unwrapAndDeriveSignInKey(input)).toMatchObject({ ok: true, stages });
	expect(opened).toEqual(new Uint8Array(32));
	const cases = [
		{ dbIdentity: fixtureId(9) },
		{ wrappedSeedB64url: 'AA' },
		{ wrappedSeedB64url: altered(1) },
		{ wrappedSeedB64url: altered(3) },
		{ kekId: fixtureId(4) },
		{ kid: 'invalid' },
		{},
		{ kid: fixtureId(5) },
		{},
		{ publicKeyB64url: Buffer.alloc(1952).toString('base64url') },
	];
	await Promise.all(
		cases.map(async (change, index) => {
			let captured: Uint8Array | undefined;
			const result = await unwrapAndDeriveSignInKey({
				...input,
				row: { ...row, ...change },
				bindings:
					index === 6
						? await parseSignInDualSlotBindings(
								{ slotA: { ...entry, kek_id: fixtureId(9) } },
								pqCrypto,
							)
						: input.bindings,
				pqCrypto:
					index === 8
						? {
								...port,
								importMlDsa65Seed: async (seed) => {
									captured = seed;
									throw new Error('failed');
								},
							}
						: port,
			});
			expect(result).toMatchObject({
				ok: false,
				failedStage: stages[index],
				stages: stages.slice(0, index + 1),
				reason: index === 6 ? 'kek-unavailable' : 'signing-key-tampered',
			});
			if (index === 8) expect(captured).toEqual(new Uint8Array(32));
		}),
	);
});
