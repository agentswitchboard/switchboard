// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { ToggleChip } from './toggle-chip';
import { TooltipChip } from './toggle-chip-test-harness';

afterEach(cleanup);

it('exposes selection, a phone target and pending feedback without another toggle', (): void => {
	const props = { label: 'Workspace', checked: false, onToggle: vi.fn() };
	const { rerender } = render(createElement(ToggleChip, props));
	const button = screen.getByRole('button', { name: props.label });
	expect(button.getAttribute('aria-pressed')).toBe('false');
	expect(button.classList).not.toContain('sb-phone-hitbox');
	act((): void => button.click());
	expect(props.onToggle).toHaveBeenCalledOnce();
	rerender(
		createElement(ToggleChip, { ...props, checked: true, phoneHitbox: true, disabled: true }),
	);
	expect(button.classList).toContain('sb-phone-hitbox');
	expect(button.classList).toContain('bg-primary-tint');
	expect(button.getAttribute('aria-pressed')).toBe('true');
	expect(button.querySelector('[data-slot="toggle-chip-track"]')?.classList).toContain(
		'justify-end',
	);
	act((): void => button.click());
	rerender(createElement(ToggleChip, { ...props, pending: true }));
	expect(button.getAttribute('aria-busy')).toBe('true');
	expect(button.contains(screen.getByRole('status'))).toBe(true);
	expect(button.querySelector('[data-slot="toggle-chip-track"]')).toBeNull();
	act((): void => button.click());
	expect(props.onToggle).toHaveBeenCalledOnce();
});

it.each([true, false])(
	'runs the trigger first and respects preventDefault=%s',
	(prevent: boolean): void => {
		const events: string[] = [];
		render(
			createElement(ToggleChip, {
				label: 'Access',
				checked: false,
				onClick: (event: React.MouseEvent<HTMLButtonElement>): void => {
					events.push('click');
					if (prevent) event.preventDefault();
				},
				onToggle: (): void => {
					events.push('toggle');
				},
			}),
		);
		act((): void => screen.getByRole('button').click());
		expect(events).toEqual(prevent ? ['click'] : ['click', 'toggle']);
	},
);

it('forwards focus and click handlers through an icon tooltip', async (): Promise<void> => {
	const onToggle = vi.fn();
	render(createElement(TooltipChip, { onToggle }));
	const button = screen.getByRole('button', { name: 'Workspace' });
	act((): void => button.focus());
	expect((await screen.findByText('Change access')).textContent).toBe('Change access');
	act((): void => button.click());
	expect(onToggle).toHaveBeenCalledOnce();
	expect(screen.queryByText('Change access')).toBeNull();
});
