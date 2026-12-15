import { expect, it } from 'vitest';

import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';

import {
	mergeBoardWorkspaces,
	mergeKnownWorkspaces,
	mergePartialKnownWorkspaces,
} from './organization-admin-island';

const first: OrganizationWorkspace = {
	workspaceId: '019a3dce-2000-7000-8000-0000000000a1',
	name: 'Research',
	description: '',
	state: 'active',
};
const second = { ...first, workspaceId: '019a3dce-2000-7000-8000-0000000000a2', name: 'Release' };

it('reuses both workspace arrays when Manage publishes the same directory', (): void => {
	const known = mergeKnownWorkspaces([], [first, second]);
	const boards = mergeBoardWorkspaces(null, [first, second]);
	const repeated = [{ ...first, description: 'Updated' }, { ...second }];

	expect(mergeKnownWorkspaces(known, repeated)).toBe(known);
	expect(mergeBoardWorkspaces(boards, repeated)).toBe(boards);
	expect(mergeBoardWorkspaces(null, [])).toEqual([]);
});

it.each([
	{ change: 'addition', items: [first, second] },
	{ change: 'rename', items: [{ ...first, name: 'Renamed' }] },
	{ change: 'replacement', items: [{ ...first, workspaceId: second.workspaceId }] },
])('publishes new summaries for a workspace $change', ({ items }): void => {
	const known = mergeKnownWorkspaces([], [first]);
	const boards = mergeBoardWorkspaces(null, [first]);
	const nextKnown = mergeKnownWorkspaces(known, items);
	const nextBoards = mergeBoardWorkspaces(boards, items);

	expect(nextKnown).not.toBe(known);
	expect(nextBoards).not.toBe(boards);
	expect(nextKnown).toEqual(items.map(({ workspaceId, name }) => ({ id: workspaceId, name })));
	expect(nextBoards).toEqual(items.map(({ workspaceId, name }) => ({ workspaceId, name })));
});

it('removes an archived workspace from Boards while preserving the known directory', (): void => {
	const known = mergeKnownWorkspaces([], [first, second]);
	const boards = mergeBoardWorkspaces(null, [first, second]);
	const items: readonly OrganizationWorkspace[] = [{ ...first, state: 'archived' }, second];

	expect(mergeKnownWorkspaces(known, items)).toBe(known);
	const active = mergeBoardWorkspaces(boards, items);
	expect(active).not.toBe(boards);
	expect(active).toEqual([{ workspaceId: second.workspaceId, name: 'Release' }]);
});

it('G7: a 200-row partial publish keeps a complete 201-row directory, allowing only renames and hidden removals', () => {
	const items = Array.from({ length: 201 }, (_, index) => ({
		...first,
		workspaceId: `019a3dce-2000-7000-8000-${index.toString(16).padStart(12, '0')}`,
		name: `Workspace ${String(index)}`,
	}));
	const complete = mergeKnownWorkspaces([], items);
	const partial = items.slice(0, 200);
	expect(mergePartialKnownWorkspaces(complete, partial, new Set())).toBe(complete);
	const renamed = partial.map((workspace, index) =>
		index === 0 ? { ...workspace, name: 'Renamed' } : workspace,
	);
	const next = mergePartialKnownWorkspaces(complete, renamed, new Set());
	expect(next).toHaveLength(201);
	expect(next[0]?.name).toBe('Renamed');
	expect(next.at(-1)).toBe(complete.at(-1));
	const removedId = items[0]?.workspaceId;
	if (!removedId) throw new Error('Missing first workspace');
	expect(mergePartialKnownWorkspaces(complete, partial, new Set([removedId]))).toHaveLength(200);
});
