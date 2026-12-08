// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { FilterPicker } from './filter-picker';

afterEach(cleanup);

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
