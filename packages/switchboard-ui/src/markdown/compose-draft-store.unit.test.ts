import { describe, expect, it } from 'vitest';

import {
	beginComposeDraftSend,
	clearComposeDraftKeysForPerson,
	composeDraftStorageKey,
	computeDraftBodyHash,
	computeDraftTargetKey,
	createComposeDraft,
	createComposeDraftStore,
	editComposeDraftMarkdown,
	retargetComposeDraft,
	setComposeDraftUiState,
	type BoardThreadComposeTarget,
	type ComposeDraftStorage,
	type DirectNudgeComposeTarget,
} from './compose-draft-store';

const ORGANIZATION_ID = 'org-example';

function createMemoryStorage(): ComposeDraftStorage & { readonly entries: Map<string, string> } {
	const entries = new Map<string, string>();
	return {
		entries,
		getItem: (key): string | null => entries.get(key) ?? null,
		setItem: (key, value): void => {
			entries.set(key, value);
		},
		removeItem: (key): void => {
			entries.delete(key);
		},
	};
}

function createSequentialOperationIds(): () => string {
	let next = 0;
	return (): string => {
		next += 1;
		return `op-${String(next)}`;
	};
}

const directNudgeTarget: DirectNudgeComposeTarget = {
	kind: 'directNudge',
	workspaceId: 'ws-staging',
	workspaceLabel: 'staging',
	machineId: 'machine-7f3a',
	machineLabel: 'build-mac',
	sessionId: 'session-41c2',
	recipientLabel: 'reviewer-agent',
	sourceThreadId: 'thread-9',
	sourceThreadLabel: 'Release checklist',
};

const boardThreadTarget: BoardThreadComposeTarget = {
	kind: 'boardThread',
	workspaceId: 'ws-staging',
	workspaceLabel: 'staging',
	threadId: 'thread-9',
	threadLabel: 'Release checklist',
};

describe('compose draft store persistence', () => {
	it.each([
		{ label: 'direct nudge', target: directNudgeTarget },
		{ label: 'board thread', target: boardThreadTarget },
	])('round-trips a $label draft with its full target, then clears it', ({ target }) => {
		const storage = createMemoryStorage();
		const store = createComposeDraftStore({
			personId: 'person-a',
			storage,
			organizationId: ORGANIZATION_ID,
		});
		const draft = setComposeDraftUiState(
			createComposeDraft(target, 'Please **re-run** the `verify` lane.'),
			'minimized',
		);

		store.save(draft);
		const reloaded = createComposeDraftStore({
			personId: 'person-a',
			storage,
			organizationId: ORGANIZATION_ID,
		}).load();

		expect(reloaded).toStrictEqual(draft);
		expect([...storage.entries.keys()]).toEqual([
			composeDraftStorageKey('person-a', ORGANIZATION_ID),
		]);
		store.clear();
		expect(store.load()).toBeNull();
	});

	it('isolates people in one organization and clears only the departing person across organizations', () => {
		const storage = createMemoryStorage();
		const store = (
			personId: string,
			organizationId: string,
		): ReturnType<typeof createComposeDraftStore> =>
			createComposeDraftStore({ storage, personId, organizationId });
		const first = store('person-a', 'org-1');
		const second = store('person-b', 'org-1');
		first.save(createComposeDraft(boardThreadTarget, 'private'));
		expect(second.load()).toBeNull();
		second.save(createComposeDraft(boardThreadTarget, 'keep'));
		store('person-a', 'org-2').save(createComposeDraft(boardThreadTarget, 'also private'));
		expect(storage.entries.has('switchboard:compose-draft:v1:person-a:org-1')).toBe(true);

		clearComposeDraftKeysForPerson(
			{
				...storage,
				length: storage.entries.size,
				key: (index) => [...storage.entries.keys()][index] ?? null,
			},
			'person-a',
		);
		expect([...storage.entries.keys()]).toEqual(['switchboard:compose-draft:v1:person-b:org-1']);
		expect(second.load()?.markdown).toBe('keep');
	});

	it('still clears known organizations when storage enumeration is denied', () => {
		const storage = createMemoryStorage();
		const store = createComposeDraftStore({
			storage,
			personId: 'person-a',
			organizationId: 'org-1',
		});
		store.save(createComposeDraft(boardThreadTarget, 'private'));
		clearComposeDraftKeysForPerson(
			{
				...storage,
				get length(): number {
					throw new Error('denied');
				},
			},
			'person-a',
			['org-1'],
		);
		expect(store.load()).toBeNull();
	});

	it('keeps drafts of different organizations apart', () => {
		const storage = createMemoryStorage();
		createComposeDraftStore({ personId: 'person-a', storage, organizationId: 'org-a' }).save(
			createComposeDraft(boardThreadTarget, 'for org a'),
		);

		expect(
			createComposeDraftStore({ personId: 'person-a', storage, organizationId: 'org-b' }).load(),
		).toBeNull();
	});

	it.each([
		{ label: 'invalid JSON', stored: '{"target": ' },
		{ label: 'a non-object', stored: '42' },
		{ label: 'an unknown target kind', stored: JSON.stringify({ target: { kind: 'email' } }) },
		{
			label: 'a direct nudge without its session',
			stored: JSON.stringify({
				target: { ...directNudgeTarget, sessionId: undefined },
				markdown: 'x',
				uiState: 'open',
				pendingWrite: null,
			}),
		},
	])('reads $label as no draft without throwing', ({ stored }) => {
		const storage = createMemoryStorage();
		storage.setItem(composeDraftStorageKey('person-a', ORGANIZATION_ID), stored);

		const load = (): unknown =>
			createComposeDraftStore({
				personId: 'person-a',
				storage,
				organizationId: ORGANIZATION_ID,
			}).load();

		expect(load).not.toThrow();
		expect(load()).toBeNull();
	});
});

