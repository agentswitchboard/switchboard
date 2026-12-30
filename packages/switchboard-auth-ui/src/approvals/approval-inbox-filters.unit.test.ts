// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { ApprovalRequestRecord } from './approval-schema';
import { M2ApprovalsInboxView } from './m2-approvals-inbox-view';

afterEach(cleanup);

it('keeps the status tab names intact with tabular counts', (): void => {
	render(
		createElement(M2ApprovalsInboxView, {
			organizationId: 'org',
			organizationName: 'Example',
			requests: Array.from({ length: 12 }, (_, index: number): ApprovalRequestRecord => ({
				kind: 'unknownApproval',
				rawKind: 'futureRequest',
				requestId: `request-${String(index)}`,
				status: 'declined',
				expiresLabel: 'Deadline passed',
			})),
			nextOperationId: () => 'operation',
			onDecide: vi.fn(),
		}),
	);

	for (const [name, count] of [
		['Waiting (0)', '0'],
		['Decided (12)', '12'],
		['All (12)', '12'],
	] as const) {
		const tab = screen.getByRole('tab', { name });
		expect(tab.textContent).toBe(name);
		const digits = within(tab).getByText(count);
		expect(digits.classList).toContain('tabular-nums');
		expect(digits.closest('.font-mono')).toBeNull();
	}
});
