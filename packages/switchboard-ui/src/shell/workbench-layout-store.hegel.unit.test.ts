import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';

import {
	clampWorkbenchPaneSplit,
	createWorkbenchLayoutStore,
	type WorkbenchLayoutStorage,
	type WorkbenchLayoutStore,
	type WorkbenchPaneSplit,
	type WorkbenchResizablePane,
} from './workbench-layout-store';

const hegelSettings = {
	testCases: 300,
	seed: 20261211,
	derandomize: true,
	database: hegel.Database.disabled,
};

// ---------------------------------------------------------------------------------------------
// The Workbench split rule, written out here from its stated contract rather than read from the
// store: each pane rounds half up into its own range (a non-finite proposal reads as the pane's
// minimum), and when list + inspector exceed the 60% the reader cannot give up, the pane NOT being
// resized gives way. The resized pane never has to shrink, because either pane at its maximum
// still leaves the other pane's minimum room (36 + 20 and 34 + 18 are both under 60).
// ---------------------------------------------------------------------------------------------

const LIST_RANGE = { min: 18, max: 36 } as const;
const INSPECTOR_RANGE = { min: 20, max: 34 } as const;
const SIDE_PANES_BUDGET_PCT = 60;
const DEFAULT_SPLIT: WorkbenchPaneSplit = { listPct: 20, inspectorPct: 21 };

function roundedIntoRange(
	proposal: number,
	range: { readonly min: number; readonly max: number },
): number {
	if (!Number.isFinite(proposal)) return range.min;
	return Math.min(range.max, Math.max(range.min, Math.floor(proposal + 0.5)));
}

function expectedSplit(
	proposal: { readonly listPct: number; readonly inspectorPct: number },
	resizing: WorkbenchResizablePane,
): WorkbenchPaneSplit {
	const listPct = roundedIntoRange(proposal.listPct, LIST_RANGE);
	const inspectorPct = roundedIntoRange(proposal.inspectorPct, INSPECTOR_RANGE);
	return resizing === 'list'
		? { listPct, inspectorPct: Math.min(inspectorPct, SIDE_PANES_BUDGET_PCT - listPct) }
		: { listPct: Math.min(listPct, SIDE_PANES_BUDGET_PCT - inspectorPct), inspectorPct };
}

function expectAllowedSplit(split: WorkbenchPaneSplit): void {
	expect(Number.isInteger(split.listPct)).toBe(true);
	expect(Number.isInteger(split.inspectorPct)).toBe(true);
	expect(split.listPct).toBeGreaterThanOrEqual(LIST_RANGE.min);
	expect(split.listPct).toBeLessThanOrEqual(LIST_RANGE.max);
	expect(split.inspectorPct).toBeGreaterThanOrEqual(INSPECTOR_RANGE.min);
	expect(split.inspectorPct).toBeLessThanOrEqual(INSPECTOR_RANGE.max);
	const readerPct = 100 - split.listPct - split.inspectorPct;
	expect(readerPct).toBeGreaterThanOrEqual(40);
	expect(readerPct).toBeLessThanOrEqual(62);
	expect(split.listPct + split.inspectorPct + readerPct).toBe(100);
}

const halfIntegerBoundaries = [
	-0.5, 0.5, 17.5, 18.5, 19.5, 20.5, 23.5, 24.5, 25.5, 26.5, 33.5, 34.5, 35.5, 36.5,
];
const nonFiniteAndExtremes = [
	Number.NaN,
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
	-0,
	Number.MIN_VALUE,
	Number.MAX_VALUE,
	-Number.MAX_VALUE,
	1e15,
	-1e15,
];

/** Any number a drag, keyboard step or stale value could propose for one pane. */
const percentProposalGenerator = generators.oneOf(
	generators.integers({ minValue: -20, maxValue: 120 }),
	generators.floats({ minValue: -20, maxValue: 120 }),
	generators.floats({ minValue: -1e-6, maxValue: 1e-6 }),
	generators.sampledFrom(halfIntegerBoundaries),
	generators.sampledFrom(nonFiniteAndExtremes),
	// Unbounded: NaN, both infinities and every finite magnitude.
	generators.floats(),
);

const resizingGenerator = generators.sampledFrom<WorkbenchResizablePane>(['list', 'inspector']);

/** A split already inside both ranges and the shared budget. */
const canonicalSplitGenerator: generators.Generator<WorkbenchPaneSplit> = generators.composite(
	(tc) => {
		const listPct = tc.draw(
			generators.integers({ minValue: LIST_RANGE.min, maxValue: LIST_RANGE.max }),
		);
		const inspectorPct = tc.draw(
			generators.integers({
				minValue: INSPECTOR_RANGE.min,
				maxValue: Math.min(INSPECTOR_RANGE.max, SIDE_PANES_BUDGET_PCT - listPct),
			}),
		);
		return { listPct, inspectorPct };
	},
);

