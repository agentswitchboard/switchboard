// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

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
	expect(within(invitations).getByText('Invitations unavailable.')).toBeTruthy();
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
