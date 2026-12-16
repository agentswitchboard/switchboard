// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceMembersSheet, type WorkspaceMembersSheetProps } from './workspace-members-sheet';
import {
	assignableWorkspaceRoleSchema,
	formatWorkspaceMembershipRefusal,
	workspaceMemberRowSchema,
	workspaceMembershipRefusalSchema,
	workspaceMembershipStatusSchema,
	workspaceRoleSchema,
	type WorkspaceMemberRow,
	type WorkspaceMembershipRefusal,
} from './workspace-membership-schema';

function armDestructiveButton(button: HTMLElement): void {
	vi.useFakeTimers();
	try {
		fireEvent.click(button);
		act(() => {
			vi.advanceTimersByTime(500);
		});
	} finally {
		vi.useRealTimers();
	}
}

afterEach(() => {
	cleanup();
});

const WORKSPACE_ID = '019a3dce-2000-7000-8000-0000000000w1';

const ALL_REFUSALS = workspaceMembershipRefusalSchema.options;

function buildMembers(): readonly WorkspaceMemberRow[] {
	return [
		{
			membershipId: 'mem-01',
			personId: 'person-ada',
			displayName: 'Ada Owner',
			email: 'ada@example.test',
			role: 'workspace_manager',
			isSelf: true,
			isLastWorkspaceManager: false,
		},
		{
			membershipId: 'mem-02',
			personId: 'person-grace',
			displayName: 'Grace Manager',
			email: 'grace@example.test',
			role: 'workspace_manager',
			isSelf: false,
			isLastWorkspaceManager: false,
		},
		{
			membershipId: 'mem-03',
			personId: 'person-linus',
			displayName: 'Linus Operator',
			email: null,
			role: 'workspace_operator',
			isSelf: false,
			isLastWorkspaceManager: false,
		},
		{
			membershipId: 'mem-04',
			personId: 'person-rae',
			displayName: 'Rae Reserved',
			email: 'rae@example.test',
			role: 'workspace_member',
			isSelf: false,
			isLastWorkspaceManager: false,
		},
	];
}

function buildSheetProps(
	overrides: Partial<WorkspaceMembersSheetProps> = {},
): WorkspaceMembersSheetProps {
	return {
		open: true,
		onOpenChange: vi.fn(),
		workspaceId: WORKSPACE_ID,
		workspaceName: 'staging',
		members: buildMembers(),
		hasMore: false,
		onLoadMore: vi.fn(),
		canManageMembers: true,
		viewerIsLastWorkspaceManager: false,
		onChangeMemberRole: vi.fn(),
		onRemoveMember: vi.fn(),
		onLeaveWorkspace: vi.fn(),
		...overrides,
	};
}

async function renderSheet(props: WorkspaceMembersSheetProps): Promise<HTMLElement> {
	render(createElement(WorkspaceMembersSheet, props));
	return screen.findByRole('dialog', { name: `Members of ${props.workspaceName}` });
}

async function renderSheetForRerender(props: WorkspaceMembersSheetProps): Promise<{
	readonly sheet: HTMLElement;
	readonly rerenderSheet: (next: WorkspaceMembersSheetProps) => void;
}> {
	const view = render(createElement(WorkspaceMembersSheet, props));
	const sheet = await screen.findByRole('dialog', { name: `Members of ${props.workspaceName}` });
	return {
		sheet,
		rerenderSheet(next): void {
			view.rerender(createElement(WorkspaceMembersSheet, next));
		},
	};
}

function requireMemberRow(sheet: HTMLElement, membershipId: string): HTMLElement {
	const row = sheet.querySelector(`[data-workspace-member-row="${membershipId}"]`);
	if (!(row instanceof HTMLElement)) {
		throw new Error(`Expected member row ${membershipId}`);
	}
	return row;
}

function requireSelect(scope: HTMLElement, label: string): HTMLSelectElement {
	const element = within(scope).getByLabelText(label);
	if (!(element instanceof HTMLSelectElement)) {
		throw new Error(`Expected ${label} to be a select`);
	}
	return element;
}

function requireButton(element: HTMLElement): HTMLButtonElement {
	const button = element.closest('button');
	if (button === null) {
		throw new Error('Expected a button element');
	}
	return button;
}

function isReservedOptionDisabled(select: HTMLSelectElement): boolean {
	const option = select.querySelector('option[value="workspace_member"]');
	if (!(option instanceof HTMLOptionElement)) {
		throw new Error('Expected the reserved workspace_member option to be listed');
	}
	return option.disabled;
}

