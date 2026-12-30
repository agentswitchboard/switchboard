import {
	deviceCode,
	personLinkCalls,
	uuid7Schema,
	type WireApprovalRequestView,
} from '@agent-collaboration/sign-in-core';
import {
	createComposeDraft,
	composeDraftStorageKey,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import { eq } from 'drizzle-orm';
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
const routerClientId = uuid7Schema.parse('019f0000-0000-7000-8000-00000000d241');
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

async function simulateVisibilityReturn(page: Page): Promise<void> {
	await page.evaluate(() => {
		let state: DocumentVisibilityState = 'hidden';
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => state,
		});
		document.dispatchEvent(new Event('visibilitychange'));
		state = 'visible';
		document.dispatchEvent(new Event('visibilitychange'));
	});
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

it('updates pending /device machine logins on /approvals and the shell badge with zero cold-load overhead and clears them live on machines notice', async () => {
	await runProofBrowserScenario(async (signal) => {
		const central = await startStandInCentralApprovals({
			views: [],
			endedAt: '2030-01-01T00:00:00Z',
		});
		try {
			await withNavigationHost({
				host,
				centralWebSocketOrigin: central.webSocketOrigin,
				machineLogin: {
					routerClientId,
					machineAudience: 'https://central.example.invalid/machine',
				},
				exercise: async (owner) => {
					await bootstrapNavigationAdmin(owner);
					await owner.harness.settleDeferredWork();
					owner.harness.centralProvisioning.replyWith('provisioned');
					const browser = await launchPagePerformanceBrowser(30000);
					try {
						const issuer = owner.harness.issuer;
						const openWindow = async (): Promise<Page> => {
							const context = await browser.newContext({
								viewport: desktop,
								serviceWorkers: 'block',
							});
							await installOrganizationBrowserCookie({
								page: { context },
								issuer,
								cookie: owner.ownerCookie,
							});
							const page = await context.newPage();
							page.setDefaultTimeout(10000);
							return page;
						};
						const approvalsPage = await openWindow();
						const machinesPage = await openWindow();
						let coldApprovalsContextRequests = 0;
						let approvalsDocLoads = 0;
						approvalsPage.on('load', () => {
							approvalsDocLoads += 1;
						});
						approvalsPage.on('request', (request) => {
							const url = new URL(request.url());
							if (
								url.pathname === '/api/fleet/signed-in-route-context' &&
								url.searchParams.get('route') === '/approvals'
							)
								coldApprovalsContextRequests += 1;
						});
						const approvalsFrames = observeFrames(approvalsPage);
						const machinesFrames = observeFrames(machinesPage);

						await Promise.all([
							approvalsPage.goto(issuer + '/approvals'),
							machinesPage.goto(issuer + '/machines'),
						]);
						await expect
							.poll(() => approvalsFrames[0])
							.toEqual({ kind: 'changesSubscribed', topics: ['approvals', 'machines'] });
						await expect
							.poll(() => machinesFrames[0])
							.toEqual({ kind: 'changesSubscribed', topics: ['approvals', 'machines'] });
						await approvalsPage
							.getByRole('button', { name: 'Refresh', exact: true })
							.and(approvalsPage.locator(':enabled'))
							.first()
							.waitFor();
						// Cold /approvals load seeds pendingDevices and adds 0 extra route-context fetches.
						expect(coldApprovalsContextRequests).toBe(0);
						const machinesBadge = machinesPage.locator('[data-sb-topbar-chip="approvals"]');
						expect(await machinesBadge.count()).toBe(0);

						async function startDeviceLogin(label: string): Promise<string> {
							const response = await owner.harness.auth('/api/auth/device/code', {
								method: 'POST',
								headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: '' },
								body: new URLSearchParams({
									client_id: routerClientId,
									machine_id: controlledSignInIds.nextId(),
									machine_label: label,
									organization_id: owner.organization.id,
								}),
							});
							expect(response.status).toBe(200);
							const userCode = z
								.object({ user_code: z.string() })
								.parse(await response.json()).user_code;
							await owner.harness.database
								.update(deviceCode)
								.set({ userId: owner.ownerId })
								.where(eq(deviceCode.userCode, userCode));
							return userCode;
						}

						// 1. Newly started /device login appears live on visibility return without manual reload.
						const firstCode = await startDeviceLogin('Studio Pairing Mac');
						await simulateVisibilityReturn(approvalsPage);
						await card(approvalsPage, firstCode).waitFor();
						expect(await card(approvalsPage, firstCode).textContent()).toContain(
							'Studio Pairing Mac',
						);
						await simulateVisibilityReturn(machinesPage);
						await machinesBadge.waitFor();
						expect(await machinesBadge.textContent()).toMatch(/^1\s*approval$/u);

						// 2. A second pending /device login appears live on explicit Refresh.
						const secondCode = await startDeviceLogin('Build Mini');
						await approvalsPage.getByRole('button', { name: 'Refresh', exact: true }).click();
						await card(approvalsPage, secondCode).waitFor();
						expect(await card(approvalsPage, secondCode).textContent()).toContain('Build Mini');
						await simulateVisibilityReturn(machinesPage);
						await expect
							.poll(async () => (await machinesBadge.textContent()) ?? '')
							.toMatch(/^2\s*approvals$/u);

						// 3. Approving both device logins (Central `machines` notice) clears /approvals & badge live.
						await Promise.all(
							[firstCode, secondCode].map((code) =>
								owner.harness.database
									.update(deviceCode)
									.set({ status: 'approved' })
									.where(eq(deviceCode.userCode, code)),
							),
						);
						central.notify('machines');
						await card(approvalsPage, firstCode).waitFor({ state: 'detached' });
						await card(approvalsPage, secondCode).waitFor({ state: 'detached' });
						await machinesBadge.waitFor({ state: 'detached' });

						expect(approvalsDocLoads).toBe(1);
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
