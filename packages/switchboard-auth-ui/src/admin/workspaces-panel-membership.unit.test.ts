// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkspacesPanel } from './workspaces-panel';

afterEach(() => {
	cleanup();
});

function requireButton(element: HTMLElement): HTMLButtonElement {
	const button = element.closest('button');
	if (button === null) {
		throw new Error('Expected a button element');
	}
	return button;
}

describe('WorkspacesPanel membership integration', () => {
	const workspaces = [
		{ id: 'ws-joined', name: 'staging', description: 'Staging fleet', status: 'active' },
		{ id: 'ws-open', name: 'research', description: 'Research fleet', status: 'active' },
		{ id: 'ws-archived', name: 'legacy', description: 'Old fleet', status: 'archived' },
		{ id: 'ws-hidden', name: 'ops', description: 'Ops fleet', status: 'active' },
	] as const;

	it('keeps the original four columns when no membership facts are provided', () => {
		render(createElement(WorkspacesPanel, { workspaces, audit: [] }));

		const table = screen.getByRole('table', { name: 'Workspaces' });
		expect(
			within(table)
				.getAllByRole('columnheader')
				.map((cell) => cell.textContent),
		).toEqual(['Name', 'Description', 'ID', 'Status']);
		expect(within(table).queryByText('Not joined')).toBeNull();
	});

	it('shows joined roles with Members, and the Org Owner Join workspace action for unjoined rows', () => {
		const onOpenMembers = vi.fn();
		const onJoinWorkspaceAsOwner = vi.fn();
		render(
			createElement(WorkspacesPanel, {
				workspaces,
				audit: [],
				membershipStatus: {
					'ws-joined': { kind: 'joined', role: 'workspace_manager' },
					'ws-open': { kind: 'notJoined', canJoinAsOwner: true, archived: false },
					'ws-archived': { kind: 'notJoined', canJoinAsOwner: true, archived: true },
					'ws-hidden': { kind: 'notJoined', canJoinAsOwner: false, archived: false },
				},
				onOpenMembers,
				onJoinWorkspaceAsOwner,
				membersSheetSlot: createElement('div', { id: 'members-sheet-slot' }),
			}),
		);

		const table = screen.getByRole('table', { name: 'Workspaces' });
		expect(within(table).getByRole('columnheader', { name: 'Membership' })).toBeTruthy();

		const joinedRow = within(table).getByText('staging').closest('tr');
		if (joinedRow === null) throw new Error('Expected joined row');
		expect(within(joinedRow).getByText('Joined · Manager')).toBeTruthy();
		fireEvent.click(within(joinedRow).getByRole('button', { name: 'Members of staging' }));
		expect(onOpenMembers).toHaveBeenCalledExactlyOnceWith('ws-joined');

		fireEvent.click(within(table).getByRole('button', { name: 'Join research' }));
		expect(onJoinWorkspaceAsOwner).toHaveBeenCalledExactlyOnceWith('ws-open');

		const archivedJoin = requireButton(within(table).getByRole('button', { name: 'Join legacy' }));
		expect(archivedJoin.disabled).toBe(true);
		expect(within(table).getByText("Archived workspaces can't be joined.")).toBeTruthy();

		const hiddenRow = within(table).getByText('ops').closest('tr');
		if (hiddenRow === null) throw new Error('Expected unjoined non-owner row');
		expect(within(hiddenRow).getByText('Not joined')).toBeTruthy();
		expect(within(hiddenRow).queryByRole('button', { name: /Join/u })).toBeNull();

		expect(document.getElementById('members-sheet-slot')).not.toBeNull();
	});

	it('disables Join workspace while that self-join is in flight', () => {
		const onJoinWorkspaceAsOwner = vi.fn();
		render(
			createElement(WorkspacesPanel, {
				workspaces,
				audit: [],
				membershipStatus: {
					'ws-open': { kind: 'notJoined', canJoinAsOwner: true, archived: false },
				},
				onJoinWorkspaceAsOwner,
				joiningWorkspaceId: 'ws-open',
			}),
		);

		const join = requireButton(screen.getByRole('button', { name: 'Join research' }));
		expect(join.disabled).toBe(true);
		fireEvent.click(join);
		expect(onJoinWorkspaceAsOwner).not.toHaveBeenCalled();
	});

	it('shows Join requested for a pending join request, with no Join action for a non-owner', () => {
		const onJoinWorkspaceAsOwner = vi.fn();
		render(
			createElement(WorkspacesPanel, {
				workspaces,
				audit: [],
				membershipStatus: {
					'ws-open': { kind: 'joinPending', canJoinAsOwner: false, archived: false },
				},
				onOpenMembers: vi.fn(),
				onJoinWorkspaceAsOwner,
			}),
		);

		const pendingRow = screen.getByText('research').closest('tr');
		if (pendingRow === null) throw new Error('Expected join-pending row');
		expect(within(pendingRow).getByText('Join requested')).toBeTruthy();
		expect(within(pendingRow).queryByText('Not joined')).toBeNull();
		expect(within(pendingRow).queryByRole('button', { name: /Join/u })).toBeNull();
		expect(within(pendingRow).queryByRole('button', { name: /Members/u })).toBeNull();
		expect(onJoinWorkspaceAsOwner).not.toHaveBeenCalled();
	});

	it('lets an Org Owner with a pending join request still join directly, except when archived', () => {
		const onJoinWorkspaceAsOwner = vi.fn();
		render(
			createElement(WorkspacesPanel, {
				workspaces,
				audit: [],
				membershipStatus: {
					'ws-open': { kind: 'joinPending', canJoinAsOwner: true, archived: false },
					'ws-archived': { kind: 'joinPending', canJoinAsOwner: true, archived: true },
				},
				onJoinWorkspaceAsOwner,
			}),
		);

		const table = screen.getByRole('table', { name: 'Workspaces' });
		expect(within(table).getAllByText('Join requested')).toHaveLength(2);
		fireEvent.click(within(table).getByRole('button', { name: 'Join research' }));
		expect(onJoinWorkspaceAsOwner).toHaveBeenCalledExactlyOnceWith('ws-open');

		const archivedJoin = requireButton(within(table).getByRole('button', { name: 'Join legacy' }));
		expect(archivedJoin.disabled).toBe(true);
		expect(within(table).getByText("Archived workspaces can't be joined.")).toBeTruthy();
	});

	it('says change records need audit access, never that there are none, when access is restricted', () => {
		render(createElement(WorkspacesPanel, { workspaces, audit: [], auditRestricted: true }));

		const records = screen.getByRole('table', { name: 'Change records' });
		expect(
			within(records).getByText('Organization change records require audit access.'),
		).toBeTruthy();
		expect(screen.queryByText(/No change records yet/u)).toBeNull();
		// The workspace directory is unaffected.
		expect(screen.getByRole('table', { name: 'Workspaces' })).toBeTruthy();
		expect(screen.getByText('research')).toBeTruthy();
	});

	it('still says there are no change records when access is available and none exist', () => {
		render(createElement(WorkspacesPanel, { workspaces, audit: [], auditRestricted: false }));

		expect(screen.getByText('No change records yet.')).toBeTruthy();
		expect(screen.queryByText('Organization change records require audit access.')).toBeNull();
	});

	it('labels a reserved workspace_member membership without offering role actions', () => {
		render(
			createElement(WorkspacesPanel, {
				workspaces,
				audit: [],
				membershipStatus: { 'ws-joined': { kind: 'joined', role: 'workspace_member' } },
			}),
		);

		expect(screen.getByText('Joined · Member (reserved)')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Members of staging' })).toBeNull();
	});
});
