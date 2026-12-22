// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	WorkspaceJoinRequestsSection,
	type WorkspaceJoinRequestsSectionProps,
} from './workspace-join-requests-section';
import { WorkspaceMembersSheet, type WorkspaceMembersSheetProps } from './workspace-members-sheet';
import {
	workspaceJoinRequestRowSchema,
	type WorkspaceJoinRequestRow,
} from './workspace-membership-schema';

afterEach(() => {
	cleanup();
});

const longNote =
	'Joining to run the nightly release pipeline on our build machines; I need operator access for it.';

function joinRequest(overrides: Partial<WorkspaceJoinRequestRow> = {}): WorkspaceJoinRequestRow {
	return {
		joinRequestId: 'join-01',
		requesterPersonId: 'person-joan',
		requesterLabel: 'Joan Candidate',
		requestedRole: 'workspace_operator',
		note: longNote,
		state: 'pending',
		resolutionReason: null,
		...overrides,
	};
}

function sectionProps(
	overrides: Partial<WorkspaceJoinRequestsSectionProps> = {},
): WorkspaceJoinRequestsSectionProps {
	return {
		requests: [joinRequest()],
		hasMore: false,
		onLoadMore: vi.fn(),
		onDecide: vi.fn(),
		...overrides,
	};
}

function renderSection(props: WorkspaceJoinRequestsSectionProps): HTMLElement {
	render(createElement(WorkspaceJoinRequestsSection, props));
	const section = document.querySelector('[data-sb-join-requests]');
	if (!(section instanceof HTMLElement)) throw new Error('Missing join requests section');
	return section;
}

function requestRow(section: HTMLElement, joinRequestId: string): HTMLElement {
	const row = section.querySelector(`[data-sb-join-request="${joinRequestId}"]`);
	if (!(row instanceof HTMLElement)) throw new Error(`Missing join request ${joinRequestId}`);
	return row;
}

describe('workspace join request rows (GenUI schema)', () => {
	it('accepts a nullable row and rejects unknown keys or a missing nullable field', () => {
		expect(workspaceJoinRequestRowSchema.safeParse(joinRequest()).success).toBe(true);
		expect(
			workspaceJoinRequestRowSchema.safeParse(joinRequest({ requesterLabel: null, note: null }))
				.success,
		).toBe(true);
		expect(
			workspaceJoinRequestRowSchema.safeParse({ ...joinRequest(), workspaceName: 'research' })
				.success,
		).toBe(false);
		const { note: _omitted, ...withoutNote } = joinRequest();
		expect(workspaceJoinRequestRowSchema.safeParse(withoutNote).success).toBe(false);
	});
});

