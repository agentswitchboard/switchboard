// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import {
	WorkspaceMembersSheet,
	type WorkspaceMemberCandidateLookup,
	type WorkspaceMembersSheetProps,
} from './workspace-members-sheet';

afterEach(() => {
	cleanup();
});

const found: WorkspaceMemberCandidateLookup = {
	kind: 'candidate',
	candidate: { personId: 'person-added', displayName: 'Added Person', email: 'added@example.test' },
};

/** A manager's sheet whose Add member looks people up by email through `onLookupCandidate`. */
async function renderLookupSheet(props: {
	readonly onLookupCandidate: (email: string) => Promise<WorkspaceMemberCandidateLookup>;
	readonly onAddMember: NonNullable<WorkspaceMembersSheetProps['addMember']>['onAddMember'];
}): Promise<HTMLElement> {
	render(
		createElement(WorkspaceMembersSheet, {
			open: true,
			onOpenChange: vi.fn(),
			workspaceId: '019a3dce-2000-7000-8000-0000000000w1',
			workspaceName: 'staging',
			members: [],
			hasMore: false,
			onLoadMore: vi.fn(),
			canManageMembers: true,
			viewerIsLastWorkspaceManager: false,
			onChangeMemberRole: vi.fn(),
			onRemoveMember: vi.fn(),
			addMember: { onLookupCandidate: props.onLookupCandidate, onAddMember: props.onAddMember },
		}),
	);
	return screen.findByRole('dialog', { name: 'Members of staging' });
}

/** Types the email, picks the role and submits, letting the lookup settle. */
async function submitLookup(
	sheet: HTMLElement,
	email: string,
	role: 'workspace_manager' | 'workspace_operator',
): Promise<void> {
	fireEvent.change(within(sheet).getByLabelText('Email'), { target: { value: email } });
	fireEvent.change(within(sheet).getByLabelText('Workspace role'), { target: { value: role } });
	await act(async (): Promise<void> => {
		fireEvent.click(within(sheet).getByRole('button', { name: 'Add member' }));
	});
}

it('adds the member an exact email resolves to, in the chosen role', async () => {
	// Arrange
	const onLookupCandidate = vi.fn(async (): Promise<WorkspaceMemberCandidateLookup> => found);
	const onAddMember = vi.fn();
	const sheet = await renderLookupSheet({ onLookupCandidate, onAddMember });

	// Act
	await submitLookup(sheet, '  added@example.test ', 'workspace_manager');

	// Assert
	await waitFor(() => {
		expect(onAddMember).toHaveBeenCalledWith({
			personId: 'person-added',
			role: 'workspace_manager',
		});
		expect(within(sheet).getByLabelText('Email')).toHaveProperty('value', '');
	});
	expect(onLookupCandidate).toHaveBeenCalledWith('added@example.test');
	expect(sheet.querySelector('[data-sb-member-lookup]')).toBeNull();
});

it.each(['unmount', 'detach'])(
	'ignores a successful lookup after sheet %s',
	async (removal: string): Promise<void> => {
		const lookup = Promise.withResolvers<WorkspaceMemberCandidateLookup>();
		const onLookupCandidate = vi.fn((): Promise<WorkspaceMemberCandidateLookup> => lookup.promise);
		const onAddMember = vi.fn();
		const sheet = await renderLookupSheet({ onLookupCandidate, onAddMember });

		await submitLookup(sheet, 'added@example.test', 'workspace_operator');
		expect(onLookupCandidate).toHaveBeenCalledExactlyOnceWith('added@example.test');
		const placeholder = document.createComment('detached sheet');
		if (removal === 'unmount') cleanup();
		else sheet.replaceWith(placeholder);
		try {
			expect(sheet.isConnected).toBe(false);
			await act(async (): Promise<void> => {
				lookup.resolve(found);
				await lookup.promise;
			});
		} finally {
			placeholder.replaceWith(sheet);
		}
		expect(onAddMember).not.toHaveBeenCalled();
	},
);

it('says no active member matched, neutrally, and adds no one', async () => {
	// Arrange
	const onAddMember = vi.fn();
	const sheet = await renderLookupSheet({
		onLookupCandidate: async () => ({ kind: 'not-found' }),
		onAddMember,
	});

	// Act
	await submitLookup(sheet, 'invited@example.test', 'workspace_operator');

	// Assert
	expect((await within(sheet).findByRole('status')).textContent).toBe(
		'No active organization member matched that email.',
	);
	expect(onAddMember).not.toHaveBeenCalled();
	// The address the person typed stays, so they can correct it.
	expect(within(sheet).getByLabelText('Email')).toHaveProperty('value', 'invited@example.test');
});

it('offers a retry when the lookup is unavailable, and the retry can add the member', async () => {
	// Arrange
	const answers: WorkspaceMemberCandidateLookup[] = [{ kind: 'unavailable' }, found];
	const onLookupCandidate = vi.fn(
		async (): Promise<WorkspaceMemberCandidateLookup> => answers.shift() ?? { kind: 'unavailable' },
	);
	const onAddMember = vi.fn();
	const sheet = await renderLookupSheet({ onLookupCandidate, onAddMember });

	// Act 1
	await submitLookup(sheet, 'added@example.test', 'workspace_operator');

	// Assert 1
	expect((await within(sheet).findByRole('status')).textContent).toBe(
		'Members could not be looked up right now. Try again.',
	);
	expect(sheet.querySelector('[data-sb-member-lookup="unavailable"]')).not.toBeNull();
	expect(onAddMember).not.toHaveBeenCalled();
	expect(within(sheet).getByRole('button', { name: 'Add member' })).toHaveProperty(
		'disabled',
		false,
	);

	// Act 2: the same request again.
	await act(async (): Promise<void> => {
		fireEvent.click(within(sheet).getByRole('button', { name: 'Add member' }));
	});

	// Assert 2
	await waitFor(() => {
		expect(onAddMember).toHaveBeenCalledWith({
			personId: 'person-added',
			role: 'workspace_operator',
		});
	});
	expect(onLookupCandidate).toHaveBeenCalledTimes(2);
});

it('treats a lookup that throws as unavailable, never as an added member', async () => {
	// Arrange
	const onAddMember = vi.fn();
	const sheet = await renderLookupSheet({
		onLookupCandidate: async () => {
			throw new Error('network down');
		},
		onAddMember,
	});

	// Act
	await submitLookup(sheet, 'added@example.test', 'workspace_operator');

	// Assert
	await within(sheet).findByRole('status');
	expect(sheet.querySelector('[data-sb-member-lookup="unavailable"]')).not.toBeNull();
	expect(onAddMember).not.toHaveBeenCalled();
});

it('lists no organization member: the lookup form has no person list at all', async () => {
	// Arrange / Act
	const sheet = await renderLookupSheet({
		onLookupCandidate: async () => found,
		onAddMember: vi.fn(),
	});

	// Assert
	expect(within(sheet).queryByLabelText('Person')).toBeNull();
	expect(within(sheet).getByRole('button', { name: 'Add member' })).toHaveProperty(
		'disabled',
		true,
	);
});
