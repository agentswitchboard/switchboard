import type { Page } from 'playwright';
import { expect } from 'vitest';
import { z } from 'zod';

import type { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { peoplePost } from '#sign-in-test-support/test-fixtures/people-browser-login';
import {
	modelGate,
	type ScriptedModel,
} from '#sign-in-test-support/test-fixtures/scripted-model-upstream';

const secondOrganization = 'South organization';

export async function prepareOrganizationSwitch(
	harness: Awaited<ReturnType<typeof startLocalAuthHarness>>,
	firstId: string,
): Promise<void> {
	const bootstrap = await harness.auth('/api/auth/owner/bootstrap', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{}',
	});
	expect(bootstrap.status).toBe(200);
	await harness.settleDeferredWork();
	const second = await peoplePost(harness, 'create', { name: secondOrganization, slug: 'south' });
	expect(second.status).toBe(200);
	expect(z.object({ id: z.uuidv7() }).parse(await second.json()).id).not.toBe(firstId);
	expect((await peoplePost(harness, 'set-active', { organizationId: firstId })).status).toBe(200);
	await harness.settleDeferredWork();
}

function currentModelInput(model: ScriptedModel): unknown {
	const content = model.calls.at(-1)?.messages.at(-1)?.content;
	return JSON.parse(z.string().parse(content));
}

export async function checkBoardsPublication(page: Page, model: ScriptedModel): Promise<void> {
	const workspaces = new URL('/organization-admin', page.url());
	const response = await page.goto(workspaces.href);
	expect(response?.status()).toBe(200);
	await page.locator('[data-sb-view="boards-inbox"]').waitFor();
	await page.keyboard.press('Control+k');
	const surface = page.locator('[data-agent-surface]');
	const input = surface.getByRole('combobox', { name: 'Ask Switchboard' });
	const prompt = 'Show only threads that need me';
	const gate = modelGate();
	const finished = model.enqueue([
		'{"mode":"show","drawerSize":null,"reply":"Filtering","proposeCard":null,"fills":[],"sections":[],"viewActions":[{"kind":"set-filter","filterId":"threads","value":"needs-you"}]}',
		gate,
	]);
	await input.fill(prompt);
	await input.press('Enter');
	await surface.locator('[data-agent-reply]').filter({ hasText: 'Filtering' }).waitFor();
	await gate.reached;
	const filter = page.locator('[data-boards-agent-filter]');
	expect(await filter.count()).toBe(0);
	const request = model.tasks.at(-1);
	if (!request) throw new Error('The Boards ask did not reach the proxy');
	// The approvals fixture has no workspace listing. No Security page items may follow us here.
	const location = {
		page: 'workspaces',
		availableCardKinds: ['createWorkspace'],
		listFilter: { filterId: 'threads', label: 'Inbox' },
		selection: null,
		visibleItems: [],
	};
	expect(request.location).toEqual(location);
	expect(request.task).toEqual({ turns: [], draft: null });
	expect(currentModelInput(model)).toEqual({
		organizationName: request.organizationName,
		viewerRole: 'owner',
		location,
		draft: null,
		prompt,
	});
	gate.release();
	await finished;
	await filter.waitFor({ state: 'attached' });
	expect(await filter.textContent()).toContain('Needs you');
	await surface.getByRole('button', { name: 'Cancel', exact: true }).click();
	await page.locator('[data-agent-openness="folded"]').waitFor({ state: 'attached' });
	await filter.getByRole('button', { name: /Reset/u }).click();
	await filter.waitFor({ state: 'detached' });
}

export async function checkHeldOrganizationSwitch(page: Page, model: ScriptedModel): Promise<void> {
	const input = page.getByRole('combobox', { name: 'Ask Switchboard' });
	await page.keyboard.press('Control+k');
	const gate = modelGate();
	const finished = model.enqueue([
		'{"mode":"propose","drawerSize":null,"reply":"First organization only',
		gate,
		' late output","proposeCard":{"cardKind":"createWorkspace","targetRef":null,"preparedActionId":null},"fills":[{"fieldId":"name","value":"late-workspace"}],"sections":[],"viewActions":[]}',
	]);
	await input.fill('Draft a workspace for the first organization');
	await input.press('Enter');
	await page.locator('[data-agent-reply]').filter({ hasText: 'First organization only' }).waitFor();
	await gate.reached;
	const first = model.tasks.at(-1);
	if (!first) throw new Error('Missing first organization request');
	expect(first.organizationName).not.toBe(secondOrganization);
	const menu = page.getByRole('button', { name: 'Open menu', exact: true });
	if (await menu.isVisible()) await menu.click();
	await page.getByRole('button', { name: 'Switch organization', exact: true }).click();
	const switched = page.waitForResponse(
		(response) => new URL(response.url()).pathname === '/api/auth/organization/set-active',
	);
	await page.getByRole('menuitemradio', { name: /South organization/u }).click();
	expect((await switched).status()).toBe(200);
	await page.waitForURL((url) => url.pathname === '/approvals');
	await page.locator('[data-sb-agent-trigger]:visible').first().waitFor();
	gate.release();
	await finished;
	await page.keyboard.press('Control+k');
	await input.waitFor();
	const surface = page.locator('[data-agent-surface]');
	expect(await surface.locator('[data-agent-turn], [data-agent-task-card]').count()).toBe(0);
	const next = model.enqueue([
		'{"mode":"show","drawerSize":null,"reply":"Fresh answer","proposeCard":null,"fills":[],"sections":[],"viewActions":[]}',
	]);
	await input.fill('Show what is waiting here');
	await input.press('Enter');
	await surface.locator('[data-agent-reply]').filter({ hasText: 'Fresh answer' }).waitFor();
	await next;
	const fresh = model.tasks.at(-1);
	expect(fresh?.organizationName).toBe(secondOrganization);
	expect(fresh?.location.page).toBe('approvals');
	expect(fresh?.task).toEqual({ turns: [], draft: null });
	expect(model.calls.at(-1)?.messages.map((message) => message.role)).toEqual(['system', 'user']);
	expect(await surface.locator('[data-agent-turn]').count()).toBe(1);
	expect(await surface.locator('[data-agent-task-card]').count()).toBe(0);
	expect(await surface.textContent()).not.toContain('First organization only');
	expect(await surface.textContent()).not.toContain('late output');
	expect(JSON.stringify(currentModelInput(model))).not.toContain('late-workspace');
}
