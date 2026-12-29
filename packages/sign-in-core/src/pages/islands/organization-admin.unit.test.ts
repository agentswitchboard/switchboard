// @vitest-environment jsdom
import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { fleetAdminCreateWords } from '#sign-in-core/organizations/fleet-admin-create-words';
import {
	createdAtMillis,
	creates,
	element,
	emptyWorkspaceHarnessReply,
	firstOperationId,
	listed,
	machineInventoryFixture,
	noRecords,
	organizationId,
	overviewDefaultReply,
	render,
	scriptedCentral,
	secondFactorRequired,
	status,
	submitCreate,
	submitStepUp,
	timestamp,
	until,
	useAdminRoot,
	workspace,
	workspaceEntry,
	type ScriptedCentral,
	type ScriptedReply,
} from '#sign-in-core/pages/islands/organization-admin-test-harness';
import { loadViewerPersonId } from '#sign-in-core/pages/islands/sign-in-pages-island';
import { personLinkReconnectCloseCode } from '#sign-in-core/person-link/person-link-calls';

useAdminRoot();

async function expectOverviewOnOneLink(central: ScriptedCentral): Promise<void> {
	await until(
		'workspace usage and extensions loaded',
		() =>
			document.body.textContent.includes('No harness accounts linked to this workspace yet.') &&
			document.body.textContent.includes('No workspace extensions synced yet.'),
	);
	expect(central.sent.map(({ link, call }) => [link, call])).toEqual([
		[1, 'readOrganizationChangeRecords'],
		[1, 'listOrganizationWorkspaces'],
		[1, 'readWorkspaceHarnessUsage'],
		[1, 'workspaceExtensions'],
		[1, 'workspaceExtensions'],
	]);
	expect(central.sent.slice(3).map(({ body }) => body.operation)).toEqual([
		'readBundle',
		'listProjections',
	]);
	expect(central.linksClosed).toEqual([]);
	expect(document.querySelector('[aria-label="Extension sync status"]')).toBeNull();
}

