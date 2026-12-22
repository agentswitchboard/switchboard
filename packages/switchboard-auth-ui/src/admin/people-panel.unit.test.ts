// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { armWithRapidPresses, pressAfterDialogEntrance } from '../confirmation-test-harness';
import { PeoplePanel } from './people-panel';

afterEach(cleanup);

it('distinguishes failed loads from empty results and retries only the chosen list', (): void => {
	const onRetryMembers = vi.fn();
	const onRetryInvitations = vi.fn();
	const errors = {
		members: [],
		invitations: [],
		membersErrorMessage: 'Members failed.',
		invitationsUnavailable: true,
	};
	const { container, rerender } = render(
		createElement(PeoplePanel, { ...errors, membersLoading: true }),
	);
	expect(screen.queryByRole('alert')).toBeNull();
	rerender(createElement(PeoplePanel, errors));
	expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
	rerender(createElement(PeoplePanel, { ...errors, onRetryMembers, onRetryInvitations }));
	const members = container.querySelector<HTMLElement>('[data-sb-people-members-error]');
	const invitations = container.querySelector<HTMLElement>('[data-sb-people-invitations-error]');
	if (!members || !invitations) throw new Error('Missing load alerts');
	expect(screen.getAllByRole('alert')).toEqual([members, invitations]);
	expect(members.classList.contains('bg-destructive-tint')).toBe(true);
	expect(invitations.classList.contains('bg-warning-tint')).toBe(true);
	expect(within(members).getByText('Members failed.')).toBeTruthy();
	expect(
		within(invitations).getByText('Invitations unavailable. Refresh to try again.'),
	).toBeTruthy();
	expect(container.textContent).not.toMatch(/No members|No pending invitations/u);
	fireEvent.click(within(members).getByRole('button', { name: 'Retry' }));
	expect(onRetryMembers).toHaveBeenCalledOnce();
	expect(onRetryInvitations).not.toHaveBeenCalled();
	fireEvent.click(within(invitations).getByRole('button', { name: 'Retry' }));
	expect(onRetryInvitations).toHaveBeenCalledOnce();
	expect(onRetryMembers).toHaveBeenCalledOnce();
});

it('keeps the exact member removal message on the matching alert or status', (): void => {
	const { rerender } = render(
		createElement(PeoplePanel, {
			members: [],
			removeStatus: { tone: 'destructive', message: 'Removal failed.' },
		}),
	);
	const failed = screen.getByRole('alert');
	expect(failed.id).toBe('remove-member-status');
	expect(failed.textContent).toBe('Removal failed.');
	expect(failed.classList.contains('bg-destructive-tint')).toBe(true);
	rerender(
		createElement(PeoplePanel, {
			members: [],
			removeStatus: { tone: 'positive', message: 'Removed.' },
		}),
	);
	const success = screen.getByRole('status');
	expect(success.id).toBe('remove-member-status');
	expect(success.textContent).toBe('Removed.');
	expect(success.classList.contains('bg-positive-tint')).toBe(true);
});

it('requires arming and consent without triggering a lookup on the member row', async (): Promise<void> => {
	const onConfirmRemoveMember = vi.fn();
	const onLookupEmail = vi.fn();
	const email = 'member@example.invalid';
	const props = {
		members: [{ id: 'member', name: 'Robin', email, roleLabel: 'Member', removable: true }],
		organizationName: 'Research',

		onConfirmRemoveMember,
		onLookupEmail,
	};
	const { rerender } = render(createElement(PeoplePanel, props));
	const trigger = screen.getByRole('button', { name: `Remove ${email}` });
	expect(trigger.classList).not.toContain('h-auto');
	const open = (): void => {
		armWithRapidPresses(trigger);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		const armed = screen.getByRole('button', { name: 'Confirm remove' });
		expect(armed.textContent).toBe('');
		expect(armed.title).toBe('Confirm remove');
		fireEvent.click(armed);
		expect(
			screen.getByRole('alertdialog', { name: 'Remove Robin from Research?' }).textContent,
		).toContain(email);
	};
	open();
	fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	open();
	expect(onConfirmRemoveMember).not.toHaveBeenCalled();
	await pressAfterDialogEntrance(screen.getByRole('button', { name: 'Remove member' }));
	expect(onConfirmRemoveMember).toHaveBeenCalledExactlyOnceWith(email);
	expect(onLookupEmail).not.toHaveBeenCalled();
	rerender(createElement(PeoplePanel, { ...props, removal: { kind: 'removing', email } }));
	expect(screen.getByRole('button', { name: 'Removing…' }).hasAttribute('disabled')).toBe(true);
});
