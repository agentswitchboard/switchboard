// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	ApprovalsHomeView,
	buildDeviceCodeHref,
	DeviceApprovedCard,
	MachineLoginApprovalCard,
} from './device-approval-cards';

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

it.each([
	[
		'https://auth.example.test/device#code',
		'https://auth.example.test/device?user_code=A%2BB#code',
	],
	[
		'https://auth.example.test/device?from=inbox#code',
		'https://auth.example.test/device?from=inbox&user_code=A%2BB#code',
	],
	['/device?', '/device?user_code=A%2BB'],
	['/device?from=inbox&', '/device?from=inbox&user_code=A%2BB'],
])(
	'inserts the encoded device code before the fragment in %s',
	(base: string, expected: string): void => {
		expect(buildDeviceCodeHref(base, 'A+B')).toBe(expected);
	},
);

it.each([
	{
		overrides: {},
		device: '/device',
		workspaces: '/organization-admin',
		approvals: '/approvals',
		review: '/device?user_code=A%2BB',
	},
	{
		overrides: {
			deviceHref: 'https://auth.example.test/device?from=inbox',
			workspacesHref: 'https://admin.example.test/workspaces',
			approvalsHref: 'https://app.example.test/approvals',
		},
		device: 'https://auth.example.test/device?from=inbox',
		workspaces: 'https://admin.example.test/workspaces',
		approvals: 'https://app.example.test/approvals',
		review: 'https://auth.example.test/device?from=inbox&user_code=A%2BB',
	},
])(
	'routes login links and the entry form through $device',
	({ overrides, device, workspaces, approvals, review }): void => {
		const login = { userCode: 'A+B', machineLabel: 'Laptop' };
		const home = {
			organizationName: 'Example',
			canApproveMachines: true,
			pendingLogins: [login],
			...overrides,
		};
		const { container, rerender } = render(createElement(ApprovalsHomeView, home));
		expect(screen.getByRole('link', { name: 'Review' }).getAttribute('href')).toBe(review);
		expect(container.querySelector('form')?.getAttribute('action')).toBe(device);
		rerender(createElement(ApprovalsHomeView, { ...home, showCodeEntry: false }));
		expect(
			screen.getByRole('link', { name: 'Enter a code from your machine' }).getAttribute('href'),
		).toBe(device);
		rerender(
			createElement(MachineLoginApprovalCard, {
				...login,
				...overrides,
				workspaces: [],
				status: 'waiting',
				onApprove: vi.fn(),
				onDeny: vi.fn(),
			}),
		);
		expect(screen.getByRole('link').getAttribute('href')).toBe(workspaces);
		rerender(
			createElement(DeviceApprovedCard, {
				...overrides,
				label: login.machineLabel,
				organization: 'Example',
			}),
		);
		expect(screen.getByRole('link', { name: 'Back to Approvals' }).getAttribute('href')).toBe(
			approvals,
		);
	},
);

it.each([false, true])(
	'gives the /device actions the phone hitbox (pending: %s)',
	(pending: boolean): void => {
		render(
			createElement(ApprovalsHomeView, {
				organizationName: 'Example',
				canApproveMachines: false,
				pendingLogins: [],
				showManualCodeEntry: true,
				codeEntryPending: pending,
			}),
		);
		render(
			createElement(MachineLoginApprovalCard, {
				userCode: 'ABCD-EFGH',
				machineLabel: 'Test machine',
				workspaces: [],
				status: 'waiting',
				disabled: pending,
				onApprove: vi.fn(),
				onDeny: vi.fn(),
			}),
		);

		for (const name of ['Continue', 'Deny', 'Approve login']) {
			const action = screen.getByRole('button', { name });
			expect(action.classList, name).toContain('sb-phone-hitbox');
			expect(action, name).toHaveProperty('disabled', pending);
		}
	},
);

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
