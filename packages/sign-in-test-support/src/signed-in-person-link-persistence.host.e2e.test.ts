import { session, uuid7Schema, personLinkCalls } from '@agent-collaboration/sign-in-core';
import { eq } from 'drizzle-orm';
import type { CDPSession, Page } from 'playwright';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { readCurrentBrowserSession } from '#sign-in-test-support/test-fixtures/current-browser-session';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import { launchPagePerformanceBrowser } from '#sign-in-test-support/test-fixtures/page-performance-observation';
import { peoplePost } from '#sign-in-test-support/test-fixtures/people-browser-login';
import { runProofBrowserScenario } from '#sign-in-test-support/test-fixtures/playwright-browser';
import { waitForBrowserEvent } from '#sign-in-test-support/test-fixtures/playwright-network';
import {
	bootstrapNavigationAdmin,
	withNavigationHost,
	signOutPath,
	type NavigationHost,
	type NavigationSession,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-browser';
import {
	startStandInCentralApprovals,
	type StandInCentralApprovals,
	type StandInCallResult,
} from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

useControlledSignInClock();
const hosts = ['node', 'cloudflare'] as const;
const selectedHost = z.enum(hosts).optional().parse(process.env['SIGN_IN_TEST_HOST']);
const selectedHosts = selectedHost === undefined ? hosts : [selectedHost];
const routerClientId = uuid7Schema.parse('019f0000-0000-7000-8000-00000000d240');
const approvalId = '019a3dce-2000-7000-8000-0000000000a9';
const focused = '/approvals/' + approvalId;
const workspaceId = '019a3dce-2000-7000-8000-0000000000b1';
const workspaceName = 'Persistence workspace';
const threadId = '019a3dce-2000-7000-8000-0000000000b2';
const security = '[data-sb-view="security"]';
const workspace = { workspaceId, name: workspaceName, description: '', state: 'active' };
function directoryReply(call: string, body: unknown): StandInCallResult {
	switch (call) {
		case 'readWorkspaceHarnessUsage':
			return {
				kind: 'handled',
				body: personLinkCalls.readWorkspaceHarnessUsage.answer.parse({
					result: 'page',
					snapshots: [],
					next: null,
				}),
			};
		case 'workspaceExtensions': {
			const { operation } = personLinkCalls.workspaceExtensions.body.parse(body);
			if (operation === 'readBundle')
				return {
					kind: 'handled',
					body: personLinkCalls.workspaceExtensions.answer.parse({
						result: 'refused',
						reason: { kind: 'bundleNotFound' },
					}),
				};
			if (operation === 'listProjections')
				return {
					kind: 'handled',
					body: personLinkCalls.workspaceExtensions.answer.parse({
						result: 'projections',
						projections: [],
						next: null,
					}),
				};
			return { kind: 'fallthrough' };
		}
		case 'listOrganizationWorkspaces':
			return {
				kind: 'handled',
				body: personLinkCalls.listOrganizationWorkspaces.answer.parse({
					workspaces: [{ workspace, callerMembership: 'activeManager' }],
					next: null,
				}),
			};
		case 'listOrganizationMachines':
			return {
				kind: 'handled',
				body: personLinkCalls.listOrganizationMachines.answer.parse({ machines: [], next: null }),
			};
		case 'readOrganizationChangeRecords':
			return {
				kind: 'handled',
				body: personLinkCalls.readOrganizationChangeRecords.answer.parse({
					result: 'records',
					records: [],
					next: null,
				}),
			};
		case 'listWorkspaceThreads':
			return {
				kind: 'handled',
				body: personLinkCalls.listWorkspaceThreads.answer.parse({
					threads: [
						{
							workspaceId,
							threadId,
							title: 'Workspace notes',
							state: 'active',
							postCount: 0,
							lastActivityAtMs: 1_796_000_000_000,
							lastPostAtMs: null,
							lastPostPreview: null,
							seatedActors: [],
						},
					],
					next: null,
				}),
			};
		case 'fetchPersonInbox':
			return {
				kind: 'handled',
				body: personLinkCalls.fetchPersonInbox.answer.parse({ items: [], next: null }),
			};
		default:
			return { kind: 'fallthrough' };
	}
}
interface Journey extends NavigationSession {
	readonly page: Page;
	readonly signal: AbortSignal;
	readonly central: StandInCentralApprovals;
	readonly loads: () => number;
	readonly mints: () => number;
	readonly sessionId: string;
	readonly closed: Promise<void>;
}

async function exerciseHost(
	host: NavigationHost,
	exercise: (journey: Journey) => Promise<void>,
	holdApproval?: () => Promise<void>,
): Promise<void> {
	await runProofBrowserScenario(async (signal) => {
		const closed = Promise.withResolvers<void>();
		const central = await startStandInCentralApprovals({
			onLinkClosed: () => closed.resolve(),
			onCall: async ({ call, body }) => {
				if (call === 'listPersonApprovals' && holdApproval) await holdApproval();
				return directoryReply(call, body);
			},
			views: [],
			endedAt: '2030-01-01T00:00:00Z',
		});
		await withNativeBrowserCleanup(
			() =>
				withNavigationHost({
					host,
					centralWebSocketOrigin: central.webSocketOrigin,
					machineLogin: {
						routerClientId,
						machineAudience: 'https://central.example.invalid/machine',
					},
					exercise: async (owner) => {
						const { harness, ownerCookie } = owner;
						expect(harness.signInHost).toBe(host);
						await bootstrapNavigationAdmin(owner);
						const current = await readCurrentBrowserSession({
							cookie: ownerCookie,
							database: harness.database,
						});
						signal.throwIfAborted();
						const browser = await launchPagePerformanceBrowser(30000);
						await withNativeBrowserCleanup(
							async () => {
								const context = await browser.newContext({
									viewport: { width: 1440, height: 900 },
									serviceWorkers: 'block',
								});
								await installOrganizationBrowserCookie({
									page: { context },
									issuer: harness.issuer,
									cookie: ownerCookie,
								});
								const page = await context.newPage();
								let documentLoadCount = 0;
								let tokenMints = 0;
								const violations: string[] = [];
								const errors: string[] = [];
								page.on('load', () => {
									documentLoadCount += 1;
								});
								page.on('request', (request) => {
									if (
										request.method() === 'POST' &&
										new URL(request.url()).pathname.endsWith('/ws/web-token')
									)
										tokenMints += 1;
								});
								page.on('pageerror', (error) => errors.push(error.name));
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
								await page.route(
									'https://challenges.cloudflare.com/turnstile/v0/api.js*',
									(request) =>
										request.fulfill({
											contentType: 'application/javascript',
											body: 'window.turnstile={render:()=>"fixture-widget",reset:()=>{},execute:()=>{}};window.onSignInTurnstileReady();',
										}),
								);
								await exercise({
									...owner,
									signal,
									closed: closed.promise,
									page,
									central,
									sessionId: current.id,
									loads: () => documentLoadCount,
									mints: () => tokenMints,
								});
								expect(violations).toEqual([]);
								expect(errors).toEqual([]);
								expect(central.violations).toEqual([]);
							},
							() => browser.close(),
						);
					},
				}),
			central.close,
		);
	});
}

async function navigate(page: Page, path: string): Promise<void> {
	const [context] = await Promise.all([
		page.waitForResponse((response) => {
			const url = new URL(response.url());
			return (
				url.pathname === '/api/fleet/signed-in-route-context' &&
				url.searchParams.get('route') === path
			);
		}),
		page
			.getByRole('navigation', { name: 'Signed-in navigation' })
			.locator('a[href="' + path + '"]')
			.click(),
	]);
	expect(context.status()).toBe(200);
}

async function settledApprovals(page: Page): Promise<void> {
	await page.locator('[data-sb-view="m2-approvals-inbox"]').waitFor();
	await page
		.getByRole('button', { name: 'Refresh', exact: true })
		.and(page.locator(':enabled'))
		.first()
		.waitFor();
}
async function revoke({ harness, sessionId }: Journey): Promise<void> {
	await harness.database.delete(session).where(eq(session.id, sessionId));
}

async function awaitWithSignal(
	promise: Promise<void>,
	signal: AbortSignal,
	step: string,
): Promise<void> {
	const aborted = Promise.withResolvers<never>();
	const onAbort = (): void => aborted.reject(new Error(`Aborted waiting for ${step}`));
	signal.addEventListener('abort', onAbort, { once: true });
	try {
		if (signal.aborted) onAbort();
		await Promise.race([aborted.promise, promise]);
	} finally {
		signal.removeEventListener('abort', onAbort);
	}
}

async function signOutFromSecurity(
	page: Page,
	cdp: CDPSession,
	signal: AbortSignal,
): Promise<number> {
	// Chromium exposes the manual redirect's wire status through CDP.
	const origin = new URL(page.url()).origin;
	let signOutRequestId: string | undefined;
	// CDP may deliver the response headers before it identifies the sign-out POST.
	const statusByRequestId = new Map<string, number>();
	const response = waitForBrowserEvent<number>({
		signal,
		subscribe(receive) {
			function rememberPost(event: {
				readonly requestId: string;
				readonly request: { readonly method: string; readonly url: string };
			}): void {
				if (event.request.method !== 'POST') return;
				const url = new URL(event.request.url);
				if (url.origin !== origin || url.pathname !== signOutPath) return;
				signOutRequestId = event.requestId;
				const statusCode = statusByRequestId.get(event.requestId);
				if (statusCode !== undefined) receive(statusCode);
			}
			function rememberStatus(event: {
				readonly requestId: string;
				readonly statusCode: number;
			}): void {
				statusByRequestId.set(event.requestId, event.statusCode);
				if (event.requestId === signOutRequestId) receive(event.statusCode);
			}
			cdp.on('Network.requestWillBeSent', rememberPost);
			cdp.on('Network.responseReceivedExtraInfo', rememberStatus);
			return (): void => {
				cdp.off('Network.requestWillBeSent', rememberPost);
				cdp.off('Network.responseReceivedExtraInfo', rememberStatus);
			};
		},
		matches: () => true,
	});
	try {
		await cdp.send('Network.enable');
		await page
			.locator(security)
			.getByRole('button', { name: 'Sign out', exact: true })
			.click({ noWaitAfter: true });
		return await response.completed;
	} finally {
		response.cancel();
	}
}

for (const host of selectedHosts) {
	it(
		'carries Approvals, Boards and Manage across Security and Back on one healthy link on ' + host,
		async () => {
			await exerciseHost(host, async ({ page, harness, mints, loads, central }) => {
				await page.goto(harness.issuer + '/me');
				await page.locator(security).waitFor();
				await navigate(page, '/people');
				await page.getByRole('table', { name: 'Members' }).waitFor();
				// The shell's badge opened the one link on Security (R18); nothing opens another.
				await expect.poll(mints).toBe(1);
				await navigate(page, '/approvals');
				await settledApprovals(page);
				await navigate(page, '/organization-admin');
				await page.locator('[data-sb-view="boards-inbox"]').waitFor();
				await page
					.locator(`[data-board-thread="${threadId}"]`)
					.getByText('Workspace notes', { exact: true })
					.waitFor();
				await page.locator('[data-boards-segment="@Mentions"]').click();
				await page.getByText('Nothing names you here.', { exact: true }).waitFor();
				await page.getByRole('tab', { name: 'Manage', exact: true }).click();
				await page
					.locator('#workspaces')
					.getByText(workspaceName, { exact: true })
					.first()
					.waitFor();
				await page.getByText('No harness accounts linked to this workspace yet.').waitFor();
				await page.getByText('No skills attached to this workspace bundle yet.').waitFor();
				await navigate(page, '/me');
				await page.locator(security).waitFor();
				const beforeBack = central.calls.length;
				await page.goBack();
				await page
					.locator('#workspaces')
					.getByText(workspaceName, { exact: true })
					.first()
					.waitFor();
				expect(central.calls.slice(beforeBack)).toEqual([]);
				expect(central.calls.map((item) => item.call)).toEqual(
					expect.arrayContaining([
						'listPersonApprovals',
						'personSessionApproval',
						'mcpPerson',
						'listOrganizationWorkspaces',
						'listOrganizationMachines',
						'listWorkspaceThreads',
						'fetchPersonInbox',
						'readOrganizationChangeRecords',
						'readWorkspaceHarnessUsage',
						'workspaceExtensions',
					]),
				);
				expect(loads()).toBe(1);
				expect(mints()).toBe(1);
				expect(central.passages).toHaveLength(1);
			});
		},
	);

	it(
		'closes the live link and clears placement before leaving Security with a reply pending on ' +
			host,
		async () => {
			const started = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const released = Promise.withResolvers<void>();
			try {
				await exerciseHost(
					host,
					async ({ page, signal, harness, organization, ownerId, closed, central, mints }) => {
						await page.goto(harness.issuer + '/approvals');
						await started.promise;
						await navigate(page, '/me');
						await page.locator(security).waitFor();
						expect(central.passages).toHaveLength(1);
						const keys = ['agent-surface', 'compose-draft', 'compose-recipient'].map(
							(kind) => `switchboard:${kind}:v1:${ownerId}:${organization.id}`,
						);
						await page.evaluate((storageKeys) => {
							for (const key of storageKeys) localStorage.setItem(key, 'fixture');
						}, keys);
						const leaving = Promise.withResolvers<void>();
						const allowDocument = Promise.withResolvers<void>();
						await page.route(harness.issuer + '/sign-in', async (route) => {
							leaving.resolve();
							await allowDocument.promise;
							await route.continue();
						});
						const cdp = await page.context().newCDPSession(page);
						try {
							try {
								expect(await signOutFromSecurity(page, cdp, signal)).toBe(303);
								await awaitWithSignal(leaving.promise, signal, 'sign-in navigation');
								// Keep the old document alive so browser navigation cannot close the link for us.
								await awaitWithSignal(closed, signal, 'the live link to close');
								release.resolve();
								await awaitWithSignal(released.promise, signal, 'the pending reply to be released');
								expect(mints()).toBe(1);
							} finally {
								allowDocument.resolve();
							}
						} finally {
							// Chromium blocks Target.detachFromTarget while page.route holds the navigation.
							await cdp.detach().catch(() => undefined);
						}
						await page.waitForURL(harness.issuer + '/sign-in');
						expect(
							await page.evaluate(
								(storageKeys) => storageKeys.map((key) => localStorage.getItem(key)),
								keys,
							),
						).toEqual([null, null, null]);
						expect(await page.locator('[data-sb-frame="switchboard-shell"]').count()).toBe(0);
						expect(mints()).toBe(1);
					},
					async () => {
						started.resolve();
						await release.promise;
						released.resolve();
					},
				);
			} finally {
				release.resolve();
			}
		},
	);

	it(
		'replaces a revoked focused document at its first mint and keeps its approval continuation on ' +
			host,
		async () => {
			await exerciseHost(host, async (journey) => {
				const { page, harness, central, mints } = journey;
				await page.route(
					'**/ws/web-token',
					async (route) => {
						await revoke(journey);
						await route.continue();
					},
					{ times: 1 },
				);
				const mint = page.waitForResponse((response) => response.url().endsWith('/ws/web-token'));
				await page.goto(harness.issuer + focused, { waitUntil: 'commit' });
				expect([401, 303]).toContain((await mint).status());
				await page.waitForURL(harness.issuer + '/sign-in?approval=' + approvalId);
				expect(mints()).toBe(1);
				expect(central.passages).toEqual([]);
			});
		},
	);

	it(
		'drops the previous organization and revalidates a persisted document before reuse on ' + host,
		async () => {
			await exerciseHost(host, async (journey) => {
				const { page, harness, ownerCookie, organization, closed, loads, central, mints } = journey;
				const created = await peoplePost(
					harness,
					'create',
					{ name: 'New organization', slug: 'new-organization' },
					ownerCookie,
				);
				expect(created.status).toBe(200);
				const { id } = z.object({ id: z.uuidv7() }).parse(await created.json());
				expect(
					(
						await peoplePost(
							harness,
							'set-active',
							{ organizationId: organization.id },
							ownerCookie,
						)
					).status,
				).toBe(200);
				await page.goto(harness.issuer + '/approvals');
				await settledApprovals(page);
				expect(central.passages).toHaveLength(1);
				const previous = central.calls.length;
				await page.getByRole('button', { name: 'Switch organization' }).click();
				await Promise.all([
					closed,
					page.waitForEvent('load'),
					page.getByRole('menuitemradio', { name: /New organization/u }).click(),
				]);
				await settledApprovals(page);
				expect(page.url()).toBe(harness.issuer + '/approvals');
				expect(loads()).toBe(2);
				expect(mints()).toBe(2);
				expect(central.passages.map((passage) => passage.path)).toEqual(
					[organization.id, id].map((target) => '/v1/organizations/' + target + '/ws/web'),
				);
				expect(central.calls.length).toBeGreaterThan(previous);
				expect(new Set(central.calls.slice(previous).map((call) => call.target))).toEqual(
					new Set([id]),
				);
				expect(await page.locator('body').innerText()).not.toContain(
					'in ' + organization.name + ' will appear here',
				);
				await revoke(journey);
				const reload = page.waitForRequest(
					(request) =>
						request.isNavigationRequest() && request.url() === harness.issuer + '/approvals',
				);
				await page.evaluate(() =>
					window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
				);
				await reload;
				await page.waitForURL(harness.issuer + '/sign-in');
				expect(await page.locator('[data-sb-frame="switchboard-shell"]').count()).toBe(0);
				expect(mints()).toBe(2);
			});
		},
	);
}
