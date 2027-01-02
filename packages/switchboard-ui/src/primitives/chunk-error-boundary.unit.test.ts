// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Suspense, createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { ChunkErrorBoundary, lazyChunk } from './chunk-error-boundary';

afterEach(cleanup);

it('retries a rejected import without unmounting the surrounding draft', async () => {
	const onReload = vi.fn();
	const load = vi.fn(async () => ({ default: () => createElement('div', null, 'Details ready') }));
	load.mockRejectedValueOnce(new Error('Chunk unavailable'));
	const Details = lazyChunk(load);
	await act(async () => {
		render(
			createElement(
				'div',
				null,
				createElement('input', { 'aria-label': 'Draft', defaultValue: 'Unsaved' }),
				createElement(
					ChunkErrorBoundary,
					{ onReload, onRetry: Details.retry },
					createElement(Suspense, { fallback: 'Loading' }, createElement(Details)),
				),
			),
		);
	});
	fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
	expect(onReload).toHaveBeenCalledOnce();
	const draft = screen.getByLabelText('Draft');
	expect(screen.getByRole('alert').textContent).toContain('couldn’t load');
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
	});
	expect(screen.getByText('Details ready')).toBeDefined();
	expect(screen.getByLabelText('Draft')).toBe(draft);
	expect(load).toHaveBeenCalledTimes(2);
});
