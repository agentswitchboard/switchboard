// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement, useMemo, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SessionJoinApprovalCard, SessionJoinUnavailableCard } from './session-join-approval-card';
import {
	isTerminalSessionJoinStatus,
	sessionJoinApprovalRecordSchema,
	type SessionJoinApprovalRecord,
	type SessionJoinApprovalStatus,
} from './session-join-approval-schema';
import { useDecidedApprovalGrace } from './use-decided-approval-grace';

afterEach(() => {
	cleanup();
});

const TERMINAL_STATUS_LABELS = [
	['approved', 'Approved'],
	['declined', 'Declined'],
	['decided', 'Decided'],
	['expired', 'Expired'],
	['cancelled', 'Cancelled'],
] as const satisfies readonly (readonly [SessionJoinApprovalStatus, string])[];

function buildSessionJoinRequest(
	overrides: Partial<SessionJoinApprovalRecord> = {},
): SessionJoinApprovalRecord {
	return {
		requestId: '019a3dce-2000-7000-8000-00000000a001',
		status: 'waiting',
		expiresLabel: 'Expires in 9m',
		harness: 'claude-code',
		sessionId: 'ses-019a3dce-direct-01',
		machineLabel: 'mac-studio-01',
		workspaceName: 'staging',
		workspaceId: '019a3dce-2000-7000-8000-0000000000w1',
		...overrides,
	};
}

function requireCard(container: HTMLElement, requestId: string): HTMLElement {
	const element = container.querySelector(`[data-sb-approval-card="${requestId}"]`);
	if (!(element instanceof HTMLElement)) {
		throw new Error(`Expected session join card ${requestId} to be rendered`);
	}
	return element;
}

function requireDetailValue(card: HTMLElement, label: string): string {
	const term = within(card).getByText(label).closest('dt');
	const value = term?.nextElementSibling;
	if (!(value instanceof HTMLElement) || value.tagName !== 'DD') {
		throw new Error(`Expected a detail value after ${label}`);
	}
	return value.textContent ?? '';
}

describe('sessionJoinApprovalRecordSchema', () => {
	it('accepts a complete record and rejects unknown keys, unknown statuses, and empty identifiers', () => {
		const record = buildSessionJoinRequest();
		expect(sessionJoinApprovalRecordSchema.safeParse(record).success).toBe(true);
		expect(
			sessionJoinApprovalRecordSchema.safeParse({ ...record, tokenSecret: 'leak' }).success,
		).toBe(false);
		expect(sessionJoinApprovalRecordSchema.safeParse({ ...record, status: 'denied' }).success).toBe(
			false,
		);
		expect(sessionJoinApprovalRecordSchema.safeParse({ ...record, sessionId: '' }).success).toBe(
			false,
		);
		const { workspaceId: _omitted, ...withoutWorkspaceId } = record;
		expect(sessionJoinApprovalRecordSchema.safeParse(withoutWorkspaceId).success).toBe(false);
	});

	it('treats only waiting as non-terminal', () => {
		expect(isTerminalSessionJoinStatus('waiting')).toBe(false);
		for (const [status] of TERMINAL_STATUS_LABELS) {
			expect(isTerminalSessionJoinStatus(status), status).toBe(true);
		}
	});
});

function WaitingJoinCard({
	request,
}: {
	readonly request: SessionJoinApprovalRecord;
}): ReactElement | null {
	const requests = useMemo(() => [request], [request]);
	const grace = useDecidedApprovalGrace({ requests, viewingWaiting: true });
	if (!grace.isWaiting(request)) return null;
	return createElement(SessionJoinApprovalCard, {
		request,
		...grace.detailsFor(request),
		decidedAt: '2026-12-07T12:12:00.000Z',
		onApprove: vi.fn(),
		onDecline: vi.fn(),
	});
}

