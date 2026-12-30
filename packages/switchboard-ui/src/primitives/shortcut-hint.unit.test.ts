// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { Button, type ButtonProps } from '../ui/button';
import {
	formatShortcutAccessibleLabel,
	ShortcutHint,
	type ShortcutHintVariant,
	type ShortcutKeyToken,
} from './shortcut-hint';

afterEach(cleanup);

function classTokens(element: Element | null): readonly string[] {
	if (element === null) throw new Error('Expected rendered element');
	return (element.getAttribute('class') ?? '').split(/\s+/u).filter(Boolean);
}

describe('ShortcutHint primitive', () => {
	it.each([
		{ label: 'empty', keys: [] as readonly ShortcutKeyToken[], expected: '' },
		{ label: 'mod', keys: [{ kind: 'mod' }] as const, expected: '⌘' },
		{ label: 'enter', keys: [{ kind: 'enter' }] as const, expected: '↵' },
		{ label: 'esc', keys: [{ kind: 'esc' }] as const, expected: 'Esc' },
		{ label: 'shift', keys: [{ kind: 'shift' }] as const, expected: '⇧' },
		{ label: 'alt', keys: [{ kind: 'alt' }] as const, expected: '⌥' },
		{ label: 'key', keys: [{ kind: 'key', label: 'K' }] as const, expected: 'K' },
		{
			label: 'mod + K',
			keys: [{ kind: 'mod' }, { kind: 'key', label: 'K' }] as const,
			expected: '⌘K',
		},
		{
			label: 'mod + enter',
			keys: [{ kind: 'mod' }, { kind: 'enter' }] as const,
			expected: '⌘↵',
		},
		{
			label: 'shift + alt + esc',
			keys: [{ kind: 'shift' }, { kind: 'alt' }, { kind: 'esc' }] as const,
			expected: '⇧⌥Esc',
		},
	])('formats accessible shortcut label for $label', ({ keys, expected }) => {
		expect(formatShortcutAccessibleLabel(keys)).toBe(expected);
	});

	it('renders nothing when given an empty key list', () => {
		const { container } = render(createElement(ShortcutHint, { keys: [] }));
		expect(container.querySelector('[data-slot="shortcut-hint"]')).toBeNull();
	});

	it('renders Lucide SVG icons for modifier and enter keys instead of baseline-sagging Unicode glyphs', () => {
		const { container } = render(
			createElement(ShortcutHint, {
				keys: [
					{ kind: 'mod' },
					{ kind: 'shift' },
					{ kind: 'alt' },
					{ kind: 'enter' },
					{ kind: 'esc' },
					{ kind: 'key', label: 'K' },
				],
			}),
		);
		const kbd = container.querySelector('kbd[data-slot="shortcut-hint"]');
		expect(kbd).not.toBeNull();
		const svgs = kbd?.querySelectorAll('svg') ?? [];
		expect(svgs).toHaveLength(4);
		for (const svg of svgs) {
			expect(classTokens(svg)).toEqual(expect.arrayContaining(['size-shortcut-icon', 'shrink-0']));
			expect(svg.getAttribute('aria-hidden')).toBe('true');
		}
		expect(kbd?.textContent).toBe('EscK');
		expect(kbd?.textContent).not.toContain('↵');
		expect(kbd?.textContent).not.toContain('⌘');
	});

	it('applies framed keycap styling only to surface and keeps on-solid / on-subtle borderless', () => {
		const { container } = render(
			createElement(
				'div',
				null,
				createElement(ShortcutHint, {
					keys: [{ kind: 'mod' }, { kind: 'key', label: 'K' }],
					variant: 'surface',
				}),
				createElement(ShortcutHint, {
					keys: [{ kind: 'mod' }, { kind: 'enter' }],
					variant: 'on-solid',
				}),
				createElement(ShortcutHint, {
					keys: [{ kind: 'esc' }],
					variant: 'on-subtle',
				}),
			),
		);
		const surface = container.querySelector('[data-slot="shortcut-hint"][data-variant="surface"]');
		const onSolid = container.querySelector('[data-slot="shortcut-hint"][data-variant="on-solid"]');
		const onSubtle = container.querySelector(
			'[data-slot="shortcut-hint"][data-variant="on-subtle"]',
		);

		expect(classTokens(surface)).toEqual(
			expect.arrayContaining([
				'inline-flex',
				'border',
				'border-border-strong',
				'bg-elevated',
				'font-mono',
				'text-muted-foreground',
			]),
		);

		const solidClasses = classTokens(onSolid);
		expect(solidClasses).toEqual(expect.arrayContaining(['inline-flex', 'opacity-75']));
		expect(solidClasses).not.toContain('border');
		expect(solidClasses).not.toContain('bg-elevated');

		const subtleClasses = classTokens(onSubtle);
		expect(subtleClasses).toEqual(expect.arrayContaining(['inline-flex', 'text-faint-foreground']));
		expect(subtleClasses).not.toContain('border');
		expect(subtleClasses).not.toContain('bg-elevated');
	});

	it('switches display from inline-flex to hidden sm:inline-flex when desktopOnly is true', () => {
		const { container } = render(
			createElement(ShortcutHint, {
				keys: [{ kind: 'mod' }, { kind: 'enter' }],
				variant: 'on-solid',
				desktopOnly: true,
			}),
		);
		const classes = classTokens(container.querySelector('[data-slot="shortcut-hint"]'));
		expect(classes).toEqual(expect.arrayContaining(['hidden', 'sm:inline-flex']));
		expect(classes).not.toContain('inline-flex');
	});

	it('keeps visual tokens aria-hidden and exposes a single sr-only label when accessibleText is enabled', () => {
		render(
			createElement(
				'div',
				null,
				createElement(
					'button',
					{ type: 'button' },
					'Ask Switchboard…',
					createElement(ShortcutHint, {
						keys: [{ kind: 'mod' }, { kind: 'key', label: 'K' }],
						variant: 'surface',
						accessibleText: true,
					}),
				),
				createElement(
					'button',
					{ type: 'button' },
					'Submit',
					createElement(ShortcutHint, {
						keys: [{ kind: 'mod' }, { kind: 'enter' }],
						variant: 'on-solid',
					}),
				),
			),
		);

		const trigger = screen.getByRole('button', { name: /^Ask Switchboard…\s*⌘K$/u });
		const kbd = trigger.querySelector('[data-slot="shortcut-hint"]');
		expect(kbd?.getAttribute('aria-hidden')).toBeNull();
		expect(kbd?.querySelector('[aria-hidden="true"]')?.textContent).toBe('K');
		expect(kbd?.querySelector('.sr-only')?.textContent).toBe('⌘K');

		const submit = screen.getByRole('button', { name: 'Submit' });
		const submitKbd = submit.querySelector('[data-slot="shortcut-hint"]');
		expect(submitKbd?.getAttribute('aria-hidden')).toBe('true');
		expect(submitKbd?.querySelector('.sr-only')).toBeNull();
	});
});

