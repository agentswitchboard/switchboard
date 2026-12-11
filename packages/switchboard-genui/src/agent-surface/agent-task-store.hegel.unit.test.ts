import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';

import {
	createAgentSurfacePlacementStore,
	defaultAgentSurfacePlacement,
} from './agent-surface-placement';
import {
	agentSurfacePlacementStorageKey,
	agentTaskStorageKey,
	clearAgentSurfaceKeysForPerson,
	type AgentSurfaceEnumerableStorage,
} from './agent-surface-storage';
import { formatFoldedTaskLine, type AgentTask } from './agent-task';
import {
	createAgentTaskStore,
	createInProcessAgentTaskLock,
	type AgentTaskLockPort,
	type AgentTaskStore,
} from './agent-task-store';

const PERSON_A = 'person-alpha';
const PERSON_B = 'person-beta';
const ORGANIZATION_A = 'organization-north';
const ORGANIZATION_B = 'organization-south';

function syntheticUuid(sequence: number): string {
	return `019f0000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
}

/** A Map-backed Web Storage that can list its keys, as `window.localStorage` can. */
function createListableStorage(): AgentSurfaceEnumerableStorage & {
	readonly entries: () => ReadonlyMap<string, string>;
} {
	const values = new Map<string, string>();
	return {
		get length(): number {
			return values.size;
		},
		key: (index: number): string | null => [...values.keys()][index] ?? null,
		getItem: (storageKey: string): string | null => values.get(storageKey) ?? null,
		setItem: (storageKey: string, value: string): void => {
			values.set(storageKey, value);
		},
		removeItem: (storageKey: string): void => {
			values.delete(storageKey);
		},
		entries: (): ReadonlyMap<string, string> => values,
	};
}

/** A storage the browser denies (private mode): every call throws. */
const deniedStorage: AgentSurfaceEnumerableStorage = {
	getItem: (): string | null => {
		throw new Error('storage denied');
	},
	setItem: (): void => {
		throw new Error('storage denied');
	},
	removeItem: (): void => {
		throw new Error('storage denied');
	},
};

function newTaskFields(
	taskId: string,
	workspaceName: string,
): Omit<AgentTask, 'personId' | 'organizationId' | 'revision'> {
	return {
		taskId,
		state: { kind: 'ready' },
		turns: [
			{
				turnId: syntheticUuid(9000),
				ask: 'new workspace for the staging Macs',
				reply: { state: 'complete', text: 'Here is a draft.' },
			},
		],
		draft: {
			cardKind: 'create-workspace',
			targetRef: null,
			fields: { name: { value: workspaceName, filledBy: 'agent' } },
			phase: 'ready',
			preparedActionId: null,
			commitAttempt: null,
			lastCommitError: null,
		},
		viewHandoff: null,
	};
}

function withWorkspaceName(task: AgentTask, workspaceName: string): AgentTask {
	if (task.draft === null) throw new Error('Task has no draft');
	return {
		...task,
		draft: {
			...task.draft,
			fields: { ...task.draft.fields, name: { value: workspaceName, filledBy: 'person' } },
		},
	};
}

function requireWritten(outcome: Awaited<ReturnType<AgentTaskStore['saveTask']>>): AgentTask {
	if (outcome.kind !== 'written') throw new Error(`Expected written, got ${outcome.kind}`);
	return outcome.task;
}

/** Two tabs of one browser: separate stores over one storage and one lock. */
function twoTabs(lock: AgentTaskLockPort = createInProcessAgentTaskLock()): {
	readonly storage: ReturnType<typeof createListableStorage>;
	readonly tabOne: AgentTaskStore;
	readonly tabTwo: AgentTaskStore;
} {
	const storage = createListableStorage();
	const identity = { storage, personId: PERSON_A, organizationId: ORGANIZATION_A, lock };
	return {
		storage,
		tabOne: createAgentTaskStore(identity),
		tabTwo: createAgentTaskStore(identity),
	};
}

/**
 * A lock that, when armed, holds the next caller inside the lock until released: the holder has
 * the lock (as a tab between reading and writing does) while others queue behind it.
 */
function createBarrierLock(): AgentTaskLockPort & {
	readonly armHold: () => { readonly acquired: Promise<void>; readonly release: () => void };
} {
	const inner = createInProcessAgentTaskLock();
	let pendingHold: { readonly signalAcquired: () => void; readonly gate: Promise<void> } | null =
		null;
	return {
		armHold: (): { readonly acquired: Promise<void>; readonly release: () => void } => {
			let release: () => void = (): void => {};
			let signalAcquired: () => void = (): void => {};
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			const acquired = new Promise<void>((resolve) => {
				signalAcquired = resolve;
			});
			pendingHold = { signalAcquired, gate };
			return { acquired, release };
		},
		withLock: <Result>(lockName: string, run: () => Promise<Result>): Promise<Result> =>
			inner.withLock(lockName, async (): Promise<Result> => {
				const hold = pendingHold;
				pendingHold = null;
				if (hold !== null) {
					hold.signalAcquired();
					await hold.gate;
				}
				return run();
			}),
	};
}

describe('AgentTaskStore: organization and person isolation (R7)', () => {
	it('keys tasks and placements by person and organization so neither shows elsewhere', async () => {
		// Arrange
		const storage = createListableStorage();
		const lock = createInProcessAgentTaskLock();
		const inNorth = createAgentTaskStore({
			storage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
			lock,
		});
		const inSouth = createAgentTaskStore({
			storage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_B,
			lock,
		});
		const otherPerson = createAgentTaskStore({
			storage,
			personId: PERSON_B,
			organizationId: ORGANIZATION_A,
			lock,
		});

		// Act
		await inNorth.startTask(newTaskFields(syntheticUuid(1), 'staging-macs'));
		createAgentSurfacePlacementStore({
			storage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
		}).save({ location: 'docked', openness: 'open', floatingOrigin: null });

		// Assert
		expect(inNorth.storageKey).toBe(`switchboard:agent-task:v1:${PERSON_A}:${ORGANIZATION_A}`);
		expect(inNorth.read().kind).toBe('active');
		expect(inSouth.read()).toEqual({ kind: 'none' });
		expect(await inSouth.restore()).toEqual({ kind: 'none' });
		expect(otherPerson.read()).toEqual({ kind: 'none' });
		expect(
			createAgentSurfacePlacementStore({
				storage,
				personId: PERSON_A,
				organizationId: ORGANIZATION_B,
			}).load(),
		).toEqual(defaultAgentSurfacePlacement);
		expect(
			createAgentSurfacePlacementStore({
				storage,
				personId: PERSON_A,
				organizationId: ORGANIZATION_A,
			}).load().location,
		).toBe('docked');
	});

	it('discards a task stored under this key that names another organization', async () => {
		// Arrange: a record that belongs to the south organization, copied under the north key.
		const storage = createListableStorage();
		const south = createAgentTaskStore({
			storage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_B,
		});
		await south.startTask(newTaskFields(syntheticUuid(2), 'south-draft'));
		const southRecord = storage.getItem(south.storageKey);
		if (southRecord === null) throw new Error('South task was not stored');
		storage.setItem(agentTaskStorageKey(PERSON_A, ORGANIZATION_A), southRecord);
		const north = createAgentTaskStore({
			storage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
		});

		// Act
		const restored = await north.restore();

		// Assert
		expect(restored).toEqual({ kind: 'discarded', reason: 'other-organization' });
		expect(north.read()).toEqual({ kind: 'none' });
	});

	it('removes every agent record of the signed-out person and keeps everyone else’s', async () => {
		// Arrange
		const storage = createListableStorage();
		for (const [personId, organizationId] of [
			[PERSON_A, ORGANIZATION_A],
			[PERSON_A, ORGANIZATION_B],
			[PERSON_B, ORGANIZATION_A],
		] as const) {
			await createAgentTaskStore({ storage, personId, organizationId }).startTask(
				newTaskFields(syntheticUuid(3), 'draft'),
			);
			createAgentSurfacePlacementStore({ storage, personId, organizationId }).save({
				location: 'floating',
				openness: 'folded',
				floatingOrigin: { xPercent: 10, yPercent: 20 },
			});
		}
		storage.setItem('switchboard:compose-draft:v1:organization-north', '{}');

		// Act
		createAgentTaskStore({
			storage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
		}).clearForPerson();

		// Assert
		const remaining = [...storage.entries().keys()];
		expect(remaining.filter((storedKey) => storedKey.includes(`:${PERSON_A}:`))).toEqual([]);
		expect(remaining).toContain(agentTaskStorageKey(PERSON_B, ORGANIZATION_A));
		expect(remaining).toContain(agentSurfacePlacementStorageKey(PERSON_B, ORGANIZATION_A));
		expect(remaining).toContain('switchboard:compose-draft:v1:organization-north');
	});

	it('removes known organizations’ records from a storage that cannot list its keys', () => {
		// Arrange
		const listable = createListableStorage();
		listable.setItem(agentTaskStorageKey(PERSON_A, ORGANIZATION_B), '{}');
		listable.setItem(agentSurfacePlacementStorageKey(PERSON_A, ORGANIZATION_B), '{}');
		const unlistable: AgentSurfaceEnumerableStorage = {
			getItem: listable.getItem,
			setItem: listable.setItem,
			removeItem: listable.removeItem,
		};

		// Act
		clearAgentSurfaceKeysForPerson(unlistable, PERSON_A, [ORGANIZATION_B]);

		// Assert
		expect(listable.length).toBe(0);
	});
});

describe('AgentTaskStore: read-compare-write across tabs (R6, D29)', () => {
	it('refuses a write derived from an older revision and returns the winning task', async () => {
		// Arrange: both tabs see revision 0.
		const { storage, tabOne, tabTwo } = twoTabs();
		const started = requireWritten(
			await tabOne.startTask(newTaskFields(syntheticUuid(10), 'from-agent')),
		);

		// Act
		const tabTwoWrite = await tabTwo.saveTask(withWorkspaceName(started, 'tab-two-name'));
		const tabOneWrite = await tabOne.saveTask(withWorkspaceName(started, 'tab-one-name'));

		// Assert
		const winner = requireWritten(tabTwoWrite);
		expect(winner.revision).toBe(1);
		expect(tabOneWrite).toEqual({
			kind: 'conflict',
			winningTask: winner,
			message: 'Updated in another tab',
		});
		expect(tabOne.read()).toEqual({ kind: 'active', task: winner });
		expect(storage.getItem(tabOne.storageKey)).toContain('tab-two-name');
		expect(storage.getItem(tabOne.storageKey)).not.toContain('tab-one-name');
	});

	it('holds tab two behind tab one’s lock: tab one writes, tab two sees “Updated in another tab”', async () => {
		// Arrange
		const lock = createBarrierLock();
		const { storage, tabOne, tabTwo } = twoTabs(lock);
		const started = requireWritten(
			await tabOne.startTask(newTaskFields(syntheticUuid(11), 'from-agent')),
		);
		const hold = lock.armHold();

		// Act: tab one takes the lock and stops between taking it and writing.
		const tabOneWrite = tabOne.saveTask(withWorkspaceName(started, 'tab-one-name'));
		await hold.acquired;
		let tabTwoSettled = false;
		const tabTwoWrite = tabTwo
			.saveTask(withWorkspaceName(started, 'tab-two-name'))
			.finally((): void => {
				tabTwoSettled = true;
			});
		await Promise.resolve();
		await Promise.resolve();

		// Assert: tab two cannot write while tab one holds the lock.
		expect(tabTwoSettled).toBe(false);
		expect(storage.getItem(tabOne.storageKey)).toContain('from-agent');

		hold.release();
		const [first, second] = await Promise.all([tabOneWrite, tabTwoWrite]);
		const winner = requireWritten(first);
		expect(second).toEqual({
			kind: 'conflict',
			winningTask: winner,
			message: 'Updated in another tab',
		});
		expect(tabTwo.read()).toEqual({ kind: 'active', task: winner });
	});

	it('lets exactly one of two same-moment writes win', async () => {
		// Arrange
		const { tabOne, tabTwo } = twoTabs();
		const started = requireWritten(
			await tabOne.startTask(newTaskFields(syntheticUuid(12), 'from-agent')),
		);

		// Act
		const outcomes = await Promise.all([
			tabOne.saveTask(withWorkspaceName(started, 'tab-one-name')),
			tabTwo.saveTask(withWorkspaceName(started, 'tab-two-name')),
		]);

		// Assert
		const written = outcomes.filter((outcome) => outcome.kind === 'written');
		const conflicts = outcomes.filter((outcome) => outcome.kind === 'conflict');
		expect(written).toHaveLength(1);
		expect(conflicts).toHaveLength(1);
		const snapshot = tabOne.read();
		expect(snapshot.kind === 'active' ? snapshot.task : null).toEqual(written[0]?.task);
	});

	it('never brings back a task cancelled in one tab when the other tab’s late answer lands', async () => {
		// Arrange
		const { storage, tabOne, tabTwo } = twoTabs();
		const started = requireWritten(
			await tabOne.startTask({
				...newTaskFields(syntheticUuid(13), 'from-agent'),
				state: { kind: 'working', turnId: syntheticUuid(9000) },
			}),
		);

		// Act: tab one cancels; tab two's answer completes afterwards.
		await tabOne.endTask(started.taskId);
		const lateAnswer = await tabTwo.saveTask({
			...withWorkspaceName(started, 'late-answer'),
			state: { kind: 'ready' },
		});

		// Assert
		expect(lateAnswer).toEqual({ kind: 'ended', taskId: started.taskId });
		expect(storage.getItem(tabOne.storageKey)).toBe(
			JSON.stringify({ kind: 'ended', taskId: started.taskId }),
		);
		expect(await tabOne.restore()).toEqual({ kind: 'none' });
		expect(await tabTwo.restore()).toEqual({ kind: 'none' });
	});

	it('keeps a newer task another tab started when an older task is ended late', async () => {
		// Arrange
		const { tabOne, tabTwo } = twoTabs();
		const older = requireWritten(await tabOne.startTask(newTaskFields(syntheticUuid(14), 'old')));
		await tabOne.endTask(older.taskId);
		const newer = requireWritten(await tabTwo.startTask(newTaskFields(syntheticUuid(15), 'new')));

		// Act
		await tabOne.endTask(older.taskId);

		// Assert
		expect(tabTwo.read()).toEqual({ kind: 'active', task: newer });
	});
});

describe('AgentTaskStore: restore after a page load (R6)', () => {
	it('restores a task saved mid-answer as interrupted (page-changed), saved that way', async () => {
		// Arrange
		const { tabOne } = twoTabs();
		const turnId = syntheticUuid(9000);
		await tabOne.startTask({
			...newTaskFields(syntheticUuid(20), 'half-filled'),
			state: { kind: 'working', turnId },
		});

		// Act
		const restored = await tabOne.restore();

		// Assert
		expect(restored.kind).toBe('restored');
		const expectedState = { kind: 'interrupted', turnId, reason: 'page-changed' };
		expect(restored.kind === 'restored' ? restored.task.state : null).toEqual(expectedState);
		const snapshot = tabOne.read();
		expect(snapshot.kind === 'active' ? snapshot.task.state : null).toEqual(expectedState);
		expect(snapshot.kind === 'active' ? snapshot.task.revision : null).toBe(1);
	});

	it('reads unreadable stored data as discarded and an ended marker as no task', async () => {
		// Arrange
		const { storage, tabOne } = twoTabs();
		storage.setItem(tabOne.storageKey, '{not json');

		// Act + Assert
		expect(await tabOne.restore()).toEqual({ kind: 'discarded', reason: 'unreadable' });
		storage.setItem(tabOne.storageKey, JSON.stringify({ kind: 'active', task: { taskId: 1 } }));
		expect(await tabOne.restore()).toEqual({ kind: 'discarded', reason: 'unreadable' });
		storage.setItem(
			tabOne.storageKey,
			JSON.stringify({ kind: 'ended', taskId: syntheticUuid(21) }),
		);
		expect(await tabOne.restore()).toEqual({ kind: 'none' });
	});

	it('keeps the task and placement in memory when the browser denies storage', async () => {
		// Arrange
		const store = createAgentTaskStore({
			storage: deniedStorage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
		});
		const placements = createAgentSurfacePlacementStore({
			storage: deniedStorage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
		});

		// Act
		const started = requireWritten(
			await store.startTask(newTaskFields(syntheticUuid(22), 'memory-only')),
		);
		const edited = requireWritten(await store.saveTask(withWorkspaceName(started, 'edited')));
		placements.save({
			location: 'floating',
			openness: 'open',
			floatingOrigin: { xPercent: 40, yPercent: 30 },
		});

		// Assert
		expect(store.read()).toEqual({ kind: 'active', task: edited });
		expect(await store.restore()).toEqual({ kind: 'restored', task: edited });
		expect(placements.load().location).toBe('floating');
		expect(() => store.clearForPerson()).not.toThrow();
	});

	it('reads an unreadable placement as the default (pane, folded)', () => {
		// Arrange
		const storage = createListableStorage();
		storage.setItem(agentSurfacePlacementStorageKey(PERSON_A, ORGANIZATION_A), '"docked"');

		// Act
		const placement = createAgentSurfacePlacementStore({
			storage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
		}).load();

		// Assert
		expect(placement).toEqual({ location: 'pane', openness: 'folded', floatingOrigin: null });
	});
});

describe('formatFoldedTaskLine (R5)', () => {
	it('names the task and its state in one line', () => {
		const cardTitleFor = (): string => 'New workspace';
		const base: AgentTask = {
			...newTaskFields(syntheticUuid(30), 'staging-macs'),
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
			revision: 0,
		};
		const turnId = syntheticUuid(9000);

		expect(formatFoldedTaskLine(null)).toBe('Ask Switchboard · ⌘K');
		expect(formatFoldedTaskLine({ ...base, state: { kind: 'working', turnId } })).toBe('Working…');
		expect(formatFoldedTaskLine(base, cardTitleFor)).toBe('Draft waiting · New workspace · ⌘K');
		expect(formatFoldedTaskLine({ ...base, draft: null })).toBe('Ready · ⌘K');
		expect(
			formatFoldedTaskLine({
				...base,
				state: { kind: 'interrupted', turnId, reason: 'page-changed' },
			}),
		).toBe('Interrupted · Retry · ⌘K');
		expect(formatFoldedTaskLine({ ...base, state: { kind: 'unconfirmed' } })).toBe(
			'Checking… · ⌘K',
		);
		expect(formatFoldedTaskLine({ ...base, state: { kind: 'no-longer-available' } })).toBe(
			'No longer available · ⌘K',
		);
	});
});

type TabOperation =
	| { readonly tab: 0 | 1; readonly kind: 'refresh' }
	| { readonly tab: 0 | 1; readonly kind: 'start' }
	| { readonly tab: 0 | 1; readonly kind: 'edit'; readonly workspaceName: string }
	| { readonly tab: 0 | 1; readonly kind: 'end' };

const tabGenerator = generators.sampledFrom([0, 1] as const);
const operationGenerator: generators.Generator<TabOperation> = generators.oneOf(
	tabGenerator.map((tab): TabOperation => ({ tab, kind: 'refresh' })),
	tabGenerator.map((tab): TabOperation => ({ tab, kind: 'start' })),
	tabGenerator.map((tab): TabOperation => ({ tab, kind: 'end' })),
	generators
		.record({
			tab: tabGenerator,
			workspaceName: generators.sampledFrom(['alpha', 'bravo', 'charlie', 'delta']),
		})
		.map(({ tab, workspaceName }): TabOperation => ({ tab, kind: 'edit', workspaceName })),
);

describe('Hegel PBT: two tabs editing, cancelling and restarting one task (R6, D29)', () => {
	it('never resurrects an ended task, advances the revision by one per write, and reports the stored winner on conflict', async () => {
		// Hegel draws the tab interleavings; the store is async, so the drawn cases run afterwards.
		const drawnCases: (readonly TabOperation[])[] = [];
		hegel.test(
			(tc) => {
				drawnCases.push(
					tc.draw(generators.arrays(operationGenerator, { minSize: 1, maxSize: 24 })),
				);
			},
			{ testCases: 150, seed: 20261210, derandomize: true, database: hegel.Database.disabled },
		);
		expect(drawnCases.length).toBeGreaterThan(0);

		for (const operations of drawnCases) {
			const { tabOne, tabTwo } = twoTabs();
			const tabs = [tabOne, tabTwo] as const;
			const views: (AgentTask | null)[] = [null, null];
			const endedTaskIds = new Set<string>();
			let nextTaskSequence = 100;

			for (const operation of operations) {
				const store = tabs[operation.tab];
				const view = views[operation.tab] ?? null;
				switch (operation.kind) {
					case 'refresh': {
						const snapshot = store.read();
						views[operation.tab] = snapshot.kind === 'active' ? snapshot.task : null;
						break;
					}
					case 'start': {
						if (view !== null) break;
						nextTaskSequence += 1;
						const outcome = await store.startTask(
							newTaskFields(syntheticUuid(nextTaskSequence), 'started'),
						);
						if (outcome.kind === 'written') {
							expect(outcome.task.revision).toBe(0);
							views[operation.tab] = outcome.task;
						} else if (outcome.kind === 'conflict') {
							expect(store.read()).toEqual({ kind: 'active', task: outcome.winningTask });
							views[operation.tab] = outcome.winningTask;
						}
						break;
					}
					case 'edit': {
						if (view === null) break;
						const outcome = await store.saveTask(withWorkspaceName(view, operation.workspaceName));
						if (outcome.kind === 'written') {
							expect(outcome.task.revision).toBe(view.revision + 1);
							expect(endedTaskIds.has(outcome.task.taskId)).toBe(false);
							views[operation.tab] = outcome.task;
						} else if (outcome.kind === 'conflict') {
							expect(outcome.message).toBe('Updated in another tab');
							expect(store.read()).toEqual({ kind: 'active', task: outcome.winningTask });
							views[operation.tab] = outcome.winningTask;
						} else {
							expect(endedTaskIds.has(view.taskId) || store.read().kind !== 'active').toBe(true);
							views[operation.tab] = null;
						}
						break;
					}
					case 'end': {
						if (view === null) break;
						await store.endTask(view.taskId);
						endedTaskIds.add(view.taskId);
						views[operation.tab] = null;
						break;
					}
				}

				const snapshot = tabOne.read();
				if (snapshot.kind === 'active') {
					expect(endedTaskIds.has(snapshot.task.taskId)).toBe(false);
				}
				expect(tabTwo.read()).toEqual(snapshot);
			}
		}
	});
});
