import { describe, expect, it } from 'vitest';

import {
	canonicalCallArguments,
	hashCallArguments,
} from '#tool-access/contracts/call-argument-digest';
// Frozen SHA-512 vectors computed independently with Node crypto over the literal UTF-8 bytes.
describe('approval call-argument digest bytes', () => {
	it.each([Symbol('unsupported'), (): void => {}])(
		'keeps the rejection of unserializable top-level values',
		async (input) => {
			await expect(hashCallArguments(input)).rejects.toThrow(TypeError);
		},
	);
	it.each([
		{
			input: null,
			bytes: 'null',
			digest:
				'BPj_JoJgSGLkBb-I3hAu13EKxFwSBZV2JeTuPl9aIkHkU2FKzEUTRbkbr8iPOIBAGcdJJERZVnTpToz0vlOBfw',
		},
		{
			input: { b: 2, a: [1, null, { z: true, x: '雪' }] },
			bytes: '{"a":[1,null,{"x":"雪","z":true}],"b":2}',
			digest:
				'M8fOGkuvgtziswIe6nIkGhoZRDbb3Nap8vyEF_IpAjgHDF6aWKSDnnOrirnH7aC73g3Y2vEzNW5Nfc0xZpLo0g',
		},
		{
			input: { z: null, omitted: undefined, a: 1 },
			bytes: '{"a":1,"z":null}',
			digest:
				'6LSn_0wMHaTT0-lTxzkE7dfudJTXDYPtXWExIWxol784IRNxR0Xy8czSQMzx4B8yjGQsrtG28KKsYD1WDgQYmQ',
		},
	])('retains canonical bytes $bytes', async ({ input, bytes, digest }) => {
		expect(canonicalCallArguments(input)).toBe(bytes);
		expect(await hashCallArguments(input)).toBe(digest);
	});
	it('ignores object order and allowed omissions, and binds changed arguments', async () => {
		expect(await hashCallArguments({ a: 1, z: null })).toBe(
			'6LSn_0wMHaTT0-lTxzkE7dfudJTXDYPtXWExIWxol784IRNxR0Xy8czSQMzx4B8yjGQsrtG28KKsYD1WDgQYmQ',
		);
		expect(await hashCallArguments({ a: 2, z: null })).not.toBe(
			'6LSn_0wMHaTT0-lTxzkE7dfudJTXDYPtXWExIWxol784IRNxR0Xy8czSQMzx4B8yjGQsrtG28KKsYD1WDgQYmQ',
		);
	});
});