it('lists each change record with its origin, and lists all workspaces with their IDs via listOrganizationWorkspaces', async () => {
	// Arrange
	const firstWorkspaceId = '019a3dce-2000-7000-8000-0000000000b1';
	const olderWorkspaceId = '019a3dce-2000-7000-8000-0000000000b2';
	const machineId = '019a3dce-2000-7000-8000-0000000000c1';
	const base = { requestId: 'request-1', createdAtMillis };
	const records = [
		{
			...base,
			kind: 'organizationProvisioned',
			id: '019a3dce-2000-7000-8000-0000000000d1',
			targetId: organizationId,
			origin: { kind: 'signInProvisioning' },
		},
		{
			...base,
			kind: 'workspaceCreated',
			id: '019a3dce-2000-7000-8000-0000000000d2',
			targetId: firstWorkspaceId,
			origin: { kind: 'person', personId: 'person-owner', permissionChecked: 'workspace:create' },
		},
		{
			...base,
			kind: 'machineAllowanceChanged',
			id: '019a3dce-2000-7000-8000-0000000000d3',
			machineId,
			workspaceId: firstWorkspaceId,
			state: 'active',
			origin: { kind: 'automatic' },
		},
	];
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (sent.call === 'readOrganizationChangeRecords')
				return { kind: 'answer', body: { result: 'records', records, next: null } };
			if (sent.call === 'listOrganizationWorkspaces')
				return {
					kind: 'answer',
					body: {
						workspaces: [
							workspaceEntry(firstWorkspaceId, 'alpha'),
							workspaceEntry(olderWorkspaceId, 'legacy-before-100-records'),
						],
						next: null,
					},
				};
			const harnessReply = emptyWorkspaceHarnessReply(sent);
			if (harnessReply) return harnessReply;
			throw new Error(`Unexpected call ${sent.call}`);
		},
	});

	// Act
	await render(central);
	await until('workspaces were listed', () => listed('workspaces').length === 2);

	// Assert
	expect(listed('change-records')).toEqual([
		`${timestamp} organizationProvisioned ${organizationId} by sign-in`,
		`${timestamp} workspaceCreated ${firstWorkspaceId} by person-owner (workspace:create)`,
		`${timestamp} machineAllowanceChanged ${machineId} ${firstWorkspaceId} (active) automatically in Central`,
	]);
	const visibleTargets = Array.from(
		document.querySelectorAll('#change-records tr[data-change-record-row]'),
		(row) => {
			const cell = row.querySelectorAll('td')[3];
			const span = cell?.querySelector('span');
			return { text: span?.textContent ?? '', title: span?.getAttribute('title') ?? '' };
		},
	);
	expect(visibleTargets).toEqual([
		{ text: 'research', title: organizationId },
		{ text: 'alpha', title: firstWorkspaceId },
		{ text: `${machineId} · alpha (active)`, title: `${machineId} ${firstWorkspaceId} (active)` },
	]);
	const workspaceRows = Array.from(
		document.querySelectorAll('#workspaces tr[data-workspace-row]'),
		(row) => ({
			workspaceId: row.getAttribute('data-workspace-row'),
			name: row.querySelector('[data-workspace-name]')?.textContent,
			status: row.querySelector('[data-workspace-status]')?.textContent,
			// Rule 4: the short ID has no native `title`; its copy button names the full ID.
			shownIds: Array.from(row.querySelectorAll('code'), (code) => ({
				text: code.textContent,
				title: code.getAttribute('title'),
				copyLabel: code.closest('button')?.getAttribute('aria-label'),
			})),
		}),
	);
	const firstCopyLabel = `Copy workspace ID ${firstWorkspaceId}`;
	const olderCopyLabel = `Copy workspace ID ${olderWorkspaceId}`;
	expect(workspaceRows).toEqual([
		{
			workspaceId: firstWorkspaceId,
			name: 'alpha',
			status: 'active',
			shownIds: [
				{ text: '…000000b1', title: null, copyLabel: firstCopyLabel },
				{ text: '…000000b1', title: null, copyLabel: firstCopyLabel },
			],
		},
		{
			workspaceId: olderWorkspaceId,
			name: 'legacy-before-100-records',
			status: 'active',
			shownIds: [
				{ text: '…000000b2', title: null, copyLabel: olderCopyLabel },
				{ text: '…000000b2', title: null, copyLabel: olderCopyLabel },
			],
		},
	]);
	const changeRecordIds = Array.from(
		document.querySelectorAll('#change-records tr[data-change-record-row]'),
		(row) => {
			const code = row.querySelectorAll('td')[4]?.querySelector('code');
			return { text: code?.textContent ?? '', title: code?.getAttribute('title') ?? '' };
		},
	);
	expect(changeRecordIds).toEqual([
		{ text: '…000000d1', title: '019a3dce-2000-7000-8000-0000000000d1' },
		{ text: '…000000d2', title: '019a3dce-2000-7000-8000-0000000000d2' },
		{ text: '…000000d3', title: '019a3dce-2000-7000-8000-0000000000d3' },
	]);
	await expectOverviewOnOneLink(central);
	expect(status()).toBe('');
});

it('lists the workspaces of an Org Member whose change records central refuses notPermitted, with no records and no refusal', async () => {
	// Arrange: a member without `organization:readAudit` still has workspaces of their own.
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (sent.call === 'readOrganizationChangeRecords')
				return { kind: 'answer', body: { result: 'refused', reason: { kind: 'notPermitted' } } };
			if (sent.call === 'listOrganizationWorkspaces')
				return {
					kind: 'answer',
					body: {
						workspaces: [workspaceEntry(firstOperationId, 'alpha', 'activeManager')],
						next: null,
					},
				};
			const harnessReply = emptyWorkspaceHarnessReply(sent);
			if (harnessReply) return harnessReply;
			throw new Error(`Unexpected call ${sent.call}`);
		},
	});

	// Act
	await render(central);
	await until('the workspace was listed', () => listed('workspaces').length === 1);

	// Assert: the records section says access is restricted, never that there are none.
	expect(listed('change-records')).toEqual([]);
	const changeRecords = document.getElementById('change-records')?.textContent ?? '';
	expect(changeRecords).toContain('Organization change records require audit access.');
	expect(document.body.textContent).not.toContain('No change records yet');
	expect(status()).toBe('');
	await expectOverviewOnOneLink(central);
});

