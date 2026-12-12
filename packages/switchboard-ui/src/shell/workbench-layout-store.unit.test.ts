import { describe, expect, it } from 'vitest';

import {
	clampWorkbenchPaneSplit,
	createWorkbenchLayoutStore,
	defaultWorkbenchPaneSplit,
	workbenchLayoutStorageKey,
	type WorkbenchLayoutStorage,
	type WorkbenchPaneSplit,
} from './workbench-layout-store';

function memoryStorage(): WorkbenchLayoutStorage & { readonly items: Map<string, string> } {
	const items = new Map<string, string>();
	return {
		items,
		getItem: (key): string | null => items.get(key) ?? null,
		setItem: (key, value): void => {
			items.set(key, value);
		},
		removeItem: (key): void => {
			items.delete(key);
		},
	};
}

function throwingStorage(): WorkbenchLayoutStorage {
	const deny = (): never => {
		throw new Error('storage denied');
	};
	return { getItem: deny, setItem: deny, removeItem: deny };
}

function readerPct(split: WorkbenchPaneSplit): number {
	return 100 - split.listPct - split.inspectorPct;
}

describe('clampWorkbenchPaneSplit', () => {
	it('keeps each pane inside its range in whole percentages', () => {
		expect(clampWorkbenchPaneSplit({ listPct: 5, inspectorPct: 5 })).toEqual({
			listPct: 18,
			inspectorPct: 20,
		});
		expect(clampWorkbenchPaneSplit({ listPct: 30.6, inspectorPct: 22.2 })).toEqual({
			listPct: 31,
			inspectorPct: 22,
		});
		expect(clampWorkbenchPaneSplit({ listPct: Number.NaN, inspectorPct: 99 })).toEqual({
			listPct: 18,
			inspectorPct: 34,
		});
	});

	it('shrinks the pane not being resized first so the reader keeps 40%', () => {
		const widenList = clampWorkbenchPaneSplit({ listPct: 36, inspectorPct: 34 }, 'list');
		const widenInspector = clampWorkbenchPaneSplit({ listPct: 36, inspectorPct: 34 }, 'inspector');

		expect(widenList).toEqual({ listPct: 36, inspectorPct: 24 });
		expect(widenInspector).toEqual({ listPct: 26, inspectorPct: 34 });
		expect(readerPct(widenList)).toBe(40);
		expect(readerPct(widenInspector)).toBe(40);
	});

	it('never leaves the reader under 40% for any proposed split', () => {
		for (let listPct = 0; listPct <= 60; listPct += 1) {
			for (let inspectorPct = 0; inspectorPct <= 60; inspectorPct += 1) {
				for (const resizing of ['list', 'inspector'] as const) {
					const split = clampWorkbenchPaneSplit({ listPct, inspectorPct }, resizing);
					expect(readerPct(split)).toBeGreaterThanOrEqual(40);
					expect(split.listPct).toBeGreaterThanOrEqual(18);
					expect(split.listPct).toBeLessThanOrEqual(36);
					expect(split.inspectorPct).toBeGreaterThanOrEqual(20);
					expect(split.inspectorPct).toBeLessThanOrEqual(34);
				}
			}
		}
	});
});

describe('defaultWorkbenchPaneSplit', () => {
	it('defaults to narrow side panes that leave the reader 59%, and is already allowed', () => {
		expect(defaultWorkbenchPaneSplit).toEqual({ listPct: 20, inspectorPct: 21 });
		expect(readerPct(defaultWorkbenchPaneSplit)).toBe(59);
		expect(clampWorkbenchPaneSplit(defaultWorkbenchPaneSplit)).toEqual(defaultWorkbenchPaneSplit);
	});
});

describe('createWorkbenchLayoutStore', () => {
	it('keeps one split per organization under its own key', () => {
		const storage = memoryStorage();
		const acme = createWorkbenchLayoutStore({ storage, organizationId: 'org-acme' });
		const globex = createWorkbenchLayoutStore({ storage, organizationId: 'org-globex' });

		acme.save({ listPct: 30, inspectorPct: 22 });

		expect(acme.load()).toEqual({ listPct: 30, inspectorPct: 22 });
		expect(globex.load()).toEqual(defaultWorkbenchPaneSplit);
		expect(storage.items.get(workbenchLayoutStorageKey('org-acme'))).toBe(
			JSON.stringify({ listPct: 30, inspectorPct: 22 }),
		);
		expect(workbenchLayoutStorageKey('org-acme')).toBe('switchboard:workbench-layout:v1:org-acme');
	});

	it.each([
		{ label: 'unreadable JSON', stored: '{not json' },
		{ label: 'a non-object', stored: '42' },
		{ label: 'an out-of-range pane', stored: JSON.stringify({ listPct: 80, inspectorPct: 26 }) },
		{ label: 'a fractional pane', stored: JSON.stringify({ listPct: 26.5, inspectorPct: 26 }) },
		{
			label: 'an unknown field',
			stored: JSON.stringify({ listPct: 26, inspectorPct: 26, readerPct: 48 }),
		},
	])('reads $label as the default split', ({ stored }) => {
		const storage = memoryStorage();
		storage.setItem(workbenchLayoutStorageKey('org-acme'), stored);

		const store = createWorkbenchLayoutStore({ storage, organizationId: 'org-acme' });

		expect(store.load()).toEqual(defaultWorkbenchPaneSplit);
	});

	it('restores a stored split that crowds the reader as an allowed one', () => {
		const storage = memoryStorage();
		storage.setItem(
			workbenchLayoutStorageKey('org-acme'),
			JSON.stringify({ listPct: 36, inspectorPct: 34 }),
		);

		const loaded = createWorkbenchLayoutStore({ storage, organizationId: 'org-acme' }).load();

		expect(readerPct(loaded)).toBeGreaterThanOrEqual(40);
	});

	it('survives a storage that throws on every call', () => {
		const store = createWorkbenchLayoutStore({
			storage: throwingStorage(),
			organizationId: 'org-acme',
		});

		expect(store.load()).toEqual(defaultWorkbenchPaneSplit);
		expect(() => {
			store.save({ listPct: 30, inspectorPct: 22 });
			store.clear();
		}).not.toThrow();
	});

	it('clears the organization’s stored split', () => {
		const storage = memoryStorage();
		const store = createWorkbenchLayoutStore({ storage, organizationId: 'org-acme' });
		store.save({ listPct: 30, inspectorPct: 22 });

		store.clear();

		expect(store.load()).toEqual(defaultWorkbenchPaneSplit);
		expect(storage.items.size).toBe(0);
	});
});