describe('H2: clampWorkbenchPaneSplit over every numeric proposal', () => {
	it('returns an allowed whole-percent split that keeps the resized pane and gives way with the other, idempotently', () => {
		// Reach: counted after the assertions, so a generator that stops producing a class fails here.
		const overBudgetByResizing = new Map<WorkbenchResizablePane, number>();
		let nonFiniteProposals = 0;
		let halfIntegerProposals = 0;
		let belowRangeProposals = 0;
		let aboveRangeProposals = 0;
		hegel.test((tc) => {
			// Arrange
			const proposal = {
				listPct: tc.draw(percentProposalGenerator),
				inspectorPct: tc.draw(percentProposalGenerator),
			};
			const resizing = tc.draw(resizingGenerator);

			// Act
			const clamped = clampWorkbenchPaneSplit(proposal, resizing);

			// Assert
			expectAllowedSplit(clamped);
			expect(clamped).toEqual(expectedSplit(proposal, resizing));
			// The resized pane keeps exactly its own rounded, ranged target.
			if (resizing === 'list') {
				expect(clamped.listPct).toBe(roundedIntoRange(proposal.listPct, LIST_RANGE));
			} else {
				expect(clamped.inspectorPct).toBe(roundedIntoRange(proposal.inspectorPct, INSPECTOR_RANGE));
			}
			// An allowed split is a fixed point, whichever pane is being resized.
			expect(clampWorkbenchPaneSplit(clamped, resizing)).toEqual(clamped);
			expect(clampWorkbenchPaneSplit(clamped, resizing === 'list' ? 'inspector' : 'list')).toEqual(
				clamped,
			);

			const values = [proposal.listPct, proposal.inspectorPct];
			if (values.some((value) => !Number.isFinite(value))) nonFiniteProposals += 1;
			if (values.some((value) => Math.abs(value % 1) === 0.5)) halfIntegerProposals += 1;
			if (proposal.listPct < LIST_RANGE.min || proposal.inspectorPct < INSPECTOR_RANGE.min) {
				belowRangeProposals += 1;
			}
			if (proposal.listPct > LIST_RANGE.max || proposal.inspectorPct > INSPECTOR_RANGE.max) {
				aboveRangeProposals += 1;
			}
			const rangedTotal =
				roundedIntoRange(proposal.listPct, LIST_RANGE) +
				roundedIntoRange(proposal.inspectorPct, INSPECTOR_RANGE);
			if (rangedTotal > SIDE_PANES_BUDGET_PCT) {
				overBudgetByResizing.set(resizing, (overBudgetByResizing.get(resizing) ?? 0) + 1);
			}
		}, hegelSettings);

		expect(overBudgetByResizing.get('list') ?? 0, 'over budget resizing list').toBeGreaterThan(0);
		expect(
			overBudgetByResizing.get('inspector') ?? 0,
			'over budget resizing inspector',
		).toBeGreaterThan(0);
		expect(nonFiniteProposals).toBeGreaterThan(0);
		expect(halfIntegerProposals).toBeGreaterThan(0);
		expect(belowRangeProposals).toBeGreaterThan(0);
		expect(aboveRangeProposals).toBeGreaterThan(0);
	});

	it('returns every already-allowed split unchanged, whichever pane is being resized', () => {
		let identities = 0;
		hegel.test((tc) => {
			const split = tc.draw(canonicalSplitGenerator);
			const resizing = tc.draw(resizingGenerator);

			expect(clampWorkbenchPaneSplit(split, resizing)).toEqual(split);
			identities += 1;
		}, hegelSettings);

		expect(identities).toBeGreaterThan(0);
	});
});

// ---------------------------------------------------------------------------------------------
// H3: the per-organization store over a storage that can refuse any call.
// ---------------------------------------------------------------------------------------------

/** The stored key is a persisted format: pinned literally, not read from the store's helper. */
function storedKeyFor(organizationId: string): string {
	return `switchboard:workbench-layout:v1:${organizationId}`;
}

interface StorageFaults {
	readonly get: boolean;
	readonly set: boolean;
	readonly remove: boolean;
}

const noFaults: StorageFaults = { get: false, set: false, remove: false };

/** Web Storage over a Map, refusing whichever calls `faults` names. */
class FaultInjectingStorage implements WorkbenchLayoutStorage {
	readonly entries = new Map<string, string>();
	faults: StorageFaults = noFaults;

	getItem(key: string): string | null {
		if (this.faults.get) throw new Error('storage read denied');
		return this.entries.get(key) ?? null;
	}

