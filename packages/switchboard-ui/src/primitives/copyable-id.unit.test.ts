// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	CopyableId,
	formatCopyableShortId,
	transitionCopyIdState,
	type CopyIdEvent,
	type CopyIdState,
} from './copyable-id';

afterEach(cleanup);

const SAMPLE_UUID = '019a3dce-2000-7000-8000-000000570900f';

describe('transitionCopyIdState', () => {
	const cases: readonly {
		readonly state: CopyIdState;
		readonly event: CopyIdEvent;
		readonly expected: CopyIdState;
	}[] = [
		{ state: { kind: 'idle' }, event: { type: 'copy-succeeded' }, expected: { kind: 'copied' } },
		{ state: { kind: 'copied' }, event: { type: 'copy-succeeded' }, expected: { kind: 'copied' } },
		{ state: { kind: 'copied' }, event: { type: 'reset' }, expected: { kind: 'idle' } },
		{ state: { kind: 'idle' }, event: { type: 'reset' }, expected: { kind: 'idle' } },
	];

	it.each(cases)(
		'transitions $state.kind on $event.type to $expected.kind',
		({ state, event, expected }) => {
			expect(transitionCopyIdState(state, event)).toStrictEqual(expected);
		},
	);
});

describe('formatCopyableShortId', () => {
	it.each([
		['short-id', 'short-id'],
		['exact-14-chars', 'exact-14-chars'],
		['fifteen-char-id', '…char-id'],
		[SAMPLE_UUID, '…570900f'],
	] as const)('formats %s as %s', (input, expected) => {
		expect(formatCopyableShortId(input)).toBe(expected);
	});
});

describe('CopyableId', () => {
	it('copies the full ID, updates accessible state, and resets via the injected scheduler', async () => {
		const onCopy = vi.fn<(id: string) => void>();
		let triggerReset: (() => void) | null = null;
		const cancelReset = vi.fn<() => void>();
		const scheduleReset = vi.fn<(onReset: () => void) => () => void>((onReset) => {
			triggerReset = onReset;
			return cancelReset;
		});

		const { container } = render(
			createElement(CopyableId, {
				id: SAMPLE_UUID,
				prefix: 'Session',
				label: 'session ID',
				onCopy,
				scheduleReset,
			}),
		);

		const root = container.querySelector('[data-slot="copyable-id"]');
		expect(root?.getAttribute('data-copy-state')).toBe('idle');
		expect(root?.textContent).toBe('Session…570900f');
		expect(container.querySelector('[title]')).toBeNull();

		const button = screen.getByRole('button', { name: 'Copy session ID' });
		await act(async () => {
			fireEvent.click(button);
			await Promise.resolve();
		});

		expect(onCopy).toHaveBeenCalledExactlyOnceWith(SAMPLE_UUID);
		expect(root?.getAttribute('data-copy-state')).toBe('copied');
		expect(screen.getByRole('button', { name: 'session ID copied' })).toBe(button);
		expect(scheduleReset).toHaveBeenCalledOnce();
		expect(triggerReset).not.toBeNull();

		act(() => {
			triggerReset?.();
		});

		expect(root?.getAttribute('data-copy-state')).toBe('idle');
		expect(screen.getByRole('button', { name: 'Copy session ID' })).toBe(button);
	});

	it('cancels the prior reset timer on repeat copy and on unmount', async () => {
		const cancels: ReturnType<typeof vi.fn<() => void>>[] = [];
		const scheduleReset = vi.fn<(onReset: () => void) => () => void>(() => {
			const cancel = vi.fn<() => void>();
			cancels.push(cancel);
			return cancel;
		});

		const { unmount } = render(
			createElement(CopyableId, {
				id: SAMPLE_UUID,
				display: SAMPLE_UUID,
				label: 'request ID',
				onCopy: vi.fn(),
				scheduleReset,
			}),
		);

		expect(screen.getByText(SAMPLE_UUID)).toBeTruthy();
		const button = screen.getByRole('button', { name: 'Copy request ID' });

		await act(async () => {
			fireEvent.click(button);
			await Promise.resolve();
		});
		expect(cancels).toHaveLength(1);
		expect(cancels[0]).not.toHaveBeenCalled();

		await act(async () => {
			fireEvent.click(button);
			await Promise.resolve();
		});
		expect(cancels).toHaveLength(2);
		expect(cancels[0]).toHaveBeenCalledOnce();
		expect(cancels[1]).not.toHaveBeenCalled();

		unmount();
		expect(cancels[1]).toHaveBeenCalledOnce();
	});

	it('stays idle when the clipboard write rejects', async () => {
		const scheduleReset = vi.fn<(onReset: () => void) => () => void>(() => vi.fn());
		const { container } = render(
			createElement(CopyableId, {
				id: SAMPLE_UUID,
				label: 'machine ID',
				onCopy: () => Promise.reject(new Error('denied')),
				scheduleReset,
			}),
		);

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Copy machine ID' }));
			await Promise.resolve();
		});

		expect(
			container.querySelector('[data-slot="copyable-id"]')?.getAttribute('data-copy-state'),
		).toBe('idle');
		expect(screen.getByRole('button', { name: 'Copy machine ID' })).toBeTruthy();
		expect(scheduleReset).not.toHaveBeenCalled();
	});

	it('reveals the full ID via designed tooltip on keyboard focus without native title attributes', () => {
		const { container } = render(
			createElement(CopyableId, {
				id: SAMPLE_UUID,
				prefix: 'Session',
				label: 'session ID',
				onCopy: vi.fn(),
				scheduleReset: () => vi.fn(),
			}),
		);

		expect(container.querySelector('[title]')).toBeNull();
		const idTrigger = screen.getByText('…570900f');
		expect(idTrigger.getAttribute('aria-describedby')).toBeNull();

		fireEvent.focus(idTrigger);
		const tooltipId = idTrigger.getAttribute('aria-describedby');
		expect(tooltipId).not.toBeNull();
		const tooltipNode = tooltipId === null ? null : document.getElementById(tooltipId);
		expect(tooltipNode?.textContent).toBe(SAMPLE_UUID);
		expect(container.querySelector('[title]')).toBeNull();

		fireEvent.blur(idTrigger);
		expect(idTrigger.getAttribute('aria-describedby')).toBeNull();
	});
});
