// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { ApprovalsInboxView, type ApprovalsInboxViewProps } from './approvals-inbox-view';
import { createInitialPrototypeState } from './prototype-state';

function findButton(element: ParentNode, label: string): HTMLButtonElement {
	const button = [...element.querySelectorAll('button')].find((candidate) =>
		candidate.textContent?.includes(label),
	);
	if (button === undefined) throw new Error(`Expected button with label ${label}`);
	return button;
}

it.each([false, true])(
	'confirms a session approval and keeps its 30s Waiting grace period (pausing: %s)',
	(pause) => {
		const container = document.createElement('div');
		document.body.append(container);
		const root = createRoot(container);
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		try {
			const state = createInitialPrototypeState();
			const props: ApprovalsInboxViewProps = {
				state,
				filterQuery: '',
				onConnectMac: vi.fn(),
				onOpenFactorSetup: vi.fn(),
				onSelectApprovalOption: vi.fn(),
				onSubmitQuestion: vi.fn(),
				onDeclineQuestion: vi.fn(),
				onAbortQuestion: vi.fn(),
				onDecideSessionJoin: vi.fn((requestId, status): void => {
					expect(requestId).toBe(state.sessionJoinApproval.requestId);
					root.render(
						createElement(ApprovalsInboxView, {
							...props,
							state: {
								...state,
								sessionJoinApproval: { ...state.sessionJoinApproval, status },
								sessionJoinDecidedAt: '2026-12-07T12:12:00.000Z',
							},
						}),
					);
				}),
				onToggleDeviceWorkspace: vi.fn(),
				onDecideDevice: vi.fn(),
			};
			act(() => {
				root.render(createElement(ApprovalsInboxView, props));
			});
			const cardSelector = '[data-sb-approval-kind="sessionJoin"]';
			const card = container.querySelector(cardSelector);
			if (card === null) throw new Error('Expected the waiting session approval');
			const waitingTab = findButton(container, 'Waiting (4)');
			expect(waitingTab.getAttribute('aria-selected')).toBe('true');
			expect(card.textContent).toContain('Expires in 12m');
			const metadata = card.querySelector('dl');
			act(() => {
				findButton(card, 'Approve join').click();
			});
			expect(container.querySelector(cardSelector)).toBe(card);
			expect(card.querySelector('dl')).toBe(metadata);
			const details = findButton(card, 'Hide');
			expect(details.textContent).toContain('Approved');
			expect(details.getAttribute('aria-expanded')).toBe('true');
			expect(card.querySelector('[data-confirm-state="confirmed"]')?.textContent).toBe('Approved');
			expect(card.querySelector('time')?.dateTime).toBe('2026-12-07T12:12:00.000Z');
			const detailsId = details.getAttribute('aria-controls') ?? '';
			const panel = document.getElementById(detailsId);
			expect(panel?.getAttribute('aria-hidden')).toBe('false');
			act(() => {
				vi.advanceTimersByTime(350);
			});
			expect(details.getAttribute('aria-expanded')).toBe('false');
			expect(panel?.getAttribute('aria-hidden')).toBe('true');
			act(() => {
				vi.advanceTimersByTime(29_649);
			});
			expect(card.textContent).not.toMatch(/Expires in|Approve join|Decline/u);
			expect(container.querySelector(cardSelector)).toBe(card);
			if (pause) {
				act(() => {
					details.click();
				});
				expect(details.getAttribute('aria-expanded')).toBe('true');
				expect(panel?.getAttribute('aria-hidden')).toBe('false');
				expect(panel?.textContent).toContain('Decision receipt');
				expect(panel?.querySelectorAll('dt')).toHaveLength(4);
				act(() => {
					vi.advanceTimersByTime(30_000);
				});
				expect(container.querySelector(cardSelector)).toBe(card);
				act(() => {
					findButton(card, 'Hide').click();
				});
				expect(details.getAttribute('aria-expanded')).toBe('false');
				expect(container.querySelector(cardSelector)).toBe(card);
			}
			act(() => {
				vi.advanceTimersByTime(1);
			});
			expect(container.querySelector(cardSelector)).toBeNull();
			expect(waitingTab.textContent).toBe('Waiting (3)');
			act(() => {
				findButton(container, 'Decided (2)').click();
			});
			expect(container.querySelector(cardSelector)?.getAttribute('data-sb-approval-status')).toBe(
				'approved',
			);
		} finally {
			act(() => {
				root.unmount();
			});
			container.remove();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	},
);
