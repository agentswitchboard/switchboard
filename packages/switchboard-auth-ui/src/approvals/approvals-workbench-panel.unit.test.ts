// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { expect, it, vi } from 'vitest';

import { ApprovalsWorkbenchPanel } from './approvals-workbench-panel';
import type { SessionJoinApprovalRecord } from './session-join-approval-schema';

it('keeps the implicit first receipt in the reader when the next refresh reorders the queue', () => {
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
