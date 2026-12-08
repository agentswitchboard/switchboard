// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { SessionActionApprovalCard } from './session-action-approval-card';
import {
	sessionActionApprovalCardRecordSchema,
	type SessionActionApprovalCardRecord,
} from './session-action-approval-schema';

afterEach(cleanup);

const baseRequest = {
	kind: 'sessionAction',
	requestId: 'session-approval',
	status: 'waiting',
	subject: { kind: 'sessionAdmission', harness: 'claude', agentSessionId: 'chat-1' },
	workspace: 'release-lab',
	workspaceId: 'ws-release',
	machineLabel: 'Build Mac',
	expiresLabel: 'Expires in 8m',
	decidedAt: null,
	consumedAt: null,
} satisfies SessionActionApprovalCardRecord;

it('renders the admission context and dispatches both decisions immediately', () => {
	const onDecide = vi.fn();
	const request = sessionActionApprovalCardRecordSchema.parse(baseRequest);
	render(createElement(SessionActionApprovalCard, { request, onDecide }));
	expect(
		screen.getByRole('heading', { name: 'Admit local chat session to workspace?' }),
	).toBeTruthy();
	expect(screen.getByText('Session admission')).toBeTruthy();
	expect(screen.getByText('Expires in 8m')).toBeTruthy();
	expect(screen.getByText('Confirm your second factor if prompted.')).toBeTruthy();
	const metadata = within(screen.getByText('Harness').closest('dl') ?? document.body);
	for (const text of ['Claude Code', 'chat-1', 'Build Mac', 'release-lab']) {
		expect(metadata.getByText(text)).toBeTruthy();
	}
	fireEvent.click(screen.getByRole('button', { name: 'Approve admission' }));
	fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
	expect(onDecide.mock.calls).toEqual([
		[request.requestId, 'approve'],
		[request.requestId, 'decline'],
	]);
});

const fullAccessCases = [
	{
		target: {
			kind: 'createSession',
			endpointId: 'acp-codex',
			mode: 'fullAccess',
			operationId: 'create-ops',
		},
		title: 'Allow full access for new session?',
		labels: ['Create session', 'acp-codex', 'fullAccess', 'create-ops'],
	},
	{
		target: {
			kind: 'elevateSession',
			agentSessionId: 'chat-2',
			centralSessionId: 'central-2',
			mode: 'bypassPermissions',
		},
		title: 'Elevate running session to full access?',
		labels: ['Elevate session', 'chat-2', 'central-2', 'bypassPermissions'],
	},
] satisfies readonly {
	readonly target: Extract<
		SessionActionApprovalCardRecord['subject'],
		{ kind: 'sessionFullAccess' }
	>['target'];
	readonly title: string;
	readonly labels: readonly string[];
}[];

it.each(fullAccessCases)(
	'renders the $target.kind full-access context and immediate action',
	({ target, title, labels }) => {
		const onDecide = vi.fn();
		render(
			createElement(SessionActionApprovalCard, {
				request: {
					...baseRequest,
					subject: {
						kind: 'sessionFullAccess',
						target,
						requestedBySessionId: 'central-1',
						note: 'Run release checks.',
					},
				},
				onDecide,
			}),
		);
		expect(screen.getByRole('heading', { name: title })).toBeTruthy();
		expect(screen.getByText('Full access')).toBeTruthy();
		for (const text of [...labels, 'Requested by', 'central-1', 'Note', 'Run release checks.']) {
			expect(screen.getByText(text)).toBeTruthy();
		}
		const approve = screen.getByRole('button', { name: 'Approve full access' });
		expect(approve.className).toContain('destructive');
		fireEvent.click(approve);
		expect(onDecide).toHaveBeenCalledWith(baseRequest.requestId, 'approve');
	},
);

const terminalStates = [
	['approved', 'Approved'],
	['declined', 'Declined'],
	['expired', 'Expired'],
	['withdrawn', 'Withdrawn'],
	['superseded', 'Superseded'],
] satisfies readonly (readonly [SessionActionApprovalCardRecord['status'], string])[];

it.each(terminalStates)(
	'collapses %s in place and keeps the receipt accessible through Details',
	(status, label) => {
		const onDecide = vi.fn();
		const { container, rerender } = render(
			createElement(SessionActionApprovalCard, { request: baseRequest, onDecide }),
		);
		const grid = container.querySelector('.approval-details-grid');
		const consumedAt = status === 'approved' ? '2026-11-23T12:10:00Z' : null;
		rerender(
			createElement(SessionActionApprovalCard, {
				request: { ...baseRequest, status, decidedAt: '2026-11-23T12:05:00Z', consumedAt },
				onDecide,
			}),
		);
		expect(container.querySelector('.approval-details-grid')).toBe(grid);
		const details = screen.getByRole('button', { name: /Details/u });
		expect(details.textContent).toContain(label);
		expect(details.getAttribute('aria-expanded')).toBe('false');
		expect(grid?.hasAttribute('inert')).toBe(true);
		expect(screen.queryByText(/Expires in/u)).toBeNull();
		expect(screen.queryByRole('button', { name: /Approve|Decline/u })).toBe(
			status === 'approved' || status === 'declined' ? details : null,
		);
		expect(screen.queryByText('Decline')).toBeNull();
		fireEvent.click(details);
		expect(screen.getByRole('button', { name: /Hide/u }).getAttribute('aria-expanded')).toBe(
			'true',
		);
		expect(grid?.hasAttribute('inert')).toBe(false);
		if (consumedAt !== null) {
			expect(
				screen.getByText('Consumed').closest('dt')?.nextElementSibling?.querySelector('time')
					?.dateTime,
			).toBe(consumedAt);
		} else {
			expect(screen.queryByText('Consumed')).toBeNull();
		}
	},
);
