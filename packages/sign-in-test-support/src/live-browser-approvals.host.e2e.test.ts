import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { WireApprovalRequestView } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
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

/*
 * `/approvals` in real Chromium against the real local sign-in host: the page's CSP lets the island
 * dial central's `/ws/web`, the island mints its token at sign-in's `/ws/web-token`, lists and reads
 * the person's approvals, and one tap decides each. Central is a loopback stand-in that answers the
 * provider approval calls from fixed views and the session approval list with an empty page;
 * every frame the browser sent is kept and compared exactly.
 */

const approvalId = '019a3dce-2000-7000-8000-0000000000d1';
const allowDeclineId = '019a3dce-2000-7000-8000-0000000000d2';
const questionId = '019a3dce-2000-7000-8000-0000000000d3';
/** The agent session that raised every request here (central's `CentralSessionId`). */
const agentSessionId = '019a3dce-2000-7000-8000-0000000000c1';
const approvalWindow = { raisedAt: '2026-11-23T12:00:00Z', deadline: '2099-01-01T00:00:00Z' };
const endedAt = '2026-11-23T12:05:00.007Z';

const waitingViews: readonly WireApprovalRequestView[] = [
	{
		kind: 'providerApproval',
		requestId: approvalId,
		sessionId: agentSessionId,
		offer: {
			title: 'Run the database migration',
			description: null,
			subject: 'pnpm db:migrate',
			options: [
				{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
		state: { kind: 'waiting', status: 'pending' },
		window: approvalWindow,
	},
	{
		kind: 'providerApproval',
		requestId: allowDeclineId,
		sessionId: agentSessionId,
		offer: {
			title: 'Start a review session',
			description: null,
			subject: null,
			options: [
				{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
		state: { kind: 'waiting', status: 'pending' },
		window: approvalWindow,
	},
	{
		kind: 'providerQuestion',
		requestId: questionId,
		sessionId: agentSessionId,
		offer: {
			prompt: 'Deploy the release?',
			fields: [
				{
					kind: 'boolean',
					fieldId: 1,
					label: 'Proceed',
					description: null,
					required: true,
				},
			],
		},
		state: { kind: 'waiting', status: 'pending' },
		window: approvalWindow,
	},
];

const connectSource = (csp: string | undefined): string | undefined =>
	csp
		?.split(';')
		.map((directive) => directive.trim())
		.find((directive) => directive.startsWith('connect-src '));

async function attachCspAndErrorTrackers(proof: PlaywrightBrowserPage): Promise<{
	readonly cspViolations: () => Promise<number>;
	readonly pageErrors: readonly string[];
	readonly consoleErrors: readonly string[];
}> {
	const pageErrors: string[] = [];
	const consoleErrors: string[] = [];
	proof.page.on('pageerror', (error) => {
		pageErrors.push(error.message);
	});
	proof.page.on('console', (message) => {
		if (message.type() === 'error') consoleErrors.push(message.text());
	});
	await proof.page.addInitScript(() => {
		Reflect.set(window, '__sbCspViolations', 0);
		document.addEventListener('securitypolicyviolation', () => {
			const current: unknown = Reflect.get(window, '__sbCspViolations');
			Reflect.set(window, '__sbCspViolations', (typeof current === 'number' ? current : 0) + 1);
		});
	});
	return {
		cspViolations: () => proof.evaluate('window.__sbCspViolations ?? 0', z.number()),
		pageErrors,
		consoleErrors,
	};
}

/** An unknown request: a valid, lowercase UUIDv7 that central never raised. */
const unknownApprovalId = '019a3dce-2000-7000-8000-0000000000ff';
/** `SessionJoinUnavailableCard`: one neutral message for hidden and missing requests alike. */
const notVisibleTitle = 'Request not found or no longer visible';
const notVisibleDetail =
	'It may have been decided, expired, or it is not available to your account.';

/**
 * A browser with no session at all: no Cookie header, as a signed-out visitor following a link
 * from the CLI would arrive (`harness.auth` always sends its jar's session cookie).
 */
function fetchSignedOut(issuer: string, pathname: string): Promise<Response> {
	return fetch(new URL(pathname, issuer), {
		headers: { origin: issuer, 'sec-fetch-site': 'same-origin' },
		redirect: 'manual',
	});
}

const hosts = ['node', 'cloudflare'] as const;
type SignInHost = (typeof hosts)[number];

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

async function checkLayout(
	proof: PlaywrightBrowserPage,
	width: number,
	height: number,
): Promise<void> {
	const grid = proof.page.locator('[data-sb-workbench-grid]');
	await proof.page
		.locator(width === 390 ? '[data-sb-workbench-tier="phone"]' : '[data-sb-workbench-tier="full"]')
		.waitFor();
	const box = await grid.boundingBox();
	expect(box?.y).toBe(52);
	expect(box && box.y + box.height).toBe(height);
	expect(box && box.x + box.width).toBe(width);
	expect(box?.x).toBe(width === 390 ? 0 : 56);
	const dimensions = await horizontalOverflow(proof);
	expect(dimensions.innerWidth).toBe(width);
	expect(dimensions.scrollWidth).toBeLessThanOrEqual(width);
}

async function exerciseQueue(proof: PlaywrightBrowserPage): Promise<void> {
	const { page } = proof;
	await checkLayout(proof, 1280, 840);
	const rows = page.locator('[data-approval-row]');
	const cards = page.locator('[data-sb-approval-card]');
	const context = page.getByRole('complementary', { name: 'Context' });
	expect(await context.innerText()).toContain('Workspace session');
	expect(await context.innerText()).toContain('None in loaded history.');
	expect(await context.innerText()).not.toMatch(/online|offline|Nudge|Related thread|undefined/iu);
	expect(await page.locator('[data-filter="Workspace"],[data-filter="Machine"]').count()).toBe(0);
	const search = page.getByRole('searchbox', { name: 'Search approvals' });
	await search.fill('database');
	expect(await rows.count()).toBe(1);
	expect(await rows.first().getAttribute('data-approval-row')).toBe(approvalId);
	await search.clear();
	await page.getByRole('button', { name: 'Kind', exact: true }).click();
	await page.getByRole('menuitemradio', { name: 'Provider question' }).click();
	expect(await rows.count()).toBe(1);
	expect(await rows.first().getAttribute('data-approval-row')).toBe(questionId);
	await page.getByRole('button', { name: 'Clear Kind filter' }).click();
	expect(await rows.count()).toBe(3);
	await page.locator(`[data-approval-row="${allowDeclineId}"]`).click();
	const view = page
		.locator('[data-sb-topbar-title-slot]')
		.getByRole('group', { name: 'Approvals view' });
	await view.getByRole('button', { name: 'Focus' }).click();
	expect(await cards.count()).toBe(1);
	expect(await cards.first().getAttribute('data-sb-approval-card')).toBe(allowDeclineId);
	await view.getByRole('button', { name: 'View all' }).click();
	expect(await cards.count()).toBe(3);
	await page.setViewportSize({ width: 390, height: 844 });
	await checkLayout(proof, 390, 844);
	const back = page.getByRole('button', { name: 'Back to Queue' });
	await back.click();
	await page.getByRole('button', { name: 'Refresh', exact: true }).waitFor();
	await page.getByRole('button', { name: 'Focus', exact: true }).click();
	await page.locator(`[data-approval-row="${questionId}"]`).click();
	expect(await cards.count()).toBe(1);
	expect(await cards.first().getAttribute('data-sb-approval-card')).toBe(questionId);
	await page.getByRole('button', { name: 'View all' }).click();
	await back.click();
	expect(await rows.count()).toBe(3);
	await page.setViewportSize({ width: 1280, height: 840 });
	await checkLayout(proof, 1280, 840);
}

/** Whether the page scrolls sideways at the current viewport, measured after layout settles. */
async function horizontalOverflow(proof: PlaywrightBrowserPage): Promise<{
	readonly scrollWidth: number;
	readonly innerWidth: number;
}> {
	return proof.evaluate(
		`new Promise((resolve) => requestAnimationFrame(() => resolve({
			scrollWidth: document.documentElement.scrollWidth,
			innerWidth: window.innerWidth,
		})))`,
		z.strictObject({ scrollWidth: z.number(), innerWidth: z.number() }),
	);
}

type ApprovalBrowserScenario = (input: {
	readonly proof: PlaywrightBrowserPage;
	readonly central: Awaited<ReturnType<typeof startStandInCentralApprovals>>;
	readonly harness: Awaited<ReturnType<typeof startLocalAuthHarness>>;
	readonly trackers: Awaited<ReturnType<typeof attachCspAndErrorTrackers>>;
	readonly organizationId: string;
}) => Promise<void>;

async function withApprovalsBrowser(
	host: SignInHost,
	route: 'deeplink' | 'inbox',
	run: ApprovalBrowserScenario,
): Promise<void> {
	await runProofBrowserScenario(async (signal) => {
		const evidence = await mkdtemp(path.join(tmpdir(), '2026-12-live-browser-approvals-'));
		const central = await startStandInCentralApprovals({ views: waitingViews, endedAt });
		const harness = await startLocalAuthHarness({
			host,
			turnstileSecret: 'published-test',
			issuerHostname: 'localhost',
			centralWebSocketOrigin: central.webSocketOrigin,
		});
		let proof: PlaywrightBrowserPage | undefined;

		await withNativeBrowserCleanup(
			async () => {
				if (route === 'deeplink') {
					// Act 1 and Assert 1: signed out, the deeplink keeps its request as the continuation.
					const signedOut = await fetchSignedOut(harness.issuer, `/approvals/${approvalId}`);
					expect(signedOut.status).toBe(303);
					expect(signedOut.headers.get('location')).toBe(`/sign-in?approval=${approvalId}`);
					expect(signedOut.headers.getSetCookie()).toEqual([]);
				}
				const organizationId = await signInOwner(harness);
				if (route === 'deeplink')
					expect((await harness.auth('/approvals/not-a-uuid')).status).toBe(404);
				const viewport =
					route === 'deeplink' ? { width: 1440, height: 900 } : { width: 1280, height: 840 };
				proof = await launchProofBrowser({
					evidence,
					origin: harness.issuer,
					width: viewport.width,
					colorScheme: 'dark',
					scenarioSignal: signal,
				});
				await proof.page.setViewportSize(viewport);
				proof.page.setDefaultTimeout(10_000);
				const trackers = await attachCspAndErrorTrackers(proof);
				await installOrganizationBrowserCookie({
					page: proof,
					issuer: harness.issuer,
					cookie: harness.cookie(),
				});

				await run({ proof, central, harness, trackers, organizationId });
			},
			async () => {
				await withNativeBrowserCleanup(
					async () => {
						await proof?.close();
					},
					async () => {
						await harness.close();
						await central.close();
					},
				);
			},
		);
	});
}

/**
 * D118 `/approvals/<id>` in real Chromium against the real local sign-in host: a signed-out link
 * keeps the request, the focused request decides with one tap on desktop and phone without
 * sideways scrolling, and an unknown request gets the neutral not-visible words.
 */
async function proveApprovalsDeeplink(host: SignInHost): Promise<void> {
	await withApprovalsBrowser(
		host,
		'deeplink',
		async ({ proof, central, harness, trackers, organizationId }) => {
			// Act 2: open the deeplink signed in, on a desktop viewport.
			const deeplink = await proof.page.goto(`${harness.issuer}/approvals/${approvalId}`);
			const focused = proof.page.locator('[data-sb-focused-approval]');
			await proof.page.locator('[data-sb-focused-approval="live"]').waitFor();
			const focusedCard = proof.page.locator(`[data-sb-approval-card="${approvalId}"]`);
			await focusedCard.waitFor();

			// Assert 2: the focused page dials central only, focuses the request, and fits.
			expect(deeplink?.status()).toBe(200);
			expect(connectSource(deeplink?.headers()['content-security-policy'])).toBe(
				`connect-src 'self' ${central.webSocketOrigin}`,
			);
			expect(await focused.getByRole('link', { name: 'Back to all approvals' }).count()).toBe(1);
			expect(
				await proof.page
					.locator('[data-sb-approval-card]')
					.first()
					.getAttribute('data-sb-approval-card'),
			).toBe(approvalId);
			// The focused request is read on its own, ahead of the inbox listing.
			expect(central.calls[0]).toMatchObject({
				call: 'readPersonApproval',
				target: organizationId,
				body: { requestId: approvalId },
			});
			await checkLayout(proof, 1440, 900);
			await proof.page.getByRole('tab', { name: 'All 3', selected: true }).waitFor();
			expect(
				await proof.page.locator('[data-approval-row]').first().getAttribute('aria-pressed'),
			).toBe('true');
			expect(
				await proof.page
					.locator('[data-approvals-card-selected="true"]')
					.getAttribute('data-approvals-card-item'),
			).toBe(approvalId);
			const desktop = await horizontalOverflow(proof);
			expect(desktop.innerWidth).toBe(1440);
			expect(desktop.scrollWidth).toBeLessThanOrEqual(desktop.innerWidth);

			// Act 3 and Assert 3: on a phone the focused card still fits without sideways scrolling.
			await proof.page.setViewportSize({ width: 390, height: 844 });
			const phone = await horizontalOverflow(proof);
			expect(phone.innerWidth).toBe(390);
			expect(phone.scrollWidth).toBeLessThanOrEqual(phone.innerWidth);
			expect(await focusedCard.isVisible()).toBe(true);
			await checkLayout(proof, 390, 844);
			await proof.page.reload();
			await proof.page.locator('[data-sb-focused-approval="live"]').waitFor();
			await focusedCard.waitFor();
			expect(
				await proof.page
					.locator('[data-approvals-card-item]')
					.first()
					.getAttribute('data-approvals-card-selected'),
			).toBe('true');
			expect(
				await proof.page
					.locator('[data-sb-approval-card]')
					.first()
					.getAttribute('data-sb-approval-card'),
			).toBe(approvalId);

			// Act 4: one tap on the focused card's first option, with no second factor asked.
			await proof.page
				.locator(`[data-sb-approval-card="${approvalId}"] button[aria-keyshortcuts="1"]`)
				.click();
			await proof.page
				.locator(`[data-sb-approval-card="${approvalId}"][data-sb-approval-status="decided"]`)
				.waitFor();

			// Assert 4: central saved exactly that decision, and the page stayed clean.
			const decisions = central.calls.filter((sent) => sent.call === 'decidePersonApproval');
			expect(decisions.map(({ body }) => body)).toMatchObject([
				{ requestId: approvalId, answer: { kind: 'approval', optionId: 1 } },
			]);
			expect(central.view(approvalId)?.state.kind).toBe('ended');
			expect(await proof.page.locator('#step-up').count()).toBe(0);
			expect(await trackers.cspViolations()).toBe(0);

			// Act 5: an unknown request's deeplink, back on a desktop viewport.
			await proof.page.setViewportSize({ width: 1440, height: 900 });
			const unknown = await proof.page.goto(`${harness.issuer}/approvals/${unknownApprovalId}`);
			await proof.page.locator('[data-sb-focused-approval="not-visible"]').waitFor();

			// Assert 5: the same neutral words hidden and missing requests share, naming nothing.
			expect(unknown?.status()).toBe(200);
			expect(connectSource(unknown?.headers()['content-security-policy'])).toBe(
				`connect-src 'self' ${central.webSocketOrigin}`,
			);
			const unavailable = focused.locator('[data-sb-approval-unavailable]');
			expect(await unavailable.getByText(notVisibleTitle, { exact: true }).count()).toBe(1);
			expect(await unavailable.getByText(notVisibleDetail, { exact: true }).count()).toBe(1);
			expect(await focused.innerHTML()).not.toContain(unknownApprovalId);
			await proof.page.setViewportSize({ width: 390, height: 844 });
			await checkLayout(proof, 390, 844);
			await unavailable.getByText(notVisibleTitle, { exact: true }).waitFor();
			expect(await focused.innerHTML()).not.toContain(unknownApprovalId);
			expect(
				await proof.page.locator(`[data-sb-approval-card="${unknownApprovalId}"]`).count(),
			).toBe(0);
			expect(
				central.calls.filter((sent) => sent.call === 'readPersonApproval').map(({ body }) => body),
			).toContainEqual({ requestId: unknownApprovalId });
			expect(central.violations).toEqual([]);
			expect(await trackers.cspViolations()).toBe(0);
			expect(trackers.pageErrors).toEqual([]);
			expect(trackers.consoleErrors).toEqual([]);
		},
	);
}

async function proveInbox(host: SignInHost): Promise<void> {
	await withApprovalsBrowser(
		host,
		'inbox',
		async ({ proof, central, harness, trackers, organizationId }) => {
			const minted = proof.page.waitForResponse(
				(response) =>
					response.request().method() === 'POST' &&
					new URL(response.url()).pathname ===
						`/api/fleet/organizations/${organizationId}/ws/web-token`,
			);

			// Act 1: open /approvals and let the island load central's approvals.
			const navigation = await proof.page.goto(`${harness.issuer}/approvals`);
			const mint = await minted;
			const cards = proof.page.locator('[data-sb-approval-card]');
			await proof.page.locator(`[data-sb-approval-card="${questionId}"]`).waitFor();

			// Assert 1: the CSP names central exactly, the mint answered central's /ws/web, and the
			// browser dialled it with the page's Origin and the minted token.
			expect(navigation?.status()).toBe(200);
			expect(connectSource(navigation?.headers()['content-security-policy'])).toBe(
				`connect-src 'self' ${central.webSocketOrigin}`,
			);
			expect(mint.status()).toBe(200);
			expect(z.object({ url: z.string() }).parse(await mint.json()).url).toBe(
				`${central.webSocketOrigin}/v1/organizations/${organizationId}/ws/web`,
			);
			expect(await cards.count()).toBe(3);
			expect(central.passages).toHaveLength(1);
			expect(central.passages[0]).toMatchObject({
				path: `/v1/organizations/${organizationId}/ws/web`,
				origins: [new URL(harness.issuer).origin],
				subprotocols: ['switchboard.v1', 'bearer.<token>'],
				bearerClaims: { token_profile: 'person-ws-web', organization_id: organizationId },
			});
			// The session listing queues alongside the waiting listing. The inbox reads and
			// publishes waiting provider details before it lists history with filter 'all'.
			// Every provider request here is waiting, so the history listing adds no reads.
			const loadCalls = [
				{ call: 'listPersonApprovals', target: organizationId, body: { filter: 'waiting' } },
				{
					call: 'personSessionApproval',
					target: organizationId,
					body: {
						operation: 'listMyMachineSessionApprovals',
						workspaceId: null,
						kind: null,
						after: null,
						limit: 100,
					},
				},
				...[approvalId, allowDeclineId, questionId].map((requestId) => ({
					call: 'readPersonApproval',
					target: organizationId,
					body: { requestId },
				})),
				{ call: 'listPersonApprovals', target: organizationId, body: { filter: 'all' } },
			];
			expect(central.calls.map(({ call, target, body }) => ({ call, target, body }))).toEqual(
				loadCalls,
			);
			const inbox = proof.page.locator('[data-sb-view="m2-approvals-inbox"]');
			await inbox.getByRole('tab', { name: 'Waiting 3', selected: true }).waitFor();
			const allowDeclineCard = proof.page.locator(`[data-sb-approval-card="${allowDeclineId}"]`);
			const questionCard = proof.page.locator(`[data-sb-approval-card="${questionId}"]`);
			// Central's person decisions have no abort, so the live inbox offers none.
			expect(await questionCard.getByRole('button', { name: 'Abort', exact: true }).count()).toBe(
				0,
			);

			await exerciseQueue(proof);
			// Act 2: one tap on each card.
			await allowDeclineCard.getByRole('button', { name: 'Allow', exact: true }).click();
			await proof.page
				.locator(`[data-sb-approval-card="${allowDeclineId}"][data-sb-approval-status="decided"]`)
				.waitFor();
			await proof.page
				.locator(`[data-sb-approval-card="${approvalId}"] button[aria-keyshortcuts="1"]`)
				.click();
			await proof.page
				.locator(`[data-sb-approval-card="${approvalId}"][data-sb-approval-status="decided"]`)
				.waitFor();
			await questionCard.getByRole('button', { name: 'Yes', exact: true }).click();
			await questionCard.getByRole('button', { name: 'Submit answer', exact: true }).click();
			await proof.page
				.locator(`[data-sb-approval-card="${questionId}"][data-sb-approval-status="decided"]`)
				.waitFor();
			await inbox.getByRole('tab', { name: 'All 3' }).click();
			expect(await inbox.locator('[data-sb-approval-status="waiting"]').count()).toBe(0);
			expect(await inbox.locator('[data-sb-approval-status="decided"]').count()).toBe(3);

			// Assert 2: exactly one decision per card, in central's own wire shape, each its own
			// operation, each followed by a read of that request; no second factor was asked.
			const decisions = central.calls.filter((sent) => sent.call === 'decidePersonApproval');
			const decisionBodies = z
				.array(
					z.strictObject({
						requestId: z.string(),
						operationId: z.uuidv7(),
						answer: z.unknown(),
					}),
				)
				.parse(decisions.map((sent) => sent.body));
			expect(decisionBodies.map(({ requestId, answer }) => ({ requestId, answer }))).toStrictEqual([
				{ requestId: allowDeclineId, answer: { kind: 'approval', optionId: 1 } },
				{ requestId: approvalId, answer: { kind: 'approval', optionId: 1 } },
				{
					requestId: questionId,
					answer: {
						kind: 'question',
						answer: {
							kind: 'answered',
							fields: [{ fieldId: 1, value: { kind: 'boolean', value: true } }],
						},
					},
				},
			]);
			expect(new Set(decisionBodies.map(({ operationId }) => operationId)).size).toBe(3);
			const afterLoad = central.calls
				.slice(loadCalls.length)
				.map(({ call, body }) => ({ call, body }));
			expect(afterLoad.map(({ call }) => call)).toEqual([
				'decidePersonApproval',
				'readPersonApproval',
				'decidePersonApproval',
				'readPersonApproval',
				'decidePersonApproval',
				'readPersonApproval',
			]);
			for (const requestId of [allowDeclineId, approvalId, questionId])
				expect(central.view(requestId)?.state.kind).toBe('ended');
			expect(central.passages).toHaveLength(1);
			expect(central.violations).toEqual([]);
			expect(await trackers.cspViolations()).toBe(0);
			expect(trackers.pageErrors).toEqual([]);
			expect(trackers.consoleErrors).toEqual([]);

			// Assert 3: pages that dial nothing name only themselves.
			const security = await proof.page.goto(`${harness.issuer}/me`);
			expect(security?.status()).toBe(200);
			expect(connectSource(security?.headers()['content-security-policy'])).toBe(
				"connect-src 'self'",
			);
			const people = await proof.page.goto(`${harness.issuer}/people`);
			expect(people?.status()).toBe(200);
			expect(connectSource(people?.headers()['content-security-policy'])).toBe(
				"connect-src 'self'",
			);
		},
	);
}

it.each(hosts)(
	"/approvals in Chromium on %s: CSP admits central's /ws/web, the island mints, lists, reads and decides each request with one tap",
	proveInbox,
);
it.each(hosts)(
	'/approvals/<id> on %s in Chromium (D118): a signed-out link keeps the request, the focused request decides with one tap on desktop and phone, and an unknown request stays neutral',
	proveApprovalsDeeplink,
);
