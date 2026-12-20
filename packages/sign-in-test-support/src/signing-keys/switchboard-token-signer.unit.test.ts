import { createSwitchboardTokenSigner } from '@agent-collaboration/sign-in-core';
import { importJWK, jwtVerify } from 'jose';
import { expect, it, vi } from 'vitest';

import {
	audiences,
	issued,
	profileExamples,
	webInput,
} from '#sign-in-test-support/signing-keys/profile-examples';
import { pqCrypto, kid } from '#sign-in-test-support/signing-keys/signing-fixtures';
import { unitCustody, platform } from '#sign-in-test-support/signing-keys/unit-custody';

it.each(profileExamples)(
	'binds $profile claims, protected header, issuer, audience and expiry',
	async ({ profile, claims }) => {
		const custody = await unitCustody();
		const signer = createSwitchboardTokenSigner({ custody, platform, pqCrypto, audiences });
		const signed = await signer.signToken({ profile, claims });
		if (!signed.ok) throw new Error(signed.reason);
		expect(await signer.verifyToken({ profile, token: signed.token })).toEqual({
			ok: true,
			kid,
			claims,
		});
		const key = await importJWK(
			{ kty: 'AKP', alg: 'ML-DSA-65', pub: custody.key.publicKeyB64url },
			'ML-DSA-65',
		);
		const checked = await jwtVerify(signed.token, key, {
			currentDate: new Date(issued * 1000),
			issuer: audiences.issuer,
			audience: claims.aud,
			algorithms: ['ML-DSA-65'],
		});
		expect(checked.payload).toEqual(claims);
		expect(checked.protectedHeader).toEqual({
			kid,
			alg: 'ML-DSA-65',
			typ: profile === 'organization-statement' ? 'fleet-organization-stamp+jwt' : 'at+jwt',
		});
		await Promise.all(
			[
				{ iss: 'https://wrong.example.invalid' },
				{ sub: '' },
				{ aud: 'untrusted' },
				{ exp: issued },
				{ exp: claims.exp + 1 },
				{ iat: issued + 1 },
				...(claims.exp - issued === 60 ? [{ exp: claims.exp - 1 }] : []),
			].map(async (change) => {
				await expect(
					signer.signToken({ profile, claims: { ...claims, ...change } }),
				).resolves.toEqual({ ok: false, reason: 'invalid-claims' });
			}),
		);
		const [header, payload, signature] = signed.token.split('.');
		expect(
			(await signer.verifyToken({ profile, token: [header, payload, 'A'.repeat(4412)].join('.') }))
				.ok,
		).toBe(false);
		await Promise.all(
			['EdDSA', 'ES256', 'RS256', 'none'].map(async (alg) => {
				const changed = Buffer.from(JSON.stringify({ ...checked.protectedHeader, alg })).toString(
					'base64url',
				);
				expect(
					await signer.verifyToken({ profile, token: [changed, payload, signature].join('.') }),
				).toEqual({ ok: false, reason: 'unsupported-algorithm' });
			}),
		);
	},
);
it('rejects unlisted profiles and protected overrides before reading custody', async () => {
	const custody = await unitCustody();
	const read = vi
		.spyOn(custody, 'readFreshCustodySnapshot')
		.mockResolvedValue({ state: null, keys: [] });
	const signer = createSwitchboardTokenSigner({ custody, platform, pqCrypto, audiences });
	expect(await signer.signToken({ ...webInput, profile: 'unknown' })).toEqual({
		ok: false,
		reason: 'unknown-profile',
	});
	await Promise.all(
		['alg', 'kid', 'typ'].map(async (field) => {
			expect(
				await signer.signToken({ ...webInput, headerOverride: { [field]: 'override' } }),
			).toEqual({ ok: false, reason: 'callback-override-refused' });
		}),
	);
	expect(read).not.toHaveBeenCalled();
	expect(await signer.signToken(webInput)).toEqual({ ok: false, reason: 'uninitialized' });
});
it.each([
	'revoked',
	'retired',
	'fenced',
	'recovering',
	'keySetGeneration',
	'restoreEpoch',
	'grace',
] as const)('watermark precedes signing and %s is checked before release', async (mode) => {
	const custody = await unitCustody();
	const events: string[] = [];
	const signing = vi.fn<typeof pqCrypto.signMlDsa65>(async (key, data) => {
		events.push('sign');
		const signature = await pqCrypto.signMlDsa65(key, data);
		if (mode === 'fenced' || mode === 'recovering') custody.state.lifecycleMode = mode;
		else if (mode === 'restoreEpoch' || mode === 'keySetGeneration') custody.state[mode] += 1;
		else custody.key.slot = mode;
		return signature;
	});
	const signer = createSwitchboardTokenSigner({
		platform,
		pqCrypto: { ...pqCrypto, signMlDsa65: signing },
		audiences,
		custody: {
			...custody,
			advanceWatermark: async (input) => {
				expect(input).toEqual({ kid, track: 'other', exp: issued + 300 });
				events.push('committed');
				return true;
			},
		},
	});
	const result = await signer.signToken(webInput);
	expect(events).toEqual(['committed', 'sign']);
	if (mode === 'grace') expect(result.ok).toBe(true);
	else expect(result).toEqual({ ok: false, reason: 'signing-key-revoked-or-fenced' });
});
it.each(['revoked', 'retired'] as const)(
	'refuses a valid signature immediately after its key becomes %s',
	async (slot) => {
		const custody = await unitCustody();
		const signer = createSwitchboardTokenSigner({ custody, platform, pqCrypto, audiences });
		const signed = await signer.signToken(webInput);
		if (!signed.ok) throw new Error(signed.reason);
		const input = { profile: webInput.profile, token: signed.token };
		expect((await signer.verifyToken(input)).ok).toBe(true);
		custody.key.slot = slot;
		expect(await signer.verifyToken(input)).toEqual({
			ok: false,
			reason: 'signing-key-unavailable',
		});
	},
);

it('distinguishes a failed verification snapshot read from malformed token input', async () => {
	const custody = await unitCustody();
	const signer = createSwitchboardTokenSigner({ custody, platform, pqCrypto, audiences });
	const signed = await signer.signToken(webInput);
	if (!signed.ok) throw new Error(signed.reason);
	const read = vi
		.spyOn(custody, 'readFreshCustodySnapshot')
		.mockRejectedValue(new Error('Database unavailable'));
	const { profile } = webInput;
	expect(await signer.verifyToken({ profile, token: signed.token })).toEqual({
		ok: false,
		reason: 'store-unavailable',
	});
	const [head, body] = signed.token.split('.');
	expect(await signer.verifyToken({ profile, token: [head, body, '!'].join('.') })).toEqual({
		ok: false,
		reason: 'invalid-token',
	});
	expect(read).toHaveBeenCalledTimes(1);
});

it('never invokes signing on a lost watermark guard', async () => {
	const custody = await unitCustody();
	const signing = vi.fn<typeof pqCrypto.signMlDsa65>((key, data) =>
		pqCrypto.signMlDsa65(key, data),
	);
	const signer = createSwitchboardTokenSigner({
		platform,
		pqCrypto: { ...pqCrypto, signMlDsa65: signing },
		audiences,
		custody: { ...custody, advanceWatermark: async () => false },
	});
	expect(await signer.signToken(webInput)).toEqual({ ok: false, reason: 'watermark-refused' });
	expect(signing).not.toHaveBeenCalled();
});
