import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { personLinkCalls } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import { executeNativeAwait } from '#sign-in-test-support/test-fixtures/native-browser-progress';
import { registerNativePasskey } from '#sign-in-test-support/test-fixtures/native-passkey-registration-observation';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';
import {
	launchProofBrowser,
	runProofBrowserScenario,
	type PlaywrightBrowserPage,
} from '#sign-in-test-support/test-fixtures/playwright-browser';
import { startStandInCentralApprovals } from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

useControlledSignInClock();
async function signInOwner(
	harness: Awaited<ReturnType<typeof startLocalAuthHarness>>,
): Promise<string> {
	await signInConfirmedPeopleBrowser({ harness, email: 'owner@example.invalid' });
	const organizationId = await ensureLocalOwnerOrganization(harness);
	const bootstrap = await harness.auth('/api/auth/owner/bootstrap', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{}',
	});
	expect(bootstrap.status).toBe(200);
	expect((await peoplePost(harness, 'set-active', { organizationId })).status).toBe(200);
	await harness.settleDeferredWork();
	harness.centralProvisioning.replyWith('provisioned');
	return organizationId;
}

const desktop = { width: 1280, height: 800 };
const phone = { width: 390, height: 844 };
const machineId = '019a3dce-2000-7000-8000-0000000000b2';
const enrollmentId = '019a3dce-2000-7000-8000-0000000000e2';
const workspaceId = '019a3dce-2000-7000-8000-0000000000c1';
const workspaceName = 'Design';
const base = {
	enrollmentGeneration: 1,
	state: 'active',
	presence: { kind: 'unknown' },
	createdAtMillis: 1,
	updatedAtMillis: 1,
	allowedWorkspaces: [],
};
const laptop = {
	...base,
	machineId: '019a3dce-2000-7000-8000-0000000000b1',
	enrollmentId: '019a3dce-2000-7000-8000-0000000000e1',
	label: 'Laptop',
};
const studio = { ...base, machineId, enrollmentId, label: 'Studio' };
const remote = {
	...base,
	machineId: '019a3dce-2000-7000-8000-0000000000b3',
	enrollmentId: '019a3dce-2000-7000-8000-0000000000e3',
	label: 'Remote',
};

// The fixture owns the scripted Central answers. The browser still uses the real token mint,
// WebSocket protocol, passkey registration and confirmation endpoints on the selected host.
function startMachineDirectory(): ReturnType<typeof startStandInCentralApprovals> {
	let challenged = false;
	let allowed = false;
	let revoked = false;
	const allowance = { workspaceId, workspaceName, state: 'active', updatedAtMillis: 3 };
	return startStandInCentralApprovals({
		views: [],
		endedAt: '2030-01-01T00:00:00Z',
		onCall: ({ call, body }) => {
			switch (call) {
				case 'listOrganizationMachines': {
					const { after } = personLinkCalls.listOrganizationMachines.body.parse(body);
					return {
						kind: 'handled',
						body:
							after === machineId
								? { machines: [remote], next: null }
								: {
										machines: [
											laptop,
											{
												...studio,
												state: revoked ? 'revoked' : 'active',
												allowedWorkspaces: allowed ? [allowance] : [],
											},
										],
										next: machineId,
									},
					};
				}
				case 'listOrganizationWorkspaces':
					return {
						kind: 'handled',
						body: {
							workspaces: [
								{
									workspace: { workspaceId, name: workspaceName, description: '', state: 'active' },
									callerMembership: 'activeManager',
								},
							],
							next: null,
						},
					};
				case 'listWorkspaceThreads':
					return { kind: 'handled', body: { threads: [], next: null } };
				case 'fetchPersonInbox':
					return { kind: 'handled', body: { items: [], next: null } };
				case 'readOrganizationChangeRecords':
					return { kind: 'handled', body: { result: 'records', records: [], next: null } };
				case 'setMachineWorkspaceAllowance': {
					const change = personLinkCalls.setMachineWorkspaceAllowance.body.parse(body);
					if (!challenged) {
						challenged = true;
						return {
							kind: 'handled',
							body: {
								result: 'refused',
								reason: { kind: 'secondFactorRequired', withinSeconds: 300 },
							},
						};
					}
					allowed = change.state === 'active';
					return { kind: 'handled', body: { result: 'applied', allowance } };
				}
				case 'revokeOrganizationMachineEnrollment':
					revoked =
						personLinkCalls.revokeOrganizationMachineEnrollment.body.parse(body).enrollmentId ===
						enrollmentId;
					return { kind: 'handled', body: { result: revoked ? 'revoked' : 'notFound' } };
				default:
					return { kind: 'fallthrough' };
			}
		},
	});
}

