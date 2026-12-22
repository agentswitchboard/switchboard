// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import {
	DestructiveConfirmDialog,
	type DestructiveConfirmDialogProps,
} from './destructive-confirm-dialog';

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

it('ignores taps for 150 ms on every opening without consuming the deliberate confirmation', () => {
	vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
	const events: string[] = [];
	const show = (open: boolean): React.ReactElement =>
		confirmation(events, { open, openGuardMs: undefined });
	const view = render(show(true));
	for (let opening = 0; opening < 2; opening += 1) {
		if (opening > 0) {
			view.rerender(show(false));
			view.rerender(show(true));
		}
		expect(removeButton().hasAttribute('disabled')).toBe(true);
		act(() => {
			vi.advanceTimersByTime(149);
		});
		expect(removeButton().hasAttribute('disabled')).toBe(true);
		fireEvent.click(removeButton());
		expect(events).toEqual([]);
		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(removeButton().hasAttribute('disabled')).toBe(false);
		fireEvent.click(removeButton());
		expect(events.splice(0)).toEqual(['close', 'confirm']);
	}
});

function confirmation(
	events: string[],
	overrides: Partial<DestructiveConfirmDialogProps> = {},
): React.ReactElement {
	return createElement(DestructiveConfirmDialog, {
		open: true,
		openGuardMs: 0,
		title: 'Remove device?',
		summary: 'Remove this device.',
		consequences: ['Access ends.'],
		reversibility: 'Enroll again.',
		confirmLabel: 'Remove',
		confirmIcon: createElement('svg'),
		onOpenChange: (open: boolean): void => {
			events.push(open ? 'open' : 'close');
		},
		onCancel: (): void => {
			events.push('cancel');
		},
		onConfirm: (): void => {
			events.push('confirm');
		},
		...overrides,
	});
}

function removeButton(): HTMLElement {
	return screen.getByRole('button', { name: 'Remove' });
}

it('closes before confirming once for two clicks before unmount', (): void => {
	const events: string[] = [];
	render(confirmation(events));
	const button = removeButton();
	act((): void => {
		button.click();
		button.click();
	});
	expect(events).toEqual(['close', 'confirm']);
});

it('stays consumed while the parent keeps it open and resets on reopening', (): void => {
	const events: string[] = [];
	const { rerender } = render(confirmation(events));
	act((): void => removeButton().click());
	rerender(confirmation(events));
	act((): void => removeButton().click());
	expect(events).toEqual(['close', 'confirm']);
	rerender(confirmation(events, { open: false }));
	rerender(confirmation(events));
	act((): void => removeButton().click());
	expect(events).toEqual(['close', 'confirm', 'close', 'confirm']);
});

it('shows consequences and blocks confirmation even for an empty notice', (): void => {
	const events: string[] = [];
	const { rerender } = render(
		confirmation(events, { severity: 'warning', blockedNotice: 'Unavailable' }),
	);
	expect(
		screen.getByText('Access ends.').closest('[data-slot="confirm-consequences"]'),
	).not.toBeNull();
	expect(screen.getByText('Enroll again.').dataset.slot).toBe('confirm-reversibility');
	expect(screen.getByRole('alert').textContent).toBe('Unavailable');
	expect(removeButton().classList).toContain('bg-warning-solid');
	for (const props of [
		{ blockedNotice: 'Unavailable' },
		{ blockedNotice: '' },
		{ disabled: true },
	]) {
		rerender(confirmation(events, props));
		expect(removeButton().hasAttribute('disabled')).toBe(true);
		act((): void => removeButton().click());
	}
	expect(events).toEqual([]);
});

it.each(['Cancel', 'Escape'])('reports %s only as dismissal', (method: string): void => {
	const events: string[] = [];
	render(confirmation(events));
	if (method === 'Cancel') fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	else fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
	expect(events).toEqual(['cancel', 'close']);
});
it('explains a blocked target and disables confirmation', (): void => {
	const events: string[] = [];
	render(
		confirmation(events, { blockedNotice: { title: 'Blocked', description: 'Missing device' } }),
	);
	expect(screen.getByText('Blocked').dataset.slot).toBe('alert-title');
	expect(screen.getByText('Missing device').dataset.slot).toBe('alert-description');
	expect(screen.getByRole('alert').querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
	expect(removeButton().hasAttribute('disabled')).toBe(true);
	fireEvent.click(removeButton());
	expect(events).toEqual([]);
});
