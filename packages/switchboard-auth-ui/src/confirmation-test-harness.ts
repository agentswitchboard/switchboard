import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, vi } from 'vitest';

export function armWithRapidPresses(button: HTMLElement): void {
	vi.useFakeTimers();
	try {
		fireEvent.click(button);
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('arming');
		expect(button.hasAttribute('aria-busy')).toBe(false);
		expect(button.querySelector('svg')).not.toBeNull();
		expect(button.querySelector('[aria-label="Loading"]')).toBeNull();
		fireEvent.click(button);
		fireEvent.keyDown(button, { key: 'Enter' });
		fireEvent.click(button, { detail: 0 });
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('arming');
		expect(screen.queryByRole('alertdialog')).toBeNull();
		act(() => {
			vi.advanceTimersByTime(180);
		});
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('armed');
	} finally {
		vi.useRealTimers();
	}
}

export async function pressAfterDialogEntrance(button: HTMLElement): Promise<void> {
	await waitFor(() => expect(button.matches(':enabled')).toBe(true));
	fireEvent.click(button);
}