describe('Button shortcut integration', () => {
	const variantExpectations: readonly {
		readonly buttonVariant: NonNullable<ButtonProps['variant']>;
		readonly expectedShortcutVariant: ShortcutHintVariant;
	}[] = [
		{ buttonVariant: 'default', expectedShortcutVariant: 'on-solid' },
		{ buttonVariant: 'destructive-solid', expectedShortcutVariant: 'on-solid' },
		{ buttonVariant: 'positive-solid', expectedShortcutVariant: 'on-solid' },
		{ buttonVariant: 'warning-solid', expectedShortcutVariant: 'on-solid' },
		{ buttonVariant: 'secondary', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'outline', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'ghost', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'topbar-control', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'ghost-faint', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'ghost-destructive', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'chip', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'filter-pill', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'destructive', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'destructive-outline', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'positive', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'positive-outline', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'warning', expectedShortcutVariant: 'on-subtle' },
		{ buttonVariant: 'composer-cancel', expectedShortcutVariant: 'on-subtle' },
	];

	it.each(variantExpectations)(
		'maps Button variant="$buttonVariant" to ShortcutHint variant="$expectedShortcutVariant"',
		({ buttonVariant, expectedShortcutVariant }) => {
			render(
				createElement(
					Button,
					{
						type: 'button',
						variant: buttonVariant,
						shortcut: [{ kind: 'mod' }, { kind: 'enter' }],
					},
					'Action',
				),
			);
			const button = screen.getByRole('button', { name: 'Action' });
			const hint = button.querySelector('[data-slot="shortcut-hint"]');
			expect(hint?.getAttribute('data-variant')).toBe(expectedShortcutVariant);
			expect(hint?.getAttribute('aria-hidden')).toBe('true');
			expect(classTokens(hint)).toEqual(
				expect.arrayContaining(['hidden', 'sm:inline-flex', 'ml-0.5']),
			);
		},
	);

	it('omits ShortcutHint when shortcut is omitted or empty', () => {
		render(
			createElement(
				'div',
				null,
				createElement(Button, { type: 'button' }, 'Plain'),
				createElement(Button, { type: 'button', shortcut: [] }, 'Empty'),
			),
		);
		expect(
			screen.getByRole('button', { name: 'Plain' }).querySelector('[data-slot="shortcut-hint"]'),
		).toBeNull();
		expect(
			screen.getByRole('button', { name: 'Empty' }).querySelector('[data-slot="shortcut-hint"]'),
		).toBeNull();
	});
});
