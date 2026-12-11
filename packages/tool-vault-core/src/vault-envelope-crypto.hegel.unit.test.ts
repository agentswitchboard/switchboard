import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import { copyBytes } from '#tool-vault-core/vault-byte-encoding';
import { openVaultEnvelopeV1, sealVaultEnvelopeV1 } from '#tool-vault-core/vault-envelope-crypto';
import { orgA, syntheticKeyRing } from '#tool-vault-core/vault-store-test-fixture';

const hegelSettings = {
	testCases: 120,
	seed: 20261210,
	derandomize: true,
	database: hegel.Database.disabled,
} as const;

it('round-trips any payload and rejects every single-byte change anywhere in the packed envelope', async () => {
	const keyRing = syntheticKeyRing(3, [1, 2]);
	await hegel.testAsync(async (tc) => {
		// Arrange
		const plaintext = copyBytes(tc.draw(generators.binary({ minSize: 0, maxSize: 512 })));
		const binding = {
			orgId: orgA,
			rowId: tc.draw(
				generators.sampledFrom(['row-a', 'row-b', '01900000-0000-7000-8000-00000000acc1']),
			),
			rowGeneration: tc.draw(generators.integers({ minValue: 0, maxValue: 1_000 })),
			rowVersion: tc.draw(generators.integers({ minValue: 0, maxValue: 1_000 })),
		};
		const sealed = await sealVaultEnvelopeV1({ keyRing, binding, plaintext });
		const position = tc.draw(generators.integers({ minValue: 0, maxValue: sealed.byteLength - 1 }));
		const flip = tc.draw(generators.integers({ minValue: 1, maxValue: 255 }));
		const tampered = new Uint8Array(sealed);
		tampered[position] = (tampered[position] ?? 0) ^ flip;
		tc.note(`position=${position} flip=${flip} length=${sealed.byteLength}`);

		// Act
		const opened = await openVaultEnvelopeV1({ keyRing, binding, envelopeBytes: sealed });
		const openedTampered = await openVaultEnvelopeV1({ keyRing, binding, envelopeBytes: tampered });

		// Assert
		expect(opened.ok && opened.plaintext).toEqual(plaintext);
		expect(openedTampered.ok).toBe(false);
	}, hegelSettings);
});
