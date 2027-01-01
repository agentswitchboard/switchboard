import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	createAgentSurfacePlacementStore,
	defaultAgentSurfacePlacement,
	parseStoredAgentSurfacePlacement,
} from './agent-surface-placement';
import {
	agentSurfacePlacementStorageKey,
	clearAgentSurfaceKeysForPerson,
	type AgentSurfaceEnumerableStorage,
} from './agent-surface-storage';
import { formatFoldedTaskLine, type AgentTask } from './agent-task';
import {
	clearAgentSurfaceForPerson,
	createAgentTaskMemory,
	createAgentTaskStore,
	type AgentTaskMemory,
	type AgentTaskStore,
} from './agent-task-store';

const PERSON_A = 'person-alpha';
const PERSON_B = 'person-beta';
const ORGANIZATION_A = 'organization-north';
const ORGANIZATION_B = 'organization-south';

function syntheticUuid(sequence: number): string {
	return `019f0000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
}

/** A Map-backed Web Storage that can list its keys and records every write. */
function createRecordingStorage(): AgentSurfaceEnumerableStorage & {
	readonly entries: () => ReadonlyMap<string, string>;
	readonly writtenKeys: string[];
} {
	const values = new Map<string, string>();
	const writtenKeys: string[] = [];
	return {
		get length(): number {
			return values.size;
		},
		key: (index: number): string | null => [...values.keys()][index] ?? null,
		getItem: (storageKey: string): string | null => values.get(storageKey) ?? null,
		setItem: (storageKey: string, value: string): void => {
			writtenKeys.push(storageKey);
			values.set(storageKey, value);
		},
		removeItem: (storageKey: string): void => {
			values.delete(storageKey);
		},
		entries: (): ReadonlyMap<string, string> => values,
		writtenKeys,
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

function requireWritten(outcome: ReturnType<AgentTaskStore['saveTask']>): AgentTask {
	if (outcome.kind !== 'written') throw new Error(`Expected written, got ${outcome.kind}`);
	return outcome.task;
}

function storeIn(
	memory: AgentTaskMemory,
	personId: string,
	organizationId: string,
): AgentTaskStore {
	return createAgentTaskStore({ memory, personId, organizationId });
}

/** Any write to the page's `localStorage` while task code runs is recorded here (D20: none). */
function stubPageLocalStorage(): ReturnType<typeof createRecordingStorage> {
	const pageStorage = createRecordingStorage();
	vi.stubGlobal('localStorage', pageStorage);
	return pageStorage;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('AgentTaskStore in memory: organization and person isolation (R7, D20)', () => {
	it('keeps each person’s task in its own organization and never in browser storage', () => {
		// Arrange
		const pageStorage = stubPageLocalStorage();
		const memory = createAgentTaskMemory();
		const inNorth = storeIn(memory, PERSON_A, ORGANIZATION_A);

		// Act
		const started = requireWritten(
			inNorth.startTask(newTaskFields(syntheticUuid(1), 'staging-macs')),
		);
		requireWritten(inNorth.saveTask(withWorkspaceName(started, 'edited')));

		// Assert
		expect(inNorth.read().kind).toBe('active');
		expect(storeIn(memory, PERSON_A, ORGANIZATION_B).read()).toEqual({ kind: 'none' });
		expect(storeIn(memory, PERSON_A, ORGANIZATION_B).restore()).toEqual({ kind: 'none' });
		expect(storeIn(memory, PERSON_B, ORGANIZATION_A).read()).toEqual({ kind: 'none' });
		// Switching back finds the same task.
		const back = storeIn(memory, PERSON_A, ORGANIZATION_A).restore();
		expect(back.kind === 'restored' ? back.task.draft?.fields['name']?.value : null).toBe('edited');
		expect(pageStorage.writtenKeys).toEqual([]);
	});

	it('starts with no task in a new memory (a page load keeps nothing)', () => {
		// Arrange
		const firstPage = createAgentTaskMemory();
		storeIn(firstPage, PERSON_A, ORGANIZATION_A).startTask(
			newTaskFields(syntheticUuid(2), 'draft'),
		);

		// Act
		const nextPage = storeIn(createAgentTaskMemory(), PERSON_A, ORGANIZATION_A);

		// Assert
		expect(nextPage.restore()).toEqual({ kind: 'none' });
	});

	it('keeps placements per person and organization in browser storage', () => {
		// Arrange
		const storage = createRecordingStorage();

		// Act
		createAgentSurfacePlacementStore({
			storage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
		}).save({ location: 'docked', openness: 'open' });

		// Assert
		expect(storage.writtenKeys).toEqual([
			`switchboard:agent-surface:v1:${PERSON_A}:${ORGANIZATION_A}`,
		]);
		expect(
			createAgentSurfacePlacementStore({
				storage,
				personId: PERSON_A,
				organizationId: ORGANIZATION_B,
			}).load(),
		).toEqual(defaultAgentSurfacePlacement);
	});
});

describe('Sign-out clearing (R7)', () => {
	it('forgets the person’s tasks and markers and removes their placements, keeping everyone else’s', () => {
		// Arrange
		const memory = createAgentTaskMemory();
		const storage = createRecordingStorage();
		for (const [personId, organizationId] of [
			[PERSON_A, ORGANIZATION_A],
			[PERSON_A, ORGANIZATION_B],
			[PERSON_B, ORGANIZATION_A],
		] as const) {
			storeIn(memory, personId, organizationId).startTask(newTaskFields(syntheticUuid(3), 'draft'));
			createAgentSurfacePlacementStore({ storage, personId, organizationId }).save({
				location: 'docked',
				openness: 'folded',
			});
		}
		storeIn(memory, PERSON_A, ORGANIZATION_B).endTask(syntheticUuid(3));
		storage.setItem('switchboard:compose-draft:v1:organization-north', '{}');

		// Act
		clearAgentSurfaceForPerson({ memory, storage, personId: PERSON_A });

		// Assert
		expect(storeIn(memory, PERSON_A, ORGANIZATION_A).read()).toEqual({ kind: 'none' });
		expect(storeIn(memory, PERSON_A, ORGANIZATION_B).read()).toEqual({ kind: 'none' });
		expect(storeIn(memory, PERSON_B, ORGANIZATION_A).read().kind).toBe('active');
		const remaining = [...storage.entries().keys()];
		expect(remaining.filter((storedKey) => storedKey.includes(`:${PERSON_A}:`))).toEqual([]);
		expect(remaining).toContain(agentSurfacePlacementStorageKey(PERSON_B, ORGANIZATION_A));
		expect(remaining).toContain('switchboard:compose-draft:v1:organization-north');
	});

	it('removes known organizations’ placements from a storage that cannot list its keys', () => {
		// Arrange
		const listable = createRecordingStorage();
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

describe('AgentTaskStore writes: tombstones and revisions (R6, D29)', () => {
	it('never brings back a cancelled task when its late answer is saved', () => {
		// Arrange
		const memory = createAgentTaskMemory();
		const store = storeIn(memory, PERSON_A, ORGANIZATION_A);
		const started = requireWritten(
			store.startTask({
				...newTaskFields(syntheticUuid(13), 'from-agent'),
				state: { kind: 'working', turnId: syntheticUuid(9000) },
			}),
		);

		// Act: cancelled, then the answer completes.
		store.endTask(started.taskId);
		const lateAnswer = store.saveTask({
			...withWorkspaceName(started, 'late-answer'),
			state: { kind: 'ready' },
		});

		// Assert
		expect(lateAnswer).toEqual({ kind: 'ended', taskId: started.taskId });
		expect(store.read()).toEqual({ kind: 'ended', taskId: started.taskId });
		expect(store.restore()).toEqual({ kind: 'none' });
		expect(store.startTask(newTaskFields(started.taskId, 'same-id-again'))).toEqual({
			kind: 'ended',
			taskId: started.taskId,
		});
	});

	it('refuses a write derived from an older revision and returns the newer task', () => {
		// Arrange
		const store = storeIn(createAgentTaskMemory(), PERSON_A, ORGANIZATION_A);
		const started = requireWritten(store.startTask(newTaskFields(syntheticUuid(10), 'agent')));
		const newer = requireWritten(store.saveTask(withWorkspaceName(started, 'newer')));

		// Act
		const stale = store.saveTask(withWorkspaceName(started, 'stale'));

		// Assert
		expect(newer.revision).toBe(1);
		expect(stale).toEqual({
			kind: 'conflict',
			winningTask: newer,
			message: 'This task changed while you were editing it.',
		});
		expect(store.read()).toEqual({ kind: 'active', task: newer });
	});

	it('keeps a newer task when an older one is ended late', () => {
		// Arrange
		const store = storeIn(createAgentTaskMemory(), PERSON_A, ORGANIZATION_A);
		const older = requireWritten(store.startTask(newTaskFields(syntheticUuid(14), 'old')));
		store.endTask(older.taskId);
		const newer = requireWritten(store.startTask(newTaskFields(syntheticUuid(15), 'new')));

		// Act
		store.endTask(older.taskId);

		// Assert
		expect(store.read()).toEqual({ kind: 'active', task: newer });
	});

	it('refuses to save a task into another organization', () => {
		// Arrange
		const memory = createAgentTaskMemory();
		const north = requireWritten(
			storeIn(memory, PERSON_A, ORGANIZATION_A).startTask(newTaskFields(syntheticUuid(16), 'n')),
		);

		// Act + Assert
		expect(() => storeIn(memory, PERSON_A, ORGANIZATION_B).saveTask(north)).toThrow();
		expect(storeIn(memory, PERSON_A, ORGANIZATION_B).read()).toEqual({ kind: 'none' });
	});

	it('brings a task left mid-answer back as interrupted (page-changed) when returning to its organization', () => {
		// Arrange
		const memory = createAgentTaskMemory();
		const turnId = syntheticUuid(9000);
		storeIn(memory, PERSON_A, ORGANIZATION_A).startTask({
			...newTaskFields(syntheticUuid(20), 'half-filled'),
			state: { kind: 'working', turnId },
		});

		// Act
		const restored = storeIn(memory, PERSON_A, ORGANIZATION_A).restore();

		// Assert
		const expectedState = { kind: 'interrupted', turnId, reason: 'page-changed' };
		expect(restored.kind === 'restored' ? restored.task.state : null).toEqual(expectedState);
		const snapshot = storeIn(memory, PERSON_A, ORGANIZATION_A).read();
		expect(snapshot.kind === 'active' ? snapshot.task.revision : null).toBe(1);
	});
});

describe('AgentSurfacePlacementStore storage fallbacks', () => {
	it('keeps the placement in memory when the browser denies storage', () => {
		// Arrange
		const placements = createAgentSurfacePlacementStore({
			storage: deniedStorage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
		});

		// Act
		placements.save({
			location: 'docked',
			openness: 'open',
		});

		// Assert
		expect(placements.load().location).toBe('docked');
		expect(() =>
			clearAgentSurfaceKeysForPerson(deniedStorage, PERSON_A, [ORGANIZATION_A]),
		).not.toThrow();
	});

	it('reads an unreadable placement as the default (pane, folded)', () => {
		// Arrange
		const storage = createRecordingStorage();
		storage.setItem(agentSurfacePlacementStorageKey(PERSON_A, ORGANIZATION_A), '"docked"');

		// Act
		const placement = createAgentSurfacePlacementStore({
			storage,
			personId: PERSON_A,
			organizationId: ORGANIZATION_A,
		}).load();

		// Assert
		expect(placement).toEqual({ location: 'pane', openness: 'folded' });
	});

	it('migrates legacy v1 floating and floatingOrigin stored placements without dropping openness or docked preference', () => {
		expect(
			parseStoredAgentSurfacePlacement(
				JSON.stringify({
					location: 'floating',
					openness: 'open',
					floatingOrigin: { xPercent: 42, yPercent: 24 },
				}),
			),
		).toEqual({ location: 'pane', openness: 'open' });

		expect(
			parseStoredAgentSurfacePlacement(
				JSON.stringify({
					location: 'floating',
					openness: 'folded',
					floatingOrigin: null,
				}),
			),
		).toEqual({ location: 'pane', openness: 'folded' });

		expect(
			parseStoredAgentSurfacePlacement(
				JSON.stringify({
					location: 'docked',
					openness: 'folded',
					floatingOrigin: null,
				}),
			),
		).toEqual({ location: 'docked', openness: 'folded' });

		expect(
			parseStoredAgentSurfacePlacement(
				JSON.stringify({
					location: 'docked',
					openness: 'open',
					floatingOrigin: { xPercent: 42, yPercent: 24 },
				}),
			),
		).toEqual({ location: 'docked', openness: 'open' });

		expect(
			parseStoredAgentSurfacePlacement(
				JSON.stringify({
					location: 'pane',
					openness: 'open',
					floatingOrigin: { xPercent: 10, yPercent: 20 },
				}),
			),
		).toEqual({ location: 'pane', openness: 'open' });

		expect(
			parseStoredAgentSurfacePlacement(JSON.stringify({ location: 'docked', openness: 'open' })),
		).toEqual({ location: 'docked', openness: 'open' });
	});

	it.each([
		'not-json',
		JSON.stringify({ location: 'sidebar', openness: 'open' }),
		JSON.stringify({ location: 'pane', openness: 'minimized' }),
		JSON.stringify({ location: 'pane', openness: 'open', unknownKey: true }),
		JSON.stringify({
			location: 'floating',
			openness: 'open',
			floatingOrigin: { xPercent: 150, yPercent: 20 },
		}),
		JSON.stringify({
			location: 'docked',
			openness: 'folded',
			floatingOrigin: 'invalid',
		}),
	])('rejects malformed stored placement %s as null', (serialized) => {
		expect(parseStoredAgentSurfacePlacement(serialized)).toBeNull();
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
		expect(formatFoldedTaskLine(base, cardTitleFor)).toBe('Draft · New workspace · ⌘K');
		expect(formatFoldedTaskLine({ ...base, draft: null })).toBe('Ready · ⌘K');
		expect(
			formatFoldedTaskLine({
				...base,
				state: { kind: 'interrupted', turnId, reason: 'page-changed' },
			}),
		).toBe('Interrupted · Retry · ⌘K');
		expect(formatFoldedTaskLine({ ...base, state: { kind: 'unconfirmed' } })).toBe(
			'Unconfirmed · ⌘K',
		);
		expect(formatFoldedTaskLine({ ...base, state: { kind: 'no-longer-available' } })).toBe(
			'No longer available · ⌘K',
		);
	});
});

const ORGANIZATIONS = [ORGANIZATION_A, ORGANIZATION_B] as const;

type TaskOperation =
	| { readonly kind: 'switch'; readonly organization: 0 | 1 }
	| { readonly kind: 'start' }
	| { readonly kind: 'edit'; readonly workspaceName: string; readonly fromStale: boolean }
	| { readonly kind: 'cancel' }
	| { readonly kind: 'late-answer' }
	| { readonly kind: 'sign-out' };

const operationGenerator: generators.Generator<TaskOperation> = generators.oneOf(
	generators
		.sampledFrom([0, 1] as const)
		.map((organization): TaskOperation => ({ kind: 'switch', organization })),
	generators.sampledFrom([
		{ kind: 'start' },
		{ kind: 'cancel' },
		{ kind: 'late-answer' },
		{ kind: 'sign-out' },
	] as const),
	generators
		.record({
			workspaceName: generators.sampledFrom(['alpha', 'bravo', 'charlie']),
			fromStale: generators.booleans(),
		})
		.map(({ workspaceName, fromStale }): TaskOperation => ({
			kind: 'edit',
			workspaceName,
			fromStale,
		})),
);

describe('Hegel PBT: one person working across organizations, cancelling and signing out (R6, R7, D20, D29)', () => {
	it('keeps tasks in their organization, never resurrects a cancelled one, advances revisions by one, and writes nothing to browser storage', () => {
		const pageStorage = stubPageLocalStorage();
		hegel.test(
			(tc) => {
				const operations = tc.draw(
					generators.arrays(operationGenerator, { minSize: 1, maxSize: 30 }),
				);
				const memory = createAgentTaskMemory();
				const endedTaskIds = new Set<string>();
				/** Which organization each task was started in. */
				const taskOrganization = new Map<string, string>();
				/** A task this page cancelled, whose answer may still land late. */
				let cancelledInFlight: AgentTask | null = null;
				let organization: string = ORGANIZATION_A;
				let view: AgentTask | null = null;
				let staleView: AgentTask | null = null;
				let nextTaskSequence = 100;

				for (const operation of operations) {
					const store = storeIn(memory, PERSON_A, organization);
					switch (operation.kind) {
						case 'switch': {
							organization = ORGANIZATIONS[operation.organization];
							const restored = storeIn(memory, PERSON_A, organization).restore();
							view = restored.kind === 'restored' ? restored.task : null;
							staleView = view;
							break;
						}
						case 'start': {
							if (view !== null) break;
							nextTaskSequence += 1;
							const outcome = store.startTask(
								newTaskFields(syntheticUuid(nextTaskSequence), 'started'),
							);
							if (outcome.kind === 'written') {
								taskOrganization.set(outcome.task.taskId, organization);
								view = outcome.task;
								staleView = outcome.task;
							}
							break;
						}
						case 'edit': {
							const base = operation.fromStale ? staleView : view;
							if (base === null) break;
							const outcome = store.saveTask(withWorkspaceName(base, operation.workspaceName));
							if (outcome.kind === 'written') {
								expect(outcome.task.revision).toBe(base.revision + 1);
								staleView = view;
								view = outcome.task;
							} else if (outcome.kind === 'conflict') {
								expect(store.read()).toEqual({ kind: 'active', task: outcome.winningTask });
								view = outcome.winningTask;
							} else {
								expect(endedTaskIds.has(base.taskId)).toBe(true);
								view = null;
							}
							break;
						}
						case 'cancel': {
							if (view === null) break;
							store.endTask(view.taskId);
							endedTaskIds.add(view.taskId);
							cancelledInFlight = view;
							view = null;
							staleView = null;
							break;
						}
						case 'late-answer': {
							if (cancelledInFlight === null) break;
							const late = cancelledInFlight;
							const lateOrganization = taskOrganization.get(late.taskId) ?? organization;
							const outcome = storeIn(memory, PERSON_A, lateOrganization).saveTask(
								withWorkspaceName(late, 'late'),
							);
							expect(outcome.kind).not.toBe('written');
							break;
						}
						case 'sign-out': {
							clearAgentSurfaceForPerson({ memory, storage: null, personId: PERSON_A });
							view = null;
							staleView = null;
							break;
						}
					}

					for (const candidate of ORGANIZATIONS) {
						const snapshot = storeIn(memory, PERSON_A, candidate).read();
						if (snapshot.kind !== 'active') continue;
						expect(endedTaskIds.has(snapshot.task.taskId)).toBe(false);
						expect(snapshot.task.organizationId).toBe(candidate);
						expect(taskOrganization.get(snapshot.task.taskId)).toBe(candidate);
					}
				}
			},
			{ testCases: 200, seed: 20261211, derandomize: true, database: hegel.Database.disabled },
		);
		expect(pageStorage.writtenKeys).toEqual([]);
	});
});