describe('workspace membership schemas (D123)', () => {
	it('decodes all three workspace roles but only offers manager and operator as assignable', () => {
		expect(workspaceRoleSchema.options).toEqual([
			'workspace_manager',
			'workspace_operator',
			'workspace_member',
		]);
		expect(assignableWorkspaceRoleSchema.options).toEqual([
			'workspace_manager',
			'workspace_operator',
		]);
		expect(assignableWorkspaceRoleSchema.safeParse('workspace_member').success).toBe(false);
		// Organization roles are a different vocabulary and never decode as workspace roles.
		expect(workspaceRoleSchema.safeParse('owner').success).toBe(false);
		expect(workspaceRoleSchema.safeParse('admin').success).toBe(false);
	});

	it('accepts a reserved member row and rejects unknown keys or a missing last-manager fact', () => {
		const reserved = buildMembers()[3];
		if (reserved === undefined) throw new Error('Expected reserved member fixture');
		expect(workspaceMemberRowSchema.safeParse(reserved).success).toBe(true);
		expect(workspaceMemberRowSchema.safeParse({ ...reserved, orgRole: 'owner' }).success).toBe(
			false,
		);
		const { isLastWorkspaceManager: _omitted, ...withoutLastManager } = reserved;
		expect(workspaceMemberRowSchema.safeParse(withoutLastManager).success).toBe(false);
	});

	it('models joined and not-joined membership as distinct variants', () => {
		expect(
			workspaceMembershipStatusSchema.safeParse({ kind: 'joined', role: 'workspace_operator' })
				.success,
		).toBe(true);
		expect(
			workspaceMembershipStatusSchema.safeParse({
				kind: 'notJoined',
				canJoinAsOwner: true,
				archived: false,
			}).success,
		).toBe(true);
		expect(
			workspaceMembershipStatusSchema.safeParse({
				kind: 'joined',
				role: 'workspace_manager',
				canJoinAsOwner: true,
			}).success,
		).toBe(false);
	});
});

