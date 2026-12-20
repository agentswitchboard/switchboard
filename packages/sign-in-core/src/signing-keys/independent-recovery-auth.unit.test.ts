import { createHash, webcrypto } from 'node:crypto';

import { expect, it } from 'vitest';

import { canonicalJson } from '#sign-in-core/contracts/canonical-json';
import {
	verifyRecoveryOperator,
	recoveryOperatorKeysSchema,
} from '#sign-in-core/signing-keys/independent-recovery-auth';
import { encodeSigningBytes } from '#sign-in-core/signing-keys/pq-crypto-port';
import { bindSignInWebCrypto } from '#sign-in-core/signing-keys/webcrypto-signing';

const id = (n: number): string => '019f0000-0000-7000-8000-00000000000' + n;

it('verifies two operator keys independently and binds the operation, time, payload and target', async () => {
	const pqCrypto = bindSignInWebCrypto({
		subtle: webcrypto.subtle,
		isBuffer: (v): v is ArrayBuffer => v instanceof ArrayBuffer,
		randomBytes: (n) => new Uint8Array(n),
	});
	const operators = await Promise.all(
		[1, 2, 3].map(async (n) => {
			const key = await pqCrypto.importMlDsa65Seed(new Uint8Array(32).fill(n));
			return {
				key,
				pin: {
					keyId: id(n),
					publicKeyB64url: encodeSigningBytes(await pqCrypto.deriveMlDsa65PublicKey(key)),
				},
			};
		}),
	);
	const pins = operators.map((o) => o.pin);
	for (const invalid of [[], pins, [pins[0], pins[0]], [{ keyId: id(1), publicKeyB64url: 'bad' }]])
		expect(recoveryOperatorKeysSchema.safeParse(invalid).success).toBe(false);
	const expectedDbIdentity = id(4);
	const action = 'stageRecoveryReplacement';
	const authority = {
		pqCrypto,
		expectedDbIdentity,
		recoveryOperatorPublicKeys: recoveryOperatorKeysSchema.parse(pins.slice(0, 2)),
		now: () => 10000,
	};
	const payload = { opId: id(5), expectedGen: 2 };
	const payloadSha512 = createHash('sha512').update(canonicalJson(payload)).digest('hex');
	await Promise.all(
		operators.map(async ({ key, pin }, index) => {
			const body = {
				domain: 'sign-in',
				environment: 'test',
				opId: payload.opId,
				targetId: expectedDbIdentity,
				action,
				payloadSha512,
				issuedAtMs: 15000,
				expiresAtMs: 135000,
				signerKeyId: pin.keyId,
			};
			async function sign(fields: typeof body): Promise<typeof body & { signatureB64url: string }> {
				const bytes = new TextEncoder().encode(
					'switchboard/recovery-auth/v1\0' + canonicalJson(fields),
				);
				return {
					...fields,
					signatureB64url: encodeSigningBytes(await pqCrypto.signMlDsa65(key, bytes)),
				};
			}
			const auth = await sign(body);
			const call = { action, payload, auth };
			expect((await verifyRecoveryOperator(authority, call))?.envelope ?? null).toEqual(
				index < 2 ? auth : null,
			);
			if (index === 2) return;
			expect(
				(await verifyRecoveryOperator({ ...authority, now: () => 135000 }, call))?.envelope,
			).toEqual(auth);
			await Promise.all(
				[9999, 135001].map(async (now) =>
					expect(await verifyRecoveryOperator({ ...authority, now: () => now }, call)).toBeNull(),
				),
			);
			await Promise.all(
				[
					{ ...call, payload: { ...payload, expectedGen: 3 } },
					{ ...call, action: 'stage' },
					{ ...call, auth: { ...auth, environment: 'other' } },
				].map(async (bad) => expect(await verifyRecoveryOperator(authority, bad)).toBeNull()),
			);
			await Promise.all(
				[
					{ targetId: id(6) },
					{ opId: id(7) },
					{ expiresAtMs: 135001 },
					{ expiresAtMs: 15000 },
					{ domain: 'other' },
				].map(async (change) =>
					expect(
						await verifyRecoveryOperator(authority, {
							...call,
							auth: await sign({ ...body, ...change }),
						}),
					).toBeNull(),
				),
			);
		}),
	);
});
