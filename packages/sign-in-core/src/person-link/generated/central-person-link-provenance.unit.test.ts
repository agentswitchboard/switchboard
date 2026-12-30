import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { expect, it } from 'vitest';

import { centralPersonLinkWireProvenance } from '#sign-in-core/person-link/generated/central-person-link-provenance';

it('pins the generated Person Link contract byte-for-byte to Central', async (): Promise<void> => {
	expect(centralPersonLinkWireProvenance.commit).toBe('b1ca1fd9d847511eb4ccec946db08e988938573a');
	const vendored = await readFile(new URL('./central-person-link.gen.ts', import.meta.url));
	expect(createHash('sha256').update(vendored).digest('hex')).toBe(
		centralPersonLinkWireProvenance.sha256,
	);
});