type Directory = Awaited<ReturnType<typeof startMachineDirectory>>;
type BrowserPage = PlaywrightBrowserPage['page'];

async function capture(
	proof: PlaywrightBrowserPage,
	view: 'list' | 'map' | 'manage',
): Promise<void> {
	const { page } = proof;
	async function captureViewport(viewport: typeof desktop): Promise<void> {
		await page.setViewportSize(viewport);
		const target =
			view === 'map'
				? '[data-sb-topology-canvas]'
				: view === 'manage'
					? '[data-workspaces-machines-summary]'
					: 'ul[aria-label="Machines"]';
		const section = page.locator(target);
		await section.scrollIntoViewIfNeeded();
		if (view === 'map') {
			const inspector = page.locator('ul[aria-label="Selected machine"]');
			await inspector.waitFor();
			await expect
				.poll(async () =>
					section.evaluate((canvas) => {
						const canvasRect = canvas.getBoundingClientRect();
						let readable = 0;
						for (const node of canvas.querySelectorAll('.react-flow__node')) {
							const rect = node.getBoundingClientRect();
							const width =
								Math.min(rect.right, canvasRect.right) - Math.max(rect.left, canvasRect.left);
							const height =
								Math.min(rect.bottom, canvasRect.bottom) - Math.max(rect.top, canvasRect.top);
							if (width >= 100 && height >= 40) readable += 1;
						}
						return readable;
					}),
				)
				.toBeGreaterThanOrEqual(2);
			if (viewport === phone) {
				const box = await section.boundingBox();
				expect(box?.height).toBeGreaterThanOrEqual(380);
				expect(box?.height).toBeLessThanOrEqual(448);
				const details = await inspector.boundingBox();
				expect(details?.y).toBeLessThan(phone.height);
			}
		}
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			viewport.width,
		);
		await proof.recordScreenshot(view + '-' + String(viewport.width), await page.screenshot());
	}
	await captureViewport(desktop);
	await captureViewport(phone);
	await page.setViewportSize(desktop);
}

async function openManage(page: BrowserPage): Promise<void> {
	await page.locator('[data-workspaces-tabs="boards"]').waitFor();
	await page.getByRole('tab', { name: 'Manage', exact: true }).click();
	const summary = page.locator('[data-workspaces-machines-summary]');
	await summary.getByText('2+ active', { exact: true }).waitFor();
	await page.getByRole('radio', { name: /Studio/u }).waitFor();
	expect(await summary.locator('a').getAttribute('href')).toBe('/machines');
}

