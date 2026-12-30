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

	it('titles itself Workspaces unless its host page already does', () => {
		const { unmount } = render(createElement(WorkspacesPanel, { workspaces, audit: [] }));
		expect(screen.getByRole('heading', { level: 1, name: 'Workspaces' })).toBeTruthy();
		unmount();

		render(
			createElement(WorkspacesPanel, {
				workspaces,
				audit: [],
				organizationName: 'Acme Corp',
				pageTitleFromHost: true,
			}),
		);

		expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
		// Only the title moves: the organization line, New workspace and `#status` stay.
		expect(screen.getByText('Acme Corp')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'New workspace' })).toBeTruthy();
		expect(document.querySelectorAll('#status')).toHaveLength(1);
	});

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
		expect(within(table).getByRole('columnheader', { name: 'Your role' })).toBeTruthy();
		const access = within(table).getByRole('columnheader', { name: 'Access' });
		expect(access.classList.contains('text-right')).toBe(true);

		const joinedRow = within(table).getByText('staging').closest('tr');
		if (joinedRow === null) throw new Error('Expected joined row');
		expect(within(joinedRow).getByText('Manager')).toBeTruthy();
		fireEvent.click(within(joinedRow).getByRole('button', { name: 'Members of staging' }));
		expect(onOpenMembers).toHaveBeenCalledExactlyOnceWith('ws-joined');

		fireEvent.click(within(table).getByRole('button', { name: 'Join research' }));
		expect(onJoinWorkspaceAsOwner).toHaveBeenCalledExactlyOnceWith('ws-open');

		const archivedJoin = requireButton(within(table).getByRole('button', { name: 'Join legacy' }));
		expect(archivedJoin.disabled).toBe(true);
		expect(within(table).getByText("Archived workspaces can't be joined.")).toBeTruthy();

		const hiddenRow = within(table).getByText('ops').closest('tr');
		if (hiddenRow === null) throw new Error('Expected unjoined non-owner row');
		expect(within(hiddenRow).getByText('—')).toBeTruthy();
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

	it('shows Pending and a disabled outline Requested action for a non-owner', () => {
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
		expect(within(pendingRow).getByText('Pending')).toBeTruthy();
		expect(within(pendingRow).queryByText('—')).toBeNull();
		const requested = requireButton(within(pendingRow).getByRole('button', { name: 'Requested' }));
		expect(requested.disabled).toBe(true);
		expect(requested.classList).toContain('border-border');
		expect(requested.classList).toContain('disabled:opacity-45');
		fireEvent.click(requested);
		expect(within(pendingRow).queryByRole('button', { name: /Join/u })).toBeNull();
		expect(within(pendingRow).queryByRole('button', { name: /Members/u })).toBeNull();
		expect(onJoinWorkspaceAsOwner).not.toHaveBeenCalled();
	});

	it('lets an Org Owner with a pending request self-join an active workspace only', () => {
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
		expect(within(table).getAllByText('Pending')).toHaveLength(2);
		expect(within(table).queryByRole('button', { name: 'Requested' })).toBeNull();
		const activeJoin = requireButton(within(table).getByRole('button', { name: 'Join research' }));
		const archivedJoin = requireButton(within(table).getByRole('button', { name: 'Join legacy' }));
		expect(activeJoin.disabled).toBe(false);
		expect(archivedJoin.disabled).toBe(true);
		fireEvent.click(activeJoin);
		fireEvent.click(archivedJoin);
		expect(onJoinWorkspaceAsOwner).toHaveBeenCalledExactlyOnceWith('ws-open');
	});

	it('uses tabular UI digits for both desktop and inline phone audit timestamps', (): void => {
		const change = {
			id: 'change-1',
			when: 'Nov 30, 2026 at 7:37 AM',
			whenIso: '2026-11-30T12:37:00Z',
			actor: 'Workspace owner',
			change: 'workspaceCreated',
			target: 'Research',
		};
		render(createElement(WorkspacesPanel, { workspaces, audit: [change], isPhone: true }));

		const records = screen.getByRole('table', { name: 'Change records' });
		const timestamps = within(records).getAllByText(change.when, { selector: 'time' });
		expect(timestamps).toHaveLength(2);
		for (const timestamp of timestamps) {
			expect(timestamp.getAttribute('datetime')).toBe(change.whenIso);
			expect.soft(timestamp.classList).toContain('text-xs');
			expect.soft(timestamp.classList).toContain('tabular-nums');
			expect.soft(timestamp.closest('.font-mono')).toBeNull();
		}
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

	it('labels both Member and Operator and opens their Members sheets', () => {
		const onOpenMembers = vi.fn();
		render(
			createElement(WorkspacesPanel, {
				workspaces,
				audit: [],
				membershipStatus: {
					'ws-joined': { kind: 'joined', role: 'workspace_member' },
					'ws-open': { kind: 'joined', role: 'workspace_operator' },
				},
				onOpenMembers,
			}),
		);

		expect(screen.getByText('Member').className).toContain('text-muted-foreground');
		expect(screen.getByText('Operator').className).toContain('text-muted-foreground');
		fireEvent.click(screen.getByRole('button', { name: 'Members of staging' }));
		fireEvent.click(screen.getByRole('button', { name: 'Members of research' }));
		expect(onOpenMembers.mock.calls).toEqual([['ws-joined'], ['ws-open']]);
	});

	it('shows a dedicated desktop ID and an inline phone ID that copy the same full value', () => {
		const workspace = { ...workspaces[0], id: '019a3dce-2000-7000-8000-000012de55a1' };
		const onCopyWorkspaceId = vi.fn();
		const props = {
			workspaces: [workspace],
			audit: [],
			membershipStatus: {},
			copiedWorkspaceId: null,
			onCopyWorkspaceId,
		};
		const { rerender } = render(createElement(WorkspacesPanel, props));

		const table = screen.getByRole('table', { name: 'Workspaces' });
		expect(within(table).getByRole('columnheader', { name: 'ID' }).classList).toContain(
			'sm:table-cell',
		);
		const [phoneId, desktopId] = within(table).getAllByRole('button', {
			name: `Copy workspace ID ${workspace.id}`,
		});
		expect(phoneId?.parentElement?.classList).toContain('sm:hidden');
		expect(phoneId?.closest('td')?.textContent).toContain('staging…12de55a1');
		expect(desktopId?.closest('td')?.classList).toContain('hidden');
		expect(desktopId?.textContent).toBe('…12de55a1');
		if (phoneId === undefined || desktopId === undefined)
			throw new Error('Expected both workspace ID controls');
		fireEvent.click(phoneId);
		fireEvent.click(desktopId);
		expect(onCopyWorkspaceId.mock.calls).toEqual([[workspace.id], [workspace.id]]);

		rerender(createElement(WorkspacesPanel, { ...props, isPhone: true }));
		expect(within(table).getByRole('columnheader', { name: 'ID' }).classList).toContain('hidden');
		expect(within(table).getByRole('columnheader', { name: 'ID' }).classList).not.toContain(
			'sm:table-cell',
		);
		expect(within(table).getByRole('columnheader', { name: 'Your role' }).textContent).toBe('Role');
		expect(phoneId.parentElement?.classList).not.toContain('sm:hidden');
	});
});
