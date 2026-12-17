// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { FilterBar, FilterPicker } from './filter-picker';

afterEach(cleanup);

it('renders a sticky toolbar with right-aligned chips below its divider', (): void => {
	const { container } = render(
		createElement(FilterBar, {
			primary: createElement('span', null, 'Status tabs'),
			controls: createElement('button', { type: 'button' }, 'Workspace picker'),
			chips: createElement('span', null, 'Selected workspace'),
		}),
	);

	const bar = container.querySelector('[data-slot="filter-bar"]');
	const toolbar = screen.getByText('Status tabs').parentElement;
	const controls = screen.getByRole('button', { name: 'Workspace picker' }).parentElement;
	const chipRow = screen.getByText('Selected workspace').parentElement;
	expect(bar?.classList).toContain('sticky');
	expect(bar?.classList).toContain('sb-sticky-under-phone-topbar');
	expect(bar?.firstElementChild).toBe(toolbar);
	expect(toolbar?.classList).toContain('border-b');
	expect(toolbar?.lastElementChild).toBe(controls);
	expect(controls?.classList).toContain('ml-auto');
	expect(toolbar?.nextElementSibling).toBe(chipRow);
	expect(chipRow?.getAttribute('data-slot')).toBe('filter-bar-chips');
	expect(chipRow?.classList).toContain('justify-end');
});

it('renders only the primary row when the bar is non-sticky and has no optional content', (): void => {
	const { container } = render(
		createElement(FilterBar, {
			primary: createElement('span', null, 'Status tabs'),
			sticky: false,
		}),
	);

	const bar = container.querySelector('[data-slot="filter-bar"]');
	expect(bar?.classList).not.toContain('sticky');
	expect(bar?.children).toHaveLength(1);
	expect(bar?.firstElementChild?.children).toHaveLength(1);
	expect(bar?.firstElementChild?.firstElementChild).toBe(screen.getByText('Status tabs'));
	expect(container.querySelector('[data-slot="filter-bar-chips"]')).toBeNull();
});

it('honors searchable=false with more than four options', () => {
	const options = ['One', 'Two', 'Three', 'Four', 'Five'].map((label) => ({ value: label, label }));
	const onValueChange = vi.fn();
	render(
		createElement(FilterPicker, {
			label: 'Workspace',
			searchable: false,
			options,
			value: 'One',
			onValueChange,
		}),
	);

	fireEvent.click(screen.getByRole('button', { name: 'Workspace' }));
	const picker = within(screen.getByRole('dialog', { name: 'Workspace' }));
	expect(picker.queryByRole('searchbox')).toBeNull();
	expect(picker.getAllByRole('button')).toHaveLength(options.length);
	fireEvent.click(picker.getByRole('button', { name: 'Five' }));

	expect(onValueChange).toHaveBeenCalledExactlyOnceWith('Five');
});
