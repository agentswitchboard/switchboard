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

describe('ToastRegion action contract and timer pause/resume', () => {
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

	it('renders ToastAction button, invokes onClick, and dismisses the toast on click', () => {
		const onUndo = vi.fn();
		render(createElement(ToastRegion));

		act((): void => {
			toast.success('Workspace archived', {
				action: {
					label: 'Undo',
					onClick: onUndo,
				},
			});
		});

		const actionButton = screen.getByRole('button', { name: 'Undo' });
		expect(actionButton).toBeTruthy();
		fireEvent.click(actionButton);

		expect(onUndo).toHaveBeenCalledOnce();
		expect(screen.queryByText('Workspace archived')).toBeNull();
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

	it('pauses auto-dismiss while focus stays within the toast and resumes on blur outside', () => {
		render(createElement(ToastRegion));

		act((): void => {
			toast.success('Passkey renamed', {
				durationMs: 5000,
				action: {
					label: 'View',
					onClick: vi.fn(),
				},
			});
		});

		const actionButton = screen.getByRole('button', { name: 'View' });
		const dismissButton = screen.getByRole('button', { name: 'Dismiss notification' });

		// Consume 1500ms (3500ms remaining).
		act((): void => {
			vi.advanceTimersByTime(1500);
		});
		expect(screen.getByText('Passkey renamed')).toBeTruthy();

		// Focus action button inside toast -> pauses countdown.
		fireEvent.focus(actionButton);
		act((): void => {
			vi.advanceTimersByTime(10000);
		});
		expect(screen.getByText('Passkey renamed')).toBeTruthy();

		// Moving focus to the dismiss button inside the same toast keeps it paused.
		fireEvent.blur(actionButton, { relatedTarget: dismissButton });
		fireEvent.focus(dismissButton);
		act((): void => {
			vi.advanceTimersByTime(10000);
		});
		expect(screen.getByText('Passkey renamed')).toBeTruthy();

		// Blurring outside the toast resumes for the remaining 3500ms.
		fireEvent.blur(dismissButton, { relatedTarget: document.body });
		act((): void => {
			vi.advanceTimersByTime(3499);
		});
		expect(screen.getByText('Passkey renamed')).toBeTruthy();

		act((): void => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByText('Passkey renamed')).toBeNull();
	});

	it('stays paused when both hovered and focused until both pointer and focus leave', () => {
		render(createElement(ToastRegion));

		act((): void => {
			toast.error('Could not save', {
				durationMs: 3000,
				action: {
					label: 'Retry',
					onClick: vi.fn(),
				},
			});
		});

		const toastElement = screen.getByRole('alert');
		const actionButton = screen.getByRole('button', { name: 'Retry' });

		act((): void => {
			vi.advanceTimersByTime(1000);
		});
		fireEvent.mouseEnter(toastElement);
		fireEvent.focus(actionButton);

		// Leaving with mouse while still focused must keep timer paused.
		fireEvent.mouseLeave(toastElement);
		act((): void => {
			vi.advanceTimersByTime(10000);
		});
		expect(screen.getByText('Could not save')).toBeTruthy();

		// Blurring outside resumes remaining 2000ms.
		fireEvent.blur(actionButton, { relatedTarget: document.body });
		act((): void => {
			vi.advanceTimersByTime(1999);
		});
		expect(screen.getByText('Could not save')).toBeTruthy();

		act((): void => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByText('Could not save')).toBeNull();
	});
});
