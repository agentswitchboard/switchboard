import { passkey as passkeyTable } from '@agent-collaboration/sign-in-core';
import { encodeProviderWireEnvelope } from '@agent-collaboration/switchboard-auth-ui/catalog';
import type { Locator, Page } from 'playwright';
import { expect, it } from 'vitest';
import { z } from 'zod';

import {
	checkBoardsPublication,
	checkContextualBoards,
	expectedUntrustedDataNotice,
	portalGroundingApprovals,
	checkHeldOrganizationSwitch,
	checkPortalGrounding,
	checkWorkspaceRecovery,
	prepareOrganizationSwitch,
} from '#sign-in-test-support/test-fixtures/agent-surface-e2e-checks';
import {
	dropFirstWorkspaceReply,
	withAgentJourney,
} from '#sign-in-test-support/test-fixtures/agent-surface-journey';
import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import { jointArtifactsDirectory } from '#sign-in-test-support/test-fixtures/b2e/joint-central-pins';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import type * as localAuth from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';
import { runProofBrowserScenario } from '#sign-in-test-support/test-fixtures/playwright-browser';
import {
	modelGate,
	type ScriptedModel,
} from '#sign-in-test-support/test-fixtures/scripted-model-upstream';

useControlledSignInClock();
useCentralProcessTeardown();

type Harness = Awaited<ReturnType<typeof localAuth.startLocalAuthHarness>>;
const MOCK_PRIMARY_PASSKEY_ID = '019a3dce-2000-7000-8000-000000000501';
const MOCK_SECONDARY_PASSKEY_ID = '019a3dce-2000-7000-8000-000000000502';
const hosts = ['node', 'cloudflare'] as const;
const viewports = [
	{ width: 1440, height: 900 },
	{ width: 390, height: 844 },
];
const firstAsk = 'new workspace for staging';
const followUp = 'call it release-lab';
const proposal = { cardKind: 'createWorkspace', targetRef: '', preparedActionId: 'create' };
const nameFill = (value: string): { readonly fieldId: 'name'; readonly value: string } => ({
	fieldId: 'name',
	value,
});
const answer = {
	mode: 'show',
	drawerSize: '',
	reply: 'Ready',
	proposeCard: { cardKind: '', targetRef: '', preparedActionId: '' },
	fills: [],
	sections: [],
	viewActions: [],
};
const primaryLabel = 'YubiKey 5C Primary';
const secondaryLabel = 'MacBook Touch ID';
const selector = '[data-agent-surface]';
const composePath = '/api/ui/compose';

interface AgentSurfaceControls {
	readonly surface: Locator;
	readonly input: Locator;
	readonly button: (name: string) => Locator;
	readonly ask: (prompt: string) => Promise<void>;
	readonly name: Locator;
	readonly create: Locator;
	readonly turns: Locator;
}

function controls(page: Page): AgentSurfaceControls {
	const surface = page.locator(selector);
	const input = surface.getByRole('combobox', { name: 'Ask Switchboard' });
	const button = (name: string): Locator => surface.getByRole('button', { name, exact: true });
	const ask = async (prompt: string): Promise<void> => {
		await input.fill(prompt);
		await input.press('Enter');
	};
	return {
		surface,
		input,
		button,
		ask,
		name: surface.getByLabel('Workspace name', { exact: true }),
		create: button('Create workspace'),
		turns: surface.locator('[data-agent-turn]'),
	};
}

async function signInOwner(harness: Harness): Promise<string> {
	const userId = await signInConfirmedPeopleBrowser({ harness, email: 'owner@example.invalid' });
	const organizationId = await ensureLocalOwnerOrganization(harness);
	expect((await peoplePost(harness, 'set-active', { organizationId })).status).toBe(200);
	await harness.settleDeferredWork();
	await harness.database.insert(passkeyTable).values(
		[MOCK_PRIMARY_PASSKEY_ID, MOCK_SECONDARY_PASSKEY_ID].map((id, index) => ({
			id,
			userId,
			name: index === 0 ? primaryLabel : secondaryLabel,
			publicKey: 'cHVibGljLWtleS0x',
			credentialID: `fixture-credential-${index}`,
			counter: 0,
			deviceType: 'singleDevice',
			backedUp: false,
			transports: 'usb',
			createdAt: new Date(controlledSignInClock.now()),
			aaguid: '00000000-0000-0000-0000-000000000001',
		})),
	);
	return organizationId;
}