it.each([
	{
		name: 'the link refuses the call',
		reply: { kind: 'refuse', reason: { kind: 'wrongTarget' } },
		words: 'Switchboard could not load this information. Refresh to try again.',
	},
	{
		name: 'central closes the link for a new token',
		reply: { kind: 'close', code: personLinkReconnectCloseCode },
		words: 'Change records are unavailable. Refresh to try again.',
	},
] satisfies readonly {
	readonly name: string;
	readonly reply: ScriptedReply;
	readonly words: string;
}[])('says why the change records are missing when $name', async ({ reply, words }) => {
	// Arrange
	const central = scriptedCentral({ reply: (): ScriptedReply => reply });

	// Act
	await render(central);
	await until('the load settled', () => status() !== '');

	// Assert
	expect(status()).toBe(words);
	expect(listed('change-records')).toEqual([]);
});

it('says central is unavailable when no person link opens, and sends nothing', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (): ScriptedReply => ({ kind: 'answer', body: noRecords }),
		linkOpens: false,
	});

	// Act
	await render(central);
	await until('the load settled', () => status() !== '');
	const loadWords = status();
	await submitCreate('alpha');
	await until('the create settled', () => status() !== '' && status() !== loadWords);

	// Assert
	expect(loadWords).toBe('Change records are unavailable. Refresh to try again.');
	expect(status()).toBe('Central is unavailable. Try again.');
	expect(central.sent).toEqual([]);
});

it('creates a workspace under the page operation ID, says so and reloads', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
					}
				: overviewDefaultReply(sent),
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await until('the create settled', () => status() !== '');

	// Assert
	expect(status()).toBe(fleetAdminCreateWords.created);
	expect(central.reloads()).toBe(1);
	expect(creates(central)).toEqual([
		{
			link: 1,
			call: 'createOrganizationWorkspace',
			body: { operationId: firstOperationId, name: 'alpha', description: 'notes' },
		},
	]);
});

it('shows "Workspace created." in #status before it reloads, so a reload cannot lose the words', async () => {
	// Arrange: the page's reload records what #status said at that moment.
	const statusAtReload: string[] = [];
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
					}
				: overviewDefaultReply(sent),
	});
	await render(central, false, {
		ports: {
			reload: (): void => {
				statusAtReload.push(status());
			},
		},
	});

	// Act
	await submitCreate('alpha');
	await until('the page reloaded', () => statusAtReload.length > 0);

	// Assert: one reload, after the created words were committed to #status.
	expect(statusAtReload).toEqual([fleetAdminCreateWords.created]);
});

it.each([
	{ found: 'this operation under the same name', lookup: 'alpha', created: true },
	{ found: 'this operation under another name', lookup: 'beta', created: false },
	{ found: 'nothing at this operation', lookup: null, created: false },
])(
	'after nameInUse, one lookup that finds $found decides the words',
	async ({ lookup, created }) => {
		// Arrange
		const central = scriptedCentral({
			reply: (sent): ScriptedReply => {
				switch (sent.call) {
					case 'createOrganizationWorkspace':
						return {
							kind: 'answer',
							body: { result: 'refused', reason: { kind: 'nameInUse' } },
						};
					case 'lookupOrganizationWorkspace':
						return {
							kind: 'answer',
							body:
								lookup === null
									? { result: 'absent' }
									: { result: 'found', workspace: workspace(firstOperationId, lookup) },
						};
					default:
						return overviewDefaultReply(sent);
				}
			},
		});
		await render(central);

		// Act
		await submitCreate('alpha');
		await until('the create settled', () => status() !== '');
		const words = status();
		const reloads = central.reloads();
		const lookups = central.sent.filter((sent) => sent.call === 'lookupOrganizationWorkspace');
		await submitCreate('alpha');
		await until('the second create was sent', () => creates(central).length === 2);

		// Assert
		expect(words).toBe(created ? fleetAdminCreateWords.created : fleetAdminCreateWords.nameInUse);
		expect(reloads).toBe(created ? 1 : 0);
		expect(lookups.map((sent) => sent.body)).toEqual([{ workspaceId: firstOperationId }]);
		// A create answered nameInUse by another workspace needs a fresh operation ID.
		const [first, second] = creates(central).map((sent) => sent.body['operationId']);
		expect(first).toBe(firstOperationId);
		expect(second === firstOperationId).toBe(created);
	},
);

