// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { openDialogAndAdvanceGuard } from './confirmation-test-harness';
import { OrganizationAdmin } from './organization-admin';
import {
	scriptedCentral,
	overviewDefaultReply,
	firstOperationId,
	organizationId,
	element,
	workspaceEntry,
	type ScriptedCentral,
} from './organization-admin-test-harness';
import { armDestructiveButton } from './workspace-members-test-harness';

let root: Root | undefined;
afterEach(async () => {
	await act(async () => root?.unmount());
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

const machine = {
	machineId: organizationId,
	enrollmentId: firstOperationId,
	enrollmentGeneration: 1,
	label: 'Studio',
	presence: { kind: 'connected', connectedSinceMillis: 1 },
	createdAtMillis: 1,
	updatedAtMillis: 2,
	allowedWorkspaces: [],
};
const summary = '[data-workspaces-machines-summary]';

async function mount(central: ScriptedCentral, onOpenMachines?: () => void): Promise<void> {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	root = createRoot(document.body.appendChild(document.createElement('div')));
	await act(async () =>
		root?.render(
			createElement(OrganizationAdmin, {
				organizationId,
				organizationName: 'Research',
				operationId: firstOperationId,
				showPeopleLink: false,
				ports: central.ports,
				machines: { href: '/machines', onOpenMachines },
			}),
		),
	);
	await act(async () => {
		await vi.dynamicImportSettled();
	});
}

function button(label: string): HTMLButtonElement {
	const found = Array.from(document.querySelectorAll('button')).find(
		(item) => item.textContent === label,
	);
	if (!found) throw new Error('Missing ' + label);
	return found;
}

it('shows a bounded summary and removes a revoked choice before either refresh completes', async () => {
	const initial = Promise.withResolvers<void>();
	const refreshed = Promise.withResolvers<void>();
	let revoked = false;
	const central = scriptedCentral({
		holdReply: ({ call }) =>
			call === 'listOrganizationMachines' ? (revoked ? refreshed : initial).promise : undefined,
		reply: (sent) => {
			if (sent.call === 'revokeOrganizationMachineEnrollment') {
				revoked = true;
				return { kind: 'answer', body: { result: 'revoked' } };
			}
			if (sent.call === 'listOrganizationMachines')
				return {
					kind: 'answer',
					body: {
						machines: [{ ...machine, state: revoked ? 'revoked' : 'active' }],
						next: revoked ? null : organizationId,
					},
				};
			return overviewDefaultReply(sent);
		},
	});
	const open = vi.fn();
	await mount(central, open);
	expect(document.querySelector('[aria-label="Loading machines summary"]')).not.toBeNull();
	await act(async () => initial.resolve());
	expect(element(summary, HTMLElement).textContent).toContain('1+ active');
	expect(element(summary, HTMLElement).textContent).toContain('1+ connected');
	const anchor = element(summary + ' a', HTMLAnchorElement);
	expect(anchor.pathname).toBe('/machines');
	anchor.click();
	expect(open).toHaveBeenCalledOnce();
	await act(async () =>
		element('input[type=radio][value="' + firstOperationId + '"]', HTMLInputElement).click(),
	);
	await armDestructiveButton('Revoke selected machine');
	expect(document.querySelector('[role="alertdialog"]')).toBeNull();
	await openDialogAndAdvanceGuard(async () => {
		await act(async () => button('Confirm revoke').click());
	});
	await act(async () => button('Revoke machine').click());
	expect(document.querySelector('[aria-label="Active machines"]')).toBeNull();
	expect(element(summary, HTMLElement).textContent).toContain('1+ revoked');
	expect(
		central.sent.find((item) => item.call === 'revokeOrganizationMachineEnrollment')?.body[
			'enrollmentId'
		],
	).toBe(firstOperationId);
	await act(async () => refreshed.resolve());
	expect(element(summary, HTMLElement).textContent).toContain('1 revoked');
	for (const name of [
		'listOrganizationMachines',
		'listOrganizationWorkspaces',
		'readOrganizationChangeRecords',
	])
		expect(central.sent.filter(({ call }) => call === name)).toHaveLength(2);
});

it('waits for an explicit machine retry when the overview cannot open the person link', async () => {
	const central = scriptedCentral({ linkOpens: false, reply: overviewDefaultReply });
	const openPersonLink = vi.fn(central.ports.openPersonLink);

	await mount({ ...central, ports: { ...central.ports, openPersonLink } });

	expect(openPersonLink).toHaveBeenCalledTimes(1);
	expect(element('#status', HTMLElement).textContent).toContain(
		'Change records are unavailable. Refresh to try again.',
	);
	expect(element(summary, HTMLElement).textContent).toContain('Machines could not be loaded');
	expect(button('Enter enrollment ID manually').disabled).toBe(false);

	await act(async () => button('Retry').click());
	expect(openPersonLink).toHaveBeenCalledTimes(2);
});

it('keeps the directory and manual validation available when inventory fails', async () => {
	const central = scriptedCentral({
		reply: (sent) => {
			if (sent.call === 'listOrganizationMachines')
				return { kind: 'refuse', reason: { kind: 'centralFault' } };
			if (sent.call === 'listOrganizationWorkspaces')
				return {
					kind: 'answer',
					body: { workspaces: [workspaceEntry(firstOperationId, 'Design')], next: null },
				};
			return overviewDefaultReply(sent);
		},
	});
	await mount(central);
	expect(element(summary, HTMLElement).textContent).toContain('Machines could not be loaded');
	expect(element('#workspaces', HTMLElement).textContent).toContain('Design');
	expect(document.querySelector('#change-records')).not.toBeNull();
	await act(async () => button('Enter enrollment ID manually').click());
	const input = element('label input[aria-invalid]', HTMLInputElement);
	async function enterId(value: string): Promise<void> {
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
			input.dispatchEvent(new Event('input', { bubbles: true }));
		});
	}
	await enterId('invalid');
	expect(button('Revoke selected machine').disabled).toBe(true);
	await enterId(firstOperationId.toUpperCase());
	expect(button('Revoke selected machine').disabled).toBe(false);
	expect(central.sent.some((item) => item.call === 'revokeOrganizationMachineEnrollment')).toBe(
		false,
	);
});