async function checkStreaming(page: Page, model: ScriptedModel): Promise<void> {
	const { surface, input, ask, name, create, turns } = controls(page);
	const first = modelGate();
	const terminal = modelGate();
	const end = model.enqueue([
		'{"mode":"propose","drawerSize":"","reply":"Drafting',
		first,
		' now","proposeCard":' +
			JSON.stringify(proposal) +
			',"fills":[{"fieldId":"name","value":"staging"}],"sections":[],"viewActions":[]}',
		terminal,
	]);
	await ask(firstAsk);
	await surface.getByText('Drafting', { exact: false }).waitFor();
	await first.reached;
	expect(await name.count()).toBe(0);
	first.release();
	await surface.getByRole('heading', { name: 'New workspace' }).waitFor();
	await surface.locator('[data-agent-field-incoming][data-field-id="name"]').waitFor();
	await terminal.reached;
	expect(await name.inputValue()).toBe('staging');
	expect(await name.isEditable()).toBe(false);
	expect(await create.isDisabled()).toBe(true);
	expect(await surface.getByRole('log', { name: 'Task exchange' }).count()).toBe(1);
	terminal.release();
	await end;
	await expect.poll(() => create.isEnabled()).toBe(true);
	expect(await name.isEditable()).toBe(true);
	expect(await surface.locator('[data-agent-field-incoming]').count()).toBe(0);
	const edit = surface.getByLabel('Description', { exact: true });
	await edit.fill('Edited by the person');
	const held = modelGate();
	const finished = model.enqueue([
		'{"mode":"show","drawerSize":"","reply":"Renaming',
		held,
		'","proposeCard":{"cardKind":"","targetRef":"","preparedActionId":""},"fills":[{"fieldId":"name","value":"release-lab"}],"sections":[],"viewActions":[]}',
	]);
	await ask(followUp);
	await surface.getByText('Renaming', { exact: false }).waitFor();
	await held.reached;
	await input.press('Escape');
	await page.locator('[data-agent-openness="folded"]').waitFor({ state: 'attached' });
	held.release();
	await finished;
	await page
		.locator('[data-agent-openness="folded"] [data-sb-action-id="create"]:enabled')
		.waitFor({ state: 'attached' });
	await page.keyboard.press('Control+k');
	await name.waitFor();
	expect(await name.inputValue()).toBe('release-lab');
	expect(await edit.inputValue()).toBe('Edited by the person');
	expect(await surface.getByText('Incomplete reply').count()).toBe(0);
	expect(await surface.locator('[data-agent-task-card]').count()).toBe(1);
	expect(await turns.count()).toBe(2);
	expect(model.tasks).toHaveLength(2);
	expect(model.calls).toHaveLength(2);
	const task = model.tasks[1];
	if (!task) throw new Error('Missing follow-up');
	expect(task.task.turns).toEqual([{ ask: firstAsk, replyText: 'Drafting now' }]);
	expect(task.task.draft).toEqual({
		cardKind: 'createWorkspace',
		fields: [nameFill('staging'), { fieldId: 'description', value: 'Edited by the person' }],
	});
	expect(task.location).toEqual({
		page: 'security',
		selection: null,
		listFilter: null,
		knownThreads: [],
		knownLiveAgents: [],
		availableCardKinds: ['removePasskey', 'createWorkspace'],
		visibleItems: expect.any(Array),
	});
	expect(task.location.visibleItems).toHaveLength(2);
	expect(task.location.visibleItems).toEqual(
		expect.arrayContaining([
			{ itemKind: 'passkey', itemId: MOCK_PRIMARY_PASSKEY_ID, title: primaryLabel },
			{ itemKind: 'passkey', itemId: MOCK_SECONDARY_PASSKEY_ID, title: secondaryLabel },
		]),
	);
	const messages = model.calls[1]?.messages;
	expect(messages).toEqual([
		{ role: 'system', content: expect.anything() },
		{ role: 'user', content: firstAsk },
		{ role: 'assistant', content: 'Drafting now' },
		{ role: 'user', content: expect.any(String) },
	]);
	const content = z.string().parse(messages?.at(-1)?.content);
	expect(JSON.parse(content)).toEqual({
		organizationName: task.organizationName,
		viewerRole: 'owner',
		location: task.location,
		draft: task.task.draft,
		prompt: followUp,
		untrustedDataNotice: expectedUntrustedDataNotice,
	});
	for (const secret of [
		'fixture-credential-',
		'cHVibGljLWtleS0x',
		'client-only-canary',
		'owner@example.invalid',
	])
		expect(JSON.stringify(model.calls)).not.toContain(secret);
}

async function expectCancelled(page: Page): Promise<void> {
	await page.locator('[data-agent-openness="folded"]').waitFor({ state: 'attached' });
	expect(await page.locator('[data-agent-turn], [data-agent-task-card]').count()).toBe(0);
}