it.each([
	{ ending: 'its link closes', lookup: { kind: 'close', code: personLinkReconnectCloseCode } },
	{ ending: 'the link refuses it', lookup: { kind: 'refuse', reason: { kind: 'wrongTarget' } } },
	{
		ending: 'central refuses it',
		lookup: { kind: 'answer', body: { result: 'refused', reason: { kind: 'notPermitted' } } },
	},
] satisfies readonly { readonly ending: string; readonly lookup: ScriptedReply }[])(
	'after nameInUse, a lookup that gets no answer because $ending keeps the operation ID for the next create',
	async ({ lookup }) => {
		// Arrange: an earlier send may have created this operation's workspace; the lookup that
		// would tell is interrupted.
		const central = scriptedCentral({
			reply: (sent): ScriptedReply => {
				switch (sent.call) {
					case 'createOrganizationWorkspace':
						return { kind: 'answer', body: { result: 'refused', reason: { kind: 'nameInUse' } } };
					case 'lookupOrganizationWorkspace':
						return lookup;
					default:
						return overviewDefaultReply(sent);
				}
			},
		});
		await render(central);

		// Act
		await submitCreate('alpha');
		await until('the create settled', () => status() !== '');
		const words = status();
		await submitCreate('alpha');
		await until('the second create was sent', () => creates(central).length === 2);

		// Assert: not reported as a name collision, and the same operation goes again.
		expect(words).toBe(
			'Switchboard could not confirm whether the workspace was created. Try again. You will not create a duplicate.',
		);
		expect(central.reloads()).toBe(0);
		expect(creates(central).map((sent) => sent.body['operationId'])).toEqual([
			firstOperationId,
			firstOperationId,
		]);
	},
);

it('says a conflict and sends the next create under a fresh operation ID', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? { kind: 'answer', body: { result: 'refused', reason: { kind: 'conflict' } } }
				: overviewDefaultReply(sent),
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await until('the create settled', () => status() !== '');
	const words = status();
	await submitCreate('alpha');
	await until('the second create was sent', () => creates(central).length === 2);

	// Assert
	expect(words).toBe(fleetAdminCreateWords.conflict);
	const [first, second] = creates(central).map((sent) => sent.body['operationId']);
	expect(first).toBe(firstOperationId);
	expect(second).not.toBe(firstOperationId);
	expect(central.reloads()).toBe(0);
});

it.each(['step-up-app', 'step-up-recovery'] as const)(
	'after secondFactorRequired and a confirmed %s, retries the create once on a new link',
	async (form) => {
		// Arrange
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

		// Act
		await submitCreate('alpha');
		await submitStepUp(form, '123456');
		await until('the create settled', () => status() !== '');

		// Assert
		expect(central.verified).toEqual([
			{ factor: form === 'step-up-app' ? 'app' : 'recovery', code: '123456' },
		]);
		expect(central.linksOpened()).toBe(2);
		expect(central.linksClosed).toEqual([1]);
		expect(creates(central).map((sent) => [sent.link, sent.body['operationId']])).toEqual([
			[1, firstOperationId],
			[2, firstOperationId],
		]);
		expect(status()).toBe(fleetAdminCreateWords.created);
		expect(central.reloads()).toBe(1);
		expect(document.getElementById('step-up')).toBeNull();
	},
);

