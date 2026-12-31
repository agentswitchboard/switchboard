// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { expect, it, vi } from 'vitest';

import type { ApprovalRequestRecord } from './approval-schema';
import { ApprovalsWorkbenchStatus } from './approvals-workbench-controls';
import { ApprovalsWorkbenchPanel } from './approvals-workbench-panel';
import { formatQueueExpiryLabel } from './approvals-workbench-queue-pane';
import type { SessionJoinApprovalRecord } from './session-join-approval-schema';

it('offers Retry only on the main warning and disables it while retrying', (): void => {
	const onRetry = vi.fn();
	const warnings = { message: 'Unavailable', historyWarning: 'History failed', moreWaiting: null };
	try {
		const { rerender } = render(createElement(ApprovalsWorkbenchStatus, warnings));
		expect(screen.queryByRole('button')).toBeNull();
		rerender(createElement(ApprovalsWorkbenchStatus, { ...warnings, onRetry }));
		const retry = screen.getByRole('button', { name: 'Retry' });
		expect(retry.classList).toContain('sb-phone-hitbox');
		expect(retry.closest('[role="alert"]')).toBe(
			screen.getByText('Unavailable').closest('[role="alert"]'),
		);
		retry.click();
		expect(onRetry).toHaveBeenCalledOnce();

		rerender(createElement(ApprovalsWorkbenchStatus, { ...warnings, onRetry, retrying: true }));
		const retrying = screen.getByRole('button', { name: 'Retrying…' });
		expect(retrying.hasAttribute('disabled')).toBe(true);
		retrying.click();
		expect(onRetry).toHaveBeenCalledOnce();
		rerender(createElement(ApprovalsWorkbenchStatus, { ...warnings, onRetry, message: null }));
		expect(screen.getByText('History failed')).toBeDefined();
		expect(screen.queryByRole('button')).toBeNull();
	} finally {
		cleanup();
	}
});

it('keeps the implicit first receipt in the reader when the next refresh reorders the queue', async () => {
	const first: SessionJoinApprovalRecord = {
		requestId: 'one',
		status: 'waiting',
		expiresLabel: 'Expires in 2m',
		harness: 'cli',
		sessionId: 'first',
		machineLabel: 'Laptop',
		workspaceName: 'Research',
		workspaceId: 'research',
	};
	const second: SessionJoinApprovalRecord = {
		...first,
		requestId: 'two',
		sessionId: 'second',
		expiresLabel: 'Expires in 8m',
	};
	function panel(requests: readonly SessionJoinApprovalRecord[]): ReactElement {
		return createElement(ApprovalsWorkbenchPanel, {
			organizationId: 'org',
			organizationName: 'Example',
			requests: [],
			pendingLogins: [],
			nextOperationId: () => 'operation',
			onDecide: vi.fn(),
			viewMode: 'focus',
			forcedTier: 'full',
			sessionJoins: { requests, onApprove: vi.fn(), onDecline: vi.fn() },
		});
	}
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	try {
		const { container, rerender } = render(panel([first, second]));
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const card = container.querySelector('[data-sb-approval-card="one"]');
		expect(card).not.toBeNull();
		const decided: SessionJoinApprovalRecord = { ...first, status: 'approved' };
		rerender(panel([second, decided]));
		expect(container.querySelectorAll('[data-approval-row]')).toHaveLength(1);
		expect(container.querySelector('[data-approval-row="two"]')).not.toBeNull();
		expect(container.querySelector('[data-sb-approval-card="one"]')).toBe(card);
		expect(card?.textContent).toContain('Approved');
		act(() => {
			vi.advanceTimersByTime(29_999);
		});
		rerender(panel([second, decided]));
		expect(card?.isConnected).toBe(true);
		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(card?.isConnected).toBe(false);
		expect(container.querySelector('[data-sb-approval-card="two"]')).not.toBeNull();
	} finally {
		cleanup();
		vi.useRealTimers();
	}
});