async function exerciseMap(proof: PlaywrightBrowserPage, central: Directory): Promise<void> {
	const { page } = proof;
	const graph = page.getByRole('region', { name: 'Machines topology map' });
	await graph.locator('.react-flow__edge').first().waitFor({ state: 'attached' });
	const node = graph.locator('.react-flow__node').filter({ hasText: 'Studio' });
	await node.waitFor();
	expect(await node.evaluate((element) => getComputedStyle(element).position)).toBe('absolute');
	expect(await page.locator('link[rel=stylesheet][href^="/assets/topology-"]').count()).toBe(1);
	await node.getByText('Studio', { exact: true }).click();
	const inspector = page.getByRole('list', { name: 'Selected machine' });
	await inspector.locator('[data-machine-row="' + enrollmentId + '"]').waitFor();
	await capture(proof, 'map');
	const workspace = inspector.getByRole('listitem', { name: workspaceName, exact: true });
	await workspace.getByText('No access', { exact: true }).waitFor();
	const before = central.passages.length;
	await workspace.getByRole('button', { name: 'Grant access' }).click();
	expect(
		central.calls.filter((frame) => frame.call === 'setMachineWorkspaceAllowance'),
	).toHaveLength(0);
	await workspace.getByRole('button', { name: 'Confirm grant' }).click();
	const dialog = page
		.locator('[data-sb-step-up-dialog]')
		.filter({ hasText: 'Confirm workspace access change' });
	await dialog.waitFor();
	const writes = (): Directory['calls'] =>
		central.calls.filter((frame) => frame.call === 'setMachineWorkspaceAllowance');
	expect(writes()).toHaveLength(1);
	const [confirmation] = await Promise.all([
		page.waitForResponse((response) => response.url().endsWith('/api/auth/passkey/confirm')),
		dialog.locator('#step-up-passkey').click(),
	]);
	expect(confirmation.status()).toBe(200);
	await workspace.getByText('Granted', { exact: true }).waitFor();
	expect(central.passages).toHaveLength(before + 1);
	const sent = writes();
	expect(sent).toHaveLength(2);
	expect(sent[0]?.body).toEqual({
		machineId,
		workspaceId,
		state: 'active',
		operationId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
	});
	expect(sent[1]?.body).toEqual(sent[0]?.body);
	expect(sent[1]?.correlationId).not.toBe(sent[0]?.correlationId);
	await graph.getByText(workspaceName, { exact: true }).waitFor();
	await inspector.getByRole('button', { name: 'Revoke', exact: true }).click();
	await inspector.getByRole('button', { name: 'Confirm revoke', exact: true }).click();
	const revoke = page.getByRole('alertdialog');
	await revoke.getByText(enrollmentId, { exact: true }).waitFor();
	await revoke.getByRole('button', { name: 'Revoke machine', exact: true }).click();
	await page.getByText('Machine enrollment revoked.', { exact: true }).waitFor();
	await page.getByRole('tab', { name: 'Revoked (1)', exact: true }).waitFor();
	expect(
		central.calls
			.filter((frame) => frame.call === 'revokeOrganizationMachineEnrollment')
			.map((frame) => frame.body),
	).toEqual([{ enrollmentId, operationId: expect.stringMatching(/^[0-9a-f-]{36}$/u) }]);
	await page.getByRole('button', { name: 'Load more', exact: true }).click();
	await graph.getByText('Remote', { exact: true }).waitFor();
	expect(
		central.calls.findLast((frame) => frame.call === 'listOrganizationMachines')?.body,
	).toMatchObject({ after: machineId, limit: 50, stateFilter: 'all' });
	await page.getByRole('tab', { name: 'List', exact: true }).click();
	await page.locator('[data-machine-row="' + remote.enrollmentId + '"]').waitFor();
	expect(new URL(page.url()).searchParams.has('view')).toBe(false);
}