describe('SessionJoinApprovalCard', () => {
	it('releases the grace period for the expanded request when its card unmounts', (): void => {
		const request = buildSessionJoinRequest({ status: 'approved' });
		const onDetailsExpandedChange = vi.fn();
		const { unmount } = render(
			createElement(SessionJoinApprovalCard, {
				request,
				onApprove: vi.fn(),
				onDecline: vi.fn(),
				onDetailsExpandedChange,
			}),
		);
		fireEvent.click(screen.getByRole('button', { name: /Details/u, expanded: false }));
		expect(onDetailsExpandedChange).toHaveBeenCalledExactlyOnceWith(request.requestId, true);

		unmount();

		expect(onDetailsExpandedChange.mock.calls).toEqual([
			[request.requestId, true],
			[request.requestId, false],
		]);
	});

	it('pauses the Waiting grace period while standalone card details are open', () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		try {
			const request = buildSessionJoinRequest();
			const { container, rerender } = render(createElement(WaitingJoinCard, { request }));
			const card = requireCard(container, request.requestId);
			fireEvent.click(within(card).getByRole('button', { name: 'Approve join' }));
			rerender(createElement(WaitingJoinCard, { request: { ...request, status: 'approved' } }));
			act(() => {
				vi.advanceTimersByTime(400);
			});
			const details = within(card).getByRole('button', { name: /Approved.*Details/u });
			expect(details.getAttribute('aria-expanded')).toBe('false');
			expect(card.querySelector('time')?.dateTime).toBe('2026-12-07T12:12:00.000Z');
			act(() => {
				vi.advanceTimersByTime(29_599);
			});
			fireEvent.click(details);
			expect(details.getAttribute('aria-expanded')).toBe('true');
			expect(within(card).getByText(/Decision receipt/u)).toBeTruthy();
			act(() => {
				vi.advanceTimersByTime(30_000);
			});
			expect(requireCard(container, request.requestId)).toBe(card);
			fireEvent.click(within(card).getByRole('button', { name: /Hide/u }));
			expect(details.getAttribute('aria-expanded')).toBe('false');
			expect(requireCard(container, request.requestId)).toBe(card);
			act(() => {
				vi.advanceTimersByTime(1);
			});
			expect(container.querySelector('[data-sb-approval-card]')).toBeNull();
		} finally {
			cleanup();
			vi.useRealTimers();
		}
	});

	it('renders the waiting anatomy: Waiting badge, workspace badge, expiry, title, and detail rows', () => {
		const request = buildSessionJoinRequest();
		const { container } = render(
			createElement(SessionJoinApprovalCard, {
				request,
				onApprove: vi.fn(),
				onDecline: vi.fn(),
			}),
		);

		const card = requireCard(container, request.requestId);
		expect(card.getAttribute('data-sb-approval-kind')).toBe('sessionJoin');
		expect(card.getAttribute('data-sb-approval-status')).toBe('waiting');
		const scope = within(card);
		expect(scope.getByText('Waiting')).toBeTruthy();
		expect(scope.getByText('Expires in 9m')).toBeTruthy();
		expect(scope.getByText('Allow direct CLI session to join workspace?')).toBeTruthy();
		expect(card.querySelector(`[title="${request.workspaceId}"]`)?.textContent).toBe('staging');

		expect(card.querySelector('[data-sb-approval-grant-summary]')?.textContent).toBe(
			'Lets this direct claude-code CLI session read and post in staging.',
		);
		expect(card.querySelector('dl')?.textContent).toBe(
			'WorkspacestagingHarnessclaude-codeMachinemac-studio-01',
		);
		const technical = card.querySelector('details');
		expect(technical?.open).toBe(false);
		fireEvent.click(scope.getByText('Technical details'));
		expect(technical?.open).toBe(true);
		expect(
			technical?.querySelector('dd [data-slot="copyable-id-button"]')?.getAttribute('aria-label'),
		).toBe('Copy Session ID');
		expect(technical?.querySelector('dd [title]')).toBeNull();
		expect(requireDetailValue(card, 'Harness')).toBe('claude-code');
		expect(requireDetailValue(card, 'Session ID')).toBe('ses-019a3dce-direct-01');
		expect(requireDetailValue(card, 'Machine')).toBe('mac-studio-01');
		expect(requireDetailValue(card, 'Workspace')).toBe('staging');
	});

	it('shows both full UUIDs in expanded technical details', (): void => {
		const request = buildSessionJoinRequest({
			sessionId: '019a3dce-2000-7000-8000-0000000000b2',
			machineLabel: '019a3dce-2000-7000-8000-0000000000a1',
		});
		const { container } = render(
			createElement(SessionJoinApprovalCard, { request, onApprove: vi.fn(), onDecline: vi.fn() }),
		);
		const card = requireCard(container, request.requestId);
		expect(card.querySelector('dl')?.textContent).toBe('WorkspacestagingHarnessclaude-code');
		const technical = card.querySelector('details');
		fireEvent.click(within(card).getByText('Technical details'));
		expect(technical?.open).toBe(true);
		expect(requireDetailValue(card, 'Session ID')).toBe(request.sessionId);
		expect(requireDetailValue(card, 'Machine ID')).toBe(request.machineLabel);
	});

	it('shortens both UUIDs in the collapsed decided summary', (): void => {
		const request = buildSessionJoinRequest({
			status: 'approved',
			sessionId: '019a3dce-2000-7000-8000-0000000000b2',
			machineLabel: '019a3dce-2000-7000-8000-0000000000a1',
		});
		render(
			createElement(SessionJoinApprovalCard, { request, onApprove: vi.fn(), onDecline: vi.fn() }),
		);

		const details = screen.getByRole('button', { name: /Details/u, expanded: false });
		expect(details.textContent).toContain('claude-code · …000000b2 · …000000a1');
		expect(details.textContent).not.toContain(request.sessionId);
		expect(details.textContent).not.toContain(request.machineLabel);
	});

	it('colors Approve join as a routine green approval and Decline as a crimson wash refusal', () => {
		const request = buildSessionJoinRequest();
		const { container } = render(
			createElement(SessionJoinApprovalCard, { request, onApprove: vi.fn(), onDecline: vi.fn() }),
		);

		const card = requireCard(container, request.requestId);
		const approve = within(card).getByRole('button', { name: 'Approve join' });
		const decline = within(card).getByRole('button', { name: 'Decline' });
		expect(approve.classList.contains('bg-positive-tint')).toBe(true);
		expect([...decline.classList]).toEqual(
			expect.arrayContaining([
				'bg-destructive-surface/45',
				'border-destructive-border',
				'text-destructive-foreground',
			]),
		);
		expect(decline.classList.contains('bg-destructive-surface')).toBe(false);
	});

	it('settles a confirmed Decline in crimson red before the card collapses', () => {
		const request = buildSessionJoinRequest();
		const props = { onApprove: vi.fn(), onDecline: vi.fn() };
		const { container, rerender } = render(
			createElement(SessionJoinApprovalCard, { ...props, request }),
		);

		const card = requireCard(container, request.requestId);
		fireEvent.click(within(card).getByRole('button', { name: 'Decline' }));
		rerender(
			createElement(SessionJoinApprovalCard, {
				...props,
				request: { ...request, status: 'declined' },
			}),
		);
		const confirmed = card.querySelector('[data-confirm-state="confirmed"]');
		expect(confirmed?.textContent).toBe('Declined');
		expect(confirmed?.classList.contains('bg-destructive-surface')).toBe(true);
		expect(confirmed?.classList.contains('bg-destructive-surface/45')).toBe(false);
	});

	it('calls onApprove and onDecline with the request ID in one tap, with no step-up prompt', () => {
		const onApprove = vi.fn();
		const onDecline = vi.fn();
		const request = buildSessionJoinRequest();
		const { container } = render(
			createElement(SessionJoinApprovalCard, { request, onApprove, onDecline }),
		);

		const card = requireCard(container, request.requestId);
		fireEvent.click(within(card).getByRole('button', { name: 'Approve join' }));
		fireEvent.click(within(card).getByRole('button', { name: 'Decline' }));

		expect(onApprove).toHaveBeenCalledExactlyOnceWith(request.requestId);
		expect(onDecline).toHaveBeenCalledExactlyOnceWith(request.requestId);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.queryByText(/second factor|passkey/iu)).toBeNull();
	});

	it.each(TERMINAL_STATUS_LABELS)(
		'removes both actions and shows the settled label when status is %s',
		(status, label) => {
			const onApprove = vi.fn();
			const onDecline = vi.fn();
			const request = buildSessionJoinRequest({ status });
			const { container } = render(
				createElement(SessionJoinApprovalCard, { request, onApprove, onDecline }),
			);

			const card = requireCard(container, request.requestId);
			expect(card.getAttribute('data-sb-approval-status')).toBe(status);
			expect(within(card).getByText(label)).toBeTruthy();
			expect(within(card).queryByText('Waiting')).toBeNull();
			const details = within(card).getByRole('button', { name: /Details/u });
			expect(details.getAttribute('aria-expanded')).toBe('false');
			expect(within(card).queryByRole('button', { name: 'Decline' })).toBeNull();
			expect(within(card).queryByRole('button', { name: 'Approve join' })).toBeNull();
			expect(within(card).queryByText(/Expires in/u)).toBeNull();
			fireEvent.click(details);
			expect(details.getAttribute('aria-expanded')).toBe('true');
			expect(within(card).getByRole('button', { name: /Hide/u })).toBe(details);
			expect(requireDetailValue(card, 'Session ID')).toBe(request.sessionId);
			expect(within(card).getByText(/Decision receipt/u)).toBeTruthy();
			fireEvent.click(details);
			expect(details.getAttribute('aria-expanded')).toBe('false');
			expect(onApprove).not.toHaveBeenCalled();
			expect(onDecline).not.toHaveBeenCalled();
		},
	);

	it('disables both actions while a decision is in flight', () => {
		const onApprove = vi.fn();
		const request = buildSessionJoinRequest();
		const { container, rerender } = render(
			createElement(SessionJoinApprovalCard, {
				request,
				busy: true,
				onApprove,
				onDecline: vi.fn(),
			}),
		);

		const card = requireCard(container, request.requestId);
		const approve = within(card).getByRole('button', { name: 'Approve join' });
		expect(approve.closest('button')?.disabled).toBe(true);
		expect(within(card).getByRole('button', { name: 'Decline' }).closest('button')?.disabled).toBe(
			true,
		);
		fireEvent.click(approve);
		expect(onApprove).not.toHaveBeenCalled();

		rerender(
			createElement(SessionJoinApprovalCard, {
				request,
				busy: false,
				onApprove,
				onDecline: vi.fn(),
			}),
		);
		fireEvent.click(within(card).getByRole('button', { name: 'Approve join' }));
		expect(onApprove).toHaveBeenCalledExactlyOnceWith(request.requestId);
	});
});

describe('SessionJoinUnavailableCard', () => {
	it('renders one non-disclosing message with an optional link back to all approvals', () => {
		const { container, rerender } = render(createElement(SessionJoinUnavailableCard, {}));

		expect(screen.getByText('Request not found or no longer visible')).toBeTruthy();
		expect(screen.queryByRole('link')).toBeNull();
		expect(container.querySelector('[data-sb-approval-card]')).toBeNull();
		expect(container.textContent).not.toMatch(/workspace/iu);

		rerender(createElement(SessionJoinUnavailableCard, { allApprovalsHref: '/approvals' }));
		const link = screen.getByRole('link', { name: 'All approvals' });
		expect(link.getAttribute('href')).toBe('/approvals');
	});
});
