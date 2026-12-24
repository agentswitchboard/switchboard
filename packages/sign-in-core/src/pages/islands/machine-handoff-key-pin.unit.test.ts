import { afterEach, it, expect, vi } from 'vitest';

import {
	clearInMemoryHandoffKeyPinsForTests,
	reconcileMachineHandoffKeyPin as reconcile,
} from './machine-handoff-key-pin';

afterEach(clearInMemoryHandoffKeyPinsForTests);
const key = { enrollmentId: 'enrollment', kid: 'first', mlDsa65PublicKeyB64: 'AAAA' };
const input = {
	organizationId: 'org',
	machineId: 'mac',
	enrollmentId: key.enrollmentId,
	observedKey: key,
	nowMs: 123,
};
const storageKey = 'switchboard.handoff-key-pin.v1:org:mac:enrollment';
function storageForTest(): StorageFixture {
	const records = new Map<string, string>();
	return {
		getItem: (name: string): string | null => records.get(name) ?? null,
		setItem: vi.fn((name: string, value: string): void => {
			records.set(name, value);
		}),
		removeItem: vi.fn<(name: string) => void>(),
	};
}
type StorageFixture = {
	getItem: (name: string) => string | null;
	setItem: ReturnType<typeof vi.fn<(name: string, value: string) => void>>;
	removeItem: ReturnType<typeof vi.fn<(name: string) => void>>;
};
it('persists only the key and first-contact time and reads it back across tab restarts', (): void => {
	const storage = storageForTest();
	expect(reconcile({ ...input, storage })).toEqual({ kind: 'pinned', key, firstContact: true });
	expect(JSON.parse(storage.getItem(storageKey) ?? 'null')).toEqual({
		kid: 'first',
		mlDsa65PublicKeyB64: 'AAAA',
		pinnedAtMs: 123,
	});
	clearInMemoryHandoffKeyPinsForTests();
	expect(reconcile({ ...input, storage, nowMs: 456 })).toEqual({
		kind: 'pinned',
		key,
		firstContact: false,
	});
	expect(storage.setItem).toHaveBeenCalledTimes(1);
});
it.each([{ kid: 'second' }, { mlDsa65PublicKeyB64: 'BBBB' }])(
	'blocks a change in %o and preserves the original pin',
	(patch): void => {
		const storage = storageForTest();
		reconcile({ ...input, storage });
		const observedKey = { ...key, ...patch };
		expect(reconcile({ ...input, storage, observedKey })).toEqual({
			kind: 'keyChanged',
			previousKid: 'first',
			observedKid: observedKey.kid,
		});
		expect(storage.setItem).toHaveBeenCalledTimes(1);
		expect(storage.removeItem).not.toHaveBeenCalled();
		expect(reconcile({ ...input, storage, observedKey: null })).toEqual({ kind: 'missing' });
		expect(reconcile({ ...input, storage, observedKey })).toMatchObject({ kind: 'keyChanged' });
	},
);
it('separates enrollments, machines and organizations and refuses a mismatched enrollment', (): void => {
	const storage = storageForTest();
	reconcile({ ...input, storage });
	for (const scope of [
		{ enrollmentId: 'new' },
		{ machineId: 'other' },
		{ organizationId: 'other' },
	]) {
		const target = { ...input, ...scope };
		expect(
			reconcile({
				...target,
				storage,
				observedKey: { ...key, kid: 'next', enrollmentId: target.enrollmentId },
			}),
		).toMatchObject({ kind: 'pinned', firstContact: true });
	}
	expect(reconcile({ ...input, storage, enrollmentId: 'unrelated' })).toEqual({ kind: 'missing' });
});
it.each(['invalid', 'null', '{}', JSON.stringify({ ...key, pinnedAtMs: 123 })])(
	'never replaces a corrupt pin %#',
	(value: string): void => {
		const storage = storageForTest();
		storage.setItem(storageKey, value);
		expect(reconcile({ ...input, storage })).toMatchObject({
			kind: 'keyChanged',
			observedKid: 'first',
		});
		expect(storage.getItem(storageKey)).toBe(value);
	},
);
it('pins for the tab without storage and detects replacement even after storage fails', (): void => {
	const changed = { ...input, observedKey: { ...key, kid: 'other' } };
	expect(reconcile({ ...input, storage: null })).toMatchObject({
		kind: 'pinned',
		firstContact: true,
	});
	expect(reconcile({ ...changed, storage: null })).toMatchObject({ kind: 'keyChanged' });
	const storage = storageForTest();
	storage.setItem.mockImplementation(() => {
		throw new Error('quota');
	});
	expect(reconcile({ ...input, storage })).toMatchObject({ kind: 'pinned', firstContact: false });
	expect(reconcile({ ...changed, storage })).toMatchObject({ kind: 'keyChanged' });
});
it('fails closed if a stored pin cannot be read', (): void => {
	const storage = storageForTest();
	storage.getItem = (): never => {
		throw new Error('blocked');
	};
	expect(reconcile({ ...input, storage })).toEqual({ kind: 'missing' });
	expect(storage.setItem).not.toHaveBeenCalled();
});
