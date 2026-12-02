// @vitest-environment jsdom
import * as React from 'react';
import { expect, it } from 'vitest';

import { fleetAdminCreateWords } from '#sign-in-core/organizations/fleet-admin-create-words';
import {
	creates,
	element,
	firstOperationId,
	overviewDefaultReply,
	render,
	scriptedCentral,
	secondFactorRequired,
	status,
	submitCreate,
	submitStepUp,
	until,
	useAdminRoot,
	workspace,
	type ScriptedCentral,
	type ScriptedReply,
	type SentCall,
} from '#sign-in-core/pages/islands/organization-admin-test-harness';

useAdminRoot();

const enrollmentId = '019a3dce-2000-7000-8000-0000000000e1';

function revokes(central: ScriptedCentral): SentCall[] {
	return central.sent.filter((sent) => sent.call === 'revokeOrganizationMachineEnrollment');
}

function alertDialogButton(label: string): HTMLButtonElement | undefined {
	return Array.from(
		document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
	).find((button) => button.textContent?.trim() === label);
}

it('requires AlertDialog confirmation before revoking a valid enrollment ID (F2)', async () => {
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'revokeOrganizationMachineEnrollment'
				? { kind: 'answer', body: { result: 'revoked' } }
				: overviewDefaultReply(sent),
	});
	await render(central);
	await until('the overview loaded', () => central.sent.length === 2);

	// Submitting a valid UUIDv7 opens the confirmation AlertDialog and sends zero revoke call yet.
	await React.act(async (): Promise<void> => {
		element('#revoke-enrollment-id', HTMLInputElement).value = enrollmentId;
		element('#revoke-machine', HTMLFormElement).requestSubmit();
	});
	await until(
		'confirmation dialog opens',
		() => document.querySelector('[role="alertdialog"]') !== null,
	);
	expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(enrollmentId);
	expect(revokes(central)).toHaveLength(0);

	// Clicking Cancel closes the dialog and sends zero revoke call.
	const cancelBtn = alertDialogButton('Cancel');
	expect(cancelBtn).toBeDefined();
	await React.act(async (): Promise<void> => {
		cancelBtn?.click();
	});
	await until(
		'confirmation dialog closes',
		() => document.querySelector('[role="alertdialog"]') === null,
	);
	expect(revokes(central)).toHaveLength(0);

	// Re-submitting and confirming sends the revoke call once with that enrollmentId.
	await React.act(async (): Promise<void> => {
		element('#revoke-enrollment-id', HTMLInputElement).value = enrollmentId;
		element('#revoke-machine', HTMLFormElement).requestSubmit();
	});
	await until(
		'confirmation dialog reopens',
		() => alertDialogButton('Revoke machine') !== undefined,
	);
	await React.act(async (): Promise<void> => {
		alertDialogButton('Revoke machine')?.click();
	});
	await until('the revoke settled', () => status() !== '');
	expect(status()).toBe('Machine enrollment revoked.');
	expect(revokes(central)).toHaveLength(1);
	expect(revokes(central)[0]?.body['enrollmentId']).toBe(enrollmentId);
});

it('renders StepUpConfirmation inside the open create-workspace Sheet and settles cleanly on confirmation (F3)', async () => {
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (sent.call !== 'createOrganizationWorkspace') return overviewDefaultReply(sent);
			return sent.link === 1
				? { kind: 'answer', body: secondFactorRequired }
				: {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
					};
		},
	});
	await render(central);
	await until('the overview loaded', () => central.sent.length === 2);

	await submitCreate('alpha');
	await until('step-up opens', () => document.getElementById('step-up') !== null);

	// Step-up must render INSIDE the open Sheet content and not duplicated behind it.
	const sheetContent = document.querySelector('[data-slot="sheet-content"]');
	expect(sheetContent).not.toBeNull();
	expect(sheetContent?.querySelector('#step-up')).not.toBeNull();
	expect(document.querySelectorAll('#step-up')).toHaveLength(1);

	await submitStepUp('step-up-app', '123456');
	await until(
		'workspace created and sheet closed',
		() => status() === fleetAdminCreateWords.created,
	);

	expect(creates(central)).toHaveLength(2);
	expect(document.querySelector('#create-workspace')).toBeNull();
	expect(document.getElementById('step-up')).toBeNull();
});

it('closing the create-workspace Sheet while step-up is waiting cancels pending confirmation cleanly (F3)', async () => {
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? { kind: 'answer', body: secondFactorRequired }
				: overviewDefaultReply(sent),
	});
	await render(central);
	await until('the overview loaded', () => central.sent.length === 2);

	await submitCreate('alpha');
	await until('step-up opens inside sheet', () => document.getElementById('step-up') !== null);

	const closeButton = document.querySelector<HTMLButtonElement>('[data-slot="sheet-close"]');
	expect(closeButton).not.toBeNull();
	await React.act(async (): Promise<void> => {
		closeButton?.click();
	});
	await until(
		'pending create settled as cancelled',
		() => status() === 'Not confirmed; nothing was sent.',
	);

	expect(document.getElementById('step-up')).toBeNull();
	expect(creates(central)).toHaveLength(1);
});