it('starts the code of every kind of first card at once, not one after another', async () => {
	// Arrange: no card's code has loaded, and none arrives until the test releases it.
	const started: string[] = [];
	const release = Promise.withResolvers<void>();
	async function heldChunk(name: string, load: () => Promise<object>): Promise<object> {
		started.push(name);
		await release.promise;
		return load();
	}
	vi.resetModules();
	vi.doMock('./provider-tool-request-card', async (original) => heldChunk('tool', original));
	vi.doMock('./approval-cards', async (original) => heldChunk('provider', original));
	vi.doMock('./unknown-approval-card', async (original) => heldChunk('unknown', original));
	const shared = { status: 'waiting', expiresLabel: 'Expires in 3m' } as const;
	const options = [
		{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
	] as const;
	const requests: ApprovalRequestRecord[] = [
		{
			...shared,
			kind: 'providerToolRequest',
			requestId: 'tool',
			offer: {
				title: 'Run tests',
				tool: null,
				kind: 'execute',
				input: { kind: 'reported', json: '{}' },
				changes: [],
				texts: [],
				locations: [],
				attachments: [],
				options: [...options],
			},
		},
		{
			...shared,
			kind: 'providerApproval',
			requestId: 'provider',
			offer: { title: 'Publish report', options: [...options] },
		},
		{ ...shared, kind: 'unknownApproval', requestId: 'unknown', rawKind: 'futureRequest' },
	];
	try {
		const { ApprovalsWorkbenchPanel: ColdPanel } = await import('./approvals-workbench-panel');

		// Act
		const { container } = render(
			createElement(ColdPanel, {
				organizationId: 'org',
				organizationName: 'Example',
				requests,
				pendingLogins: [],
				nextOperationId: () => 'operation',
				onDecide: vi.fn(),
				forcedTier: 'full',
			}),
		);

		// Assert: every one starts while the first is still on its way.
		await vi.waitFor(() => expect(started.toSorted()).toEqual(['provider', 'tool', 'unknown']));
		expect(container.querySelector('[data-sb-approval-card]')).toBeNull();
		await act(async () => {
			release.resolve();
			await vi.dynamicImportSettled();
		});
		// React may hold a reveal for up to 300 ms after it showed the skeleton.
		await vi.waitFor(() =>
			expect(container.querySelectorAll('[data-sb-approval-card]')).toHaveLength(3),
		);
	} finally {
		release.resolve();
		cleanup();
		vi.doUnmock('./provider-tool-request-card');
		vi.doUnmock('./approval-cards');
		vi.doUnmock('./unknown-approval-card');
		vi.resetModules();
	}
});

it('uses one weight for queue filters and tabular UI digits for every zero count', (): void => {
	try {
		render(
			createElement(ApprovalsWorkbenchPanel, {
				organizationId: 'org',
				organizationName: 'Example',
				requests: [],
				pendingLogins: [],
				nextOperationId: () => 'operation',
				onDecide: vi.fn(),
				forcedTier: 'phone',
			}),
		);

		const filters = within(screen.getByRole('group', { name: 'Filter approvals' }));
		const status = filters.getByRole('button', { name: 'Status: Waiting 0' });
		for (const trigger of [
			status,
			filters.getByRole('button', { name: 'Workspace' }),
			filters.getByRole('button', { name: 'Machine' }),
		]) {
			const chip = trigger.closest('[data-filter]');
			expect.soft(chip?.classList).toContain('font-medium');
			expect.soft(chip?.classList).not.toContain('font-semibold');
		}
		const types = within(screen.getByRole('group', { name: 'Approval type' }));
		const pills = ['All', 'Portal', 'Agent', 'Sessions', 'Machines'].map(
			(label: string): HTMLElement => types.getByRole('button', { name: `${label} 0` }),
		);
		for (const control of [status, ...pills]) {
			const count = within(control).getByText('0');
			expect.soft(count.classList).toContain('tabular-nums');
			expect.soft(count.closest('.font-mono')).toBeNull();
		}
	} finally {
		cleanup();
	}
});

it('keeps the session ID with the named machine and labels expiry as remaining time', () => {
	try {
		const { container } = render(
			createElement(ApprovalsWorkbenchPanel, {
				organizationId: 'org',
				organizationName: 'Example',
				requests: [],
				pendingLogins: [],
				nextOperationId: () => 'operation',
				onDecide: vi.fn(),
				viewMode: 'all',
				forcedTier: 'phone',
				sessionActions: {
					requests: [
						{
							kind: 'sessionAction',
							requestId: 'admission',
							workspaceId: 'research',
							workspace: 'Research',
							machineLabel: 'Build host A',
							status: 'waiting',
							expiresLabel: 'Expires in 15h',
							decidedAt: null,
							consumedAt: null,
							subject: {
								kind: 'sessionAdmission',
								harness: 'antigravity',
								agentSessionId: '019a3dce-2000-7000-8000-0000000000b2',
							},
						},
						{
							kind: 'sessionAction',
							requestId: 'full-access',
							workspaceId: 'research',
							workspace: 'Research',
							machineLabel: 'Build host A',
							status: 'waiting',
							expiresLabel: 'Expires in 15h',
							decidedAt: null,
							consumedAt: null,
							subject: {
								kind: 'sessionFullAccess',
								target: {
									kind: 'createSession',
									endpointId: 'synthetic-endpoint',
									operationId: 'synthetic-operation',
									mode: 'fullAccess',
								},
								requestedBySessionId: null,
								note: null,
							},
						},
					],
					busyRequestIds: new Set<string>(),
					onDecide: vi.fn(),
				},
			}),
		);
		const row = container.querySelector('[data-approval-row="admission"]');
		expect(row?.textContent).toContain('Antigravity · …000000b2 · Build host A');
		expect(row?.textContent).toContain('15h left');
		const queue = within(
			container.querySelector<HTMLElement>('[aria-label="Approval queue"]') ?? container,
		);
		expect(queue.getByText('Machine session').classList.contains('font-mono')).toBe(false);
		expect(queue.getByText('…000000b2').classList.contains('font-mono')).toBe(true);
		expect(queue.getByText('…000000b2').classList.contains('shrink-0')).toBe(true);
	} finally {
		cleanup();
	}
});

it('renders shortened UUID requesters on agent approval rows in JetBrains Mono (N1)', () => {
	try {
		const { container } = render(
			createElement(ApprovalsWorkbenchPanel, {
				organizationId: 'org',
				organizationName: 'Example',
				requests: [
					{
						kind: 'providerApproval',
						requestId: 'agent-req',
						sessionId: '019a3dce-2000-7000-8000-0000000000c3',
						status: 'waiting',
						expiresLabel: 'Expires in 5m',
						offer: {
							title: 'Run deploy script',
							options: [{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } }],
						},
					},
				],
				pendingLogins: [],
				nextOperationId: () => 'operation',
				onDecide: vi.fn(),
				viewMode: 'all',
				forcedTier: 'phone',
			}),
		);
		const queue = within(
			container.querySelector<HTMLElement>('[aria-label="Approval queue"]') ?? container,
		);
		expect(queue.getByText('…000000c3').classList.contains('font-mono')).toBe(true);
		expect(queue.getByText('…000000c3').classList.contains('shrink-0')).toBe(true);
	} finally {
		cleanup();
	}
});

it.each([
	['Expires in 15h', '15h left'],
	['Expires in 8m', '8m left'],
	['Expires in 2d', '2d left'],
	['Expires in over 90 days', '>90d left'],
	['Deadline passed', 'Deadline passed'],
	['', ''],
	['   ', ''],
])('labels queue deadline %s as %s', (input, expected) => {
	expect(formatQueueExpiryLabel(input)).toBe(expected);
});
