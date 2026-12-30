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

	it('renders distinct SVG glyphs in token order for modifier and enter keys without baseline-sagging Unicode glyphs', () => {
		const { container } = render(
			createElement(ShortcutHint, {
				keys: [
					{ kind: 'mod' },
					{ kind: 'shift' },
					{ kind: 'alt' },
					{ kind: 'enter' },
					{ kind: 'esc' },
					{ kind: 'key', label: 'K' },
					{ kind: 'key', label: 'P' },
				],
			}),
		);
		const kbd = container.querySelector('kbd[data-slot="shortcut-hint"]');
		expect(kbd).not.toBeNull();
		const children = [...(kbd?.children ?? [])];
		expect(children.map((child) => child.tagName.toLowerCase())).toEqual([
			'svg',
			'svg',
			'svg',
			'svg',
			'span',
			'span',
			'span',
		]);
		const svgs = [...(kbd?.querySelectorAll('svg') ?? [])];
		expect(svgs.map((svg) => svg.getAttribute('data-shortcut-glyph'))).toEqual([
			'mod',
			'shift',
			'alt',
			'enter',
		]);
		const expectedPathsByGlyph = {
			mod: 'M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3',
			shift:
				'M9 19a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-6a1 1 0 0 1 1-1h3.293a.707.707 0 0 0 .5-1.207l-7.086-7.086a1 1 0 0 0-1.414 0l-7.086 7.086a.707.707 0 0 0 .5 1.207H8a1 1 0 0 1 1 1z',
			alt: 'M14 3h7M3 3h5.28a1 1 0 0 1 .948.684l5.544 16.632a1 1 0 0 0 .949.684H21',
			enter: 'M20 4v7a4 4 0 0 1-4 4H4M9 10l-5 5 5 5',
		} as const;
		expect(
			svgs.map((svg) => ({
				glyph: svg.getAttribute('data-shortcut-glyph'),
				d: svg.querySelector('path')?.getAttribute('d'),
			})),
		).toEqual([
			{ glyph: 'mod', d: expectedPathsByGlyph.mod },
			{ glyph: 'shift', d: expectedPathsByGlyph.shift },
			{ glyph: 'alt', d: expectedPathsByGlyph.alt },
			{ glyph: 'enter', d: expectedPathsByGlyph.enter },
		]);
		for (const svg of svgs) {
			expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
			expect(classTokens(svg)).toContain('size-shortcut-icon');
			expect(svg.getAttribute('aria-hidden')).toBe('true');
		}
		expect(children.slice(4).map((span) => span.textContent)).toEqual(['Esc', 'K', 'P']);
		expect(kbd?.textContent).toBe('EscKP');
		expect(kbd?.textContent).not.toContain('↵');
		expect(kbd?.textContent).not.toContain('⌘');
	});

	it('emits data-variant and omits data-desktop-only by default across surface, on-solid, and on-subtle', () => {
		const { container } = render(
			createElement(
				'div',
				null,
				createElement(ShortcutHint, {
					keys: [{ kind: 'mod' }, { kind: 'key', label: 'K' }],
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
		const hints = [...container.querySelectorAll('[data-slot="shortcut-hint"]')];
		expect(hints.map((hint) => hint.getAttribute('data-variant'))).toEqual([
			'surface',
			'on-solid',
			'on-subtle',
		]);
		for (const hint of hints) {
			expect(hint.hasAttribute('data-desktop-only')).toBe(false);
		}
	});

	it('emits data-desktop-only when desktopOnly is true and preserves custom className', () => {
		const { container } = render(
			createElement(ShortcutHint, {
				keys: [{ kind: 'mod' }, { kind: 'enter' }],
				variant: 'on-solid',
				desktopOnly: true,
				className: 'ml-0.5',
			}),
		);
		const hint = container.querySelector('[data-slot="shortcut-hint"]');
		expect(hint?.getAttribute('data-desktop-only')).toBe('');
		expect(classTokens(hint)).toEqual(['ml-0.5']);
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
	const variantExpectationsByKey: Readonly<
		Record<NonNullable<ButtonProps['variant']>, ShortcutHintVariant>
	> = {
		default: 'on-solid',
		'destructive-solid': 'on-solid',
		'positive-solid': 'on-solid',
		'warning-solid': 'on-solid',
		secondary: 'on-subtle',
		outline: 'on-subtle',
		ghost: 'on-subtle',
		'topbar-control': 'on-subtle',
		'ghost-faint': 'on-subtle',
		'ghost-destructive': 'on-subtle',
		chip: 'on-subtle',
		'filter-pill': 'on-subtle',
		destructive: 'on-subtle',
		'destructive-outline': 'on-subtle',
		positive: 'on-subtle',
		'positive-outline': 'on-subtle',
		warning: 'on-subtle',
		'composer-cancel': 'on-subtle',
	};

	const allButtonVariants: readonly NonNullable<ButtonProps['variant']>[] = [
		'default',
		'destructive-solid',
		'positive-solid',
		'warning-solid',
		'secondary',
		'outline',
		'ghost',
		'topbar-control',
		'ghost-faint',
		'ghost-destructive',
		'chip',
		'filter-pill',
		'destructive',
		'destructive-outline',
		'positive',
		'positive-outline',
		'warning',
		'composer-cancel',
	];

	const variantExpectations = allButtonVariants.map((buttonVariant) => ({
		buttonVariant,
		expectedShortcutVariant: variantExpectationsByKey[buttonVariant],
	}));

	it('covers every Button variant key in the mapping table', () => {
		expect(new Set(allButtonVariants).size).toBe(Object.keys(variantExpectationsByKey).length);
	});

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
			expect(hint?.getAttribute('data-desktop-only')).toBe('');
			expect(hint?.getAttribute('aria-hidden')).toBe('true');
			expect(classTokens(hint)).toEqual(expect.arrayContaining(['ml-0.5']));
		},
	);

	it('forwards the chord after button children and uses on-solid when Button variant is omitted', () => {
		render(
			createElement(
				Button,
				{
					type: 'button',
					shortcut: [{ kind: 'mod' }, { kind: 'shift' }, { kind: 'key', label: 'P' }],
				},
				'Publish',
			),
		);
		const button = screen.getByRole('button', { name: 'Publish' });
		const hint = button.querySelector('[data-slot="shortcut-hint"]');
		expect(hint).not.toBeNull();
		expect(button.lastElementChild).toBe(hint);
		expect(button.childNodes[0]?.textContent).toBe('Publish');
		expect(hint?.getAttribute('data-variant')).toBe('on-solid');
		expect(hint?.getAttribute('data-desktop-only')).toBe('');
		expect(
			[...(hint?.querySelectorAll('svg') ?? [])].map((svg) =>
				svg.getAttribute('data-shortcut-glyph'),
			),
		).toEqual(['mod', 'shift']);
		expect(hint?.textContent).toBe('P');
	});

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

	it('exempts only data-shortcut-glyph SVGs from Button size-4 icon normalization', () => {
		render(
			createElement(
				Button,
				{ type: 'button', shortcut: [{ kind: 'mod' }, { kind: 'enter' }] },
				createElement('svg', { className: 'size-3.5', 'data-testid': 'action-icon' }),
				'Save',
			),
		);
		const button = screen.getByRole('button', { name: 'Save' });
		expect(classTokens(button)).toContain('[&_svg:not([data-shortcut-glyph])]:size-4');
		expect(classTokens(button)).not.toContain("[&_svg:not([class*='size-'])]:size-4");
		expect(
			button.querySelector('[data-testid="action-icon"]')?.hasAttribute('data-shortcut-glyph'),
		).toBe(false);
		expect(button.querySelectorAll('svg[data-shortcut-glyph]')).toHaveLength(2);
	});
});
