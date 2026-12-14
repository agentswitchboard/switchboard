// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearToasts, toast, ToastRegion } from './toast';

beforeEach((): void => {
	vi.useFakeTimers();
});

afterEach((): void => {
	clearToasts();
	cleanup();
	vi.useRealTimers();
});

describe('ToastRegion action contract, focus restoration, and timer pause/resume', () => {
	it('cancels all outstanding dismissal timers on unmount', (): void => {
		const { unmount } = render(createElement(ToastRegion));
		act((): void => {
			toast.info('Saving');
			toast.success('Saved');
		});
		expect(vi.getTimerCount()).toBe(2);

		unmount();

		expect(vi.getTimerCount()).toBe(0);
	});

	it('keeps 1-arg toast calls compatible and auto-dismisses after 4000ms without injecting style tags', () => {
		render(createElement(ToastRegion));

		act((): void => {
			toast('Copied ID');
			toast.success('Workspace created');
			toast.error('Revocation failed');
			toast.info('Refreshing state');
		});

		expect(screen.getByText('Copied ID')).toBeTruthy();
		expect(screen.getByText('Workspace created')).toBeTruthy();
		expect(screen.getByText('Revocation failed')).toBeTruthy();
		expect(screen.getByText('Refreshing state')).toBeTruthy();
		expect(document.querySelectorAll('style').length).toBe(0);

		act((): void => {
			vi.advanceTimersByTime(3999);
		});
		expect(screen.getByText('Workspace created')).toBeTruthy();

		act((): void => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByText('Workspace created')).toBeNull();
		expect(screen.queryByText('Copied ID')).toBeNull();
	});

	it('restores focus to the prior non-toast control when activating a focused ToastAction whose callback does not move focus', () => {
		const onUndo = vi.fn();
		render(
			createElement(
				'div',
				null,
				createElement('button', { type: 'button' }, 'Archive workspace'),
				createElement(ToastRegion),
			),
		);

		const triggerButton = screen.getByRole('button', { name: 'Archive workspace' });
		triggerButton.focus();
		expect(document.activeElement).toBe(triggerButton);

		act((): void => {
			toast.success('Workspace archived', {
				action: {
					label: 'Undo',
					onClick: onUndo,
				},
			});
		});

		const actionButton = screen.getByRole('button', { name: 'Undo' });
		actionButton.focus();
		expect(document.activeElement).toBe(actionButton);

		// Activate the focused button (mirrors keyboard Enter/Space activation while focus stays on actionButton).
		fireEvent.click(actionButton);

		expect(onUndo).toHaveBeenCalledOnce();
		expect(screen.queryByText('Workspace archived')).toBeNull();
		expect(document.activeElement).toBe(triggerButton);
		expect(document.activeElement).not.toBe(document.body);
	});

	it('falls back to the ToastRegion landmark when the prior non-toast control becomes disabled before action activation', () => {
		const onUndo = vi.fn();
		render(
			createElement(
				'div',
				null,
				createElement('button', { type: 'button' }, 'Archive workspace'),
				createElement(ToastRegion),
			),
		);

		const triggerButton = screen.getByRole('button', { name: 'Archive workspace' });
		expect(triggerButton instanceof HTMLButtonElement).toBe(true);
		triggerButton.focus();
		expect(document.activeElement).toBe(triggerButton);

		act((): void => {
			toast.success('Workspace archived', {
				action: {
					label: 'Undo',
					onClick: onUndo,
				},
			});
		});

		const actionButton = screen.getByRole('button', { name: 'Undo' });
		actionButton.focus();
		expect(document.activeElement).toBe(actionButton);

		// Simulate the origin button becoming disabled while the toast is open.
		if (triggerButton instanceof HTMLButtonElement) {
			triggerButton.disabled = true;
		}

		fireEvent.click(actionButton);

		expect(onUndo).toHaveBeenCalledOnce();
		expect(screen.queryByText('Workspace archived')).toBeNull();
		const toastRegion = document.querySelector('[data-slot="toast-region"]');
		expect(toastRegion).not.toBeNull();
		expect(document.activeElement).toBe(toastRegion);
		expect(document.activeElement).not.toBe(document.body);
	});

	it('preserves focus on a target control when ToastAction onClick moves focus there', () => {
		render(
			createElement(
				'div',
				null,
				createElement('button', { type: 'button' }, 'Create workspace'),
				createElement('input', { type: 'text', 'aria-label': 'Workspace filter' }),
				createElement(ToastRegion),
			),
		);

		const triggerButton = screen.getByRole('button', { name: 'Create workspace' });
		const targetInput = screen.getByLabelText('Workspace filter');
		triggerButton.focus();

		const onView = vi.fn((): void => {
			targetInput.focus();
		});

		act((): void => {
			toast.success('Workspace created', {
				action: {
					label: 'View',
					onClick: onView,
				},
			});
		});

		const actionButton = screen.getByRole('button', { name: 'View' });
		actionButton.focus();
		expect(document.activeElement).toBe(actionButton);

		fireEvent.click(actionButton);

		expect(onView).toHaveBeenCalledOnce();
		expect(screen.queryByText('Workspace created')).toBeNull();
		expect(document.activeElement).toBe(targetInput);
	});

	it('restores focus to a remaining toast button or prior non-toast control when dismissing a focused toast', () => {
		render(
			createElement(
				'div',
				null,
				createElement('button', { type: 'button' }, 'Refresh list'),
				createElement(ToastRegion),
			),
		);

		const triggerButton = screen.getByRole('button', { name: 'Refresh list' });
		triggerButton.focus();

		act((): void => {
			toast.info('First notice');
			toast.info('Second notice', {
				action: {
					label: 'Inspect',
					onClick: vi.fn(),
				},
			});
		});

		const dismissButtons = screen.getAllByRole('button', { name: 'Dismiss notification' });
		const firstDismiss = dismissButtons[0];
		if (firstDismiss === undefined) {
			throw new Error('Expected first dismiss button to be rendered');
		}
		firstDismiss.focus();
		expect(document.activeElement).toBe(firstDismiss);

		fireEvent.click(firstDismiss);
		expect(screen.queryByText('First notice')).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Inspect' }));

		// Dismissing the last focused toast returns focus to the prior non-toast control.
		const lastDismiss = screen.getByRole('button', { name: 'Dismiss notification' });
		lastDismiss.focus();
		fireEvent.click(lastDismiss);
		expect(screen.queryByText('Second notice')).toBeNull();
		expect(document.activeElement).toBe(triggerButton);
	});

	it('pauses auto-dismiss on mouse hover and resumes for the exact remaining duration on leave', () => {
		render(createElement(ToastRegion));

		act((): void => {
			toast.info('Workspace created', {
				action: {
					label: 'View',
					onClick: vi.fn(),
				},
			});
		});

		const toastElement = screen.getByRole('status');

		// Advance 2000ms of the default 6000ms actionable toast duration (4000ms remaining).
		act((): void => {
			vi.advanceTimersByTime(2000);
		});
		expect(screen.getByText('Workspace created')).toBeTruthy();

		// Hover pauses countdown indefinitely.
		fireEvent.mouseEnter(toastElement);
		act((): void => {
			vi.advanceTimersByTime(15000);
		});
		expect(screen.getByText('Workspace created')).toBeTruthy();

		// Leaving resumes countdown for the remaining 4000ms.
		fireEvent.mouseLeave(toastElement);
		act((): void => {
			vi.advanceTimersByTime(3999);
		});
		expect(screen.getByText('Workspace created')).toBeTruthy();

		act((): void => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByText('Workspace created')).toBeNull();
	});

	it('pauses auto-dismiss across real focus transfer between controls inside the toast without resetting elapsed time', () => {
		render(
			createElement(
				'div',
				null,
				createElement('button', { type: 'button' }, 'Outside control'),
				createElement(ToastRegion),
			),
		);

		act((): void => {
			toast.success('Passkey renamed', {
				durationMs: 5000,
				action: {
					label: 'View',
					onClick: vi.fn(),
				},
			});
		});

		const outsideButton = screen.getByRole('button', { name: 'Outside control' });
		const actionButton = screen.getByRole('button', { name: 'View' });
		const dismissButton = screen.getByRole('button', { name: 'Dismiss notification' });

		// Consume 1500ms (3500ms remaining).
		act((): void => {
			vi.advanceTimersByTime(1500);
		});
		expect(screen.getByText('Passkey renamed')).toBeTruthy();

		// Real DOM focus onto action button inside toast -> pauses countdown.
		actionButton.focus();
		act((): void => {
			vi.advanceTimersByTime(10000);
		});
		expect(screen.getByText('Passkey renamed')).toBeTruthy();

		// Real DOM focus transfer to the dismiss button inside the same toast stays paused and does not reset elapsed time.
		dismissButton.focus();
		act((): void => {
			vi.advanceTimersByTime(10000);
		});
		expect(screen.getByText('Passkey renamed')).toBeTruthy();

		// Real DOM focus transfer outside the toast resumes for the exact remaining 3500ms.
		outsideButton.focus();
		act((): void => {
			vi.advanceTimersByTime(3499);
		});
		expect(screen.getByText('Passkey renamed')).toBeTruthy();

		act((): void => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByText('Passkey renamed')).toBeNull();
	});

	it('stays paused when hovered and focused in mouseleave-first order until focus also leaves', () => {
		render(
			createElement(
				'div',
				null,
				createElement('button', { type: 'button' }, 'Outside control'),
				createElement(ToastRegion),
			),
		);

		act((): void => {
			toast.error('Could not save', {
				durationMs: 3000,
				action: {
					label: 'Retry',
					onClick: vi.fn(),
				},
			});
		});

		const outsideButton = screen.getByRole('button', { name: 'Outside control' });
		const toastElement = screen.getByRole('alert');
		const actionButton = screen.getByRole('button', { name: 'Retry' });

		act((): void => {
			vi.advanceTimersByTime(1000);
		});
		fireEvent.mouseEnter(toastElement);
		actionButton.focus();

		// Leaving with mouse while still focused keeps timer paused.
		fireEvent.mouseLeave(toastElement);
		act((): void => {
			vi.advanceTimersByTime(10000);
		});
		expect(screen.getByText('Could not save')).toBeTruthy();

		// Blurring outside resumes remaining 2000ms.
		outsideButton.focus();
		act((): void => {
			vi.advanceTimersByTime(1999);
		});
		expect(screen.getByText('Could not save')).toBeTruthy();

		act((): void => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByText('Could not save')).toBeNull();
	});

	it('stays paused when hovered and focused in blur-first order until pointer also leaves', () => {
		render(
			createElement(
				'div',
				null,
				createElement('button', { type: 'button' }, 'Outside control'),
				createElement(ToastRegion),
			),
		);

		act((): void => {
			toast.error('Sync delayed', {
				durationMs: 3000,
				action: {
					label: 'Retry',
					onClick: vi.fn(),
				},
			});
		});

		const outsideButton = screen.getByRole('button', { name: 'Outside control' });
		const toastElement = screen.getByRole('alert');
		const actionButton = screen.getByRole('button', { name: 'Retry' });

		act((): void => {
			vi.advanceTimersByTime(1000);
		});
		actionButton.focus();
		fireEvent.mouseEnter(toastElement);

		// Blurring outside while pointer still hovers keeps timer paused.
		outsideButton.focus();
		act((): void => {
			vi.advanceTimersByTime(10000);
		});
		expect(screen.getByText('Sync delayed')).toBeTruthy();

		// Pointer leaving resumes remaining 2000ms.
		fireEvent.mouseLeave(toastElement);
		act((): void => {
			vi.advanceTimersByTime(1999);
		});
		expect(screen.getByText('Sync delayed')).toBeTruthy();

		act((): void => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByText('Sync delayed')).toBeNull();
	});
});