it('retries only once: a second secondFactorRequired is reported, not confirmed again', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? { kind: 'answer', body: secondFactorRequired }
				: overviewDefaultReply(sent),
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await submitStepUp('step-up-app', '123456');
	await until('the create settled', () => status() !== '');

	// Assert
	expect(status()).toBe('Confirm your identity in Switchboard and try again.');
	expect(creates(central)).toHaveLength(2);
	expect(central.verified).toHaveLength(1);
	expect(document.getElementById('step-up')).toBeNull();
});

it('cancelling step-up confirmation sends nothing more and opens no new link', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? { kind: 'answer', body: secondFactorRequired }
				: overviewDefaultReply(sent),
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await until('the step-up confirmation is shown', () =>
		Boolean(document.getElementById('step-up-cancel')),
	);
	await React.act(async (): Promise<void> => {
		element('#step-up-cancel', HTMLButtonElement).click();
	});
	await until('the create settled', () => status() !== '');

	// Assert
	expect(status()).toBe('Not confirmed; nothing was sent.');
	expect(creates(central)).toHaveLength(1);
	expect(central.linksOpened()).toBe(1);
	expect(central.reloads()).toBe(0);
	expect(document.getElementById('step-up')).toBeNull();
});

it('shows visible pending state and inline error feedback in StepUpConfirmation when verification fails', async () => {
	// Arrange
	const pendingVerification = Promise.withResolvers<boolean>();
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? { kind: 'answer', body: secondFactorRequired }
				: overviewDefaultReply(sent),
		verifySecondFactor: () => pendingVerification.promise,
	});
	await render(central);

	// Act: submit a bad code and observe pending feedback while in flight
	await submitCreate('alpha');
	await submitStepUp('step-up-app', '000000');
	expect(document.getElementById('step-up')?.getAttribute('aria-busy')).toBe('true');
	expect(element('#step-up-app button', HTMLButtonElement).disabled).toBe(true);
	expect(element('#step-up-app button', HTMLButtonElement).textContent).toBe('Confirming…');

	// Resolve as refused: prompt stays open with inline error, nothing sent to central
	await React.act(async (): Promise<void> => {
		pendingVerification.resolve(false);
		await Promise.resolve();
	});
	await until('step-up error is shown', () => document.getElementById('step-up-error') !== null);
	expect(document.getElementById('step-up-error')?.textContent).toContain("wasn't accepted");
	expect(document.getElementById('step-up')).not.toBeNull();
	expect(creates(central)).toHaveLength(1);
	expect(central.linksOpened()).toBe(1);

	// Cancel closes the prompt cleanly
	await React.act(async (): Promise<void> => {
		element('#step-up-cancel', HTMLButtonElement).click();
	});
	await until('cancel settled', () => status() === 'Not confirmed; nothing was sent.');
	expect(document.getElementById('step-up')).toBeNull();
});

it('clears a stale error banner immediately when starting the next create submission', async () => {
	// Arrange: first create fails with closed link, second create triggers step-up so status stays visible while awaiting confirmation
	let attempt = 0;
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (sent.call !== 'createOrganizationWorkspace') return overviewDefaultReply(sent);
			attempt += 1;
			return attempt === 1
				? { kind: 'close', code: personLinkReconnectCloseCode }
				: { kind: 'answer', body: secondFactorRequired };
		},
	});
	await render(central);

	// Act: first create leaves stale error banner
	await submitCreate('alpha');
	await until('the first create failed', () => status() === 'Central is unavailable. Try again.');

	// Second create clears stale status before step-up appears
	await submitCreate('alpha');
	await until('step-up shown', () => document.getElementById('step-up') !== null);
	expect(status()).toBe('');
});

