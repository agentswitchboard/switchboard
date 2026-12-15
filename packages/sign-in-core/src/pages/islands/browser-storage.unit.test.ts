// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { usableLocalStorage } from './browser-storage';

afterEach((): void => {
	vi.unstubAllGlobals();
});

it('returns storage that can read, write and remove entries', (): void => {
	const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
	vi.stubGlobal('localStorage', storage);
	expect(usableLocalStorage()).toBe(storage);
});

it.each([{}, { removeItem: false }])(
	'rejects storage without a callable removeItem (%j)',
	(partial): void => {
		vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem: vi.fn(), ...partial });
		expect(usableLocalStorage()).toBeNull();
	},
);

it('returns null when the browser denies storage access', (): void => {
	vi.stubGlobal('window', {
		get localStorage(): never {
			throw new DOMException('Storage denied', 'SecurityError');
		},
	});
	expect(usableLocalStorage()).toBeNull();
});