describe('WorkspaceMembersSheet', () => {
	it('lists members with role selectors, a disabled reserved option, and a locked reserved member', async () => {
		const sheet = await renderSheet(buildSheetProps());

		expect(within(sheet).getByText('Ada Owner')).toBeTruthy();
		expect(within(sheet).getByText('You')).toBeTruthy();
		expect(within(sheet).getByText('grace@example.test')).toBeTruthy();
		expect(requireMemberRow(sheet, 'mem-03').textContent).not.toMatch(/\bnull\b/u);

		const graceRole = requireSelect(sheet, 'Role for Grace Manager');
		expect(graceRole.value).toBe('workspace_manager');
		expect(graceRole.disabled).toBe(false);
		expect(isReservedOptionDisabled(graceRole)).toBe(true);

		const reservedRole = requireSelect(sheet, 'Role for Rae Reserved');
		expect(reservedRole.value).toBe('workspace_member');
		expect(reservedRole.disabled).toBe(true);
		expect(reservedRole.selectedOptions[0]?.textContent).toBe('Workspace Member (reserved)');
	});

	it('keeps the manager role until an explicit demotion and withdraws stale consent', async (): Promise<void> => {
		const onChangeMemberRole = vi.fn();
		const props = buildSheetProps({ onChangeMemberRole });
		const { sheet, rerenderSheet } = await renderSheetForRerender(props);
		const demote = (): void => {
			const select = requireSelect(sheet, 'Role for Grace Manager');
			fireEvent.change(select, { target: { value: 'workspace_operator' } });
			expect(select.value).toBe('workspace_manager');
			const dialog = screen.getByRole('alertdialog', { name: 'Demote Grace Manager to Operator?' });
			expect(dialog.textContent).toContain('staging');
			expect(dialog.textContent).toContain('grace@example.test');
			expect(onChangeMemberRole).not.toHaveBeenCalled();
		};
		demote();
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		demote();
		rerenderSheet({
			...props,
			members: props.members.filter((member) => member.membershipId !== 'mem-02'),
		});
		rerenderSheet(props);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		demote();
		fireEvent.click(screen.getByRole('button', { name: 'Demote to Operator' }));
		expect(onChangeMemberRole).toHaveBeenCalledExactlyOnceWith('mem-02', 'workspace_operator');
	});
	it('changes a role only to a different assignable role', async () => {
		const onChangeMemberRole = vi.fn();
		const sheet = await renderSheet(buildSheetProps({ onChangeMemberRole }));

		const linusRole = requireSelect(sheet, 'Role for Linus Operator');
		fireEvent.change(linusRole, { target: { value: 'workspace_operator' } });
		expect(onChangeMemberRole).not.toHaveBeenCalled();

		fireEvent.change(linusRole, { target: { value: 'workspace_member' } });
		expect(onChangeMemberRole).not.toHaveBeenCalled();

		fireEvent.change(linusRole, { target: { value: 'workspace_manager' } });
		expect(onChangeMemberRole).toHaveBeenCalledExactlyOnceWith('mem-03', 'workspace_manager');
	});

	it('removes a member only after Remove, Confirm remove, and the dialog confirmation', async () => {
		const onRemoveMember = vi.fn();
		const sheet = await renderSheet(buildSheetProps({ onRemoveMember }));

		expect(within(requireMemberRow(sheet, 'mem-01')).queryByRole('button')).toBeNull();

		const linusRow = requireMemberRow(sheet, 'mem-03');
		armDestructiveButton(within(linusRow).getByRole('button', { name: 'Remove' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(onRemoveMember).not.toHaveBeenCalled();

		fireEvent.click(within(linusRow).getByRole('button', { name: 'Confirm remove' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByText('Remove Linus Operator from staging?')).toBeTruthy();
		expect(onRemoveMember).not.toHaveBeenCalled();

		fireEvent.click(within(dialog).getByRole('button', { name: 'Remove member' }));
		expect(onRemoveMember).toHaveBeenCalledExactlyOnceWith('mem-03');
	});

	it.each([
		['busy', { busy: true }],
		[
			'the last Workspace Manager',
			{
				members: buildMembers().map((member): WorkspaceMemberRow =>
					member.membershipId === 'mem-03' ? { ...member, isLastWorkspaceManager: true } : member,
				),
			},
		],
	] as const)(
		'closes an open Remove dialog without removing when the member becomes %s',
		async (_reason, lockedOverrides) => {
			const onRemoveMember = vi.fn();
			const props = buildSheetProps({ onRemoveMember });
			const { sheet, rerenderSheet } = await renderSheetForRerender(props);

			const linusRow = requireMemberRow(sheet, 'mem-03');
			armDestructiveButton(within(linusRow).getByRole('button', { name: 'Remove' }));
			fireEvent.click(within(linusRow).getByRole('button', { name: 'Confirm remove' }));
			const confirmAction = within(await screen.findByRole('alertdialog')).getByRole('button', {
				name: 'Remove member',
			});

			rerenderSheet({ ...props, ...lockedOverrides });
			act((): void => {
				confirmAction.click();
			});

			expect(onRemoveMember).not.toHaveBeenCalled();
			await waitFor((): void => {
				expect(screen.queryByRole('alertdialog')).toBeNull();
			});
		},
	);

	it.each([
		['busy', { busy: true }],
		['the last Workspace Manager', { viewerIsLastWorkspaceManager: true }],
	] as const)(
		'closes an open Leave dialog without leaving when the viewer becomes %s',
		async (_reason, lockedOverrides) => {
			const onLeaveWorkspace = vi.fn();
			const props = buildSheetProps({ onLeaveWorkspace });
			const { sheet, rerenderSheet } = await renderSheetForRerender(props);

			armDestructiveButton(within(sheet).getByRole('button', { name: 'Leave workspace' }));
			fireEvent.click(within(sheet).getByRole('button', { name: 'Confirm leave' }));
			const confirmAction = within(await screen.findByRole('alertdialog')).getByRole('button', {
				name: 'Leave workspace',
			});

			rerenderSheet({ ...props, ...lockedOverrides });
			act((): void => {
				confirmAction.click();
			});

			expect(onLeaveWorkspace).not.toHaveBeenCalled();
			await waitFor((): void => {
				expect(screen.queryByRole('alertdialog')).toBeNull();
			});
		},
	);

	it('describes removing a reserved Workspace Member as Board and workspace bot access only', async () => {
		const sheet = await renderSheet(buildSheetProps());

		const reservedRow = requireMemberRow(sheet, 'mem-04');
		armDestructiveButton(within(reservedRow).getByRole('button', { name: 'Remove' }));
		fireEvent.click(within(reservedRow).getByRole('button', { name: 'Confirm remove' }));
		const dialog = await screen.findByRole('alertdialog');

		const consequences = within(dialog).getAllByRole('listitem');
		expect(consequences.map((item: HTMLElement): string | null => item.textContent)).toEqual([
			"They lose access to this workspace's Board and workspace bots.",
			'Their organization membership is not affected.',
		]);
		expect(dialog.textContent).not.toMatch(/machine/iu);
	});

	it('describes removing a Workspace Operator as machine and bot access', async () => {
		const sheet = await renderSheet(buildSheetProps());

		const linusRow = requireMemberRow(sheet, 'mem-03');
		armDestructiveButton(within(linusRow).getByRole('button', { name: 'Remove' }));
		fireEvent.click(within(linusRow).getByRole('button', { name: 'Confirm remove' }));
		const dialog = await screen.findByRole('alertdialog');

		const consequences = within(dialog).getAllByRole('listitem');
		expect(consequences.map((item: HTMLElement): string | null => item.textContent)).toEqual([
			"They lose access to this workspace's machines and bots.",
			'Their organization membership is not affected.',
		]);
	});

	it('locks demote and remove for the last Workspace Manager', async () => {
		const members: readonly WorkspaceMemberRow[] = [
			{
				membershipId: 'mem-10',
				personId: 'person-solo',
				displayName: 'Solo Manager',
				email: null,
				role: 'workspace_manager',
				isSelf: false,
				isLastWorkspaceManager: true,
			},
		];
		const sheet = await renderSheet(buildSheetProps({ members }));
		const row = requireMemberRow(sheet, 'mem-10');

		expect(requireSelect(row, 'Role for Solo Manager').disabled).toBe(true);
		expect(within(row).getByText('Last manager')).toBeTruthy();
		expect(requireButton(within(row).getByRole('button', { name: 'Remove' })).disabled).toBe(true);
	});

	it('shows read-only role badges and no add or remove controls without canManageMembers', async () => {
		const sheet = await renderSheet(
			buildSheetProps({
				canManageMembers: false,
				addMember: { candidates: [], onAddMember: vi.fn() },
			}),
		);

		expect(sheet.querySelector('select')).toBeNull();
		expect(within(sheet).queryByRole('button', { name: 'Remove' })).toBeNull();
		expect(within(sheet).queryByText('Add organization member')).toBeNull();
		expect(within(sheet).getAllByText('Workspace Manager')).toHaveLength(2);
		expect(within(sheet).getByText('Workspace Member (reserved)')).toBeTruthy();
		expect(within(sheet).getByRole('button', { name: 'Leave workspace' })).toBeTruthy();
	});

	it('leaves the workspace through the two-stage confirmation', async () => {
		const onLeaveWorkspace = vi.fn();
		const sheet = await renderSheet(buildSheetProps({ onLeaveWorkspace }));

		armDestructiveButton(within(sheet).getByRole('button', { name: 'Leave workspace' }));
		expect(onLeaveWorkspace).not.toHaveBeenCalled();
		fireEvent.click(within(sheet).getByRole('button', { name: 'Confirm leave' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByText('Leave staging?')).toBeTruthy();
		fireEvent.click(within(dialog).getByRole('button', { name: 'Leave workspace' }));
		expect(onLeaveWorkspace).toHaveBeenCalledOnce();
	});

	it('offers no Leave control when the viewer is not an active member', async () => {
		const { onLeaveWorkspace: _omitted, ...withoutLeave } = buildSheetProps();
		const sheet = await renderSheet(withoutLeave);

		expect(within(sheet).queryByRole('button', { name: 'Leave workspace' })).toBeNull();
		expect(within(sheet).getByText('Grace Manager')).toBeTruthy();
	});

	it('blocks leaving when the viewer is the last Workspace Manager', async () => {
		const sheet = await renderSheet(buildSheetProps({ viewerIsLastWorkspaceManager: true }));

		const leave = requireButton(within(sheet).getByRole('button', { name: 'Leave workspace' }));
		expect(leave.disabled).toBe(true);
		expect(
			within(sheet).getByText('Make someone else a Workspace Manager before you leave.'),
		).toBeTruthy();
	});

	it('adds an active organization member with an active M2b role', async () => {
		const onAddMember = vi.fn();
		const sheet = await renderSheet(
			buildSheetProps({
				addMember: {
					candidates: [
						{ personId: 'person-joan', displayName: 'Joan Candidate', email: 'joan@example.test' },
					],
					onAddMember,
				},
			}),
		);

		expect(within(sheet).getByText('Add organization member')).toBeTruthy();
		const addButton = requireButton(within(sheet).getByRole('button', { name: 'Add member' }));
		expect(addButton.disabled).toBe(true);

		const roleSelect = requireSelect(sheet, 'Workspace role');
		expect(roleSelect.value).toBe('workspace_operator');
		expect(isReservedOptionDisabled(roleSelect)).toBe(true);

		fireEvent.change(requireSelect(sheet, 'Person'), { target: { value: 'person-joan' } });
		fireEvent.change(roleSelect, { target: { value: 'workspace_member' } });
		expect(roleSelect.value).toBe('workspace_operator');
		fireEvent.change(roleSelect, { target: { value: 'workspace_manager' } });
		expect(addButton.disabled).toBe(false);

		fireEvent.click(addButton);
		expect(onAddMember).toHaveBeenCalledExactlyOnceWith({
			personId: 'person-joan',
			role: 'workspace_manager',
		});
	});

	it('disables the add form when no organization member is left to add', async () => {
		const sheet = await renderSheet(
			buildSheetProps({ addMember: { candidates: [], onAddMember: vi.fn() } }),
		);

		expect(requireSelect(sheet, 'Person').disabled).toBe(true);
		expect(within(sheet).getByText('Everyone active is already a member')).toBeTruthy();
		expect(requireButton(within(sheet).getByRole('button', { name: 'Add member' })).disabled).toBe(
			true,
		);
	});

	it('paginates with Load more and shows loading rows', async () => {
		const onLoadMore = vi.fn();
		const sheet = await renderSheet(buildSheetProps({ hasMore: true, onLoadMore }));

		fireEvent.click(within(sheet).getByRole('button', { name: 'Load more' }));
		expect(onLoadMore).toHaveBeenCalledOnce();
		cleanup();

		const finished = await renderSheet(buildSheetProps({ hasMore: false }));
		expect(within(finished).queryByRole('button', { name: 'Load more' })).toBeNull();
		cleanup();

		const loading = await renderSheet(buildSheetProps({ loading: true, members: [] }));
		expect(
			loading.querySelector('[aria-label="Loading members"][aria-busy="true"]'),
		).not.toBeNull();
		expect(within(loading).queryByText('No members to show.')).toBeNull();
	});

	it('shows a failed members read as an error, never as an empty roster', async () => {
		const sheet = await renderSheet(
			buildSheetProps({ members: [], loadError: 'Central is unavailable. Try again.' }),
		);

		const error = sheet.querySelector('[data-sb-members-load-error]');
		expect(error?.textContent).toBe(
			'Members could not be loaded. Central is unavailable. Try again.',
		);
		expect(within(sheet).queryByText('No members to show.')).toBeNull();
		cleanup();

		const empty = await renderSheet(buildSheetProps({ members: [], loadError: null }));
		expect(empty.querySelector('[data-sb-members-load-error]')).toBeNull();
		expect(within(empty).getByText('No members to show.')).toBeTruthy();
		cleanup();

		const reloading = await renderSheet(
			buildSheetProps({ members: [], loading: true, loadError: 'Central is unavailable.' }),
		);
		expect(reloading.querySelector('[data-sb-members-load-error]')).toBeNull();
	});

	it.each(ALL_REFUSALS)('renders the %s refusal banner', async (refusal) => {
		const sheet = await renderSheet(buildSheetProps({ refusal }));

		const banner = sheet.querySelector(`[data-sb-membership-refusal="${refusal}"]`);
		expect(banner?.textContent).toBe(formatWorkspaceMembershipRefusal(refusal));
	});

	it('never names the workspace in the NotMember refusal banner', async () => {
		const notMember: WorkspaceMembershipRefusal = 'NotMember';
		const sheet = await renderSheet(
			buildSheetProps({ workspaceName: 'secret-ops', refusal: notMember }),
		);

		const banner = sheet.querySelector('[data-sb-membership-refusal="NotMember"]');
		expect(banner?.textContent).toBe('Workspace not found, or you are not a member of it.');
		expect(banner?.textContent).not.toContain('secret-ops');
	});

	it('renders the step-up slot alongside the SecondFactorRequired banner', async () => {
		const sheet = await renderSheet(
			buildSheetProps({
				refusal: 'SecondFactorRequired',
				stepUpSlot: createElement('div', { id: 'step-up' }, 'Confirm with your authenticator'),
			}),
		);

		expect(
			sheet.querySelector('[data-sb-membership-refusal="SecondFactorRequired"]'),
		).not.toBeNull();
		expect(sheet.querySelector('#step-up')).not.toBeNull();
	});

	it('disables every mutation control while busy', async () => {
		const sheet = await renderSheet(
			buildSheetProps({
				busy: true,
				addMember: {
					candidates: [{ personId: 'person-joan', displayName: 'Joan Candidate', email: null }],
					onAddMember: vi.fn(),
				},
			}),
		);

		for (const select of sheet.querySelectorAll('select')) {
			expect(select.disabled, select.getAttribute('aria-label') ?? select.id).toBe(true);
		}
		for (const name of ['Remove', 'Leave workspace', 'Add member']) {
			for (const button of within(sheet).getAllByRole('button', { name })) {
				expect(requireButton(button).disabled, name).toBe(true);
			}
		}
	});
});