it('after the link closes for a new token, says unavailable and repeats the same operation on a new link', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (sent.call !== 'createOrganizationWorkspace') return overviewDefaultReply(sent);
			return sent.link === 1
				? { kind: 'close', code: personLinkReconnectCloseCode }
				: {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
					};
		},
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await until('the create settled', () => status() !== '');
	const words = status();
	await submitCreate('alpha');
	await until('the repeated create settled', () => status() !== '' && status() !== words);

	// Assert
	expect(words).toBe('Central is unavailable. Try again.');
	expect(creates(central).map((sent) => [sent.link, sent.body['operationId']])).toEqual([
		[1, firstOperationId],
		[2, firstOperationId],
	]);
	expect(status()).toBe(fleetAdminCreateWords.created);
});

it('shows the People link pointing to /people only when the page allows it', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => overviewDefaultReply(sent),
	});

	// Act
	await render(central, true);

	// Assert
	expect(document.querySelector('a')?.getAttribute('href')).toBe('/people');
	await render(central, false);
	expect(document.querySelector('a')).toBeNull();
});

it('lays each change record out by part, with the readable event and origin as their labels', async () => {
	// Arrange
	const records = [
		{
			kind: 'machineRevoked',
			id: '019a3dce-2000-7000-8000-0000000000d4',
			requestId: 'request-2',
			createdAtMillis,
			targetId: '019a3dce-2000-7000-8000-0000000000c2',
			origin: { kind: 'person', personId: 'person-owner', permissionChecked: 'machine:revoke' },
		},
		{
			kind: 'organizationProvisioned',
			id: '019a3dce-2000-7000-8000-0000000000d5',
			requestId: 'request-3',
			createdAtMillis,
			targetId: organizationId,
			origin: { kind: 'signInProvisioning' },
		},
	];
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'readOrganizationChangeRecords'
				? { kind: 'answer', body: { result: 'records', records, next: null } }
				: overviewDefaultReply(sent),
	});

	// Act
	await render(central);
	await until('the records were listed', () => listed('change-records').length === 2);
	const lines = Array.from(
		document.querySelectorAll('#change-records tr[data-change-record-row]'),
		(line) => ({
			time: line.querySelector('time')?.getAttribute('dateTime'),
			labels: Array.from(line.querySelectorAll('[title]'), (part) => part.getAttribute('title')),
		}),
	);

	// Assert
	expect(lines).toEqual([
		{
			time: timestamp,
			labels: [
				timestamp,
				'Person person-owner · machine:revoke',
				'Machine revoked',
				'019a3dce-2000-7000-8000-0000000000c2',
				'019a3dce-2000-7000-8000-0000000000d4',
			],
		},
		{
			time: timestamp,
			labels: [
				timestamp,
				'Sign-in provisioning',
				'Organization provisioned',
				organizationId,
				'019a3dce-2000-7000-8000-0000000000d5',
			],
		},
	]);
	expect(listed('change-records')).toEqual([
		`${timestamp} machineRevoked 019a3dce-2000-7000-8000-0000000000c2 by person-owner (machine:revoke)`,
		`${timestamp} organizationProvisioned ${organizationId} by sign-in`,
	]);
});

it.each([
	{ clipboard: 'takes the ID', writes: (): Promise<void> => Promise.resolve(), marked: true },
	{
		clipboard: 'refuses the write',
		writes: (): Promise<void> => Promise.reject(new DOMException('denied', 'NotAllowedError')),
		marked: false,
	},
])('marks a workspace ID copied only when the clipboard $clipboard', async ({ writes, marked }) => {
	// Arrange
	const written: string[] = [];
	const answers: Promise<void>[] = [];
	vi.stubGlobal('navigator', {
		clipboard: {
			writeText: (text: string): Promise<void> => {
				written.push(text);
				const answer = writes();
				answers.push(answer);
				return answer;
			},
		},
	});
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'listOrganizationWorkspaces'
				? {
						kind: 'answer',
						body: { workspaces: [workspaceEntry(firstOperationId, 'alpha')], next: null },
					}
				: overviewDefaultReply(sent),
	});
	await render(central);
	await until('the workspace was listed', () => listed('workspaces').length === 1);
	const copy = element(`[aria-label="Copy workspace ID ${firstOperationId}"]`, HTMLButtonElement);

	// Act: click, then let the clipboard's answer and the page's response to it commit.
	await React.act(async (): Promise<void> => {
		copy.click();
	});
	await React.act(async (): Promise<void> => {
		await Promise.allSettled(answers);
	});

	// Assert
	expect(written).toEqual([firstOperationId]);
	expect(copy.querySelector('svg')?.classList.contains('lucide-check')).toBe(marked);
});