describe('WorkspaceJoinRequestsSection', () => {
	it('gives each decision a single live region with its requested tone', (): void => {
		const statusMessage = 'Decision received.';
		const { container, rerender } = render(
			createElement(WorkspaceJoinRequestsSection, sectionProps({ statusMessage })),
		);
		const info = screen.getByRole('status');
		expect(info.dataset.sbJoinRequestsStatusTone).toBe('info');
		expect(info.classList.contains('bg-primary-tint')).toBe(true);
		expect(screen.queryByRole('alert')).toBeNull();
		rerender(
			createElement(
				WorkspaceJoinRequestsSection,
				sectionProps({ statusMessage: 'Decision failed.', statusTone: 'destructive' }),
			),
		);
		const alert = screen.getByRole('alert');
		expect(alert.dataset.sbJoinRequestsStatusTone).toBe('destructive');
		expect(alert.classList.contains('bg-destructive-tint')).toBe(true);
		expect(container.querySelector('[data-sb-join-requests-status]')?.textContent).toBe(
			'Decision failed.',
		);
		expect(screen.queryByRole('status')).toBeNull();
	});

	it('shows a pending request with its role, a wrapping note, and both decisions', () => {
		const onDecide = vi.fn();
		const section = renderSection(sectionProps({ onDecide }));
		const row = requestRow(section, 'join-01');

		expect(within(row).getByText('Joan Candidate')).toBeTruthy();
		expect(within(row).getByText('Workspace Operator')).toBeTruthy();
		expect(within(row).getByText('Pending')).toBeTruthy();
		expect(within(row).getByText(longNote).className).toContain('break-words');

		fireEvent.click(
			within(row).getByRole('button', { name: 'Approve join request from Joan Candidate' }),
		);
		fireEvent.click(
			within(row).getByRole('button', { name: 'Decline join request from Joan Candidate' }),
		);
		expect(onDecide.mock.calls).toEqual([
			['join-01', 'approve'],
			['join-01', 'decline'],
		]);
	});

	it('names a requester without a label by their short ID', () => {
		const section = renderSection(
			sectionProps({ requests: [joinRequest({ requesterLabel: null })] }),
		);

		expect(requestRow(section, 'join-01').textContent).not.toContain('Joan Candidate');
		expect(requestRow(section, 'join-01').textContent).not.toMatch(/\bnull\b/u);
	});

	it.each([
		['its decision is in flight', { busyRequestIds: new Set(['join-01']) }],
		['the workspace is archived', { archived: true }],
	] as const)('disables both decisions while %s', (_reason, overrides) => {
		const onDecide = vi.fn();
		const section = renderSection(sectionProps({ onDecide, ...overrides }));

		for (const button of within(requestRow(section, 'join-01')).getAllByRole('button')) {
			expect(button.hasAttribute('disabled')).toBe(true);
			fireEvent.click(button);
		}
		expect(onDecide).not.toHaveBeenCalled();
	});

	it("explains a decline caused by the requester's standing changing, with no decisions left", () => {
		const section = renderSection(
			sectionProps({
				requests: [
					joinRequest({ state: 'declined', resolutionReason: 'RequesterStandingChanged' }),
				],
				statusMessage: 'Join request declined — requester standing changed.',
			}),
		);
		const row = requestRow(section, 'join-01');

		expect(within(row).getByText('Declined')).toBeTruthy();
		expect(
			within(row).getByText(
				"Declined because the requester's standing in the organization changed.",
			),
		).toBeTruthy();
		expect(within(row).queryByRole('button')).toBeNull();
		expect(section.querySelector('[data-sb-join-requests-status]')?.textContent).toBe(
			'Join request declined — requester standing changed.',
		);
	});

	it.each([
		['DirectEnrollment', 'Superseded — requester was added directly to the workspace.'],
		['WorkspaceArchived', 'Superseded — workspace was archived.'],
		[null, 'Join request was superseded.'],
	] as const)("explains a request superseded for %s in central's terms", (reason, words) => {
		const section = renderSection(
			sectionProps({ requests: [joinRequest({ state: 'superseded', resolutionReason: reason })] }),
		);
		const row = requestRow(section, 'join-01');

		expect(within(row).getByText('Superseded')).toBeTruthy();
		expect(within(row).getByText(words)).toBeTruthy();
		expect(row.textContent).not.toContain('newer request');
		expect(within(row).queryByRole('button')).toBeNull();
	});

	it('shows a failed listing as an error, never as an empty list', () => {
		const failed = renderSection(
			sectionProps({ requests: [], loadError: 'Switchboard is unavailable. Try again.' }),
		);
		expect(failed.querySelector('[data-sb-join-requests-load-error]')?.textContent).toBe(
			'Join requests could not be loaded. Switchboard is unavailable. Try again.',
		);
		expect(within(failed).queryByText('No join requests.')).toBeNull();
		cleanup();

		const empty = renderSection(sectionProps({ requests: [], loadError: null }));
		expect(empty.querySelector('[data-sb-join-requests-load-error]')).toBeNull();
		expect(within(empty).getByText('No join requests.')).toBeTruthy();
	});

	it('loads the next page with Load more requests', () => {
		const onLoadMore = vi.fn();
		const section = renderSection(sectionProps({ hasMore: true, onLoadMore }));

		fireEvent.click(within(section).getByRole('button', { name: 'Load more requests' }));
		expect(onLoadMore).toHaveBeenCalledOnce();
		cleanup();

		const lastPage = renderSection(sectionProps({ hasMore: false }));
		expect(within(lastPage).queryByRole('button', { name: 'Load more requests' })).toBeNull();
	});
});

describe('WorkspaceMembersSheet join requests', () => {
	function sheetProps(overrides: Partial<WorkspaceMembersSheetProps>): WorkspaceMembersSheetProps {
		return {
			open: true,
			onOpenChange: vi.fn(),
			workspaceId: 'workspace-01',
			workspaceName: 'staging',
			members: [],
			hasMore: false,
			onLoadMore: vi.fn(),
			canManageMembers: true,
			viewerIsLastWorkspaceManager: false,
			onChangeMemberRole: vi.fn(),
			onRemoveMember: vi.fn(),
			joinRequests: sectionProps(),
			...overrides,
		};
	}

	it('shows join requests to an active Workspace Manager only', async () => {
		render(createElement(WorkspaceMembersSheet, sheetProps({ canManageMembers: true })));
		const managerSheet = await screen.findByRole('dialog', { name: 'Members of staging' });
		expect(managerSheet.querySelector('[data-sb-join-request="join-01"]')).not.toBeNull();
		cleanup();

		render(createElement(WorkspaceMembersSheet, sheetProps({ canManageMembers: false })));
		const operatorSheet = await screen.findByRole('dialog', { name: 'Members of staging' });
		expect(operatorSheet.querySelector('[data-sb-join-requests]')).toBeNull();
		expect(within(operatorSheet).queryByText('Join requests')).toBeNull();
	});
});
