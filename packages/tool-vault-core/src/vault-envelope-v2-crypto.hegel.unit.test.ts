import * as hegel from '@hegeldev/hegel';
import * as gen from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import { importNonExtractableOrgHkdfKey } from '#tool-vault-core/org-key-resolver';
import { copyBytes } from '#tool-vault-core/vault-byte-encoding';
import {
	sealVaultEnvelopeV2,
	openVaultEnvelopeV2,
	rewrapVaultEnvelopeV2,
	unpackVaultEnvelopeV2,
} from '#tool-vault-core/vault-envelope-v2-crypto';
it('preserves the encrypted payload through rotation and rejects single-bit changes', async () => {
	let checked = 0;
	await hegel.testAsync(
		async (tc) => {
			const plaintext = copyBytes(tc.draw(gen.binary({ maxSize: 512 })));
			const binding = {
				orgId: tc.draw(gen.text({ minSize: 1, maxSize: 40 })),
				rowId: tc.draw(gen.text({ minSize: 1, maxSize: 40 })),
				rowGeneration: tc.draw(gen.integers({ minValue: 0, maxValue: 10000 })),
				rowVersion: tc.draw(gen.integers({ minValue: 0, maxValue: 10000 })),
				vaultEnvironment: tc.draw(gen.sampledFrom(['test', 'production'])),
			};
			const [sourceKey, targetKey] = await Promise.all(
				[1, 2].map(async (orgKeyGeneration) => ({
					orgKeyGeneration,
					orgKeyId: tc.draw(gen.text({ alphabet: 'a0|雪😀', minSize: 1, maxSize: 16 })),
					hkdfBaseKey: await importNonExtractableOrgHkdfKey(
						copyBytes(tc.draw(gen.binary({ minSize: 32, maxSize: 32 }))),
					),
				})),
			);
			if (!sourceKey || !targetKey) throw new Error('missing test key');
			const envelopeBytes = await sealVaultEnvelopeV2({ orgKey: sourceKey, binding, plaintext });
			const result = await rewrapVaultEnvelopeV2({ sourceKey, targetKey, binding, envelopeBytes });
			if (!result.ok) throw new Error(result.reason);
			const before = unpackVaultEnvelopeV2(envelopeBytes);
			const after = unpackVaultEnvelopeV2(result.envelopeBytes);
			expect(after).toMatchObject({
				orgKeyGeneration: 2,
				orgKeyId: targetKey.orgKeyId,
				ciphertext: before?.ciphertext,
				dataIv: before?.dataIv,
			});
			const request = { orgKey: targetKey, binding, envelopeBytes: result.envelopeBytes };
			expect(await openVaultEnvelopeV2(request)).toMatchObject({ ok: true, plaintext });
			const damaged = result.envelopeBytes.slice();
			const offset = tc.draw(gen.integers({ minValue: 0, maxValue: damaged.length - 1 }));
			damaged[offset] =
				(damaged[offset] ?? 0) ^ (1 << tc.draw(gen.integers({ minValue: 0, maxValue: 7 })));
			expect((await openVaultEnvelopeV2({ ...request, envelopeBytes: damaged })).ok).toBe(false);
			checked += 1;
		},
		{ testCases: 120, seed: 20261216, derandomize: true, database: hegel.Database.disabled },
	);
	expect(checked).toBeGreaterThanOrEqual(120);
});
