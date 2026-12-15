import { expect, it } from 'vitest';

import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';

import { mergeBoardWorkspaces, mergeKnownWorkspaces } from './organization-admin-island';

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