async function exerciseNavigation(
	proof: PlaywrightBrowserPage,
	central: Directory,
	issuer: string,
): Promise<void> {
	const { page } = proof;
	const earlierLinks = central.passages.length;
	const assets: string[] = [];
	const documents: string[] = [];
	const errors: string[] = [];
	const violations: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => {
		if (
			message.type() === 'error' ||
			(message.type() === 'warning' && /xyflow|react flow/iu.test(message.text()))
		)
			errors.push(message.text());
	});
	page.on('request', (request) => {
		const pathname = new URL(request.url()).pathname;
		if (request.resourceType() === 'document') documents.push(pathname);
		if (/^\/assets\/(?:topology-[\da-f]{16}\.css|machines-topology-[\w-]+\.js)$/u.test(pathname))
			assets.push(pathname);
	});
	await page.exposeFunction('recordPolicyViolation', (directive: string): void => {
		violations.push(directive);
	});
	await page.addInitScript(() => {
		document.addEventListener('securitypolicyviolation', (event) => {
			const record: unknown = Reflect.get(window, 'recordPolicyViolation');
			if (typeof record === 'function')
				void Reflect.apply(record, window, [event.effectiveDirective]);
		});
	});
	const ready = page.locator('[data-machine-row="' + enrollmentId + '"]');
	const open = page.getByRole('link', { name: 'Open Machines & Map' });
	const firstSocket = page
		.waitForEvent('websocket')
		.then((socket) => socket.waitForEvent('framereceived'));
	await page.goto(issuer + '/approvals');
	await firstSocket;
	const reads = (): Directory['calls'] =>
		central.calls.filter((item) => item.call === 'listOrganizationMachines');
	const inventoryRead = {
		operationId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
		limit: 50,
		stateFilter: 'all',
	};
	// Approvals loads labels. Machines owns a separately paged inventory.
	await expect.poll(() => reads().map((frame) => frame.body)).toEqual([inventoryRead]);
	expect(assets).toEqual([]);
	await page.locator('[data-sb-rail] a[href="/machines"]').click();
	await ready.waitFor();
	expect(assets).toEqual([]);
	expect(reads().map((frame) => frame.body)).toEqual([inventoryRead, inventoryRead]);
	expect(
		new Set(
			reads().map(
				(frame) => personLinkCalls.listOrganizationMachines.body.parse(frame.body).operationId,
			),
		).size,
	).toBe(2);
	await page.locator('[data-sb-rail] a[href="/organization-admin"]').click();
	await page.locator('[data-sb-view="boards-inbox"]').waitFor();
	expect(reads()).toHaveLength(2);
	await openManage(page);
	await capture(proof, 'manage');
	await open.click();
	await ready.waitFor();
	expect(documents).toEqual(['/approvals']);
	expect(central.passages).toHaveLength(earlierLinks + 1);
	expect(central.passages.at(-1)?.path).toMatch(/\/ws\/web$/u);
	expect(assets).toEqual([]);

	await page.goto(issuer + '/organization-admin');
	await openManage(page);
	const [documentResponse] = await Promise.all([
		page.waitForResponse(
			(response) =>
				response.request().isNavigationRequest() &&
				new URL(response.url()).pathname === '/machines',
		),
		open.click(),
	]);
	expect(documentResponse.status()).toBe(200);
	expect(documentResponse.headers()['content-security-policy']).toContain("style-src 'self'");
	await ready.waitFor();
	expect(documents).toEqual(['/approvals', '/organization-admin', '/machines']);
	await capture(proof, 'list');
	expect(assets).toEqual([]);
	await page.getByRole('tab', { name: 'Map', exact: true }).click();
	await exerciseMap(proof, central);
	expect(assets.filter((url) => url.endsWith('.css'))).toHaveLength(1);
	expect(assets.filter((url) => url.endsWith('.js'))).toEqual([
		expect.stringMatching(/^\/assets\/machines-topology-chunk-/u),
	]);
	await page.goto(issuer + '/machines?view=map');
	await page.locator('[data-sb-topology-canvas] .react-flow__node').first().waitFor();
	expect(violations).toEqual([]);
	expect(errors).toEqual([]);
	expect(central.violations).toEqual([]);
}

it('serves the lazy Machines map, confirmed writes and Workspaces navigation in Chromium', async () => {
	await runProofBrowserScenario(async (signal) => {
		const evidence = await mkdtemp(path.join(tmpdir(), 'live-browser-machines-'));
		const central = await startMachineDirectory();
		await withNativeBrowserCleanup(async () => {
			const harness = await startLocalAuthHarness({
				issuerHostname: 'localhost',
				turnstileSecret: 'published-test',
				centralWebSocketOrigin: central.webSocketOrigin,
			});
			await withNativeBrowserCleanup(
				async () => {
					const organizationId = await signInOwner(harness);
					const proof = await launchProofBrowser({
						evidence,
						origin: harness.issuer,
						width: desktop.width,
						colorScheme: 'dark',
						scenarioSignal: signal,
					});
					await withNativeBrowserCleanup(
						async () => {
							const { page } = proof;
							page.setDefaultTimeout(10000);
							page.setDefaultNavigationTimeout(15000);
							await page.setViewportSize(desktop);
							await installOrganizationBrowserCookie({
								page: proof,
								issuer: harness.issuer,
								cookie: harness.cookie(),
							});
							await proof.addVirtualAuthenticator();
							const initialListResponse = proof.armGetResponse(
								harness.issuer + '/api/auth/passkey/list-user-passkeys',
							);
							await page.goto(harness.issuer + '/me');
							const registration = await registerNativePasskey({
								page: proof,
								initialListResponse,
								observeAwait: executeNativeAwait,
								observeCleanup: executeNativeAwait,
							});
							expect(registration.response.status).toBe(200);
							// Security opened its own link; it ends with that document.
							await expect.poll(() => central.passages.length).toBe(1);
							await exerciseNavigation(proof, central, harness.issuer);
							expect(central.calls.every((item) => item.target === organizationId)).toBe(true);
							process.stdout.write(JSON.stringify({ host: harness.signInHost, evidence }) + '\n');
						},
						() => proof.close(),
					);
				},
				() => harness.close(),
			);
		}, central.close);
	});
});
