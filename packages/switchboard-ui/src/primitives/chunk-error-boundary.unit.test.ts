// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Suspense, createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { IconTooltip } from '../ui/icon-tooltip';
import { ChunkErrorRecoveryProvider, ChunkErrorBoundary, lazyChunk } from './chunk-error-boundary';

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

it.each(['absent', 'distinct', 'shared'])(
	'inherits nested recovery and invokes each failure handler once (local=%s)',
	async (mode) => {
		const onReload = vi.fn();
		const onFailure = vi.fn();
		const local = mode === 'shared' ? onFailure : vi.fn();
		const Missing = lazyChunk(async () => {
			throw new Error('missing section');
		});
		await act(async () => {
			render(
				createElement(
					ChunkErrorRecoveryProvider,
					{ value: { onReload, onFailure } },
					createElement(
						ChunkErrorBoundary,
						mode === 'absent' ? {} : { onFailure: local },
						createElement(Suspense, null, createElement(Missing)),
					),
				),
			);
		});
		expect(onFailure).toHaveBeenCalledOnce();
		expect(local).toHaveBeenCalledTimes(mode === 'absent' ? 0 : 1);
		fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
		expect(onReload).toHaveBeenCalledOnce();
	},
);

it('reports a missing tooltip without rendering fallback controls', async () => {
	const onFailure = vi.fn();
	const Missing = lazyChunk(async () => {
		throw new Error('missing tooltip');
	});
	await act(async () => {
		render(
			createElement(
				ChunkErrorRecoveryProvider,
				{ value: { onFailure, onReload: vi.fn() } },
				createElement(
					ChunkErrorBoundary,
					{ fallback: null },
					createElement(Suspense, null, createElement(Missing)),
				),
			),
		);
	});
	expect(onFailure).toHaveBeenCalledOnce();
	expect(document.body.textContent).toBe('');
	expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the rail trigger usable without rendering controls when its tooltip fails', async () => {
	vi.doMock('./icon-tooltip-popup', () => {
		throw new Error('missing tooltip');
	});
	try {
		const onFailure = vi.fn();
		const tooltipProps = {
			label: 'Security',
			children: createElement('button', { type: 'button' }, 'Sec'),
		};
		render(
			createElement(
				ChunkErrorRecoveryProvider,
				{ value: { onFailure, onReload: vi.fn() } },
				createElement(IconTooltip, tooltipProps),
			),
		);
		const trigger = screen.getByRole('button', { name: 'Sec' });
		await act(async () => {
			trigger.focus();
			await vi.dynamicImportSettled();
		});
		expect(onFailure).toHaveBeenCalledOnce();
		expect(screen.queryByRole('alert')).toBeNull();
		expect(document.body.textContent).not.toMatch(
			/This section couldn’t load|Try again|Reload page/u,
		);
		expect(screen.getByRole('button', { name: 'Sec' })).toBe(trigger);
		expect(document.activeElement).toBe(trigger);
	} finally {
		vi.doUnmock('./icon-tooltip-popup');
	}
});