	setItem(key: string, value: string): void {
		if (this.faults.set) throw new DOMException('quota exceeded', 'QuotaExceededError');
		this.entries.set(key, value);
	}

	removeItem(key: string): void {
		if (this.faults.remove) throw new Error('storage remove denied');
		this.entries.delete(key);
	}
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeNumberIn(
	value: unknown,
	range: { readonly min: number; readonly max: number },
): value is number {
	return (
		typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max
	);
}

/** A stored string's two fields, when it holds exactly those two, each whole and in range. */
function readStoredFields(stored: string | undefined): WorkbenchPaneSplit | null {
	if (stored === undefined) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(stored);
	} catch {
		return null;
	}
	if (!isPlainRecord(parsed)) return null;
	if (Object.keys(parsed).sort().join(',') !== 'inspectorPct,listPct') return null;
	const { listPct, inspectorPct } = parsed;
	if (!isWholeNumberIn(listPct, LIST_RANGE) || !isWholeNumberIn(inspectorPct, INSPECTOR_RANGE)) {
		return null;
	}
	return { listPct, inspectorPct };
}

/** What a load must return for a stored string: its two valid fields made allowed, or the default. */
function expectedLoadedSplit(stored: string | undefined): WorkbenchPaneSplit {
	const fields = readStoredFields(stored);
	// Individually valid fields that together starve the reader are normalized, not trusted.
	return fields === null ? DEFAULT_SPLIT : expectedSplit(fields, 'list');
}

/** Stored strings another tab, an older page or a person editing storage could leave behind. */
const hostileStoredPayloads = [
	'',
	'{',
	'null',
	'[]',
	'[26,26]',
	'"26"',
	'{}',
	'{"listPct":26}',
	'{"listPct":26,"inspectorPct":26,"readerPct":48}',
	'{"listPct":26.5,"inspectorPct":26}',
	'{"listPct":"26","inspectorPct":26}',
	'{"listPct":null,"inspectorPct":26}',
	'{"listPct":17,"inspectorPct":26}',
	'{"listPct":37,"inspectorPct":26}',
	'{"listPct":26,"inspectorPct":19}',
	'{"listPct":26,"inspectorPct":35}',
	'{"listPct":36,"inspectorPct":34}',
	'{"listPct":30,"inspectorPct":30}',
	'{"listPct":1e1,"inspectorPct":2.0e1}',
	'{"listPct":2.0E1,"inspectorPct":3e1}',
	'{"__proto__":{"listPct":26},"listPct":26,"inspectorPct":26}',
	' {"listPct":20,"inspectorPct":22} ',
];

const storedPayloadGenerator = generators.oneOf(
	generators.sampledFrom(hostileStoredPayloads),
	generators
		.record({
			listPct: generators.integers({ minValue: 10, maxValue: 44 }),
			inspectorPct: generators.integers({ minValue: 12, maxValue: 42 }),
		})
		.map((fields) => JSON.stringify(fields)),
	generators.text({ maxSize: 24 }),
);

const splitProposalGenerator: generators.Generator<WorkbenchPaneSplit> = generators.oneOf(
	canonicalSplitGenerator,
	generators.record({
		listPct: percentProposalGenerator,
		inspectorPct: percentProposalGenerator,
	}),
);

const faultsGenerator: generators.Generator<StorageFaults> = generators.record({
	get: generators.booleans(),
	set: generators.booleans(),
	remove: generators.booleans(),
});

type StoreOperation =
	| { readonly kind: 'save'; readonly split: WorkbenchPaneSplit }
	| { readonly kind: 'load' }
	| { readonly kind: 'clear' }
	| { readonly kind: 'storedElsewhere'; readonly payload: string }
	| { readonly kind: 'remount' };

const storeOperationGenerator: generators.Generator<StoreOperation> = generators.oneOf(
	splitProposalGenerator.map((split): StoreOperation => ({ kind: 'save', split })),
	generators.just<StoreOperation>({ kind: 'load' }),
	generators.just<StoreOperation>({ kind: 'clear' }),
	storedPayloadGenerator.map((payload): StoreOperation => ({ kind: 'storedElsewhere', payload })),
	generators.just<StoreOperation>({ kind: 'remount' }),
);

/** Two to four distinct synthetic organization IDs. */
const organizationIdsGenerator: generators.Generator<readonly string[]> = generators
	.arrays(generators.text({ alphabet: 'abcdef0123456789-:', minSize: 1, maxSize: 10 }), {
		minSize: 2,
		maxSize: 4,
	})
	.map((candidates) => {
		const distinct = [...new Set(candidates)];
		return distinct.length >= 2 ? distinct : [...distinct, 'org-other'];
	});

