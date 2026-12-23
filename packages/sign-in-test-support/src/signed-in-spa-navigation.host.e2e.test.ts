import {
	deviceCode,
	member,
	passkey,
	session,
	uuid7Schema,
} from '@agent-collaboration/sign-in-core';
import {
	createComposeDraft,
	composeDraftStorageKey,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import { and, eq } from 'drizzle-orm';
import type { Page, Response as BrowserResponse } from 'playwright';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { readCurrentBrowserSession } from '#sign-in-test-support/test-fixtures/current-browser-session';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import { launchPagePerformanceBrowser } from '#sign-in-test-support/test-fixtures/page-performance-observation';
import { peoplePost } from '#sign-in-test-support/test-fixtures/people-browser-login';
import { runProofBrowserScenario } from '#sign-in-test-support/test-fixtures/playwright-browser';
import {
	bootstrapNavigationAdmin,
	navigationOwnerEmail,
	peopleListPath,
	withNavigationHost,
	runNavigationSteps,
	type NavigationHost,
	type NavigationSession,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-browser';
import {
	startStandInCentralApprovals,
	type StandInCentralApprovals,
} from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

useControlledSignInClock();
const hosts = ['node', 'cloudflare'] as const;
const selectedHost = z.enum(hosts).optional().parse(process.env['SIGN_IN_TEST_HOST']);
const selectedHosts = selectedHost === undefined ? hosts : [selectedHost];
const routerClientId = uuid7Schema.parse('019f0000-0000-7000-8000-00000000d240');
const approvalId = '019a3dce-2000-7000-8000-0000000000a9';
const focused = '/approvals/' + approvalId;
const frame = '[data-sb-frame="switchboard-shell"]';
const composer = '[data-sb-compose-state="open"]';
const contextPath = '/api/fleet/signed-in-route-context';
const deviceLabel = 'Test laptop';
const draftText = 'Unsent board reply';
const promptText = 'Keep my question open';

interface Journey extends NavigationSession {
	readonly page: Page;
	readonly central: StandInCentralApprovals;
	readonly loads: () => number;
	readonly mints: () => number;
	readonly sessionId: string;
}

async function exerciseHost(
	host: NavigationHost,
	exercise: (journey: Journey) => Promise<void>,
): Promise<void> {
	await runProofBrowserScenario(async (signal) => {
		const central = await startStandInCentralApprovals({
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

async function seedApprovals({ harness, ownerId, organization }: NavigationSession): Promise<void> {
	await harness.database.insert(passkey).values({
		id: controlledSignInIds.nextId(),
		userId: ownerId,
		name: 'Navigation passkey',
		publicKey: Buffer.from('test-only-public-key').toString('base64'),
		credentialID: controlledSignInIds.nextId(),
		counter: 0,
		deviceType: 'singleDevice',
		backedUp: false,
		createdAt: new Date(controlledSignInClock.now()),
	});
	await harness.database.insert(deviceCode).values({
		id: controlledSignInIds.nextId(),
		deviceCode: controlledSignInIds.nextId(),
		userCode: 'ABCDWXYZ',
		userId: ownerId,
		expiresAt: new Date(controlledSignInClock.now() + 60000),
		status: 'pending',
		pollingInterval: 5000,
		clientId: routerClientId,
		scope: 'offline_access',
		machineId: controlledSignInIds.nextId(),
		machineLabel: deviceLabel,
		organizationId: organization.id,
		enrollmentId: controlledSignInIds.nextId(),
	});
}

function pushRoute(page: Page, path: string): Promise<void> {
	return page.evaluate((href) => window.history.pushState({}, '', href), path);
}

function waitForContext(page: Page, path: string): Promise<BrowserResponse> {
	return page.waitForResponse((response) => {
		const url = new URL(response.url());
		return url.pathname === contextPath && url.searchParams.get('route') === path;
	});
}

function waitForPeopleList(page: Page): Promise<BrowserResponse> {
	return page.waitForResponse((response) => new URL(response.url()).pathname === peopleListPath);
}

async function openSecurity({ page, harness, central }: Journey): Promise<void> {
	const response = await page.goto(harness.issuer + '/me');
	expect(response?.status()).toBe(200);
	expect(response?.headers()['content-security-policy']?.split('; ')).toContain(
		"connect-src 'self' " + central.webSocketOrigin,
	);
	const html = await response?.text();
	expect(html).not.toContain('__switchboardPrebootWebToken');
	expect(html).not.toContain('__switchboardPrebootPersonLink');
	await page.locator(frame + ' [data-sb-view="security"]').waitFor();
}

const facts = z.object({
	kind: z.literal('signed-in-app'),
	navigation: z.object({
		page: z.literal('/approvals'),
		pendingDevices: z.array(z.object({ machineLabel: z.string(), userCode: z.string() })).min(1),
		hasEnrolledPasskey: z.literal(true),
	}),
});

async function checkNavigation(journey: Journey, mode: 'link' | 'history'): Promise<void> {
	const { page, harness, organization, loads, mints, central } = journey;
	await seedApprovals(journey);
	const seededDraft = createComposeDraft({
		kind: 'boardThread',
		workspaceId: controlledSignInIds.nextId(),
		workspaceLabel: 'Navigation',
		threadId: controlledSignInIds.nextId(),
		threadLabel: 'Draft',
	});
	await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
		key: composeDraftStorageKey(journey.ownerId, organization.id),
		value: JSON.stringify(seededDraft),
	});
	await openSecurity(journey);
	await page.getByText('Navigation passkey', { exact: true }).first().waitFor();
	const editor = page.locator(composer + ' [contenteditable="true"]');
	await editor.fill(draftText);
	await page.keyboard.press('Control+k');
	const prompt = page.getByRole('combobox', { name: 'Ask Switchboard' });
	await prompt.fill(promptText);
	const identity = await page.evaluateHandle(
		({ frameSelector, composerSelector }) => ({
			owner: window,
			shell: document.querySelector(frameSelector),
			draft: document.querySelector(composerSelector),
		}),
		{ frameSelector: frame, composerSelector: composer },
	);
	const assertSurvival = async (): Promise<void> => {
		expect(loads()).toBe(1);
		expect(
			await identity.evaluate(
				({ owner, shell, draft }) =>
					owner === window &&
					shell !== null &&
					shell === document.querySelector('[data-sb-frame="switchboard-shell"]') &&
					draft !== null &&
					draft === document.querySelector('[data-sb-compose-state="open"]'),
			),
		).toBe(true);
		expect(await editor.textContent()).toContain(draftText);
		expect(await prompt.inputValue()).toBe(promptText);
		expect(await page.locator('[data-agent-openness="open"]').first().isVisible()).toBe(true);
	};
	await assertSurvival();
	expect(mints()).toBe(0);
	const go = async (path: string): Promise<BrowserResponse> => {
		const context = waitForContext(page, path);
		const transition =
			mode === 'history'
				? pushRoute(page, path)
				: page
						.getByRole('navigation', { name: 'Signed-in navigation' })
						.locator('a[href="' + path + '"]')
						.click();
		const [response] = await Promise.all([
			Promise.race([
				context,
				page.waitForEvent('load').then(() => {
					expect(loads()).toBe(1);
					throw new Error('Unexpected document navigation');
				}),
			]),
			transition,
		]);
		expect(response.status()).toBe(200);
		expect(response.headers()['cache-control']).toBe('no-store');
		return response;
	};
	const [, peopleList] = await Promise.all([go('/people'), waitForPeopleList(page)]);
	expect(peopleList.status()).toBe(200);
	await page
		.getByRole('table', { name: 'Members' })
		.getByText(navigationOwnerEmail, { exact: true })
		.waitFor();
	await assertSurvival();
	expect(mints()).toBe(0);
	const mint = page.waitForResponse((response) => response.url().endsWith('/ws/web-token'));
	const firstFrame = page
		.waitForEvent('websocket')
		.then((socket) => socket.waitForEvent('framereceived'));
	const [admitted, minted] = await Promise.all([go('/approvals'), mint, firstFrame]);
	expect(minted.status()).toBe(200);
	await page.getByText(deviceLabel, { exact: false }).first().waitFor();
	const observed = facts.parse(await admitted.json());
	expect(observed.navigation.pendingDevices).toContainEqual({
		machineLabel: deviceLabel,
		userCode: 'ABCDWXYZ',
	});
	expect(mints()).toBe(1);
	expect(central.passages).toHaveLength(1);
	await assertSurvival();
	const direct = await page.context().newPage();
	try {
		const directMint = direct.waitForResponse((response) =>
			response.url().endsWith('/ws/web-token'),
		);
		const directFirstFrame = direct
			.waitForEvent('websocket')
			.then((socket) => socket.waitForEvent('framereceived'));
		const [, directMinted] = await Promise.all([
			direct.goto(harness.issuer + '/approvals'),
			directMint,
			directFirstFrame,
		]);
		expect(directMinted.status()).toBe(200);
		await direct.getByText(deviceLabel, { exact: false }).first().waitFor();
		const serialized = await direct
			.locator('[data-sign-in-island]')
			.getAttribute('data-island-state');
		expect(facts.parse(JSON.parse(serialized ?? 'null'))).toEqual(observed);
		const topbarChip = '[data-sb-top-bar="desktop"] [data-sb-topbar-chip="approvals"]';
		const railDot = '[data-sb-rail-item="approvals"] [data-sb-rail-badge]';
		expect(await page.locator(topbarChip).count()).toBe(0);
		expect(await direct.locator(topbarChip).count()).toBe(0);
		expect(await page.locator(railDot).count()).toBe(1);
		expect(await page.locator(railDot).isVisible()).toBe(true);
		expect(await direct.locator(railDot).count()).toBe(1);
		expect(await direct.locator(railDot).isVisible()).toBe(true);
		const pageWaitingTab = page.getByRole('tab', { name: 'Waiting 1' });
		const directWaitingTab = direct.getByRole('tab', { name: 'Waiting 1' });
		await pageWaitingTab.waitFor();
		await directWaitingTab.waitFor();
		expect(await directWaitingTab.textContent()).toBe(await pageWaitingTab.textContent());
	} finally {
		await direct.close();
	}
	// The direct document above owns the second passage. This page keeps its first.
	expect(central.passages).toHaveLength(2);
	await go('/organization-admin');
	await page.locator('[data-sb-view="boards-inbox"]').waitFor();
	await page
		.locator('#status')
		.filter({ hasText: 'Switchboard could not load this information. Refresh to try again.' })
		.waitFor({ state: 'attached' });
	expect(mints()).toBe(1);
	await assertSurvival();
	const [back] = await Promise.all([waitForContext(page, '/approvals'), page.goBack()]);
	expect(back.status()).toBe(200);
	await page.getByText(deviceLabel, { exact: false }).first().waitFor();
	await page
		.getByRole('button', { name: 'Refresh', exact: true })
		.and(page.locator(':enabled'))
		.first()
		.waitFor();
	expect(mints()).toBe(1);
	expect(central.passages).toHaveLength(2);
	await assertSurvival();
}

for (const host of selectedHosts) {
	it.each(['history', 'link'] as const)(
		'preserves the document, draft, agent and live facts by %s on ' + host,
		async (mode) => {
			await exerciseHost(host, (journey) => checkNavigation(journey, mode));
		},
	);

	it('navigates from a command match without reloading on ' + host, async () => {
		await exerciseHost(host, async (journey) => {
			const { page, loads } = journey;
			await openSecurity(journey);
			await page.keyboard.press('Control+k');
			await page.getByRole('combobox', { name: 'Ask Switchboard' }).fill('people');
			const [contextResponse, peopleList] = await Promise.all([
				waitForContext(page, '/people'),
				waitForPeopleList(page),
				page.getByRole('option', { name: 'Go to People' }).click(),
			]);
			expect(contextResponse.status()).toBe(200);
			expect(peopleList.status()).toBe(200);
			await page
				.getByRole('table', { name: 'Members' })
				.getByText(navigationOwnerEmail, { exact: true })
				.waitFor();
			expect(loads()).toBe(1);
		});
	});

	it(
		'focuses canonical approvals and refuses malformed paths before any Central read on ' + host,
		async () => {
			await exerciseHost(host, async (journey) => {
				const { page, harness, central, loads } = journey;
				await openSecurity(journey);
				await pushRoute(page, focused);
				const unavailable = page.locator('[data-sb-focused-approval="not-visible"]');
				await unavailable.waitFor();
				expect(loads()).toBe(1);
				expect(
					central.calls
						.filter((call) => call.call === 'readPersonApproval')
						.map((call) => call.body),
				).toEqual([{ requestId: approvalId }]);
				await runNavigationSteps(
					[
						'/approvals/NOT-UUID',
						focused.toUpperCase().replace('/APPROVALS', '/approvals'),
						focused + '/extra',
						'/approvals/019a3dce-2000-4000-8000-0000000000a9',
					],
					async (path) => {
						expect((await harness.auth(path)).status).toBe(404);
						await pushRoute(page, path);
						await page.getByRole('alert').filter({ hasText: 'This page is unavailable' }).waitFor();
						expect(loads()).toBe(1);
						expect(central.calls.filter((call) => call.call === 'readPersonApproval')).toHaveLength(
							1,
						);
						await pushRoute(page, '/me');
						await page.locator('[data-sb-view="security"]').waitFor();
					},
				);
				expect((await page.goto(harness.issuer + focused))?.status()).toBe(200);
				await unavailable.waitFor();
				expect(
					central.calls
						.filter((call) => call.call === 'readPersonApproval')
						.map((call) => call.body),
				).toEqual([{ requestId: approvalId }, { requestId: approvalId }]);
			});
		},
	);

	it('rechecks role and membership, preserving the signed-in member on ' + host, async () => {
		await exerciseHost(host, async (journey) => {
			const { page, harness, ownerId, organization, loads, sessionId } = journey;
			await openSecurity(journey);
			await harness.database
				.update(member)
				.set({ role: 'member' })
				.where(and(eq(member.userId, ownerId), eq(member.organizationId, organization.id)));
			expect((await harness.auth('/people')).status).toBe(403);
			const [denied] = await Promise.all([
				waitForContext(page, '/people'),
				pushRoute(page, '/people'),
			]);
			expect(denied.status()).toBe(403);
			expect(await denied.json()).toEqual({ kind: 'refused' });
			await page.getByRole('alert').filter({ hasText: 'unavailable' }).waitFor();
			expect(await page.getByRole('table', { name: 'Members' }).count()).toBe(0);
			expect(loads()).toBe(1);
			await pushRoute(page, '/me');
			await page.locator('[data-sb-view="security"]').waitFor();
			expect((await harness.auth('/organization-admin')).status).toBe(200);
			const [allowed] = await Promise.all([
				waitForContext(page, '/organization-admin'),
				pushRoute(page, '/organization-admin'),
			]);
			expect(allowed.status()).toBe(200);
			expect(await allowed.json()).toMatchObject({
				navigation: { showOrganizationAdmin: false, destinations: ['/approvals', '/me'] },
			});
			await page.locator('[data-sb-view="boards-inbox"]').waitFor();
			await harness.database
				.update(session)
				.set({ activeOrganizationId: null })
				.where(eq(session.id, sessionId));
			const [missing] = await Promise.all([
				waitForContext(page, '/me'),
				pushRoute(page, '/me'),
				page.waitForURL('**/owner-ready'),
			]);
			expect(missing.status()).toBe(403);
			expect(loads()).toBe(2);
		});
	});

	it.each(['/people', focused])(
		'preserves sign-in continuation on revocation for %s on ' + host,
		async (path) => {
			await exerciseHost(host, async (journey) => {
				const { page, harness, sessionId, loads } = journey;
				await openSecurity(journey);
				await harness.database.delete(session).where(eq(session.id, sessionId));
				const target =
					harness.issuer + '/sign-in' + (path === focused ? '?approval=' + approvalId : '');
				const [refusal] = await Promise.all([
					waitForContext(page, path),
					page.waitForURL(target),
					pushRoute(page, path),
				]);
				expect(refusal.status()).toBe(401);
				expect(loads()).toBe(2);
			});
		},
	);

	it('revalidates a revoked session at token preboot on ' + host, async () => {
		await exerciseHost(host, async (journey) => {
			const { page, harness, sessionId } = journey;
			await page.route('**/ws/web-token', async (route) => {
				await harness.database.delete(session).where(eq(session.id, sessionId));
				await route.continue();
			});
			const mint = page.waitForResponse((response) => response.url().endsWith('/ws/web-token'));
			await page.goto(harness.issuer + focused, { waitUntil: 'commit' });
			expect((await mint).status()).toBe(401);
			await page.waitForURL(harness.issuer + '/sign-in?approval=' + approvalId);
		});
	});

	it('switches organization via a new approvals document on ' + host, async () => {
		await exerciseHost(host, async (journey) => {
			const { page, harness, ownerCookie, organization, sessionId, loads } = journey;
			const created = await peoplePost(
				harness,
				'create',
				{ name: 'Second shell membership', slug: 'second-shell-membership' },
				ownerCookie,
			);
			expect(created.status).toBe(200);
			const { id } = z.object({ id: z.uuidv7() }).parse(await created.json());
			expect(
				(await peoplePost(harness, 'set-active', { organizationId: organization.id }, ownerCookie))
					.status,
			).toBe(200);
			await openSecurity(journey);
			await page.getByRole('button', { name: 'Switch organization' }).click();
			await Promise.all([
				page.waitForURL('**/approvals'),
				page.getByRole('menuitemradio', { name: /Second shell membership/u }).click(),
			]);
			expect(loads()).toBe(2);
			expect(
				await harness.database
					.select({ id: session.activeOrganizationId })
					.from(session)
					.where(eq(session.id, sessionId)),
			).toEqual([{ id }]);
		});
	});

	it('isolates setup, error, consent, device, sign-in and legacy People on ' + host, async () => {
		await exerciseHost(host, async ({ page, harness, organization }) => {
			const scripts: string[] = [];
			page.on('request', (request) => {
				if (request.resourceType() === 'script') scripts.push(request.url());
			});
			await runNavigationSteps(
				[
					'/owner-ready',
					'/api/auth/error',
					'/consent',
					'/api/auth/organization/people?organizationId=' + organization.id,
					'/device',
					'/sign-in',
				],
				async (path) => {
					if (path === '/sign-in') await page.context().clearCookies();
					const response = await page.goto(harness.issuer + path);
					expect(response?.status()).toBe(200);
					const html = await response?.text();
					expect(html).toContain(
						path === '/device' ? '/assets/device-island-' : '/assets/ceremony-island-',
					);
					expect(html).not.toContain('signed-in-app-island');
					expect(html).not.toContain('__switchboardPrebootWebToken');
					expect(html).not.toContain('__switchboardPrebootPersonLink');
					if (path !== '/device')
						expect(response?.headers()['content-security-policy']?.split('; ')).toContain(
							path === '/sign-in'
								? "connect-src 'self' https://challenges.cloudflare.com"
								: "connect-src 'self'",
						);
				},
			);
			expect(scripts.filter((url) => url.includes('signed-in-app-island'))).toEqual([]);
		});
	});
}