async function reopenAgent(page: Page): Promise<void> {
	await page.keyboard.press('Control+k');
	await controls(page).input.waitFor();
}

async function checkRollback(page: Page, model: ScriptedModel): Promise<void> {
	const { surface, ask, name, button, turns } = controls(page);
	const count = await turns.count();
	model.limitNext();
	await ask('Describe this draft');
	await surface.getByText('Too many requests. Try again in 23 seconds.', { exact: true }).waitFor();
	expect(await turns.count()).toBe(count);
	expect(await name.inputValue()).toBe('release-lab');
	const before = model.tasks.at(-1)?.submissionId;
	const retry = model.enqueue([JSON.stringify(answer)]);
	await button('Retry').click();
	await retry;
	await surface.locator('[data-agent-reply]').last().filter({ hasText: 'Ready' }).waitFor();
	expect(model.tasks.at(-1)?.submissionId).toBe(before);
	expect(model.tasks.at(-1)?.prompt).toBe('Describe this draft');
	expect(await turns.count()).toBe(count + 1);

	const refused = 'Do not retain this refused ask';
	const previous = await turns.allTextContents();
	model.limitNext();
	await ask(refused);
	await surface.getByText('Too many requests. Try again in 23 seconds.', { exact: true }).waitFor();
	const refusedId = model.tasks.at(-1)?.submissionId;
	expect(model.tasks.at(-1)?.prompt).toBe(refused);
	expect(await turns.allTextContents()).toEqual(previous);
	const different = model.enqueue([JSON.stringify({ ...answer, reply: 'Replacement answer' })]);
	await ask('What else can I do?');
	await surface
		.locator('[data-agent-reply]')
		.last()
		.filter({ hasText: 'Replacement answer' })
		.waitFor();
	await different;
	expect(model.tasks.at(-1)?.submissionId).not.toBe(refusedId);
	expect(model.tasks.at(-1)?.task.turns.map((turn) => turn.ask)).not.toContain(refused);
	expect(await turns.count()).toBe(previous.length + 1);
	expect((await turns.allTextContents()).slice(0, -1)).toEqual(previous);
	expect(await turns.filter({ hasText: refused }).count()).toBe(0);
	expect(await surface.locator('[data-agent-reply]').filter({ hasText: refused }).count()).toBe(0);
	expect(await name.inputValue()).toBe('release-lab');

	for (const operation of ['Stop', 'stall'] as const) {
		const held = modelGate();
		const end = model.enqueue([
			'{"mode":"show","drawerSize":"","reply":"Partial answer","proposeCard":{"cardKind":"","targetRef":"","preparedActionId":""},"fills":[{"fieldId":"name","value":"incoming"}',
			held,
			',{"fieldId":"name","value":"late"}],"sections":[],"viewActions":[]}',
		]);
		await ask(`Update the draft before ${operation}`);
		await surface.locator('[data-agent-field-incoming]').waitFor();
		expect(await name.inputValue()).toBe('incoming');
		if (operation === 'Stop') {
			const failed = page.waitForEvent(
				'requestfailed',
				(request) => new URL(request.url()).pathname === composePath,
			);
			await button('Stop').click();
			expect((await failed).failure()?.errorText).toContain('ERR_ABORTED');
		} else {
			await page.clock.fastForward(15_001);
			await surface.getByText('The reply timed out. Try again.').waitFor();
		}
		await button('Retry').waitFor();
		expect(await name.inputValue()).toBe('release-lab');
		expect(await name.isEditable()).toBe(true);
		held.release();
		await end;
		await surface.getByText('Incomplete reply').last().waitFor();
		expect(await name.inputValue()).toBe('release-lab');
		const successful = model.enqueue([JSON.stringify({ ...answer, reply: 'Recovered' })]);
		await button('Retry').click();
		await successful;
		await surface.locator('[data-agent-reply]').last().filter({ hasText: 'Recovered' }).waitFor();
	}
	await button('Cancel').click();
	await expectCancelled(page);
	await turns.first().waitFor({ state: 'detached' });
}

