// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { ApprovalRequestRecord } from './approval-schema';
import { ApprovalsWorkbenchContextPane } from './approvals-workbench-context-pane';
import {
	buildApprovalWorkbenchItems,
	type ApprovalWorkbenchItem,
} from './approvals-workbench-model';
import { sharedPortalRecord } from './portal-approval-test-fixtures';
import type { SessionActionApprovalCardRecord } from './session-action-approval-schema';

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

function sessionDecision(
	requestId: string,
	status: SessionActionApprovalCardRecord['status'],
	decidedAt: string | null,
): SessionActionApprovalCardRecord {
	return {
		kind: 'sessionAction',
		requestId,
		status,
		decidedAt,
		consumedAt: null,
		workspaceId: 'workspace-research',
		workspace: 'Research',
		machineLabel: 'Lab Mac',
		subject: { kind: 'sessionAdmission', agentSessionId: 'review-session', harness: 'codex' },
		expiresLabel: 'Ended',
	};
}

function contextPane(
	count: number,
	selectedId = 'first',
	historyUnavailable = false,
	historyLoading = false,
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
	return paneWithItems(items, selectedId, historyUnavailable, historyLoading);
}

function paneWithItems(
	items: readonly ApprovalWorkbenchItem[],
	selectedId = 'first',
	historyUnavailable = false,
	historyLoading = false,
): ReactElement {
	const item = items.find(
		(candidate: ApprovalWorkbenchItem): boolean => candidate.requestId === selectedId,
	);
	if (!item) throw new Error(`Missing request ${selectedId}`);
	return createElement(ApprovalsWorkbenchContextPane, {
		item,
		items,
		historyUnavailable,
		historyLoading,
		onSelectWorkspace: vi.fn(),
	});
}

function visibleDecisions(): readonly string[] {
	return screen.queryAllByRole('listitem').map((row: HTMLElement): string => {
		const badge = row.querySelector('[data-slot="badge"]');
		const question = badge?.previousElementSibling?.textContent ?? '';
		const outcome = badge?.textContent ?? '';
		return `${question} · ${outcome}`;
	});
}

function expectEarlierDecisions(count: number): void {
	expect(visibleDecisions()).toEqual(
		Array.from(
			{ length: count },
			(_value: unknown, index: number): string => `Publish report-${String(index + 1)}? · Declined`,
		),
	);
}

it('shows the newest decline and four previous approvals when session history arrives oldest first', (): void => {
	const items = buildApprovalWorkbenchItems({
		requests: [approval('first', 'waiting')],
		sessionActions: Array.from(
			{ length: 8 },
			(_value: unknown, minute: number): SessionActionApprovalCardRecord =>
				sessionDecision(
					`019a3dce-200${String(minute)}-7000-8000-000000000001`,
					minute === 7 ? 'declined' : 'approved',
					`2026-12-23T09:0${String(minute)}:00Z`,
				),
		),
	});
	// Session admissions share a question. Label each fixture so the rendered order is observable.
	const labeledItems = items.map((item: ApprovalWorkbenchItem): ApprovalWorkbenchItem =>
		item.kind === 'sessionAction' && item.request.decidedAt !== null
			? { ...item, question: item.request.decidedAt.slice(11, 16) }
			: item,
	);
	render(paneWithItems(labeledItems));
	const newestFive = [
		'09:07 · Declined',
		'09:06 · Approved',
		'09:05 · Approved',
		'09:04 · Approved',
		'09:03 · Approved',
	];
	expect(visibleDecisions()).toEqual(newestFive);

	fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
	expect(visibleDecisions()).toEqual([
		...newestFive,
		'09:02 · Approved',
		'09:01 · Approved',
		'09:00 · Approved',
	]);
});