describe('H3: the Workbench layout store across organizations and refusing storage', () => {
	it('keeps each organization to its own key, falls back to the default on any read or parse failure, and leaves stored splits intact when a write or clear is refused', () => {
		// Reach: counted after the assertions, so a generator that stops producing a case fails here.
		let refusedReads = 0;
		let refusedWrites = 0;
		let refusedClears = 0;
		let rejectedStoredLoads = 0;
		let overBudgetStoredLoads = 0;
		let storedSplitLoads = 0;
		let operationsBesideAnotherOrganization = 0;
		let remounts = 0;
		hegel.test((tc) => {
			// Arrange
			const organizationIds = tc.draw(organizationIdsGenerator);
			const storage = new FaultInjectingStorage();
			const mountStores = (): Map<string, WorkbenchLayoutStore> =>
				new Map(
					organizationIds.map((organizationId) => [
						organizationId,
						createWorkbenchLayoutStore({ storage, organizationId }),
					]),
				);
			let stores = mountStores();
			// The independent model: what each key should hold after every operation.
			const expectedEntries = new Map<string, string>();
			const operationCount = tc.draw(generators.integers({ minValue: 1, maxValue: 16 }));

			for (let step = 0; step < operationCount; step += 1) {
				const organizationId = tc.draw(generators.sampledFrom(organizationIds));
				const operation = tc.draw(storeOperationGenerator);
				const faults = tc.draw(faultsGenerator);
				const key = storedKeyFor(organizationId);
				const store = stores.get(organizationId);
				if (store === undefined) throw new Error(`No store for ${organizationId}`);
				const ranBesideOtherOrg = [...expectedEntries.keys()].some((otherKey) => otherKey !== key);
				const hadRefusedWrite = operation.kind === 'save' && faults.set;
				const hadRefusedClear = operation.kind === 'clear' && faults.remove;

				// Act + Assert
				storage.faults = faults;
				switch (operation.kind) {
					case 'save': {
						store.save(operation.split);
						if (!faults.set) {
							expectedEntries.set(key, JSON.stringify(expectedSplit(operation.split, 'list')));
						}
						break;
					}
					case 'load': {
						const stored = expectedEntries.get(key);
						const expected = faults.get ? DEFAULT_SPLIT : expectedLoadedSplit(stored);
						expect(store.load()).toEqual(expected);
						if (faults.get) refusedReads += 1;
						else if (stored !== undefined) {
							const fields = readStoredFields(stored);
							if (fields === null) rejectedStoredLoads += 1;
							else {
								storedSplitLoads += 1;
								if (fields.listPct + fields.inspectorPct > SIDE_PANES_BUDGET_PCT) {
									overBudgetStoredLoads += 1;
								}
							}
						}
						break;
					}
					case 'clear': {
						store.clear();
						if (!faults.remove) expectedEntries.delete(key);
						break;
					}
					case 'storedElsewhere': {
						storage.faults = noFaults;
						storage.setItem(key, operation.payload);
						expectedEntries.set(key, operation.payload);
						break;
					}
					case 'remount': {
						stores = mountStores();
						storage.faults = noFaults;
						for (const otherOrganizationId of organizationIds) {
							expect(stores.get(otherOrganizationId)?.load()).toEqual(
								expectedLoadedSplit(expectedEntries.get(storedKeyFor(otherOrganizationId))),
							);
						}
						remounts += 1;
						break;
					}
					default:
						operation satisfies never;
				}
				// Every key, this organization's and every other's, holds exactly what the model says.
				expect(new Map(storage.entries)).toEqual(expectedEntries);
				if (ranBesideOtherOrg) operationsBesideAnotherOrganization += 1;
				if (hadRefusedWrite) refusedWrites += 1;
				if (hadRefusedClear) refusedClears += 1;
			}
		}, hegelSettings);

		expect(refusedReads).toBeGreaterThan(0);
		expect(refusedWrites).toBeGreaterThan(0);
		expect(refusedClears).toBeGreaterThan(0);
		expect(rejectedStoredLoads).toBeGreaterThan(0);
		expect(overBudgetStoredLoads).toBeGreaterThan(0);
		expect(storedSplitLoads).toBeGreaterThan(0);
		expect(operationsBesideAnotherOrganization).toBeGreaterThan(0);
		expect(remounts).toBeGreaterThan(0);
	});

	it('reads an over-budget stored split as the list keeping its width and the inspector giving way', () => {
		const storage = new FaultInjectingStorage();
		storage.entries.set(storedKeyFor('org-a'), '{"listPct":36,"inspectorPct":34}');

		const loaded = createWorkbenchLayoutStore({ storage, organizationId: 'org-a' }).load();

		expect(loaded).toEqual({ listPct: 36, inspectorPct: 24 });
	});
});
