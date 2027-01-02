import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { WireApprovalRequestView } from '@agent-collaboration/sign-in-core';
import type { Page } from 'playwright';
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
import {
	checkPortalApprovals,
	checkPortalDeeplink,
	portalFaults,
} from '#sign-in-test-support/test-fixtures/portal-approval-browser-checks';
import { portalScenario } from '#sign-in-test-support/test-fixtures/portal-approval-scenarios';
import {
	awaitApprovalReadsAfter,
	countedApprovalReads,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-browser';
import { startStandInCentralApprovals } from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

useControlledSignInClock();

// Real sign-in hosts with a loopback Central that records each person-link frame.
const approvalId = '019a3dce-2000-7000-8000-0000000000d1';
const allowDeclineId = '019a3dce-2000-7000-8000-0000000000d2';
const questionId = '019a3dce-2000-7000-8000-0000000000d3';
/** The agent session that raised every request here (central's `CentralSessionId`). */
const agentSessionId = '019a3dce-2000-7000-8000-0000000000c1';
const approvalWindow = { raisedAt: '2026-11-23T12:00:00Z', deadline: '2099-01-01T00:00:00Z' };
const endedAt = '2026-11-23T12:05:00.007Z';

/** What each request says. The proofs below compare the page with these texts. */
const migrationTexts = {
	title: 'Run the database migration',
	description: 'The new column has to exist before the workers restart; the old one stays.',
	subject: 'pnpm db:migrate',
};
const reviewTexts = {
	title: 'Start a review session',
	description:
		'Review these before the release:\n  1. *.ts under packages/_shared_\n  2. the "live" page  (two spaces)\n\n[x]: https://example.invalid/checklist\nThen stop & report <b>every</b> finding.',
	subject: "review --scope 'packages/*' --out ./notes_v2.txt",
};
const questionTexts = {
	prompt: 'Deploy the release?',
	label: 'Proceed',
	description: 'Yes starts the rollout at once; *nothing* else asks again.',
};

const waitingViews: readonly WireApprovalRequestView[] = [
	{
		kind: 'providerApproval',
		requestId: approvalId,
		sessionId: agentSessionId,
		offer: {
			...migrationTexts,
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
			...reviewTexts,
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
			prompt: questionTexts.prompt,
			fields: [
				{
					kind: 'boolean',
					fieldId: 1,
					label: questionTexts.label,
					description: questionTexts.description,
					required: true,
				},
			],
		},
		state: { kind: 'waiting', status: 'pending' },
		window: approvalWindow,
	},
];

const toolRequestId = '019a3dce-2000-7000-8000-0000000000e1';
const timedOutToolRequestId = '019a3dce-2000-7000-8000-0000000000e2';
const cancelledToolRequestId = '019a3dce-2000-7000-8000-0000000000e3';
const futureRequestId = '019a3dce-2000-7000-8000-0000000000e4';

type ToolRequestView = Extract<WireApprovalRequestView, { readonly kind: 'providerToolRequest' }>;
/** A tool request that is longer than any window here. */
function longToolRequest(requestId: string, state: ToolRequestView['state']): ToolRequestView {
	return {
		kind: 'providerToolRequest',
		requestId,
		sessionId: agentSessionId,
		offer: {
			title: 'Change the hosts file',
			tool: 'edit_file',
			kind: 'edit',
			input: {
				kind: 'reported',
				json: '{"account":9007199254740993,"ratio":1.0,"command":"sudo \u202etee /etc/hosts"}',
			},
			changes: [
				{ path: '/etc/hosts.new', oldText: null, newText: '# added by the agent\n10.0.0.7 build' },
				{
					path: '/etc/hosts',
					oldText: '127.0.0.1 localhost\n\n  # keep *this* line',
					newText: Array.from(
						{ length: 200 },
						(_, index) => `10.0.0.7 build-${String(index)}`,
					).join('\n'),
				},
			],
			texts: [
				'The build host moved, so its name has to point at the new address.',
				'{"type":"diff","path":"/etc/hosts"}',
			],
			locations: [{ path: '/etc/hosts', line: 7 }],
			attachments: [{ kind: 'image', name: 'shot.png', size: 1_500_000 }],
			options: [
				{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
		state,
		window: approvalWindow,
	};
}
function endedWithout(
	ending: Extract<ToolRequestView['state'], { kind: 'ended' }>['ending'],
): ToolRequestView['state'] {
	return { kind: 'ended', ending, endedAt, delivery: { kind: 'owed' } };
}
const waitingToolRequest = longToolRequest(toolRequestId, { kind: 'waiting', status: 'pending' });
const toolRequestViews: readonly WireApprovalRequestView[] = [
	waitingToolRequest,
	...waitingViews.filter((view) => view.requestId === allowDeclineId),
	longToolRequest(
		timedOutToolRequestId,
		endedWithout({ kind: 'standing', ending: { kind: 'timedOut' } }),
	),
	longToolRequest(
		cancelledToolRequestId,
		endedWithout({
			kind: 'standing',
			ending: { kind: 'cancelled', reason: { kind: 'requesterGone' } },
		}),
	),
];
const futureRequest = {
	kind: 'futureRequest',
	requestId: futureRequestId,
	sessionId: agentSessionId,
	offer: { note: 'a shape this page does not know' },
	state: { kind: 'waiting', status: 'pending' },
	window: approvalWindow,
};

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

/** Fetch without the session cookie harness.auth would supply. */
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
	if (width === 390) {
		const tabs = await proof.page.locator('[data-sb-phone-tab-bar]').boundingBox();
		if (tabs === null) throw new Error('Expected the phone tab bar to be visible');
		expect(box && box.y + box.height).toBeGreaterThanOrEqual(tabs.y - 1);
	} else {
		expect(box && box.y + box.height).toBe(height);
	}
	expect(box && box.x + box.width).toBe(width);
	expect(box?.x).toBe(width === 390 ? 0 : 56);
	await checkWidth(proof, width);
}

async function checkWidth(proof: PlaywrightBrowserPage, width: number): Promise<void> {
	const dimensions = await proof.evaluate(
		`new Promise((resolve) => requestAnimationFrame(() => resolve({
			scrollWidth: document.documentElement.scrollWidth,
			innerWidth: window.innerWidth,
		})))`,
		z.strictObject({ scrollWidth: z.number(), innerWidth: z.number() }),
	);
	expect(dimensions.innerWidth).toBe(width);
	expect(dimensions.scrollWidth).toBeLessThanOrEqual(width);
}

async function chooseStatus(page: Page, label: 'Waiting' | 'Decided' | 'All'): Promise<void> {
	await page.locator('[data-filter="Status"] button').click();
	await page.getByRole('menuitemradio', { name: new RegExp(`^${label}(?: |$)`, 'u') }).click();
}

/** Each card's code loads when it is first shown, so cards of different kinds appear in turn. */
async function waitForCards(page: Page, requestIds: readonly string[]): Promise<void> {
	await Promise.all(
		requestIds.map((requestId) => page.locator(`[data-sb-approval-card="${requestId}"]`).waitFor()),
	);
}

/** What a person reads on one card, in page order, with its spaces and line breaks. */
function shownOn(page: Page, requestId: string, selector: string): Promise<readonly string[]> {
	return page.locator(`[data-sb-approval-card="${requestId}"] ${selector}`).allInnerTexts();
}
function literalTexts(page: Page, requestId: string, place: string): Promise<readonly string[]> {
	return shownOn(page, requestId, `[data-sb-literal-text="${place}"]`);
}

async function expectApprovalTexts(
	page: Page,
	requestId: string,
	sent: typeof migrationTexts,
): Promise<void> {
	expect({
		title: await literalTexts(page, requestId, 'approval-title'),
		description: await literalTexts(page, requestId, 'approval-description'),
		subject: await shownOn(page, requestId, '[data-sb-approval-command]'),
	}).toStrictEqual({
		title: [sent.title],
		description: [sent.description],
		subject: [sent.subject],
	});
}

/** Compares every field of a tool request with what was sent. */
async function expectWholeToolRequest(page: Page, view: ToolRequestView): Promise<void> {
	const { requestId, offer } = view;
	const shown = (place: string): Promise<readonly string[]> => literalTexts(page, requestId, place);
	expect({
		title: await shown('approval-title'),
		tool: await shown('tool-name'),
		inputNames: await shown('tool-input-name'),
		inputValues: await shown('tool-input-value'),
		changePaths: await shown('tool-change-path'),
		oldTexts: await shown('tool-change-old'),
		newTexts: await shown('tool-change-new'),
		texts: await shown('tool-text'),
		// The path and its line stand side by side, where `innerText` would report a line break.
		locations: await page
			.locator(
				`[data-sb-approval-card="${requestId}"] [data-sb-tool-request-part="locations"] > div`,
			)
			.allTextContents(),
		attachments: await shownOn(page, requestId, '[data-sb-tool-attachment] > span'),
		attachmentNames: await shown('tool-attachment-name'),
	}).toStrictEqual({
		title: [offer.title],
		tool: [offer.tool],
		// Written out, not read from the JSON: parsing it here would lose what this has to show.
		inputNames: ['command', 'account', 'ratio'],
		inputValues: ['sudo <U+202E>tee /etc/hosts', '9007199254740993', '1.0'],
		changePaths: offer.changes.map(({ path: changed }) => changed),
		oldTexts: offer.changes.flatMap(({ oldText }) => (oldText === null ? [] : [oldText])),
		newTexts: offer.changes.map(({ newText }) => newText),
		texts: offer.texts,
		locations: ['/etc/hosts:7'],
		attachments: ['Image · 1.5 MB (1,500,000 bytes)'],
		attachmentNames: ['shot.png'],
	});
}

/** Allow opens once the end of the request was in view. */
async function scrollToRequestEnd(page: Page, requestId: string): Promise<void> {
	await page.locator(`[data-sb-approval-request-end="${requestId}"]`).scrollIntoViewIfNeeded();
}

async function exerciseQueue(proof: PlaywrightBrowserPage): Promise<void> {
	const { page } = proof;
	await checkLayout(proof, 1280, 840);
	const rows = page.locator('[data-approval-row]');
	const cards = page.locator('[data-sb-approval-card]');
	const context = page.getByRole('complementary', { name: 'Context' });
	expect(await context.innerText()).toContain('Requested by');
	expect(await context.locator('p[title="' + agentSessionId + '"]').innerText()).toBe('…000000c1');
	expect(await context.innerText()).not.toContain('Requester not reported');
	expect(await page.locator('[data-sb-view="m2-approvals-inbox"]').innerText()).not.toContain(
		'Workspace session',
	);
	expect(await context.innerText()).toContain('No related decisions found.');
	expect(await context.innerText()).not.toMatch(/online|offline|Nudge|Related thread|undefined/iu);
	expect(await page.getByRole('searchbox').count()).toBe(0);
	expect(await page.locator('[data-approval-type]').allTextContents()).toEqual([
		'All 3',
		'Portal 0',
		'Agent 3',
		'Sessions 0',
		'Machines 0',
	]);
	await page.locator('[data-approval-type="sessions"]').click();
	expect(await rows.count()).toBe(0);
	await page.getByRole('button', { name: 'Reset filters' }).click();
	expect(await rows.count()).toBe(3);
	// `⌘K` finds an approval among the loaded ones, and Enter opens it without asking the agent.
	const asks: string[] = [];
	page.on('request', (request) => {
		if (request.url().endsWith('/api/ui/compose')) asks.push(request.url());
	});
	await page.keyboard.press('Control+k');
	const ask = page.getByRole('combobox', { name: 'Ask Switchboard' });
	await ask.fill('database');
	await page.locator('[data-agent-instant-match][aria-selected="true"]').waitFor();
	await ask.press('Enter');
	await page.locator(`[data-approval-row="${approvalId}"][aria-pressed="true"]`).waitFor();
	expect(asks).toEqual([]);
	if ((await page.locator('[data-agent-openness="open"]').count()) > 0)
		await page.keyboard.press('Escape');
	await page.locator(`[data-approval-row="${allowDeclineId}"]`).click();
	expect(await page.locator('[data-approvals-reader-header]').innerText()).toContain(
		'Start a review session',
	);
	const view = page
		.locator('[data-sb-topbar-title-slot]')
		.getByRole('tablist', { name: 'Approvals view' });
	await view.getByRole('tab', { name: 'Single card' }).click();
	expect(await cards.count()).toBe(1);
	expect(await cards.first().getAttribute('data-sb-approval-card')).toBe(allowDeclineId);
	await view.getByRole('tab', { name: 'View all' }).click();
	expect(await cards.count()).toBe(3);
	// The list scrolls to the selected card on the next frame. Let it, so that this scroll does not
	// move the phone page instead.
	await proof.evaluate(
		'new Promise((resolve) => requestAnimationFrame(() => resolve(true)))',
		z.literal(true),
	);
	await page.setViewportSize({ width: 390, height: 844 });
	await checkLayout(proof, 390, 844);
	const back = page.getByRole('button', { name: 'Back to Queue' });
	await back.click();
	const queue = page.locator('[data-wb-pane="list"]');
	const phoneRefresh = page
		.locator('[data-sb-top-bar="phone"]')
		.getByRole('button', { name: 'Refresh', exact: true });
	await phoneRefresh.waitFor();
	expect(await queue.getByRole('button', { name: 'Refresh', exact: true }).count()).toBe(0);
	await queue.getByRole('button', { name: 'Status: Waiting 3' }).waitFor();
	expect(await page.getByRole('tablist', { name: 'Approvals view' }).count()).toBe(0);
	await page.locator(`[data-approval-row="${questionId}"]`).click();
	const reader = page.locator('[data-approvals-reader-header]');
	await phoneRefresh.waitFor();
	expect(await reader.getByRole('button', { name: 'Refresh', exact: true }).count()).toBe(0);
	const phoneView = reader.getByRole('tablist', { name: 'Approvals view' });
	await phoneView.getByRole('tab', { name: 'Single card' }).click();
	expect(await cards.count()).toBe(1);
	expect(await cards.first().getAttribute('data-sb-approval-card')).toBe(questionId);
	await phoneView.getByRole('tab', { name: 'View all' }).click();
	expect(await cards.count()).toBe(3);
	await checkWidth(proof, 390);
	await back.click();
	expect(await rows.count()).toBe(3);
	await page.setViewportSize({ width: 1280, height: 840 });
	await checkLayout(proof, 1280, 840);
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
	route:
		| 'leases'
		| 'deeplink'
		| 'inbox'
		| 'history-failure'
		| 'tool-request'
		| 'portal'
		| 'portal-deeplink',
	run: ApprovalBrowserScenario,
): Promise<void> {
	await runProofBrowserScenario(async (signal) => {
		const evidence = await mkdtemp(path.join(tmpdir(), '2026-12-live-browser-approvals-'));
		const portal = route === 'portal' || route === 'portal-deeplink';
		const portalFault = portalFaults();
		const central = await startStandInCentralApprovals({
			views:
				route === 'leases'
					? [
							longToolRequest(toolRequestId, {
								kind: 'ended',
								endedAt,
								delivery: { kind: 'receivedByHolder' },
								ending: {
									kind: 'standing',
									ending: {
										kind: 'decided',
										by: {
											kind: 'approvalLease',
											issuerPersonId: questionId,
											targetKind: 'workspaceRoot',
											approvalGrantLeaseId: allowDeclineId,
										},
									},
								},
							}),
						]
					: route === 'tool-request'
						? toolRequestViews
						: portal
							? []
							: waitingViews,
			...(portal ? { portalApprovals: portalScenario } : {}),
			...(route === 'tool-request' ? { futureRequests: [futureRequest] } : {}),
			endedAt,
			onCall: ({ call, body, dropConnection }) => {
				if (route === 'leases' && call === 'listOrganizationWorkspaces')
					return {
						kind: 'handled',
						body: {
							workspaces: [
								{
									workspace: {
										workspaceId: approvalId,
										name: 'Research',
										description: '',
										state: 'active',
									},
									callerMembership: 'activeMember',
								},
							],
							next: null,
						},
					};
				if (route === 'portal') return portalFault({ call, body, dropConnection });
				if (
					route === 'history-failure' &&
					call === 'listPersonApprovals' &&
					z.object({ filter: z.literal('all') }).safeParse(body).success
				) {
					dropConnection();
					return { kind: 'dropped' };
				}
				return { kind: 'fallthrough' };
			},
		});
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
					const signedOut = await fetchSignedOut(harness.issuer, `/approvals/${approvalId}`);
					expect(signedOut.status).toBe(303);
					expect(signedOut.headers.get('location')).toBe(`/sign-in?approval=${approvalId}`);
					expect(signedOut.headers.getSetCookie()).toEqual([]);
				}
				const organizationId = await signInOwner(harness);
				if (route === 'deeplink')
					expect((await harness.auth('/approvals/not-a-uuid')).status).toBe(404);
				const viewport =
					route === 'deeplink' || route === 'leases'
						? { width: 1440, height: 900 }
						: { width: 1280, height: 840 };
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

async function proveApprovalsDeeplink(host: SignInHost): Promise<void> {
	await withApprovalsBrowser(
		host,
		'deeplink',
		async ({ proof, central, harness, trackers, organizationId }) => {
			const deeplink = await proof.page.goto(`${harness.issuer}/approvals/${approvalId}`);
			const focused = proof.page.locator('[data-sb-focused-approval]');
			await proof.page.locator('[data-sb-focused-approval="live"]').waitFor();
			const focusedCard = proof.page.locator(`[data-sb-approval-card="${approvalId}"]`);
			await focusedCard.waitFor();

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
			expect(await focused.textContent()).not.toContain(
				'This approval is shown first in the list below.',
			);
			// The focused request is read on its own, ahead of the inbox listing.
			expect(central.calls[0]).toMatchObject({
				call: 'readPersonApproval',
				target: organizationId,
				body: { requestId: approvalId },
			});
			await checkLayout(proof, 1440, 900);
			await proof.page.getByRole('button', { name: 'Status: All 3' }).waitFor();
			expect(
				await proof.page.locator('[data-approval-row]').first().getAttribute('aria-pressed'),
			).toBe('true');
			expect(
				await proof.page
					.locator('[data-approvals-card-selected="true"]')
					.getAttribute('data-approvals-card-item'),
			).toBe(approvalId);
			await expectApprovalTexts(proof.page, approvalId, migrationTexts);
			await checkWidth(proof, 1440);
			await proof.page.setViewportSize({ width: 390, height: 844 });
			await checkWidth(proof, 390);
			await expectApprovalTexts(proof.page, approvalId, migrationTexts);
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

			await scrollToRequestEnd(proof.page, approvalId);
			await proof.page
				.locator(`[data-sb-approval-card="${approvalId}"] button[aria-keyshortcuts="1"]`)
				.click();
			await proof.page
				.locator(`[data-sb-approval-card="${approvalId}"][data-sb-approval-status="decided"]`)
				.waitFor();

			const decisions = central.calls.filter((sent) => sent.call === 'decidePersonApproval');
			expect(decisions.map(({ body }) => body)).toMatchObject([
				{ requestId: approvalId, answer: { kind: 'approval', optionId: 1 } },
			]);
			expect(central.view(approvalId)?.state.kind).toBe('ended');
			expect(await proof.page.locator('#step-up').count()).toBe(0);
			expect(await trackers.cspViolations()).toBe(0);

			await proof.page.setViewportSize({ width: 1440, height: 900 });
			const unknown = await proof.page.goto(`${harness.issuer}/approvals/${unknownApprovalId}`);
			await proof.page.locator('[data-sb-focused-approval="not-visible"]').waitFor();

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

			const navigation = await proof.page.goto(`${harness.issuer}/approvals`);
			const mint = await minted;
			const cards = proof.page.locator('[data-sb-approval-card]');
			await waitForCards(proof.page, [approvalId, allowDeclineId, questionId]);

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
			// The directory reads run alongside the three lists. History stays idle until requested.
			await proof.page
				.getByRole('button', { name: 'Refresh', exact: true, disabled: false })
				.first()
				.waitFor();
			expect(central.calls.filter(({ call }) => call === 'readPersonApproval')).toHaveLength(0);
			const loadCalls = [
				{
					call: 'listPersonApprovals',
					target: organizationId,
					body: { filter: 'waiting', limit: 100 },
				},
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
				{
					call: 'mcpPerson',
					target: organizationId,
					body: {
						operation: 'listMcpToolApprovals',
						workspaceId: null,
						filter: 'waiting',
						cursor: null,
						limit: 100,
					},
				},
			];
			const operationId = expect.stringMatching(
				/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
			);
			const startupCalls = [
				...loadCalls,
				{
					call: 'listOrganizationMachines',
					target: organizationId,
					body: { operationId, stateFilter: 'all', limit: 50 },
				},
				{
					call: 'listOrganizationWorkspaces',
					target: organizationId,
					body: { operationId, limit: 100 },
				},
			];
			const byCall = (a: { call: string }, b: { call: string }): number =>
				a.call.localeCompare(b.call);
			await expect
				.poll(() =>
					central.calls.map(({ call, target, body }) => ({ call, target, body })).toSorted(byCall),
				)
				.toEqual(startupCalls.toSorted(byCall));
			const inbox = proof.page.locator('[data-sb-view="m2-approvals-inbox"]');
			await inbox.getByRole('button', { name: 'Status: Waiting 3' }).waitFor();
			const allowDeclineCard = proof.page.locator(`[data-sb-approval-card="${allowDeclineId}"]`);
			const questionCard = proof.page.locator(`[data-sb-approval-card="${questionId}"]`);
			// Central's person decisions have no abort, so the live inbox offers none.
			expect(await questionCard.getByRole('button', { name: 'Abort', exact: true }).count()).toBe(
				0,
			);

			await expectApprovalTexts(proof.page, approvalId, migrationTexts);
			await expectApprovalTexts(proof.page, allowDeclineId, reviewTexts);
			expect({
				prompt: await literalTexts(proof.page, questionId, 'question-prompt'),
				label: await literalTexts(proof.page, questionId, 'question-field-label'),
				description: await literalTexts(proof.page, questionId, 'question-field-description'),
			}).toStrictEqual({
				prompt: [questionTexts.prompt],
				label: [questionTexts.label],
				description: [questionTexts.description],
			});

			await exerciseQueue(proof);

			await scrollToRequestEnd(proof.page, allowDeclineId);
			await allowDeclineCard.getByRole('button', { name: 'Allow', exact: true }).click();
			await proof.page
				.locator(`[data-sb-approval-card="${allowDeclineId}"][data-sb-approval-status="decided"]`)
				.waitFor();
			await scrollToRequestEnd(proof.page, approvalId);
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
			await chooseStatus(proof.page, 'All');
			await inbox.getByRole('button', { name: 'Status: All 3' }).waitFor();
			expect(await inbox.locator('[data-sb-approval-status="waiting"]').count()).toBe(0);
			expect(await inbox.locator('[data-sb-approval-status="decided"]').count()).toBe(3);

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
			const afterLoad = central.calls.slice(startupCalls.length);
			// Every save refreshes the three live lists. History remains lazy.
			const liveReads = afterLoad.filter(
				({ call, body }) =>
					call === 'personSessionApproval' ||
					z.object({ filter: z.literal('waiting') }).safeParse(body).success,
			);
			expect(
				liveReads.map(({ call, target, body }) => ({ call, target, body })).toSorted(byCall),
			).toEqual([...loadCalls, ...loadCalls, ...loadCalls].toSorted(byCall));
			const otherCalls = afterLoad.filter((item) => !liveReads.includes(item));
			expect(otherCalls.slice(-2).toSorted(byCall)).toMatchObject([
				{ call: 'listPersonApprovals', body: { filter: 'all', limit: 100 } },
				{ call: 'mcpPerson', body: { operation: 'listMcpToolApprovals', filter: 'all' } },
			]);
			expect(otherCalls.slice(0, -2).map(({ call }) => call)).toEqual([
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

			const readsBeforeSecurity = countedApprovalReads({ central });
			const security = await proof.page.goto(`${harness.issuer}/me`);
			expect(security?.status()).toBe(200);
			expect(connectSource(security?.headers()['content-security-policy'])).toBe(
				`connect-src 'self' ${central.webSocketOrigin}`,
			);
			await awaitApprovalReadsAfter({ central }, readsBeforeSecurity);
			const readsBeforePeople = countedApprovalReads({ central });
			const people = await proof.page.goto(`${harness.issuer}/people`);
			expect(people?.status()).toBe(200);
			expect(connectSource(people?.headers()['content-security-policy'])).toBe(
				`connect-src 'self' ${central.webSocketOrigin}`,
			);
			await awaitApprovalReadsAfter({ central }, readsBeforePeople);
			const setup = await proof.page.goto(`${harness.issuer}/owner-ready`);
			expect(setup?.status()).toBe(200);
			expect(connectSource(setup?.headers()['content-security-policy'])).toBe("connect-src 'self'");
		},
	);
}

it.each(hosts)(
	"/approvals in Chromium on %s: CSP admits central's /ws/web, the island mints, lists without per-item reads and decides each request with one tap",
	proveInbox,
);
it.each(hosts)(
	'/approvals/<id> on %s in Chromium (D118): a signed-out link keeps the request, the focused request decides with one tap on desktop and phone, and an unknown request stays neutral',
	proveApprovalsDeeplink,
);

it.each(hosts)(
	'shows a new, an old and an unknown request on %s, and allows the new one only after its end was in view',
	async (host) => {
		await withApprovalsBrowser(
			host,
			'tool-request',
			async ({ proof, central, harness, trackers }) => {
				const { page } = proof;
				const cardOf = (requestId: string): ReturnType<Page['locator']> =>
					page.locator(`[data-sb-approval-card="${requestId}"]`);
				// On the request's own page, wide and on a phone, and then in the list.
				await page.goto(`${harness.issuer}/approvals/${toolRequestId}`);
				await page.locator('[data-sb-focused-approval="live"]').waitFor();
				await waitForCards(page, [toolRequestId]);
				await expectWholeToolRequest(page, waitingToolRequest);
				expect(
					await cardOf(toolRequestId)
						.getByRole('button', { name: 'Allow', exact: true })
						.isDisabled(),
				).toBe(true);
				await page.setViewportSize({ width: 390, height: 844 });
				await expectWholeToolRequest(page, waitingToolRequest);
				await checkWidth(proof, 390);
				await page.setViewportSize({ width: 1280, height: 840 });

				await page.goto(`${harness.issuer}/approvals`);
				await page.getByRole('button', { name: 'Status: Waiting 3' }).waitFor();
				await waitForCards(page, [toolRequestId, allowDeclineId, futureRequestId]);
				expect(await page.locator('[data-sb-approval-card]').count()).toBe(3);
				expect(await cardOf(futureRequestId).innerText()).toContain(
					'This page is too old to show this request',
				);
				expect(await cardOf(futureRequestId).getByRole('button').count()).toBe(0);

				const request = cardOf(toolRequestId);
				await expectWholeToolRequest(page, waitingToolRequest);

				for (const viewport of [
					{ width: 390, height: 844 },
					{ width: 1280, height: 840 },
				]) {
					await page.setViewportSize(viewport);
					await checkWidth(proof, viewport.width);
				}
				const allow = request.getByRole('button', { name: 'Allow', exact: true });
				expect(await allow.isDisabled()).toBe(true);
				expect(
					await request.getByRole('button', { name: 'Decline', exact: true }).isEnabled(),
				).toBe(true);
				await request.focus();
				await page.keyboard.press('1');
				expect(central.calls.some(({ call }) => call === 'decidePersonApproval')).toBe(false);
				await scrollToRequestEnd(page, toolRequestId);
				await allow.click();
				await page
					.locator(`[data-sb-approval-card="${toolRequestId}"][data-sb-approval-status="decided"]`)
					.waitFor();
				expect(
					central.calls.flatMap(({ call, body }) =>
						call === 'decidePersonApproval' ? [body] : [],
					),
				).toMatchObject([{ requestId: toolRequestId, answer: { kind: 'approval', optionId: 1 } }]);

				await chooseStatus(page, 'All');
				await cardOf(cancelledToolRequestId).waitFor();
				const statusOf = async (requestId: string): Promise<string | null> =>
					cardOf(requestId).getAttribute('data-sb-approval-status');
				expect([
					await statusOf(toolRequestId),
					await statusOf(timedOutToolRequestId),
					await statusOf(cancelledToolRequestId),
				]).toEqual(['decided', 'timedOut', 'cancelled']);
				expect(await cardOf(timedOutToolRequestId).innerText()).toContain('/etc/hosts');
				expect(await cardOf(timedOutToolRequestId).innerText()).toContain('Timed out');
				expect(central.violations).toEqual([]);
				expect(await trackers.cspViolations()).toBe(0);
				expect(trackers.pageErrors).toEqual([]);
				expect(trackers.consoleErrors).toEqual([]);
			},
		);
	},
);

it.each(hosts)(
	'decides Switchboard Tool Portal approvals on %s: whole arguments by byte position, a lost answer, a broken read, an ended request and the history',
	async (host) => {
		await withApprovalsBrowser(host, 'portal', async ({ proof, central, harness, trackers }) => {
			await checkPortalApprovals({
				page: proof.page,
				issuer: harness.issuer,
				central,
				chooseStatus: (label) => chooseStatus(proof.page, label),
			});
			expect(central.violations).toEqual([]);
			expect(await trackers.cspViolations()).toBe(0);
			expect(trackers.pageErrors).toEqual([]);
			expect(trackers.consoleErrors).toEqual([]);
		});
	},
);

it.each(hosts)('opens a linked Portal approval on %s', async (host) => {
	await withApprovalsBrowser(
		host,
		'portal-deeplink',
		async ({ proof, central, harness, trackers }) => {
			await checkPortalDeeplink({ page: proof.page, issuer: harness.issuer, central });
			expect(central.violations).toEqual([]);
			expect(trackers.pageErrors).toEqual([]);
			expect(trackers.consoleErrors).toEqual([]);
		},
	);
});

it.each(hosts)('keeps waiting requests when history fails on %s', async (host) => {
	await withApprovalsBrowser(host, 'history-failure', async ({ proof, central, harness }) => {
		const { page } = proof;
		await page.goto(`${harness.issuer}/approvals`);
		await page.getByRole('button', { name: 'Status: Waiting 3' }).waitFor();
		await awaitApprovalReadsAfter({ central }, 0);
		const readsBeforeAll = countedApprovalReads({ central });
		await chooseStatus(page, 'All');
		await page
			.locator('[data-sb-live-approvals-status]')
			.getByText(/Older approval history could not be loaded/u)
			.waitFor();
		const context = page.getByRole('complementary', { name: 'Context' });
		expect(await context.innerText()).toContain('Requested by');
		expect(await context.locator('p[title="' + agentSessionId + '"]').innerText()).toBe(
			'…000000c1',
		);
		expect(await context.innerText()).not.toContain('Requester not reported');
		expect(await context.innerText()).not.toContain('Workspace session');
		expect(await context.innerText()).toContain('History unavailable.');
		expect(await context.innerText()).not.toContain('No related decisions found.');
		expect(await context.getByRole('heading', { name: 'Workspace', exact: true }).count()).toBe(0);
		expect(await page.locator('[data-approval-row]').count()).toBe(3);
		// Both history reads can be in flight on the dropped socket. Observe the actual reconnect.
		await awaitApprovalReadsAfter({ central }, readsBeforeAll);
		await expect.poll(() => central.passages.length, { timeout: 10000 }).toBe(2);
	});
});

it.each(hosts)('grants, revokes and remembers timed passes on %s', async (host) => {
	await withApprovalsBrowser(host, 'leases', async ({ proof, harness, central, trackers }) => {
		const { page } = proof;
		const leaseAssets: string[] = [];
		page.on('request', (request) => {
			const pathname = new URL(request.url()).pathname;
			if (pathname.startsWith('/assets/approval-leases-wire-')) leaseAssets.push(pathname);
		});
		await page.clock.setFixedTime(new Date(endedAt));
		await page.goto(harness.issuer + '/approvals');
		const trigger = page.locator('[data-sb-topbar-right] [data-sb-timed-passes-trigger]');
		expect(await trigger.innerText()).toBe('Timed passes');
		await trigger.waitFor();
		const directoryCalls = (): typeof central.calls =>
			central.calls.filter(({ call }) => call === 'listOrganizationWorkspaces');
		await expect.poll(directoryCalls).toHaveLength(1);
		expect(leaseAssets).toEqual([]);
		expect(central.calls.some((row) => row.call === 'listApprovalLeases')).toBe(false);
		await trigger.click();
		const drawer = page.getByRole('dialog', { name: 'Timed approval passes' });
		await drawer.getByText('No active timed passes.').waitFor();
		const workspaceScopeWarning = drawer.locator('[data-sb-workspace-scope-warning]');
		await workspaceScopeWarning.waitFor({ state: 'visible' });
		expect(await workspaceScopeWarning.getAttribute('role')).toBe('note');
		expect(await workspaceScopeWarning.innerText()).toBe(
			'Covers every agent session on every Mac allowed in this workspace for the selected duration. Choose Session to limit auto-approval to one top-level session and its delegates.',
		);
		expect(leaseAssets).toHaveLength(1);
		expect(directoryCalls()).toHaveLength(1);
		expect(
			central.calls.filter(({ call }) => call === 'listApprovalLeases').map(({ body }) => body),
		).toEqual([
			{ includeEnded: false, limit: 50 },
			{ includeEnded: true, limit: 50 },
		]);
		await drawer.getByRole('combobox', { name: 'Workspace' }).selectOption(approvalId);
		await drawer.getByRole('button', { name: '8h', exact: true }).click();
		await drawer.getByRole('button', { name: 'Start timed pass' }).click();
		const passRow = drawer.locator('[data-sb-approval-lease-row]');
		await passRow.getByText('Active', { exact: true }).waitFor();
		expect(await passRow.innerText()).toContain('Research');
		expect(await passRow.innerText()).toContain('8h left');
		await proof.recordScreenshot(
			'timed-pass-active-' + host,
			await page.screenshot({ animations: 'disabled' }),
		);
		const id = await passRow.getAttribute('data-sb-approval-lease-row');
		await passRow.getByRole('button', { name: 'Revoke', exact: true }).click();
		await passRow.locator('[data-sb-confirm-phase="armed"]').click();
		const dialog = page.getByRole('alertdialog', { name: 'Revoke timed pass?' });
		expect(await dialog.innerText()).toContain('Research');
		const confirm = dialog.getByRole('button', { name: 'Revoke pass', disabled: false });
		await confirm.waitFor();
		await proof.recordScreenshot(
			'timed-pass-revoke-confirm-' + host,
			await page.screenshot({ animations: 'disabled' }),
		);
		await confirm.click();
		await drawer.getByText('No active timed passes.').waitFor();
		await drawer.getByText('Show ended (1)').click();
		await passRow.getByText('Revoked by person').waitFor();
		expect(
			central.calls.filter((row) => row.call === 'grantApprovalLease').map((row) => row.body),
		).toMatchObject([
			{ target: { kind: 'workspaceRoot', workspaceId: approvalId }, durationPreset: '8h' },
		]);
		expect(
			central.calls.filter((row) => row.call === 'revokeApprovalLease').map((row) => row.body),
		).toMatchObject([{ approvalGrantLeaseId: id }]);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.reload();
		const phoneBar = page.locator('[data-sb-top-bar="phone"]');
		const compact = phoneBar.getByRole('button', { name: 'Passes', exact: true });
		// The Waiting fallback replaces its topbar when the inbox is ready. Measure one settled pair.
		const phoneRefresh = phoneBar.getByRole('button', {
			name: 'Refresh',
			exact: true,
			disabled: false,
		});
		await phoneRefresh.waitFor();
		await compact.waitFor();
		const bounds = await compact.boundingBox();
		const refresh = await phoneRefresh.boundingBox();
		if (!bounds || !refresh) throw new Error('Missing phone approvals controls');
		expect(bounds.width).toBeGreaterThanOrEqual(44);
		expect(Math.abs(bounds.y + bounds.height / 2 - refresh.y - refresh.height / 2)).toBeLessThan(1);
		expect(
			await compact.evaluate((node) =>
				Number.parseFloat(getComputedStyle(node, '::after').minHeight),
			),
		).toBeGreaterThanOrEqual(44);
		await compact.click();
		await drawer.locator('button[aria-label="8h"][aria-pressed="true"]').waitFor();
		await drawer.getByText('Show ended (1)').click();
		await passRow.getByText('Revoked by person').waitFor();
		await proof.recordScreenshot(
			'timed-pass-history-' + host,
			await page.screenshot({ animations: 'disabled' }),
		);
		await drawer.getByRole('button', { name: 'Close', exact: true }).click();
		await page.setViewportSize({ width: 1440, height: 900 });
		await chooseStatus(page, 'Decided');
		await waitForCards(page, [toolRequestId]);
		expect(await page.locator('[data-sb-approval-card]').innerText()).toContain(
			'Auto-approved by pass',
		);
		expect(await page.locator('[data-approval-row]').innerText()).toContain(
			'Workspace pass · …000000d2',
		);
		await page
			.locator('[data-sb-approval-card]')
			.getByText('Auto-approved by pass · Workspace pass · …000000d2', { exact: true })
			.scrollIntoViewIfNeeded();
		await proof.recordScreenshot(
			'timed-pass-decided-card-' + host,
			await page.screenshot({ animations: 'disabled' }),
		);
		expect(central.violations).toEqual([]);
		expect(await trackers.cspViolations()).toBe(0);
		expect(trackers.pageErrors).toEqual([]);
		expect(trackers.consoleErrors).toEqual([]);
	});
});