it('orders dated decisions by time across sources, then undated sessions by descending UUIDv7', (): void => {
	const items = buildApprovalWorkbenchItems({
		sessionActions: [
			sessionDecision('019a0000-0000-7000-8000-000000000001', 'expired', null),
			sessionDecision('019C0000-0000-7000-8000-000000000001', 'withdrawn', null),
			sessionDecision('01990000-0000-7000-8000-000000000001', 'approved', '2026-12-23T09:05:00Z'),
		],
		requests: [
			approval('first', 'waiting'),
			{ ...approval('report', 'declined'), decidedAt: '2026-12-23T09:10:00+01:00' },
			{
				kind: 'providerQuestion',
				requestId: 'question',
				sessionId: 'review-session',
				status: 'decided',
				decidedAt: '2026-12-23T09:07:00Z',
				expiresLabel: 'Ended',
				offer: {
					prompt: 'Continue?',
					fields: [{ kind: 'boolean', fieldId: 1, label: 'Continue', required: true }],
				},
			},
		],
	});
	render(paneWithItems(items));
	expect(visibleDecisions()).toEqual([
		'Continue? · Answered',
		'Admit local chat session to workspace? · Approved',
		'Publish report? · Declined',
		'Admit local chat session to workspace? · Withdrawn',
		'Admit local chat session to workspace? · Expired',
	]);
});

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

it('orders decided Portal calls among the other decisions by their time', () => {
	const items = buildApprovalWorkbenchItems({
		portalApprovals: [
			{ ...sharedPortalRecord, workspaceId: 'workspace-research' },
			{
				...sharedPortalRecord,
				requestId: 'portal-ended',
				workspaceId: 'workspace-research',
				status: 'declined',
				decidedAt: '2026-12-23T09:05:00Z',
			},
		],
		sessionActions: [
			sessionDecision('earlier', 'approved', '2026-12-23T09:01:00Z'),
			sessionDecision('later', 'approved', '2026-12-23T09:09:00Z'),
		],
	});
	const [item] = items;
	if (item === undefined) throw new Error('Missing Portal item');
	render(createElement(ApprovalsWorkbenchContextPane, { item, items, onSelectWorkspace: vi.fn() }));
	expect(visibleDecisions()).toEqual([
		'Admit local chat session to workspace? · Approved',
		'linear_prod / create_issue · Declined',
		'Admit local chat session to workspace? · Approved',
	]);
	expect(screen.getAllByText('Agent …94c1')).toHaveLength(2);
});

it('renders flush grouped earlier decisions without mono metadata, deduplicates machine, and invokes onSelectDecision', (): void => {
	const onSelectDecision = vi.fn<(requestId: string) => void>();
	const items = buildApprovalWorkbenchItems({
		requests: [
			{
				...approval('first', 'waiting'),
				workspaceId: 'workspace-research',
				workspace: 'Research',
				originKind: 'machine_session',
				machineId: 'mac-1',
			},
			{
				...approval('decided-1', 'declined'),
				workspaceId: 'workspace-research',
				workspace: 'Research',
				originKind: 'machine_session',
				machineId: 'mac-1',
				decidedAt: '2026-12-23T09:05:00Z',
			},
		],
		machineLabels: new Map([['mac-1', 'Lab Mac']]),
	});
	const [item] = items;
	if (item === undefined) throw new Error('Missing item');
	const { container } = render(
		createElement(ApprovalsWorkbenchContextPane, {
			item,
			items,
			machineOnline: true,
			nowMs: Date.parse('2026-12-23T09:10:00Z'),
			onSelectDecision,
			onSelectWorkspace: vi.fn(),
		}),
	);

	// Machine is integrated inside the Requested by card instead of a standalone Machine section.
	expect(screen.queryByRole('heading', { name: 'Machine' })).toBeNull();
	expect(screen.getByText('Lab Mac')).toBeTruthy();
	expect(screen.getByText('online')).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Copy request ID' })).toBeTruthy();

	const card = container.querySelector('[data-earlier-decisions-card]');
	expect(card).not.toBeNull();
	expect(card?.querySelector('.font-mono')).toBeNull();
	expect(card?.textContent).toContain('5m ago');

	const decisionButton = card?.querySelector('button');
	expect(decisionButton).not.toBeNull();
	if (decisionButton) fireEvent.click(decisionButton);
	expect(onSelectDecision).toHaveBeenCalledExactlyOnceWith('decided-1');
});

it.each([false, true])(
	'shows pending history in Context with unavailable taking precedence (%s)',
	(unavailable) => {
		render(contextPane(0, 'first', unavailable, true));
		expect(
			screen.getByText(
				unavailable ? 'History unavailable. Refresh to try again.' : 'Loading earlier decisions…',
			),
		).toBeTruthy();
		expect(screen.queryByText('No related decisions found.')).toBeNull();
		if (unavailable) expect(screen.queryByText('Loading earlier decisions…')).toBeNull();
	},
);