describe('compose draft send lifecycle', () => {
	it('reuses the pending operation ID when the same body is retried after a lost reply', () => {
		const createOperationId = createSequentialOperationIds();
		const draft = createComposeDraft(directNudgeTarget, 'Deploy is green, please merge.');

		const firstAttempt = beginComposeDraftSend(draft, createOperationId);
		const retry = beginComposeDraftSend(firstAttempt?.draft ?? draft, createOperationId);

		expect(firstAttempt?.request.operationId).toBe('op-1');
		expect(retry?.request.operationId).toBe('op-1');
		expect(retry?.request).toStrictEqual({
			operationId: 'op-1',
			target: {
				kind: 'directNudge',
				workspaceId: 'ws-staging',
				machineId: 'machine-7f3a',
				sessionId: 'session-41c2',
			},
			markdown: 'Deploy is green, please merge.',
		});
	});

	it('drops the pending operation when the body is edited, so the next send gets a new ID', () => {
		const createOperationId = createSequentialOperationIds();
		const started = beginComposeDraftSend(
			createComposeDraft(boardThreadTarget, 'v1'),
			createOperationId,
		);
		const edited = editComposeDraftMarkdown(
			started?.draft ?? createComposeDraft(boardThreadTarget),
			'v2',
		);

		expect(edited.pendingWrite).toBeNull();
		expect(beginComposeDraftSend(edited, createOperationId)?.request.operationId).toBe('op-2');
	});

	it('keeps the pending operation when the editor re-emits an unchanged body', () => {
		const started = beginComposeDraftSend(
			createComposeDraft(boardThreadTarget, 'same'),
			createSequentialOperationIds(),
		);
		const draft = started?.draft ?? createComposeDraft(boardThreadTarget);

		expect(editComposeDraftMarkdown(draft, 'same')).toBe(draft);
	});

	it('drops the pending operation when the destination changes but not when only labels change', () => {
		const started = beginComposeDraftSend(
			createComposeDraft(directNudgeTarget, 'hello'),
			createSequentialOperationIds(),
		);
		const draft = started?.draft ?? createComposeDraft(directNudgeTarget);

		const relabelled = retargetComposeDraft(draft, {
			...directNudgeTarget,
			recipientLabel: 'renamed',
		});
		const movedToBoard = retargetComposeDraft(draft, boardThreadTarget);

		expect(relabelled.pendingWrite?.operationId).toBe('op-1');
		expect(movedToBoard.pendingWrite).toBeNull();
		expect(movedToBoard.markdown).toBe('hello');
	});

	it('refuses to start a board post until a thread is chosen', () => {
		const unthreaded = createComposeDraft(
			{ ...boardThreadTarget, threadId: null, threadLabel: null },
			'needs a thread',
		);

		expect(beginComposeDraftSend(unthreaded, createSequentialOperationIds())).toBeNull();
	});

	it('clears the stored draft when its own pending send is confirmed', () => {
		const store = createComposeDraftStore({
			personId: 'person-a',
			storage: createMemoryStorage(),
			organizationId: ORGANIZATION_ID,
		});
		const started = beginComposeDraftSend(
			createComposeDraft(directNudgeTarget, 'ship it'),
			createSequentialOperationIds(),
		);
		store.save(started?.draft ?? createComposeDraft(directNudgeTarget));

		expect(store.confirmSend('op-1')).toBeNull();
		expect(store.load()).toBeNull();
	});

	it('keeps newer text when a late confirmation arrives for an operation the edit replaced', () => {
		const store = createComposeDraftStore({
			personId: 'person-a',
			storage: createMemoryStorage(),
			organizationId: ORGANIZATION_ID,
		});
		const started = beginComposeDraftSend(
			createComposeDraft(directNudgeTarget, 'first version'),
			createSequentialOperationIds(),
		);
		const editedWhileSending = editComposeDraftMarkdown(
			started?.draft ?? createComposeDraft(directNudgeTarget),
			'second version, written while the first was sending',
		);
		store.save(editedWhileSending);

		const remaining = store.confirmSend('op-1');

		expect(remaining?.markdown).toBe('second version, written while the first was sending');
		expect(store.load()).toStrictEqual(editedWhileSending);
	});
});

describe('compose draft identity helpers', () => {
	it('hashes equal bodies equally and different bodies differently', () => {
		expect(computeDraftBodyHash('héllo **world**')).toBe(computeDraftBodyHash('héllo **world**'));
		expect(computeDraftBodyHash('hello')).not.toBe(computeDraftBodyHash('hello '));
		expect(computeDraftBodyHash('')).toMatch(/^fnv1a64:[0-9a-f]{16}$/u);
	});

	it('keys targets by destination identity, not by display labels', () => {
		expect(computeDraftTargetKey(directNudgeTarget)).toBe(
			computeDraftTargetKey({ ...directNudgeTarget, machineLabel: 'renamed-mac' }),
		);
		expect(computeDraftTargetKey(directNudgeTarget)).not.toBe(
			computeDraftTargetKey({ ...directNudgeTarget, sessionId: 'session-other' }),
		);
		expect(computeDraftTargetKey(boardThreadTarget)).not.toBe(
			computeDraftTargetKey({ ...boardThreadTarget, threadId: null }),
		);
	});
});