async function checkRejections(page: Page, model: ScriptedModel): Promise<void> {
	const { surface, ask, input, button, turns } = controls(page);
	const malformed = [
		JSON.stringify({
			mode: 'propose',
			drawerSize: '',
			reply: 'Incomplete',
			fills: [nameFill('invalid')],
			proposeCard: proposal,
			sections: [],
			viewActions: [],
		}),
		JSON.stringify({ ...answer, commit: { actionId: 'create' } }),
		JSON.stringify({
			...answer,
			viewActions: [
				{
					kind: 'open-detail',
					page: '',
					filterId: '',
					value: '',
					itemKind: 'passkey',
					itemId: 'unpublished',
				},
			],
		}),
		'Sorry, not a document.',
	];
	for (const text of malformed) {
		await reopenAgent(page);
		const before = model.tasks.length;
		const response = page.waitForResponse((reply) => new URL(reply.url()).pathname === composePath);
		const ended = model.enqueue([text]);
		await ask('Review the request');
		await button('Retry').waitFor();
		await ended;
		expect((await response).status()).toBe(502);
		expect(model.tasks).toHaveLength(before + 1);
		expect(await surface.locator('[data-agent-task-card]').count()).toBe(0);
		expect(new URL(page.url()).pathname).toBe('/me');
		await input.fill('appro');
		await surface.getByRole('option', { name: 'Go to Approvals' }).waitFor();
		expect(model.tasks).toHaveLength(before + 1);
		await input.fill('');
		const accepted = model.enqueue([JSON.stringify(answer)]);
		await button('Retry').click();
		await accepted;
		await surface.locator('[data-agent-reply]').filter({ hasText: 'Ready' }).waitFor();
		expect(model.tasks[before + 1]?.submissionId).toBe(model.tasks[before]?.submissionId);
		expect(await turns.count()).toBe(1);
		await button('Cancel').click();
		await expectCancelled(page);
	}
	await reopenAgent(page);
	const held = modelGate();
	const cancelled = model.enqueue([
		'{"mode":"show","drawerSize":"","reply":"Early',
		held,
		' late arrival","proposeCard":{"cardKind":"","targetRef":"","preparedActionId":""},"fills":[],"sections":[],"viewActions":[]}',
	]);
	await ask('Hold this answer');
	await surface.getByText('Early', { exact: false }).waitFor();
	const failed = page.waitForEvent(
		'requestfailed',
		(request) => new URL(request.url()).pathname === composePath,
	);
	await button('Cancel').click();
	await expectCancelled(page);
	expect((await failed).failure()?.errorText).toContain('ERR_ABORTED');
	held.release();
	await cancelled;
	expect(await turns.count()).toBe(0);
	expect(await surface.getByText('late arrival', { exact: false }).count()).toBe(0);
}

async function checkTrustedRemoval(page: Page, model: ScriptedModel): Promise<void> {
	await reopenAgent(page);
	const { ask, surface, button } = controls(page);
	const ended = model.enqueue([
		JSON.stringify(
			encodeProviderWireEnvelope({
				mode: 'detail-drawer',
				drawerSize: 'md',
				reply: 'SPOOFED ' + secondaryLabel,
				proposeCard: {
					cardKind: 'removePasskey',
					targetRef: MOCK_PRIMARY_PASSKEY_ID,
					preparedActionId: 'remove',
				},
				fills: [{ fieldId: 'passkeyId', value: MOCK_PRIMARY_PASSKEY_ID }],
				sections: [
					{
						kind: 'statusNotice',
						tone: 'info',
						title: 'Passkey inspection',
						detail: 'Review before removing.',
					},
				],
				viewActions: [],
			}),
		),
	]);
	await ask('Inspect the primary passkey before removing it');
	const drawer = page.getByRole('dialog', { name: 'Passkey inspection' });
	await drawer.waitFor();
	await drawer.getByText('Review before removing.', { exact: true }).waitFor();
	expect(await surface.getByText('Passkey inspection').count()).toBe(0);
	await drawer.getByRole('button', { name: 'Review removal', exact: true }).click();
	await drawer.waitFor({ state: 'detached' });
	await ended;
	await button('Remove passkey').click();
	expect(await page.getByRole('alertdialog').count()).toBe(0);
	await button('Confirm remove passkey').click();
	const dialog = page.getByRole('alertdialog');
	await dialog.waitFor();
	const content = await dialog.innerText();
	expect(content).toContain(primaryLabel);
	expect(content).toContain(MOCK_PRIMARY_PASSKEY_ID);
	expect(content).not.toContain('SPOOFED');
	expect(content).not.toContain(secondaryLabel);
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await dialog.waitFor({ state: 'detached' });
	await button('Cancel').click();
	await expectCancelled(page);
}

async function prepare(harness: Harness, model: ScriptedModel): Promise<string> {
	const signedOut = await harness.auth(composePath, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			submissionId: '019f0000-0000-7000-8000-000000000001',
			prompt: 'Show approvals',
			organizationName: 'Test',
			viewerRole: 'owner',
			location: {
				page: 'approvals',
				selection: null,
				listFilter: null,
				visibleItems: [],
				knownThreads: [],
				knownLiveAgents: [],
				availableCardKinds: [],
			},
			task: { turns: [], draft: null },
		}),
	});
	expect(signedOut.status).toBe(401);
	expect(model.calls).toHaveLength(0);
	expect(model.tasks).toHaveLength(0);
	return signInOwner(harness);
}

