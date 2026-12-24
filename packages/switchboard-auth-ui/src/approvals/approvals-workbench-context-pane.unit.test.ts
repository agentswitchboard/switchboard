// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { ApprovalRequestRecord } from './approval-schema';
import { ApprovalsWorkbenchContextPane } from './approvals-workbench-context-pane';
import { buildApprovalWorkbenchItems } from './approvals-workbench-model';

afterEach(cleanup);

function approval(requestId: string, status: 'waiting' | 'declined'): ApprovalRequestRecord {
	return {
		kind: 'providerApproval',
		requestId,
		sessionId: 'review-session',
		status,
		expiresLabel: 'Expires in 3m',
		offer: {
			title: `Publish ${requestId}?`,
			options: [{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } }],
		},
	};
}

function contextPane(
	count: number,
	selectedId = 'first',
	historyUnavailable = false,
): ReactElement {
	const items = buildApprovalWorkbenchItems({
		requests: [
			approval('first', 'waiting'),
			approval('second', 'waiting'),
			{ ...approval('unrelated', 'declined'), sessionId: 'another-session' },
			...Array.from({ length: count }, (_value: unknown, index: number): ApprovalRequestRecord =>
				approval(`report-${String(index + 1)}`, 'declined'),
			),
		],
	});
	const item = items.find((candidate) => candidate.requestId === selectedId);
	if (!item) throw new Error(`Missing request ${selectedId}`);
	return createElement(ApprovalsWorkbenchContextPane, {
		item,
		items,
		historyUnavailable,
		onSelectWorkspace: vi.fn(),
	});
}

function expectEarlierDecisions(count: number): void {
	expect(
		screen.queryAllByRole('listitem').map((row: HTMLElement): string | null => row.textContent),
	).toEqual(
		Array.from(
			{ length: count },
			(_value: unknown, index: number): string => `Publish report-${String(index + 1)}? · Declined`,
		),
	);
}

it.each([3, 5])('shows all %i related decisions without a toggle', (count: number): void => {
	render(contextPane(count));
	expectEarlierDecisions(count);
	expect(screen.queryByRole('button', { name: /^Show /u })).toBeNull();
});

it('expands and collapses the earlier decisions in order', (): void => {
	render(contextPane(8));
	expectEarlierDecisions(5);

	fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
	expectEarlierDecisions(8);

	fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
	expectEarlierDecisions(5);
	expect(screen.getByRole('button', { name: 'Show 3 more' })).toBeTruthy();
});

it('caps the list when switching requests while expanded', (): void => {
	const { rerender } = render(contextPane(8));
	fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
	expectEarlierDecisions(8);

	rerender(contextPane(8, 'second'));
	expectEarlierDecisions(5);
	expect(screen.getByRole('button', { name: 'Show 3 more' })).toBeTruthy();
});

it.each([
	[false, 'No related decisions found.'],
	[true, 'History unavailable. Refresh to try again.'],
] as const)(
	'distinguishes empty history from unavailable history (unavailable = %s)',
	(unavailable: boolean, message: string): void => {
		render(contextPane(0, 'first', unavailable));
		expect(screen.getByText(message)).toBeTruthy();
		expectEarlierDecisions(0);
		expect(screen.queryByRole('button', { name: /^Show /u })).toBeNull();
	},
);
