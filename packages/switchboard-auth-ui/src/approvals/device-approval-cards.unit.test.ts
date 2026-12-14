// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MachineLoginApprovalCard } from './device-approval-cards';

beforeEach((): void => {
	vi.useFakeTimers();
});

afterEach((): void => {
	cleanup();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function approveMachineLogin(collapseDelayMs?: number): {
	readonly onComplete: ReturnType<typeof vi.fn>;
	readonly showApproved: (revision: number) => void;
} {
	const onComplete = vi.fn();
	const onApprove = vi.fn();
	const card = (status: 'waiting' | 'approved', revision: number): ReactElement =>
		createElement(MachineLoginApprovalCard, {
			userCode: 'ABCD-EFGH',
			machineLabel: 'Test machine',
			workspaces: [],
			status,
			collapseDelayMs,
			onApprove,
			onDeny: vi.fn(),
			onCollapseComplete: (): void => {
				onComplete(revision);
			},
		});
	const { rerender } = render(card('waiting', 0));
	fireEvent.click(screen.getByRole('button', { name: 'Approve login' }));
	expect(onApprove).toHaveBeenCalledOnce();
	expect(onComplete).not.toHaveBeenCalled();
	return {
		onComplete,
		showApproved: (revision: number): void => rerender(card('approved', revision)),
	};
}

function advanceTime(milliseconds: number): void {
	act((): void => {
		vi.advanceTimersByTime(milliseconds);
	});
}

describe('MachineLoginApprovalCard collapse completion', (): void => {
	it('uses the latest callback once without restarting either collapse timer', (): void => {
		const { onComplete, showApproved } = approveMachineLogin();
		showApproved(1);
		advanceTime(200);
		showApproved(2);
		advanceTime(200);
		expect(screen.getByRole('button', { name: /Details/u })).toHaveProperty('disabled', true);
		advanceTime(150);
		showApproved(3);
		advanceTime(149);
		expect(onComplete).not.toHaveBeenCalled();

		advanceTime(1);
		expect(onComplete).toHaveBeenCalledExactlyOnceWith(3);
		showApproved(4);
		expect(onComplete).toHaveBeenCalledTimes(1);
	});

	it.each(['zero delay', 'reduced motion'])(
		'completes immediately with %s',
		(mode: string): void => {
			vi.stubGlobal('matchMedia', (query: string): { matches: boolean } => ({
				matches: mode === 'reduced motion' && query === '(prefers-reduced-motion: reduce)',
			}));
			const { onComplete, showApproved } = approveMachineLogin(mode === 'zero delay' ? 0 : 400);

			showApproved(1);

			expect(onComplete).toHaveBeenCalledExactlyOnceWith(1);
			expect(screen.getByRole('button', { name: /Details/u })).toHaveProperty('disabled', false);
		},
	);
});
