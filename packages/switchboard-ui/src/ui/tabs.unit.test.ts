// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it } from 'vitest';

import { Tabs, TabsList, TabsTrigger } from './tabs';

afterEach(cleanup);

it.each(['segmented', 'underline'] as const)(
	'positions one %s indicator and handles a plain click',
	(variant): void => {
		const changes: unknown[] = [];
		const mentionsProps = { value: '@Mentions', 'data-boards-segment': '@Mentions' };
		render(
			createElement(
				Tabs,
				{
					defaultValue: 'Inbox',
					onValueChange: (value: unknown): void => {
						changes.push(value);
					},
				},
				createElement(
					TabsList,
					{ variant, layout: 'workbench' },
					createElement(TabsTrigger, { value: 'Inbox' }, 'Inbox'),
					createElement(TabsTrigger, mentionsProps, '@Mentions'),
				),
			),
		);
		const list = screen.getByRole('tablist');
		const mentions = screen.getByRole('tab', { name: '@Mentions' });
		expect(mentions.dataset.boardsSegment).toBe('@Mentions');
		act((): void => mentions.click());
		expect(changes).toEqual(['@Mentions']);
		expect(mentions.getAttribute('aria-selected')).toBe('true');
		expect(list.classList).toContain('relative');
		expect(list.classList).toContain('isolate');
		expect(list.dataset.variant).toBe(variant);
		const indicators = list.querySelectorAll('[data-slot="tabs-indicator"]');
		expect(indicators).toHaveLength(1);
		expect(indicators.item(0).classList).toContain(
			variant === 'underline' ? 'tabs-underline-indicator' : 'tabs-sliding-indicator',
		);
	},
);

it('uses the top bar border instead of drawing another underline rule', (): void => {
	render(
		createElement(
			Tabs,
			{ defaultValue: 'a' },
			createElement(
				TabsList,
				{ variant: 'underline', placement: 'topbar' },
				createElement(TabsTrigger, { value: 'a' }, 'Inbox'),
			),
		),
	);
	const list = screen.getByRole('tablist');
	expect(list.dataset.placement).toBe('topbar');
	expect(list.dataset.underlinePlacement).toBe('topbar');
	expect(list.classList).not.toContain('border-b');
	expect(list.querySelector('[data-slot="tabs-indicator"]')?.classList).toContain('bottom-0');
});
