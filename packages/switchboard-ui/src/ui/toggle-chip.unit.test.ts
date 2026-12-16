// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { ToggleChip } from './toggle-chip';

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
