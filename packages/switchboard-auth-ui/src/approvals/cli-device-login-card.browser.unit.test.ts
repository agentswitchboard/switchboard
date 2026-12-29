import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, it, expect, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
	ApprovalsHomeView,
	CliDeviceLoginApprovalCard,
	CliDeviceWrongOrganizationCard,
	CliDeviceApprovedCard,
} from './device-approval-cards';

let root: Root | undefined;
function render(card: ReactElement): void {
	root ??= createRoot(document.body.appendChild(document.createElement('div')));
	flushSync(() => {
		root?.render(card);
	});
}
afterEach(async () => {
	root?.unmount();
	root = undefined;
	document.body.replaceChildren();
	await page.viewport(1280, 800);
});
const details = {
	userCode: 'ABCD-EFGH',
	organizationName: 'Research',
	startedAtLabel: '2030-01-01 00:00 UTC',
	requestIp: '192.0.2.1',
	requestUserAgent: 'Example CLI',
	secondFactorEnrolled: true,
	status: 'waiting',
	onApprove: vi.fn(),
	onDeny: vi.fn(),
} as const;

it('shows the terminal warning, wraps long metadata on a phone, and supports keyboard approval', async () => {
	await page.viewport(390, 844);
	render(
		createElement(CliDeviceLoginApprovalCard, {
			...details,
			organizationName: 'X'.repeat(200),
			requestUserAgent: 'Y'.repeat(256),
		}),
	);
	await expect
		.element(page.getByText('Only approve if you just ran codex-router central login'))
		.toBeVisible();
	await expect
		.element(page.getByText('Never enter or approve a code someone else sent you.'))
		.toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
	const approve = page.getByRole('button', { name: 'Approve sign-in' });
	page.getByRole('button', { name: 'Deny' }).element().focus();
	await userEvent.tab();
	await expect.element(approve).toHaveFocus();
	await userEvent.keyboard('{Enter}');
	expect(details.onApprove).toHaveBeenCalledOnce();
	render(createElement(CliDeviceLoginApprovalCard, { ...details, disabled: true }));
	await expect.element(approve).toBeDisabled();
	await expect.element(page.getByRole('button', { name: 'Deny' })).toBeDisabled();
});
it('directs an unenrolled person to Security and permits denial', async () => {
	render(createElement(CliDeviceLoginApprovalCard, { ...details, secondFactorEnrolled: false }));
	await expect.element(page.getByRole('button', { name: 'Approve sign-in' })).toBeDisabled();
	await expect
		.element(page.getByRole('link', { name: 'Open Account Security' }))
		.toHaveAttribute('href', '/me');
	await page.getByRole('button', { name: 'Deny' }).click();
	expect(details.onDeny).toHaveBeenCalledOnce();
});
it('offers only a permitted organization switch and confirms the approved organization', async () => {
	const change = vi.fn();
	const props = {
		activeOrganizationName: 'Other',
		targetOrganizationName: 'Research',
		userCode: details.userCode,
		canSwitch: true,
		onSwitchOrganization: change,
	};
	render(createElement(CliDeviceWrongOrganizationCard, props));
	const switchButton = page.getByRole('button', { name: 'Switch to Research' });
	await switchButton.click();
	expect(change).toHaveBeenCalledOnce();
	render(createElement(CliDeviceWrongOrganizationCard, { ...props, switching: true }));
	await expect.element(switchButton).toBeDisabled();
	render(createElement(CliDeviceWrongOrganizationCard, { ...props, canSwitch: false }));
	await expect.element(switchButton).not.toBeInTheDocument();
	render(
		createElement(CliDeviceApprovedCard, {
			organizationName: 'Research',
			userCode: details.userCode,
		}),
	);
	await expect.element(page.getByText('CLI sign-in approved')).toBeVisible();
	await expect.element(page.getByText('Research · ABCD-EFGH')).toBeVisible();
});
it.each([
	{ name: 'no pending login', canApproveMachines: true, pendingLogins: [] },
	{ name: 'no machine approval permission', canApproveMachines: false, pendingLogins: [] },
	{
		name: 'one pending login',
		canApproveMachines: true,
		pendingLogins: [{ userCode: 'WDJB-MJHT', machineLabel: 'Laptop' }],
	},
])(
	'asks for the code without looking finished with $name',
	async ({ canApproveMachines, pendingLogins }) => {
		render(
			createElement(ApprovalsHomeView, {
				organizationName: 'Research',
				canApproveMachines,
				pendingLogins,
				showManualCodeEntry: true,
				codeEntryLabel: 'Code shown in your terminal or machine',
			}),
		);
		const codeField = page.getByRole('textbox', { name: 'Code shown in your terminal or machine' });
		await expect.element(codeField).toBeVisible();
		await expect
			.element(page.getByText('Enter the code shown in your terminal or on your machine.'))
			.toBeVisible();
		await expect.element(page.getByText('No pending approvals')).not.toBeInTheDocument();
		await expect.element(page.getByText('Machine login requests in')).not.toBeInTheDocument();
		const pendingTable = page.getByRole('table', { name: 'Pending logins' });
		if (pendingLogins.length === 0) {
			await expect.element(pendingTable).not.toBeInTheDocument();
			return;
		}
		await expect.element(pendingTable).toBeVisible();
		expect(pendingTable.element().getBoundingClientRect().bottom).toBeLessThan(
			codeField.element().getBoundingClientRect().top,
		);
	},
);
