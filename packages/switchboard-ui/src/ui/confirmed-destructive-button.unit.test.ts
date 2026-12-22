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
	vi.useRealTimers();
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
				dialogConsequences: ['Access ends.'] as const,
				dialogReversibility: 'Register again.',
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

function openConfirmation(): void {
	armButton();
	vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
	fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
}

function afterEntrance(press: () => void): void {
	act(() => {
		vi.advanceTimersByTime(150);
	});
	act(press);
	vi.useRealTimers();
}

function confirmButton(): HTMLElement {
	const button = document.querySelector('[data-sb-confirm-phase]');
	if (!(button instanceof HTMLElement)) {
		throw new Error('ConfirmedDestructiveButton trigger is not rendered');
	}
	return button;
}

function armButton(trigger: HTMLElement = screen.getByRole('button', { name: 'Remove' })): void {
	vi.useFakeTimers();
	try {
		fireEvent.click(trigger);
		act(() => {
			vi.advanceTimersByTime(180);
		});
	} finally {
		vi.useRealTimers();
	}
}

describe('ConfirmedDestructiveButton two-stage confirmation', () => {
	it('ignores early clicks and shows the warning icon before opening the dialog', () => {
		vi.useFakeTimers();
		try {
			const { onConfirm } = renderConfirmButton();
			const trigger = screen.getByRole('button', { name: 'Remove' });
			fireEvent.click(trigger);

			expect(trigger.getAttribute('data-sb-confirm-phase')).toBe('arming');
			expect(trigger.hasAttribute('aria-busy')).toBe(false);
			expect(trigger.textContent).toBe('Confirm remove');
			expect(screen.getByRole('button', { name: 'Remove' })).toBe(trigger);
			expect(screen.queryByRole('button', { name: 'Confirm remove' })).toBeNull();
			expect(trigger.querySelector('svg')).not.toBeNull();
			expect(trigger.querySelector('svg[aria-label="Loading"]')).toBeNull();

			act(() => {
				vi.advanceTimersByTime(179);
			});
			fireEvent.click(trigger);
			expect(trigger.getAttribute('data-sb-confirm-phase')).toBe('arming');
			expect(screen.queryByRole('alertdialog')).toBeNull();

			act(() => {
				vi.advanceTimersByTime(1);
			});
			const armed = screen.getByRole('button', { name: 'Confirm remove' });
			expect(armed.getAttribute('data-sb-confirm-phase')).toBe('armed');
			expect(armed.hasAttribute('aria-busy')).toBe(false);
			expect(armed.querySelector('svg.lucide-triangle-alert[aria-hidden="true"]')).not.toBeNull();

			fireEvent.click(armed);
			expect(screen.getByRole('alertdialog')).toBeTruthy();
			expect(onConfirm).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it.each(['Escape', 'outside pointer down', 'blur', 'disabled'] as const)(
		'cancels pending arming on %s',
		(cancelBy) => {
			vi.useFakeTimers();
			try {
				const { rerenderWith } = renderConfirmButton();
				const trigger = confirmButton();
				fireEvent.click(trigger);
				expect(trigger.getAttribute('data-sb-confirm-phase')).toBe('arming');

				switch (cancelBy) {
					case 'Escape':
						fireEvent.keyDown(trigger, { key: 'Escape' });
						break;
					case 'outside pointer down':
						fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
						break;
					case 'blur':
						fireEvent.blur(trigger, {
							relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }),
						});
						break;
					case 'disabled':
						rerenderWith({ disabled: true });
						rerenderWith({ disabled: false });
						break;
				}

				expect(trigger.getAttribute('data-sb-confirm-phase')).toBe('idle');
				expect(vi.getTimerCount()).toBe(0);
				act(() => {
					vi.advanceTimersByTime(180);
				});
				expect(trigger.getAttribute('data-sb-confirm-phase')).toBe('idle');
				expect(screen.queryByRole('alertdialog')).toBeNull();
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it('clears the arming timer when unmounted', () => {
		vi.useFakeTimers();
		try {
			renderConfirmButton();
			fireEvent.click(confirmButton());
			expect(vi.getTimerCount()).toBe(1);

			cleanup();

			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('arms immediately when the delay is zero and uses the supplied armed icon', () => {
		renderConfirmButton({
			armDelayMs: 0,
			armedIcon: createElement('svg', { 'data-testid': 'custom-armed-icon' }),
		});

		fireEvent.click(confirmButton());

		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('armed');
		expect(within(confirmButton()).getByTestId('custom-armed-icon')).toBeTruthy();
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('arms on the first press without opening the dialog or confirming', () => {
		const { onConfirm } = renderConfirmButton();

		armButton();

		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('armed');
		expect(screen.getByRole('button', { name: 'Confirm remove' })).toBeTruthy();
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it('opens the repercussions dialog on the second press and confirms only from the dialog action', () => {
		const { onConfirm } = renderConfirmButton();

		openConfirmation();

		const dialog = screen.getByRole('alertdialog');
		expect(dialog.textContent).toContain('Remove passkey "Laptop"?');
		expect(dialog.textContent).toContain('You will no longer be able to sign in');
		expect(dialog.textContent).toContain('This is your only passkey.');
		expect(onConfirm).not.toHaveBeenCalled();

		const action = screen.getByRole('button', { name: 'Remove passkey' });
		fireEvent.click(action);
		expect(onConfirm).not.toHaveBeenCalled();
		afterEntrance(() => action.click());
		expect(onConfirm).toHaveBeenCalledOnce();
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
	});

	it('confirms exactly once when the dialog action is pressed twice before the dialog closes', () => {
		const { onConfirm } = renderConfirmButton();
		openConfirmation();
		const confirmAction = within(screen.getByRole('alertdialog')).getByRole('button', {
			name: 'Remove passkey',
		});

		// Both presses land before React re-renders (the dialog is still mounted, as during its
		// exit transition), so only a synchronous guard can stop the second confirm.
		afterEntrance((): void => {
			confirmAction.click();
			confirmAction.click();
		});

		expect(onConfirm).toHaveBeenCalledOnce();
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');

		// Re-opening the dialog allows exactly one more confirm.
		openConfirmation();
		afterEntrance(() =>
			within(screen.getByRole('alertdialog'))
				.getByRole('button', { name: 'Remove passkey' })
				.click(),
		);
		expect(onConfirm).toHaveBeenCalledTimes(2);
	});

	it('cancelling the dialog returns to idle without confirming', () => {
		const { onConfirm } = renderConfirmButton();

		armButton();
		fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

		expect(onConfirm).not.toHaveBeenCalled();
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
	});

	it('disarms on an outside pointer press', () => {
		renderConfirmButton();
		armButton();

		fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));

		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
		expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
	});

	it('stays armed on a pointer press on the button itself', () => {
		renderConfirmButton();
		armButton();

		fireEvent.pointerDown(confirmButton());

		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('armed');
	});

	it('disarms on Escape', () => {
		renderConfirmButton();
		armButton();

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
		armButton();

		fireEvent.blur(confirmButton(), {
			relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }),
		});

		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
	});

	it('disarms when the action becomes disabled', () => {
		const { rerenderWith } = renderConfirmButton();
		armButton();

		rerenderWith({ disabled: true });
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');

		rerenderWith({ disabled: false });
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
	});

	it('closes the open dialog and never confirms when the action becomes disabled', async () => {
		const { onConfirm, rerenderWith } = renderConfirmButton();
		openConfirmation();
		const confirmAction = within(screen.getByRole('alertdialog')).getByRole('button', {
			name: 'Remove passkey',
		});

		rerenderWith({ disabled: true });
		expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');

		// A press on the still-referenced final action (as during the exit transition) is ignored.
		afterEntrance((): void => {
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

	it('keeps the phone label visually hidden while arming and once armed', () => {
		vi.useFakeTimers();
		const { onConfirm } = renderConfirmButton({ phoneIconOnly: true });
		const trigger = screen.getByRole('button', { name: 'Remove' });
		function expectPhoneLabel(label: string): void {
			const span = within(trigger).getByText(label, { selector: 'span' });
			expect(span.classList).toContain('sr-only');
			expect(span.classList).toContain('sm:not-sr-only');
			expect(trigger.title).toBe(label);
		}

		expectPhoneLabel('Remove');
		fireEvent.click(trigger);
		expect(trigger.dataset.sbConfirmPhase).toBe('arming');
		expectPhoneLabel('Confirm remove');
		expect(trigger.getAttribute('aria-label')).toBe('Remove');
		expect(screen.getByRole('button', { name: 'Remove' })).toBe(trigger);

		act(() => {
			vi.advanceTimersByTime(180);
		});
		expect(trigger.dataset.sbConfirmPhase).toBe('armed');
		expectPhoneLabel('Confirm remove');
		expect(trigger.hasAttribute('aria-label')).toBe(false);
		expect(screen.getByRole('button', { name: 'Confirm remove' })).toBe(trigger);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		fireEvent.click(trigger);
		expect(screen.getByRole('alertdialog')).toBeTruthy();
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it('renders icon-only at rest with the label as accessible name and stays compact when armed', () => {
		renderConfirmButton({ iconOnly: true });

		const resting = screen.getByRole('button', { name: 'Remove' });
		expect(resting.getAttribute('aria-label')).toBe('Remove');
		expect(resting.textContent).toBe('');

		armButton(resting);

		const armed = screen.getByRole('button', { name: 'Confirm remove' });
		expect(armed.getAttribute('aria-label')).toBe('Confirm remove');
		expect(armed.title).toBe('Confirm remove');
		expect(armed.textContent).toBe('');
	});
});

it('reports pending work on an icon-only trigger and disarms until the work ends', (): void => {
	const { onConfirm, rerenderWith } = renderConfirmButton({
		iconOnly: true,
		pendingLabel: 'Removing…',
	});
	armButton();
	rerenderWith({ pending: true });
	const pending = screen.getByRole('button', { name: 'Removing…' });
	expect(pending.getAttribute('aria-busy')).toBe('true');
	expect(pending.hasAttribute('disabled')).toBe(true);
	rerenderWith({ pending: false });
	expect(confirmButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
	expect(screen.queryByRole('alertdialog')).toBeNull();
	expect(onConfirm).not.toHaveBeenCalled();
});
