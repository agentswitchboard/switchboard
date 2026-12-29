import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { uuid7Schema, type WireApprovalRequestView } from '@agent-collaboration/sign-in-core';
import type { Browser, Page } from 'playwright';
import { afterAll, expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import {
	launchPagePerformanceBrowser,
	observePagePerformance,
	writePrivatePerformanceReport,
	type PagePerformanceSample,
} from '#sign-in-test-support/test-fixtures/page-performance-observation';
import { runProofBrowserScenario } from '#sign-in-test-support/test-fixtures/playwright-browser';
import {
	personalPortalId,
	portalScenario,
} from '#sign-in-test-support/test-fixtures/portal-approval-scenarios';
import {
	bootstrapNavigationAdmin,
	navigationOwnerEmail,
	runNavigationSteps,
	withNavigationHost,
	type NavigationHost,
	type NavigationSession,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-browser';
import { startStandInCentralApprovals } from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

useControlledSignInClock();

const hosts = ['node', 'cloudflare'] as const;
const selectedHost = z.enum(hosts).optional().parse(process.env['SIGN_IN_TEST_HOST']);
const selectedHosts = selectedHost === undefined ? hosts : [selectedHost];
const timeoutMs = 30_000;
const jsTransferCeiling = 1_000_000;
const routerClientId = uuid7Schema.parse('019f0000-0000-7000-8000-00000000d240');
const signedOutRoute = '/sign-in';
const routeReadiness = {
	[signedOutRoute]: (page: Page): Promise<void> =>
		page.locator('[data-sign-in-island-mounted] [data-sb-view="sign-in-card"]').waitFor(),
	'/me': (page: Page): Promise<void> =>
		page.getByText('No passkeys yet.', { exact: true }).waitFor(),
	'/organization-admin': async (page: Page): Promise<void> => {
		await page.locator('[data-sb-view="boards-inbox"]').waitFor();
		await page
			.locator('#status')
			.getByText('Switchboard could not load this information. Refresh to try again.', {
				exact: true,
			})
			.waitFor({ state: 'attached' });
	},
	// This fixture refuses the machines call. Wait for that settled response, not the shell.
	'/machines': (page: Page): Promise<void> =>
		page.getByText('Machines could not be loaded right now. Try again.', { exact: true }).waitFor(),
	'/people': (page: Page): Promise<void> =>
		page
			.getByRole('table', { name: 'Members' })
			.getByRole('button', { name: `Look up ${navigationOwnerEmail}`, exact: true })
			.waitFor(),
	'/approvals': (page: Page): Promise<void> =>
		page.getByText(/^Agent tool requests and questions in .+ will appear here\.$/u).waitFor(),
	'/device': (page: Page): Promise<void> =>
		page.locator('[data-sb-view="device-approval"]').waitFor(),
};
const routes = [
	signedOutRoute,
	'/me',
	'/organization-admin',
	'/people',
	'/machines',
	'/approvals',
	'/device',
] as const satisfies readonly (keyof typeof routeReadiness)[];
type PerformanceRoute = (typeof routes)[number];

interface LocalRoutePerformance {
	readonly route: PerformanceRoute;
	readonly sample: PagePerformanceSample;
}

const hostReports: {
	readonly host: NavigationHost;
	readonly profile: 'desktop' | 'mobile-wan';
	readonly routes: readonly LocalRoutePerformance[];
}[] = [];

afterAll(async (): Promise<void> => {
	const reportPath = process.env['SWITCHBOARD_PERF_REPORT_PATH'];
	if (reportPath === undefined || reportPath.length === 0) return;
	await mkdir(path.dirname(reportPath), { recursive: true, mode: 0o700 });
	await writePrivatePerformanceReport(
		reportPath,
		`${JSON.stringify({ hosts: hostReports }, null, '\t')}\n`,
	);
});

async function measureLocalRoute(props: {
	readonly browser: Browser;
	readonly session: NavigationSession;
	readonly route: PerformanceRoute;
	readonly mobileWan?: boolean;
}): Promise<PagePerformanceSample> {
	const {
		browser,
		session: { harness, ownerCookie },
		route,
	} = props;
	const context = await browser.newContext({
		serviceWorkers: 'block',
		...(props.mobileWan ? { viewport: { width: 393, height: 852 } } : {}),
	});
	return withNativeBrowserCleanup(
		async (): Promise<PagePerformanceSample> => {
			const page = await context.newPage();
			page.setDefaultTimeout(timeoutMs);
			if (route === signedOutRoute) {
				// This navigation does not attempt sign-in. Make the idle widget independent of the vendor network.
				await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', (request) =>
					request.fulfill({
						contentType: 'application/javascript',
						body: 'window.turnstile={render:()=>"fixture-widget",reset:()=>{},execute:()=>{}};window.onSignInTurnstileReady();',
					}),
				);
			} else {
				await installOrganizationBrowserCookie({
					page: { context },
					issuer: harness.issuer,
					cookie: ownerCookie,
				});
			}
			return observePagePerformance({
				page,
				origin: harness.issuer,
				route,
				timeoutMs,
				settlePage: routeReadiness[route],
				...(props.mobileWan
					? {
							networkProfile: {
								latencyMs: 80,
								downloadBytesPerSec: 1_250_000,
								uploadBytesPerSec: 250_000,
								cpuThrottleRate: 4,
							},
							usefulSelector: '[data-approval-row]:not([disabled])',
							settlePage: async (page: Page): Promise<void> => {
								await page.locator('[data-approval-row]').first().waitFor();
							},
						}
					: {}),
			});
		},
		() => context.close(),
	);
}

function expectStructuralPerformance(
	host: NavigationHost,
	{ route, sample }: LocalRoutePerformance,
): void {
	expect.soft(sample.kind, `${route} navigation and startup`).toBe('measured');
	if (sample.kind !== 'measured') return;
	const { metrics } = sample;
	expect.soft(metrics.serverTimingTotalMs, `${host} ${route} total timing`).not.toBeNull();
	expect.soft(metrics.serverTimingColdStart, `${host} ${route} cold flag`).not.toBeNull();
	expect.soft(metrics.cumulativeLayoutShift, route).not.toBeNull();
	if (route === '/approvals') expect.soft(metrics.approvalsWaitingMs, route).not.toBeNull();
	if (route === '/approvals' || route === '/organization-admin') {
		expect.soft(metrics.wsDialStartOffsetMs, route).not.toBeNull();
		expect.soft(metrics.wsOpenOffsetMs, route).not.toBeNull();
	}
	if (route === '/approvals') expect.soft(metrics.shellMountedMs, route).not.toBeNull();
	expect.soft(metrics.consoleErrors, `${route} console errors`).toBe(0);
	expect.soft(metrics.pageErrors, `${route} page errors`).toBe(0);
	expect.soft(metrics.failedAssetRequests, `${route} failed asset requests`).toBe(0);
	expect.soft(metrics.jsRequestCount, `${route} JS requests`).toBeGreaterThanOrEqual(1);
	expect.soft(metrics.modulePreloadCount, `${route} module preloads`).toBeGreaterThan(0);
	expect.soft(metrics.duplicateJsRequestCount, `${route} duplicate JS requests`).toBe(0);
	expect.soft(metrics.firstContentfulPaintMs, `${route} first paint`).not.toBeNull();
	expect.soft(metrics.timeToUsefulInteractionMs, `${route} useful interaction`).not.toBeNull();
	if (route !== signedOutRoute) {
		expect.soft(metrics.jsRequestCount, route).toBeLessThanOrEqual(52);
		expect.soft(metrics.jsDecodedBytes, route).toBeLessThanOrEqual(820_000);
	}
	if (
		(route === '/approvals' || route === '/organization-admin' || route === '/machines') &&
		metrics.wsMintStartOffsetMs !== null &&
		metrics.shellMountedMs !== null
	) {
		expect
			.soft(metrics.wsMintStartOffsetMs, `${host} ${route} preboot mint before shell`)
			.toBeLessThan(metrics.shellMountedMs);
	}
	expect.soft(metrics.jsDecodedBytes, `${route} decoded JS bytes`).toBeGreaterThan(0);
	const getSessionCount = expect.soft(metrics.getSessionCount, `${route} get-session requests`);
	if (route === '/organization-admin') getSessionCount.toBe(0);
	else getSessionCount.toBeLessThanOrEqual(1);
	expect
		.soft(metrics.jsTransferBytes, `${route} JS transfer bytes`)
		.toBeLessThan(jsTransferCeiling);
	if (route === '/organization-admin' || route === '/approvals') {
		expect.soft(metrics.wsTokenMintCount, `${route} WebSocket token mints`).toBe(1);
		expect.soft(metrics.wsConnectCount, `${route} WebSocket connection attempts`).toBe(1);
	}
}

it.each(selectedHosts)(
	'page performance measures all six sign-in pages on %s',
	async (host): Promise<void> => {
		await runProofBrowserScenario(async (signal): Promise<void> => {
			const central = await startStandInCentralApprovals({
				views: [],
				endedAt: '2030-01-01T00:00:00Z',
			});
			const observations: LocalRoutePerformance[] = [];
			hostReports.push({ host, profile: 'desktop', routes: observations });
			await withNativeBrowserCleanup(
				() =>
					withNavigationHost({
						host,
						centralWebSocketOrigin: central.webSocketOrigin,
						machineLogin: {
							routerClientId,
							machineAudience: 'https://central.example.invalid/machine',
						},
						exercise: async (session): Promise<void> => {
							await bootstrapNavigationAdmin(session);
							signal.throwIfAborted();
							const browser = await launchPagePerformanceBrowser(timeoutMs);
							await withNativeBrowserCleanup(
								() =>
									runNavigationSteps(routes, async (route): Promise<void> => {
										signal.throwIfAborted();
										const sample = await measureLocalRoute({ browser, session, route });
										observations.push({ route, sample });
									}),
								() => browser.close(),
							);
						},
					}),
				central.close,
			);
			for (const observation of observations) expectStructuralPerformance(host, observation);
		});
	},
);

it.skipIf(selectedHost === 'node')(
	'measures populated /approvals cold-load paint and TTUI under mobile WAN throttling',
	async () => {
		await runProofBrowserScenario(async (signal): Promise<void> => {
			const sessionId = '019f0000-0000-7000-8000-0000000000b2';
			const raisedAt = '2026-11-23T12:00:00Z';
			const deadline = '2099-01-01T00:00:00Z';
			const waiting = {
				kind: 'providerApproval',
				requestId: '019f0000-0000-7000-8000-0000000000c1',
				sessionId,
				offer: {
					title: 'Review the build',
					description: null,
					subject: null,
					options: [{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } }],
				},
				state: { kind: 'waiting', status: 'pending' },
				window: { raisedAt, deadline },
			} satisfies WireApprovalRequestView;
			const central = await startStandInCentralApprovals({
				views: [
					waiting,
					{
						...waiting,
						requestId: '019f0000-0000-7000-8000-0000000000c2',
						state: {
							kind: 'ended',
							ending: { kind: 'standing', ending: { kind: 'timedOut' } },
							endedAt: raisedAt,
							delivery: { kind: 'owed' },
						},
					},
				],
				sessionApprovals: [
					{
						approvalId: '019f0000-0000-7000-8000-0000000000d1',
						workspaceId: '019f0000-0000-7000-8000-0000000000a1',
						workspaceName: 'Research',
						machineId: '019f0000-0000-7000-8000-0000000000e1',
						enrollmentId: '019f0000-0000-7000-8000-0000000000e2',
						ownerPersonId: '019f0000-0000-7000-8000-0000000000e3',
						subject: { kind: 'sessionAdmission', harness: 'codex', agentSessionId: sessionId },
						state: 'pending',
						resolutionReason: null,
						decidedByPersonId: null,
						decidedAt: null,
						consumedAt: null,
						createdAt: raisedAt,
						updatedAt: raisedAt,
						expiresAt: deadline,
					},
				],
				// A Portal row too: the queue it adds is part of this load, its card and arguments are not.
				portalApprovals: (personId) =>
					portalScenario(personId).filter(
						({ approval }) => approval.approvalId === personalPortalId,
					),
				endedAt: raisedAt,
			});
			await withNativeBrowserCleanup(
				() =>
					withNavigationHost({
						host: 'cloudflare',
						centralWebSocketOrigin: central.webSocketOrigin,
						exercise: async (session): Promise<void> => {
							await bootstrapNavigationAdmin(session);
							signal.throwIfAborted();
							const browser = await launchPagePerformanceBrowser(timeoutMs);
							await withNativeBrowserCleanup(
								async (): Promise<void> => {
									const sample = await measureLocalRoute({
										browser,
										session,
										route: '/approvals',
										mobileWan: true,
									});
									hostReports.push({
										profile: 'mobile-wan',
										host: 'cloudflare',
										routes: [{ route: '/approvals', sample }],
									});
									expectStructuralPerformance('cloudflare', { route: '/approvals', sample });
									if (sample.kind === 'measured') {
										expect(sample.metrics.largestContentfulPaintMs).not.toBeNull();
										expect
											.soft(sample.metrics.wsDialStartOffsetMs, 'mobile-wan ws dial before shell')
											.not.toBeNull();
										expect
											.soft(sample.metrics.shellMountedMs, 'mobile-wan shell mount')
											.not.toBeNull();
										if (
											sample.metrics.wsDialStartOffsetMs !== null &&
											sample.metrics.shellMountedMs !== null
										) {
											expect
												.soft(sample.metrics.wsDialStartOffsetMs, 'mobile-wan ws dial before shell')
												.toBeLessThan(sample.metrics.shellMountedMs);
										}
									}
								},
								() => browser.close(),
							);
						},
					}),
				central.close,
			);
		});
	},
);
