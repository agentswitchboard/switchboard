import { personLinkCalls, type WireApprovalRequestView } from '@agent-collaboration/sign-in-core';
import {
	createComposeDraft,
	composeDraftStorageKey,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import type { Page, Locator } from 'playwright';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInIds } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import { launchPagePerformanceBrowser } from '#sign-in-test-support/test-fixtures/page-performance-observation';
import { runProofBrowserScenario } from '#sign-in-test-support/test-fixtures/playwright-browser';
import {
	bootstrapNavigationAdmin,
	createNavigationMember,
	withNavigationHost,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-browser';
import { startStandInCentralApprovals } from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

useControlledSignInClock();
const host = z
	.enum(['cloudflare', 'node'])
	.default('cloudflare')
	.parse(process.env['SIGN_IN_TEST_HOST']);
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
const deadline = '2099-01-01T00:00:00Z';
const workspaceId = '019a3dce-2000-7000-8000-0000000000c1';
function approval(): WireApprovalRequestView {
	return {
		kind: 'providerApproval',
		requestId: controlledSignInIds.nextId(),
		sessionId: controlledSignInIds.nextId(),
		offer: {
			title: 'Review local changes',
			description: 'Only the selected files',
			subject: 'git diff',
			options: [
				{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
		state: { kind: 'waiting', status: 'pending' },
		window: { raisedAt: '2026-11-23T12:00:00Z', deadline },
	};
}
function card(page: Page, id: string): Locator {
	return page.locator('[data-sb-approval-card="' + id + '"]');
}
function machine(
	label: string,
): z.infer<typeof personLinkCalls.listOrganizationMachines.answer>['machines'][number] {
	return {
		label,
		machineId: controlledSignInIds.nextId(),
		enrollmentId: controlledSignInIds.nextId(),
		enrollmentGeneration: 1,
		createdAtMillis: 1,
		updatedAtMillis: 1,
		presence: { kind: 'unknown' },
		state: 'active',
		allowedWorkspaces: [],
	};
}
async function checkPhone(page: Page): Promise<void> {
	await page.setViewportSize(phone);
	await page.locator('[data-sb-phone-tab-bar]').waitFor();
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(
		0,
	);
	await page.setViewportSize(desktop);
}
function observeFrames(page: Page): unknown[] {
	const frames: unknown[] = [];
	page.on('websocket', (socket) =>
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload === 'string' && payload !== 'pong') {
				const value: unknown = JSON.parse(payload);
				if (
					z.object({ kind: z.enum(['changesSubscribed', 'centralChanged']) }).safeParse(value)
						.success
				)
					frames.push(value);
			}
		}),
	);
	return frames;
}

it('updates two windows, the badge and three Machines pages without disturbing a draft or leaking machine notices', async () => {
	await runProofBrowserScenario(async (signal) => {
		const first = machine('Atlas'),
			second = machine('Birch'),
			third = machine('Cedar');
		const allowance = { workspaceId, workspaceName: 'Design', state: 'active', updatedAtMillis: 2 };
		let enrolled = false,
			allowed = false,
			revoked = false;
		const cursors: (string | null)[] = [];
		const central = await startStandInCentralApprovals({
			views: [],
			endedAt: '2030-01-01T00:00:00Z',
			onCall: ({ call, body }) => {
				if (call === 'listOrganizationMachines') {
					const { after } = personLinkCalls.listOrganizationMachines.body.parse(body);

					if (!enrolled) return { kind: 'handled', body: { machines: [], next: null } };
					if (after === first.machineId)
						return {
							kind: 'handled',
							body: {
								machines: [{ ...second, state: revoked ? 'revoked' : 'active' }],
								next: second.machineId,
							},
						};
					if (after === second.machineId)
						return { kind: 'handled', body: { machines: [third], next: null } };
					return {
						kind: 'handled',
						body: {
							machines: [{ ...first, allowedWorkspaces: allowed ? [allowance] : [] }],
							next: first.machineId,
						},
					};
				}
				if (call === 'setMachineWorkspaceAllowance') {
					const change = personLinkCalls.setMachineWorkspaceAllowance.body.parse(body);
					if (
						change.machineId !== first.machineId ||
						change.workspaceId !== workspaceId ||
						change.state !== 'active'
					)
						throw new Error('Unexpected allowance');
					allowed = true;
					central.notify('machines');
					return { kind: 'handled', body: { result: 'applied', allowance } };
				}
				if (call === 'revokeOrganizationMachineEnrollment') {
					const request = personLinkCalls.revokeOrganizationMachineEnrollment.body.parse(body);
					if (request.enrollmentId !== second.enrollmentId) throw new Error('Unexpected revoke');
					revoked = true;
					central.notify('machines');
					return { kind: 'handled', body: { result: 'revoked' } };
				}
				if (call === 'listOrganizationWorkspaces')
					return {
						kind: 'handled',
						body: {
							workspaces: [
								{
									workspace: { workspaceId, name: 'Design', description: '', state: 'active' },
									callerMembership: 'activeManager',
								},
							],
							next: null,
						},
					};
				return { kind: 'fallthrough' };
			},
		});
		try {
			await withNavigationHost({
				host,
				centralWebSocketOrigin: central.webSocketOrigin,
				exercise: async (owner) => {
					await bootstrapNavigationAdmin(owner);
					const memberCookie = await createNavigationMember(owner);
					await owner.harness.settleDeferredWork();
					owner.harness.centralProvisioning.replyWith('provisioned');
					const browser = await launchPagePerformanceBrowser(30000);
					try {
						const issuer = owner.harness.issuer;
						async function newWindow(cookie: string): Promise<Page> {
							const context = await browser.newContext({
								viewport: desktop,
								serviceWorkers: 'block',
							});
							await installOrganizationBrowserCookie({ page: { context }, issuer, cookie });
							const page = await context.newPage();
							page.setDefaultTimeout(10000);
							return page;
						}
						const a = await newWindow(owner.ownerCookie),
							b = await newWindow(owner.ownerCookie),
							member = await newWindow(memberCookie);
						const otherInbox = await b.context().newPage();
						b.on('websocket', (socket) =>
							socket.on('framesent', ({ payload }) => {
								if (typeof payload !== 'string' || payload === 'ping') return;
								const list = z
									.object({
										request: z.object({
											call: z.literal('listOrganizationMachines'),
											envelope: z.object({ body: personLinkCalls.listOrganizationMachines.body }),
										}),
									})
									.safeParse(JSON.parse(payload));
								if (list.success) cursors.push(list.data.request.envelope.body.after ?? null);
							}),
						);
						const frames = observeFrames(b),
							memberFrames = observeFrames(member);
						await b.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
							key: composeDraftStorageKey(owner.ownerId, owner.organization.id),
							value: JSON.stringify(
								createComposeDraft({
									kind: 'boardThread',
									workspaceId,
									workspaceLabel: 'Design',
									threadId: controlledSignInIds.nextId(),
									threadLabel: 'Local',
								}),
							),
						});
						await Promise.all([
							a.goto(issuer + '/approvals'),
							b.goto(issuer + '/machines'),
							member.goto(issuer + '/approvals'),
							otherInbox.goto(issuer + '/approvals'),
						]);
						await expect
							.poll(() => memberFrames[0])
							.toEqual({ kind: 'changesSubscribed', topics: ['approvals'] });
						await expect.poll(() => cursors.length).toBe(1);
						const editor = b.locator('[data-sb-compose-state="open"] [contenteditable="true"]');
						const draft = 'Keep this unsent reply';
						await editor.fill(draft);
						const badge = b.locator('[data-sb-topbar-chip="approvals"]');
						const request = approval();
						central.raise(request);
						await card(a, request.requestId).waitFor();
						await card(otherInbox, request.requestId).waitFor();
						await badge.waitFor();
						expect(await badge.textContent()).toMatch(/^1\s*approval$/u);
						await checkPhone(a);
						await a
							.locator('[data-sb-approval-request-end="' + request.requestId + '"]')
							.scrollIntoViewIfNeeded();
						await card(a, request.requestId).locator('button[aria-keyshortcuts="1"]').click();
						await card(otherInbox, request.requestId).waitFor({ state: 'detached' });
						await badge.waitFor({ state: 'detached' });
						expect(central.view(request.requestId)?.state.kind).toBe('ended');
						const due = approval();
						central.raise(due);
						await card(otherInbox, due.requestId).waitFor();
						await badge.waitFor();
						central.expireDue(deadline);
						await card(otherInbox, due.requestId).waitFor({ state: 'detached' });
						await badge.waitFor({ state: 'detached' });
						const row = (id: string): Locator => b.locator('[data-machine-row="' + id + '"]');
						enrolled = true;
						central.notify('machines');
						await row(first.enrollmentId).waitFor();
						const load = b.getByRole('button', { name: 'Load more', exact: true });
						await load.click();
						await row(second.enrollmentId).waitFor();
						await load.click();
						await row(third.enrollmentId).waitFor();
						await a.goto(issuer + '/machines');
						const remoteRow = (id: string): Locator => a.locator('[data-machine-row="' + id + '"]');
						const workspace = remoteRow(first.enrollmentId).getByRole('listitem', {
							name: 'Design',
							exact: true,
						});
						await workspace.getByRole('button', { name: 'Grant access' }).click();
						expect(allowed).toBe(false);
						await workspace.getByRole('button', { name: 'Confirm grant' }).click();
						await row(first.enrollmentId)
							.getByRole('listitem', { name: 'Design', exact: true })
							.getByText('Granted', { exact: true })
							.waitFor();
						await a.getByRole('button', { name: 'Load more', exact: true }).click();
						async function openRevoke(target: Locator): Promise<void> {
							await target.getByRole('button', { name: 'Revoke', exact: true }).click();
							await target.getByRole('button', { name: 'Confirm revoke', exact: true }).click();
						}
						await openRevoke(row(first.enrollmentId));
						const dialog = b.getByRole('alertdialog');
						await dialog.getByText(first.enrollmentId, { exact: true }).waitFor();
						await openRevoke(remoteRow(second.enrollmentId));
						const start = cursors.length;
						await a
							.getByRole('alertdialog')
							.getByRole('button', { name: 'Revoke machine', exact: true })
							.click();
						await b.getByText('Revoked (1)', { exact: true }).waitFor({ state: 'attached' });
						expect(await dialog.getByText(first.enrollmentId, { exact: true }).isVisible()).toBe(
							true,
						);
						await b.keyboard.press('Escape');
						await dialog.waitFor({ state: 'detached' });
						expect(cursors.slice(start)).toEqual([null, first.machineId, second.machineId]);
						expect(await row(third.enrollmentId).isVisible()).toBe(true);
						expect(await editor.innerText()).toBe(draft);
						await checkPhone(b);
						// A later approvals notice is an ordering barrier on the member's socket.
						const before = memberFrames.length;
						central.notify('approvals');
						await expect.poll(() => memberFrames.length).toBe(before + 1);
						expect(memberFrames.slice(1)).toEqual(
							Array.from({ length: before }, () => ({
								kind: 'centralChanged',
								topics: ['approvals'],
							})),
						);
						expect(frames[0]).toEqual({
							kind: 'changesSubscribed',
							topics: ['approvals', 'machines'],
						});
						expect(frames.slice(1)).toContainEqual({
							kind: 'centralChanged',
							topics: ['machines'],
						});
						for (const frame of frames.slice(1))
							expect(
								z
									.strictObject({
										kind: z.literal('centralChanged'),
										topics: z.array(z.enum(['approvals', 'machines'])),
									})
									.safeParse(frame).success,
							).toBe(true);
						expect(central.violations).toEqual([]);
						signal.throwIfAborted();
					} finally {
						await browser.close();
					}
				},
			});
		} finally {
			await central.close();
		}
	});
});
