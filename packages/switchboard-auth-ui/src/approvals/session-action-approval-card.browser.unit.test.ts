import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { SessionActionApprovalCard } from './session-action-approval-card';

it.each([
	['armed-confirm', 'Confirm', 'check'],
	['armed-passkey', 'Confirm with passkey', 'key-round'],
] as const)(
	'arms %s instantly and accepts one keyboard confirmation',
	async (stepUpMode, armedLabel, icon) => {
		const container = document.body.appendChild(document.createElement('div'));
		const root = createRoot(container);
		const onDecide = vi.fn();
		try {
			flushSync(() =>
				root.render(
					createElement(SessionActionApprovalCard, {
						request: {
							kind: 'sessionAction',
							requestId: 'request',
							status: 'waiting',
							subject: { kind: 'sessionAdmission', harness: 'codex', agentSessionId: 'example' },
							workspace: 'Research',
							workspaceId: 'research',
							machineLabel: 'Laptop',
							expiresLabel: '9m',
							decidedAt: null,
							consumedAt: null,
						},
						stepUpMode,
						onDecide,
					}),
				),
			);
			const button = page.getByRole('button', { name: 'Approve admission' }).element();
			if (!(button instanceof HTMLButtonElement)) throw new Error('Missing approval');
			button.focus();
			flushSync(() => button.click());
			flushSync(() => button.click());
			expect(button.dataset.sbConfirmPhase).toBe('arming');
			expect(button.textContent).toBe(armedLabel);
			expect(button.hasAttribute('aria-busy')).toBe(false);
			expect(button.querySelector('.lucide-' + icon)).not.toBeNull();
			expect(button.querySelector('[aria-label="Loading"]')).toBeNull();
			await expect.poll(() => button.dataset.sbConfirmPhase).toBe('armed');
			expect(onDecide).not.toHaveBeenCalled();
			await userEvent.keyboard('{Enter}');
			expect(onDecide).toHaveBeenCalledExactlyOnceWith('request', 'approve');
		} finally {
			root.unmount();
			container.remove();
		}
	},
);
