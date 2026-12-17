import * as hegel from '@hegeldev/hegel';
import * as gen from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import { encodeHex } from '#tool-vault-core/vault-byte-encoding';
import {
	encodeCanonicalAad,
	encodeOrgKeyWrapAad,
	encodeDekWrapAad,
	encodeCredPayloadAad,
	encodeOAuthStateCapabilityAad,
	encodePollCapabilityAad,
} from '#tool-vault-core/vault-canonical-aad';
import { syntheticUuidV7 } from '#tool-vault-core/vault-store-test-fixture';

it('pins all five length-prefixed AAD profiles independently of insertion order', () => {
	const orgId = syntheticUuidV7(1);
	const org = { orgId, vaultEnvironment: 'test', orgKeyId: 'key-1', orgKeyGeneration: 1 };
	const platform = { vaultEnvironment: 'test', rootKeyRef: 'root-1' };
	const profiles = [
		encodeOrgKeyWrapAad({
			...org,
			...platform,
			rootProvider: 'cloudflare_secret',
			rootWrapFormat: 'aes-256-gcm/v1',
		}),
		encodeDekWrapAad({ ...org, rowId: 'row-1' }),
		encodeCredPayloadAad({
			rowVersion: 3,
			rowGeneration: 2,
			rowId: 'row-1',
			orgId,
			vaultEnvironment: 'test',
		}),
		encodeOAuthStateCapabilityAad(platform),
		encodePollCapabilityAad(platform),
	];
	expect(profiles.map(encodeHex)).toEqual([
		'53422d4141442d563100000008000000056f726749640000002430313930303030302d303030302d373030302d383030302d303030303030303030303031000000106f72674b657947656e65726174696f6e0000000131000000086f72674b65794964000000056b65792d3100000007707572706f73650000000f6f72672d6b65792d777261702f76310000000a726f6f744b657952656600000006726f6f742d310000000c726f6f7450726f766964657200000011636c6f7564666c6172655f7365637265740000000e726f6f7457726170466f726d61740000000e6165732d3235362d67636d2f7631000000107661756c74456e7669726f6e6d656e740000000474657374',
		'53422d4141442d563100000006000000056f726749640000002430313930303030302d303030302d373030302d383030302d303030303030303030303031000000106f72674b657947656e65726174696f6e0000000131000000086f72674b65794964000000056b65792d3100000007707572706f73650000000b64656b2d777261702f763200000005726f77496400000005726f772d31000000107661756c74456e7669726f6e6d656e740000000474657374',
		'53422d4141442d563100000006000000056f726749640000002430313930303030302d303030302d373030302d383030302d30303030303030303030303100000007707572706f73650000000f637265642d7061796c6f61642f76320000000d726f7747656e65726174696f6e000000013200000005726f77496400000005726f772d310000000a726f7756657273696f6e0000000133000000107661756c74456e7669726f6e6d656e740000000474657374',
		'53422d4141442d56310000000300000007707572706f73650000000e6f617574682d73746174652f76320000000a726f6f744b657952656600000006726f6f742d31000000107661756c74456e7669726f6e6d656e740000000474657374',
		'53422d4141442d56310000000300000007707572706f736500000007706f6c6c2f76320000000a726f6f744b657952656600000006726f6f742d31000000107661756c74456e7669726f6e6d656e740000000474657374',
	]);
});
it('distinguishes field boundaries, sorts unsigned UTF-8 bytes and refuses ambiguous input', () => {
	expect(encodeCanonicalAad({ a: 'bc' })).not.toEqual(encodeCanonicalAad({ ab: 'c' }));
	expect(encodeCanonicalAad({ k: 'a|b' })).not.toEqual(encodeCanonicalAad({ k: 'a', x: 'b' }));
	expect(encodeHex(encodeCanonicalAad({ 𐀀: '', '\ue000': '' }))).toBe(
		'53422d4141442d56310000000200000003ee80800000000000000004f090808000000000',
	);
	for (const key of ['', 'bad\x00', '\x1f', '\x7f', '\ud800'])
		expect(() => encodeCanonicalAad({ [key]: 'value' })).toThrow();
	expect(() =>
		encodeCanonicalAad([
			['a', '1'],
			['a', '2'],
		]),
	).toThrow();
	expect(() => encodeCanonicalAad({ a: '\udfff' })).toThrow();
});
it('encodes maps identically exactly when all key/value pairs agree', async () => {
	const maps = gen.maps(
		gen.text({ minCodepoint: 32, excludeCharacters: '\x7f', minSize: 1, maxSize: 12 }),
		gen.text({ maxSize: 32 }),
		{ maxSize: 8 },
	);
	let distinct = 0;
	let checked = 0;
	await hegel.testAsync(
		async (tc) => {
			const left = tc.draw(maps);
			const right = tc.draw(maps);
			const same =
				left.size === right.size && [...left].every(([key, value]) => right.get(key) === value);
			const bytes = encodeCanonicalAad(Object.fromEntries(left));
			expect(bytes).toEqual(encodeCanonicalAad([...left].toReversed()));
			expect(encodeHex(bytes) === encodeHex(encodeCanonicalAad(Object.fromEntries(right)))).toBe(
				same,
			);
			checked += 1;
			if (!same) distinct += 1;
		},
		{ testCases: 300, seed: 20261216, derandomize: true, database: hegel.Database.disabled },
	);
	expect(checked).toBeGreaterThanOrEqual(300);
	expect(distinct).toBeGreaterThan(0);
});
