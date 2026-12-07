// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	ConfirmedDestructiveButton,
	type ConfirmedDestructiveButtonProps,
} from './confirmed-destructive-button';

afterEach((): void => {
	cleanup();
});

function renderConfirmButton(overrides: Partial<ConfirmedDestructiveButtonProps> = {}): {
	readonly onConfirm: ReturnType<typeof vi.fn>;
	readonly rerenderWith: (next: Partial<ConfirmedDestructiveButtonProps>) => void;
} {
	const onConfirm = vi.fn();
	const buildElement = (next: Partial<ConfirmedDestructiveButtonProps>): ReactElement =>
		createElement(
			'div',
			null,
			createElement(ConfirmedDestructiveButton, {
				label: 'Remove',
				armedLabel: 'Confirm remove',
				dialogTitle: 'Remove passkey "Laptop"?',
				dialogDescription: 'You will no longer be able to sign in with this passkey.',
				dialogDetails: createElement('p', null, 'This is your only passkey.'),
				dialogConfirmLabel: 'Remove passkey',
				onConfirm,
				...overrides,
				...next,
			}),
			createElement('button', { type: 'button' }, 'Elsewhere'),
		);
	const view = render(buildElement({}));
	return {
		onConfirm,
		rerenderWith(next): void {
			view.rerender(buildElement(next));
		},
	};
}

function confirmButton(): HTMLElement {
	const button = document.querySelector('[data-sb-confirm-phase]');
	if (!(button instanceof HTMLElement)) {
		throw new Error('ConfirmedDestructiveButton trigger is not rendered');
	}
	return button;
}

describe('ConfirmedDestructiveButton two-stage confirmation', () => {
	it('arms on the first press without opening the dialog or confirming', () => {
		const { onConfirm } = renderConfirmButton();

		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('armed');
		expect(screen.getByRole('button', { name: 'Confirm remove' })).toBeTruthy();
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it('opens the repercussions dialog on the second press and confirms only from the dialog action', () => {
		const { onConfirm } = renderConfirmButton();

		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
		fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));

		const dialog = screen.getByRole('alertdialog');
		expect(dialog.textContent).toContain('Remove passkey "Laptop"?');
		expect(dialog.textContent).toContain('You will no longer be able to sign in');
		expect(dialog.textContent).toContain('This is your only passkey.');
		expect(onConfirm).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Remove passkey' }));
		expect(onConfirm).toHaveBeenCalledOnce();
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
	});

	it('confirms exactly once when the dialog action is pressed twice before the dialog closes', () => {
		const { onConfirm } = renderConfirmButton();
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
		fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
		const confirmAction = within(screen.getByRole('alertdialog')).getByRole('button', {
			name: 'Remove passkey',
		});

		// Both presses land before React re-renders (the dialog is still mounted, as during its
		// exit transition), so only a synchronous guard can stop the second confirm.
		act((): void => {
			confirmAction.click();
			confirmAction.click();
		});

		expect(onConfirm).toHaveBeenCalledOnce();
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');

		// Re-opening the dialog allows exactly one more confirm.
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
		fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
		fireEvent.click(
			within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove passkey' }),
		);
		expect(onConfirm).toHaveBeenCalledTimes(2);
	});

	it('cancelling the dialog returns to idle without confirming', () => {
		const { onConfirm } = renderConfirmButton();

		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
		fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

		expect(onConfirm).not.toHaveBeenCalled();
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
	});

	it('disarms on an outside pointer press', () => {
		renderConfirmButton();
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

		fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));

		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
		expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
	});

	it('stays armed on a pointer press on the button itself', () => {
		renderConfirmButton();
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

		fireEvent.pointerDown(confirmButton());

		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('armed');
	});

	it('disarms on Escape', () => {
		renderConfirmButton();
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

		const bubbledEscape = vi.fn();
		document.addEventListener('keydown', bubbledEscape);
		try {
			fireEvent.keyDown(document.body, { key: 'Escape' });
		} finally {
			document.removeEventListener('keydown', bubbledEscape);
		}

		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
		expect(bubbledEscape).not.toHaveBeenCalled();
	});

	it('disarms when focus leaves the button', () => {
		renderConfirmButton();
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

		fireEvent.blur(confirmButton(), {
			relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }),
		});

		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
	});

	it('disarms when the action becomes disabled', () => {
		const { rerenderWith } = renderConfirmButton();
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

		rerenderWith({ disabled: true });
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');

		rerenderWith({ disabled: false });
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
	});

	it('closes the open dialog and never confirms when the action becomes disabled', async () => {
		const { onConfirm, rerenderWith } = renderConfirmButton();
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
		fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
		const confirmAction = within(screen.getByRole('alertdialog')).getByRole('button', {
			name: 'Remove passkey',
		});

		rerenderWith({ disabled: true });
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');

		// A press on the still-referenced final action (as during the exit transition) is ignored.
		act((): void => {
			confirmAction.click();
		});
		expect(onConfirm).not.toHaveBeenCalled();
		await waitFor((): void => {
			expect(screen.queryByRole('alertdialog')).toBeNull();
		});

		// Re-enabling does not resurrect the dialog.
		rerenderWith({ disabled: false });
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it('renders icon-only at rest with the label as accessible name and expands to text when armed', () => {
		renderConfirmButton({ iconOnly: true });

		const resting = screen.getByRole('button', { name: 'Remove' });
		expect(resting.getAttribute('aria-label')).toBe('Remove');
		expect(resting.textContent).toBe('');

		fireEvent.click(resting);

		const armed = screen.getByRole('button', { name: 'Confirm remove' });
		expect(armed.hasAttribute('aria-label')).toBe(false);
		expect(armed.textContent).toBe('Confirm remove');
	});
});