for (const host of hosts) {
	it(`Check again settles a lost workspace reply on ${host} (R19)`, async () => {
		const recovery = dropFirstWorkspaceReply();
		await runProofBrowserScenario((signal) =>
			withAgentJourney({
				host,
				width: 1440,
				height: 900,
				signal,
				realCentral: false,
				recovery,
				prepare,
				observe: ({ page }, model) => checkWorkspaceRecovery(page, model, recovery),
			}),
		);
	});
	it.each(viewports)(
		`Boards publication and held organization switch on ${host} at $width × $height`,
		async (viewport) => {
			await runProofBrowserScenario((signal) =>
				withAgentJourney({
					host,
					...viewport,
					signal,
					realCentral: false,
					prepare: async (harness, model) => {
						const firstId = await prepare(harness, model);
						await prepareOrganizationSwitch(harness, firstId);
						return firstId;
					},
					observe: async ({ page }, model) => {
						await checkBoardsPublication(page, model);
						await checkContextualBoards(page, model);
						await checkHeldOrganizationSwitch(page, model);
					},
				}),
			);
		},
	);
	it.each(viewports)(
		`Portal approvals on ${host} at $width × $height: found in the browser, filtered by the agent, arguments kept from the model`,
		async (viewport) => {
			await runProofBrowserScenario((signal) =>
				withAgentJourney({
					host,
					...viewport,
					signal,
					realCentral: false,
					portalApprovals: portalGroundingApprovals,
					prepare,
					observe: ({ page }, model) => checkPortalGrounding(page, model),
				}),
			);
		},
	);
	it.each(viewports)(`agent surface on ${host} at $width × $height`, async (viewport) => {
		await runProofBrowserScenario((signal) =>
			withAgentJourney({
				host,
				...viewport,
				signal,
				realCentral: false,
				prepare,
				observe: async ({ page }, model, workspaceNames) => {
					let sent = 0;
					await page.route('**/api/ui/compose', async (route) => {
						sent += 1;
						await route.continue({
							headers: {
								...route.request().headers(),
								'x-client-only': 'client-only-canary',
							},
						});
					});

					await page.getByText(primaryLabel, { exact: true }).first().waitFor();
					await page.keyboard.press('Control+k');
					const { input, surface } = controls(page);
					await input.waitFor();
					expect(
						await page.locator('[data-sb-page-stage],[data-sb-page-backdrop],main[inert]').count(),
					).toBe(0);
					await input.fill('appro');
					await surface.getByRole('option', { name: 'Go to Approvals' }).waitFor();
					expect(sent).toBe(0);

					const callsBeforeBearer = model.calls.length;
					const bearerRefusal = await page.request.post(new URL(composePath, page.url()).href, {
						headers: {
							origin: new URL(page.url()).origin,
							'sec-fetch-site': 'same-origin',
							'content-type': 'application/json',
							authorization: 'Bearer client-only-canary',
						},
						data: '{}',
					});
					expect(bearerRefusal.status()).toBe(403);
					expect(model.calls.length).toBe(callsBeforeBearer);

					await checkStreaming(page, model);
					expect(await workspaceNames()).toBeNull();
					await checkRollback(page, model);
					await checkRejections(page, model);
					await checkTrustedRemoval(page, model);
					expect(model.violations).toEqual([]);
					expect(await workspaceNames()).toBeNull();
				},
			}),
		);
	});
	it.runIf(jointArtifactsDirectory() !== null)(
		`only a person creates the workspace at real Central on ${host}`,
		async () => {
			await runProofBrowserScenario((signal) =>
				withAgentJourney({
					host,
					width: 1440,
					height: 900,
					signal,
					realCentral: true,
					prepare,
					observe: async ({ page }, model, workspaceNames) => {
						await page.getByText(primaryLabel, { exact: true }).first().waitFor();
						await page.keyboard.press('Control+k');
						await checkStreaming(page, model);
						expect(await workspaceNames()).toEqual([]);
						await controls(page).create.click();
						await expect.poll(workspaceNames, { timeout: 10_000 }).toEqual(['release-lab']);
						await page.locator('[data-agent-openness="folded"]').waitFor({ state: 'attached' });
						expect(await workspaceNames()).toEqual(['release-lab']);
					},
				}),
			);
		},
	);
}
