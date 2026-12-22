// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ArmedActionButton, type ArmedActionButtonProps } from './armed-action-button';

beforeEach((): void => {
	vi.useFakeTimers();
});

afterEach((): void => {
	cleanup();
	vi.useRealTimers();
});

function renderArmedButton(overrides: Partial<ArmedActionButtonProps> = {}): {
	readonly onConfirm: ReturnType<typeof vi.fn>;
	readonly rerenderWith: (next: Partial<ArmedActionButtonProps>) => void;
} {
	const onConfirm = vi.fn();
	const buildElement = (next: Partial<ArmedActionButtonProps>): ReactElement =>
		createElement(
			'div',
			null,
			createElement(ArmedActionButton, {
				label: 'Approve admission',
				armedLabel: 'Confirm with passkey',
				confirmedLabel: 'Approved',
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

function armedButton(): HTMLElement {
	const button = document.querySelector('[data-sb-confirm-phase]');
	if (!(button instanceof HTMLElement)) throw new Error('ArmedActionButton is not rendered');
	return button;
}

function arm(): void {
	fireEvent.click(armedButton());
	act(() => {
		vi.advanceTimersByTime(180);
	});
}

describe('ArmedActionButton two-stage arming', () => {
	it('arms for 180 ms, ignores presses while arming, then confirms on the second press', () => {
		const { onConfirm } = renderArmedButton();
		const button = armedButton();
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('idle');

		fireEvent.click(button);
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('arming');
		expect(button.hasAttribute('aria-busy')).toBe(false);
		expect(button.textContent).toBe('Confirm with passkey');
		expect(screen.getByRole('button', { name: 'Approve admission' })).toBe(button);
		expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
		expect(button.querySelector('svg')).not.toBeNull();
		expect(button.querySelector('svg[aria-label="Loading"]')).toBeNull();

		act(() => {
			vi.advanceTimersByTime(179);
		});
		fireEvent.click(button);
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('arming');
		expect(onConfirm).not.toHaveBeenCalled();

		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('armed');
		expect(button.hasAttribute('aria-busy')).toBe(false);
		expect(screen.getByRole('button', { name: 'Confirm with passkey' })).toBe(button);

		fireEvent.click(button);
		expect(onConfirm).toHaveBeenCalledOnce();
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('idle');
	});

	it('arms at once when the arm delay is 0', () => {
		const { onConfirm } = renderArmedButton({ armDelayMs: 0 });
		fireEvent.click(armedButton());
		expect(armedButton().getAttribute('data-sb-confirm-phase')).toBe('armed');
		fireEvent.click(armedButton());
		expect(onConfirm).toHaveBeenCalledOnce();
	});

	it.each(['Escape', 'outside pointer down', 'blur', 'disabled'] as const)(
		'disarms on %s without confirming',
		(disarmBy) => {
			const { onConfirm, rerenderWith } = renderArmedButton();
			arm();
			const button = armedButton();
			expect(button.getAttribute('data-sb-confirm-phase')).toBe('armed');

			switch (disarmBy) {
				case 'Escape':
					fireEvent.keyDown(button, { key: 'Escape' });
					break;
				case 'outside pointer down':
					fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
					break;
				case 'blur':
					fireEvent.blur(button, {
						relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }),
					});
					break;
				case 'disabled':
					rerenderWith({ disabled: true });
					break;
				default:
					disarmBy satisfies never;
			}

			expect(armedButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
			expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
			expect(onConfirm).not.toHaveBeenCalled();
		},
	);

	it.each(['Escape', 'outside pointer down'] as const)(
		'disarms on %s while still arming, and the cancelled arm timer never arms it',
		(disarmBy) => {
			const { onConfirm } = renderArmedButton();
			fireEvent.click(armedButton());
			act(() => {
				vi.advanceTimersByTime(90);
			});
			expect(armedButton().getAttribute('data-sb-confirm-phase')).toBe('arming');

			if (disarmBy === 'Escape') fireEvent.keyDown(armedButton(), { key: 'Escape' });
			else fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
			expect(armedButton().getAttribute('data-sb-confirm-phase')).toBe('idle');

			// Past the original 180 ms: the arm timer was cancelled with the disarm.
			act(() => {
				vi.advanceTimersByTime(180);
			});
			expect(armedButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
			expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
			expect(onConfirm).not.toHaveBeenCalled();
		},
	);

	it('keeps an Escape that disarms it from reaching anything behind it', () => {
		renderArmedButton();
		arm();
		const behind = vi.fn();
		document.addEventListener('keydown', behind);
		try {
			fireEvent.keyDown(armedButton(), { key: 'Escape' });
		} finally {
			document.removeEventListener('keydown', behind);
		}
		expect(armedButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
		expect(behind).not.toHaveBeenCalled();
	});

	it('shows a disabled spinner with the pending label while its action runs', () => {
		const { onConfirm } = renderArmedButton({ pending: true, pendingLabel: 'Confirming…' });
		const button = armedButton();
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('pending');
		expect(button.getAttribute('aria-busy')).toBe('true');
		expect(button.textContent).toBe('Confirming…');
		expect(button.querySelector('svg[aria-label="Loading"]')).not.toBeNull();
		expect(button.hasAttribute('disabled')).toBe(true);
		fireEvent.click(button);
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it('reports each phase change', () => {
		const onPhaseChange = vi.fn();
		renderArmedButton({ onPhaseChange });
		arm();
		expect(onPhaseChange.mock.calls.map(([phase]) => phase)).toEqual(['idle', 'arming', 'armed']);
	});

	it('keeps the original deadline and reports to the latest listener after a rerender', (): void => {
		const first = vi.fn();
		const latest = vi.fn();
		const { rerenderWith } = renderArmedButton({ onPhaseChange: first });
		fireEvent.click(armedButton());
		act((): void => {
			vi.advanceTimersByTime(90);
		});
		rerenderWith({ onPhaseChange: latest });
		act((): void => {
			vi.advanceTimersByTime(89);
		});
		expect(latest).not.toHaveBeenCalled();

		act((): void => {
			vi.advanceTimersByTime(1);
		});
		expect(first.mock.calls).toEqual([['idle'], ['arming']]);
		expect(latest).toHaveBeenCalledExactlyOnceWith('armed');
	});

	it('reports idle once when disabled while armed and stays idle on re-enable', (): void => {
		const onPhaseChange = vi.fn();
		const { rerenderWith } = renderArmedButton({ onPhaseChange });
		arm();

		rerenderWith({ disabled: true });
		expect(onPhaseChange.mock.calls).toEqual([['idle'], ['arming'], ['armed'], ['idle']]);
		expect(vi.getTimerCount()).toBe(0);

		const behind = vi.fn();
		document.addEventListener('keydown', behind);
		try {
			fireEvent.keyDown(document.body, { key: 'Escape' });
			expect(behind).toHaveBeenCalledOnce();
		} finally {
			document.removeEventListener('keydown', behind);
		}

		rerenderWith({ disabled: false });
		expect(armedButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
		expect(onPhaseChange).toHaveBeenCalledTimes(4);
	});

	it.each([
		['confirmed', 'Approved', 'false'],
		['sibling', 'Approve admission', 'true'],
	] as const)('settles as ConfirmActionButton does when %s', (confirmState, text, hidden) => {
		const { onConfirm } = renderArmedButton({ confirmState, tone: 'positive' });
		const button = armedButton();
		expect(button.getAttribute('data-slot')).toBe('confirm-action-button');
		expect(button.getAttribute('data-confirm-state')).toBe(confirmState);
		expect(button.textContent).toBe(text);
		expect(button.getAttribute('aria-hidden') ?? 'false').toBe(hidden);
		expect(button.hasAttribute('disabled')).toBe(true);
		fireEvent.click(button);
		expect(armedButton().getAttribute('data-sb-confirm-phase')).toBe('idle');
		expect(onConfirm).not.toHaveBeenCalled();
	});
});