it('labels the bootstrapped viewer as You without looking up the session', async () => {
	// Arrange
	const viewerPersonId = '019a3dce-2000-7000-8000-000000000001';
	const loadViewerPersonId = vi.fn(async (): Promise<string> => 'a-different-person');
	const central = scriptedCentral({
		loadViewerPersonId,
		reply: (sent): ScriptedReply =>
			sent.call === 'readOrganizationChangeRecords'
				? {
						kind: 'answer',
						body: {
							result: 'records',
							records: [
								{
									id: '019a3dce-2000-7000-8000-0000000000e1',
									requestId: 'request-actor',
									createdAtMillis,
									targetId: organizationId,
									kind: 'workspaceCreated',
									origin: {
										kind: 'person',
										personId: viewerPersonId,
										permissionChecked: 'workspace:create',
									},
								},
							],
							next: null,
						},
					}
				: overviewDefaultReply(sent),
	});

	// Act
	await render(central, false, { viewerPersonId });
	const actorCell = '#change-records tr[data-change-record-row] td:nth-child(2)';
	await until('change record loaded', () => document.querySelector(actorCell) !== null);

	// Assert
	expect(document.querySelector(actorCell)?.textContent).toBe('You');
	expect(loadViewerPersonId).not.toHaveBeenCalled();
});

it('resolves audit Actor column via real loadViewerPersonId (/api/auth/get-session) to You or distinct suffix-truncated mono IDs and fails soft on 503/rejection', async () => {
	const ownerPersonId = '019a3dce-2000-7000-8000-000000000001';
	const otherPersonIdA = '019a3dce-2000-7000-8000-000000000099';
	const otherPersonIdB = '019a3dce-2000-7000-8000-0000000000ab';
	const base = { requestId: 'request-actor', createdAtMillis, targetId: organizationId };
	const records = [
		{
			...base,
			kind: 'workspaceCreated',
			id: '019a3dce-2000-7000-8000-0000000000e1',
			origin: { kind: 'person', personId: ownerPersonId, permissionChecked: 'workspace:create' },
		},
		{
			...base,
			kind: 'machineRevoked',
			id: '019a3dce-2000-7000-8000-0000000000e2',
			origin: { kind: 'person', personId: otherPersonIdA, permissionChecked: 'machine:revoke' },
		},
		{
			...base,
			kind: 'machineRevoked',
			id: '019a3dce-2000-7000-8000-0000000000e3',
			origin: { kind: 'person', personId: otherPersonIdB, permissionChecked: 'machine:revoke' },
		},
	];
	const requestedUrls: string[] = [];
	const sessionFetch: typeof fetch = async (input) => {
		requestedUrls.push(
			typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
		);
		return new Response(
			JSON.stringify({
				session: { id: 'sess-1', userId: ownerPersonId },
				user: { id: ownerPersonId, email: 'owner@example.invalid', name: 'Owner' },
			}),
			{ status: 200, headers: { 'content-type': 'application/json' } },
		);
	};
	const central = scriptedCentral({
		loadViewerPersonId: () => loadViewerPersonId(sessionFetch),
		reply: (sent): ScriptedReply =>
			sent.call === 'readOrganizationChangeRecords'
				? { kind: 'answer', body: { result: 'records', records, next: null } }
				: overviewDefaultReply(sent),
	});

	await render(central);
	await until('viewer person ID resolved', () => {
		const firstActorCell = document.querySelector(
			'#change-records tr[data-change-record-row] td:nth-child(2)',
		);
		return firstActorCell?.textContent === 'You';
	});

	expect(requestedUrls).toEqual(['/api/auth/get-session']);
	const actors = Array.from(
		document.querySelectorAll('#change-records tr[data-change-record-row]'),
		(row) => {
			const cell = row.querySelectorAll('td')[1];
			const span = cell?.querySelector('span');
			return {
				text: span?.textContent ?? '',
				title: span?.getAttribute('title') ?? '',
				isMono: cell?.className.includes('font-mono') ?? false,
			};
		},
	);
	expect(actors).toEqual([
		{ text: 'You', title: `Person ${ownerPersonId} · workspace:create`, isMono: false },
		{ text: '…00000099', title: `Person ${otherPersonIdA} · machine:revoke`, isMono: true },
		{ text: '…000000ab', title: `Person ${otherPersonIdB} · machine:revoke`, isMono: true },
	]);
	expect(actors[1]?.text).not.toBe(actors[2]?.text);

	// Fail-soft checks: HTTP 503 and rejected fetch both resolve to undefined without throwing.
	const unavailable = await loadViewerPersonId(
		async () => new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }),
	);
	expect(unavailable).toBeUndefined();
	const rejected = await loadViewerPersonId(async () => {
		throw new Error('network down');
	});
	expect(rejected).toBeUndefined();
});

