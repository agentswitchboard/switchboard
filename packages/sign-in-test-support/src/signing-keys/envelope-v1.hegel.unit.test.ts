import {
	unwrapAndDeriveSignInKey,
	buildSignInEnvelopeV1Aad,
} from '@agent-collaboration/sign-in-core';
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import {
	wrap,
	pqCrypto,
	dbIdentity,
	readingKeys,
	entry,
	kid,
} from '#sign-in-test-support/signing-keys/signing-fixtures';

it('authenticates all 99 envelope bytes and all six length-prefixed AAD fields', async () => {
	const reached = new Set<number>();
	const fields = [
		'aes-256-gcm',
		entry.kek_id,
		dbIdentity,
		kid,
		'ML-DSA-65',
		'sign_in_token_signing',
	];
	const domain = Buffer.from('switchboard/sign-in/signing-key-wrap\x01');
	const reference = Buffer.concat([
		domain,
		...fields.flatMap((field) => [Buffer.from([0, 0, 0, field.length]), Buffer.from(field)]),
	]);
	expect(Buffer.from(buildSignInEnvelopeV1Aad({ kekId: entry.kek_id, kid, dbIdentity }))).toEqual(
		reference,
	);
	await hegel.testAsync(
		async (trial) => {
			const draw = (): number => trial.draw(generators.integers({ minValue: 1, maxValue: 255 }));
			const mask = draw();
			const { row } = await wrap(new Uint8Array(32).fill(draw()));
			const input = { row, ...(await readingKeys()), pqCrypto, expectedDbIdentity: dbIdentity };
			expect((await unwrapAndDeriveSignInKey(input)).ok).toBe(true);
			const source = Buffer.from(row.wrappedSeedB64url, 'base64url');
			const start = trial.draw(generators.integers({ minValue: 0, maxValue: 98 }));
			const altered = Array.from({ length: 99 }, (_, offset) => {
				const bytes = Buffer.from(source);
				const index = (offset + start) % 99;
				bytes[index] = (bytes[index] ?? 0) ^ mask;
				return unwrapAndDeriveSignInKey({
					...input,
					row: { ...row, wrappedSeedB64url: bytes.toString('base64url') },
				}).then((result) => {
					expect(result).toMatchObject({ ok: false, reason: 'signing-key-tampered' });
					reached.add(index);
				});
			});
			let offset = domain.length;
			const fieldsChecks = fields.map((field, index) => {
				const aad = new Uint8Array(reference);
				const byte =
					offset + 4 + trial.draw(generators.integers({ minValue: 0, maxValue: field.length - 1 }));
				aad[byte] = (aad[byte] ?? 0) ^ mask;
				offset += 4 + field.length;
				return unwrapAndDeriveSignInKey({
					...input,
					pqCrypto: {
						...pqCrypto,
						decryptAes256Gcm: (params) => pqCrypto.decryptAes256Gcm({ ...params, aad }),
					},
				}).then((result) => {
					expect(result).toMatchObject({ ok: false, failedStage: 'aead-opened' });
					reached.add(99 + index);
				});
			});
			await Promise.all([...altered, ...fieldsChecks]);
		},
		{ testCases: 200, derandomize: true, database: hegel.Database.disabled },
	);
	expect(reached.size).toBe(105);
});
