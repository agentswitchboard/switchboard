// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it } from 'vitest';

import {
	DestructiveConfirmDialog,
	type DestructiveConfirmDialogProps,
} from './destructive-confirm-dialog';

afterEach(cleanup);

function confirmation(
	events: string[],
	overrides: Partial<DestructiveConfirmDialogProps> = {},
): React.ReactElement {
	return createElement(DestructiveConfirmDialog, {
		open: true,
		title: 'Remove device?',
		summary: 'Remove this device.',
		consequences: ['Access ends.'],
		reversibility: 'Enroll again.',
		confirmLabel: 'Remove',
		confirmIcon: createElement('svg'),
		onOpenChange: (open: boolean): void => {
			events.push(open ? 'open' : 'close');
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