it.each(['syncRequested', 'refused'] as const)(
	'holds the Mac sync action and refreshes only on success (%s)',
	async (result) => {
		const { machine, machineId, workspaceId, catalog } = machineInventoryFixture;
		const pending = Promise.withResolvers<void>();
		const central = scriptedCentral({
			reply: (sent) => {
				if (sent.call === 'listOrganizationWorkspaces') return { kind: 'answer', body: catalog };
				if (sent.call === 'listOrganizationMachines')
					return { kind: 'answer', body: { machines: [machine], next: null } };
				if (sent.body.operation === 'listProjections')
					return {
						kind: 'answer',
						body: {
							result: 'projections',
							projections: [
								{
									workspaceId,
									machineId,
									harness: 'codex',
									targetRevision: 3,
									observedRevision: 2,
									observedDigest: null,
									state: 'drifted',
									lastErrorCode: null,
									updatedAt: 3,
								},
							],
							next: null,
						},
					};
				if (sent.body.operation === 'triggerSync')
					return {
						kind: 'answer',
						body:
							result === 'refused' ? { result, reason: { kind: 'notMachineOwner' } } : { result },
					};
				return overviewDefaultReply(sent);
			},
			holdReply: (sent) => (sent.body.operation === 'triggerSync' ? pending.promise : undefined),
		});
		await render(central, false, { machines: { href: '/machines' } });
		const selector = 'table[aria-label="Extension sync status"] button';
		await until('sync enabled', () => document.querySelector(selector + ':enabled') !== null);
		const button = element(selector, HTMLButtonElement);
		await React.act(async () => button.click());
		await until('sync sent', () =>
			central.sent.some((sent) => sent.body.operation === 'triggerSync'),
		);
		expect(button.disabled).toBe(true);
		expect(button.textContent).toBe('Syncing…');
		await React.act(async () => pending.resolve());
		await until('sync settled', () => !button.disabled);
		expect(status()).toContain(
			result === 'refused'
				? 'Only the Mac owner can sync workspace extensions.'
				: 'Extension sync requested.',
		);
		const operations = central.sent
			.filter((sent) => sent.call === 'workspaceExtensions')
			.map((sent) => sent.body);
		expect(operations[2]).toMatchObject({
			operation: 'triggerSync',
			workspaceId,
			machineId,
			harness: 'codex',
		});
		expect(operations.map((body) => body.operation)).toEqual([
			'readBundle',
			'listProjections',
			'triggerSync',
			...(result === 'refused' ? [] : ['readBundle', 'listProjections']),
		]);
	},
);
