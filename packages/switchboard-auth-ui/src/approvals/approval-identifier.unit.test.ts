import { expect, it } from 'vitest';

import { formatDisplayIdentifier, isRawUuid } from './approval-identifier';

it('shortens whole UUIDs and keeps human names and prefixed session IDs intact', (): void => {
	const cases: readonly [string, string][] = [
		['019a3dce-2000-7000-8000-0000000000c3', '…000000c3'],
		[' 12345678-1234-4ABC-8DEF-1234AABBCCDD ', '…AABBCCDD'],
	];
	for (const [value, expected] of cases) {
		expect(isRawUuid(value)).toBe(true);
		expect(formatDisplayIdentifier(value)).toBe(expected);
	}
	for (const label of [
		'Build Mac',
		'Mac Studio M2 Ultra',
		'ses-019a3dce-direct-01',
		' Lab Mac ',
		'session-019a3dce-2000-7000-8000-0000000000c3',
	]) {
		expect(isRawUuid(label)).toBe(false);
		expect(formatDisplayIdentifier(label)).toBe(label);
	}
});
