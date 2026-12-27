import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { organization as organizationTable, session } from '@agent-collaboration/sign-in-core';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { z } from 'zod';

import { readCurrentBrowserSession } from '#sign-in-test-support/test-fixtures/current-browser-session';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import {
	installOrganizationBrowserCookie,
	organizationBrowserCookie,
} from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';
import {
	launchProofBrowser,
	type PlaywrightBrowserPage,
} from '#sign-in-test-support/test-fixtures/playwright-browser';
import { startStandInCentralApprovals } from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

export const navigationOwnerEmail = 'owner@example.invalid';
export const navigationMemberEmail = 'shell-member@example.invalid';
export const signOutPath = '/api/auth/switchboard/sign-out';
export const peopleListPath = '/api/auth/organization/people-list';
export const peopleLookupPath = '/api/auth/organization/person-membership';

export type NavigationHost = 'node' | 'cloudflare';
export interface FreshNavigationBrowser {
	readonly harness: Awaited<ReturnType<typeof startLocalAuthHarness>>;
	readonly proof: PlaywrightBrowserPage;
	/** The Central each signed-in document opens its one link to. */
	readonly central: Awaited<ReturnType<typeof startStandInCentralApprovals>>;
	readonly signal: AbortSignal;
	/** Closes the harness once; later callers, including this fixture's cleanup, get the same outcome. */
	readonly closeHarness: () => Promise<void>;
}
export interface NavigationSession {
	readonly harness: Awaited<ReturnType<typeof startLocalAuthHarness>>;
	readonly organization: { readonly id: string; readonly name: string };
	readonly ownerCookie: string;
	readonly ownerId: string;
	/** Closes the harness once; later callers, including this fixture's cleanup, get the same outcome. */
	readonly closeHarness: () => Promise<void>;
}
export interface NavigationBrowser extends FreshNavigationBrowser, NavigationSession {}

interface NavigationBrowserRun<TBrowser> {
	readonly host: NavigationHost;
	readonly signal: AbortSignal;
	readonly exercise: (browser: TBrowser) => Promise<void>;
}

async function setupNavigationOwnerSession(
	harness: Awaited<ReturnType<typeof startLocalAuthHarness>>,
): Promise<{
	readonly organization: { readonly id: string; readonly name: string };
	readonly ownerCookie: string;
	readonly ownerId: string;
}> {
	const ownerId = await signInConfirmedPeopleBrowser({ harness, email: navigationOwnerEmail });
	const organizationId = await ensureLocalOwnerOrganization(harness);
	expect((await peoplePost(harness, 'set-active', { organizationId })).status).toBe(200);
	const organization = z
		.object({ id: z.uuidv7(), name: z.string() })
		.parse(
			(
				await harness.database
					.select({ id: organizationTable.id, name: organizationTable.name })
					.from(organizationTable)
					.where(eq(organizationTable.id, organizationId))
			)[0],
		);
	await harness.settleDeferredWork();
	const ownerCookie = harness.cookie();
	return { organization, ownerCookie, ownerId };
}

/** Real Node or Cloudflare auth harness with a confirmed owner session, without launching Chromium. */
export async function withNavigationHost(props: {
	readonly host: NavigationHost;
	readonly centralWebSocketOrigin?: string;
	readonly machineLogin?: NonNullable<Parameters<typeof startLocalAuthHarness>[0]>['machineLogin'];
	readonly exercise: (session: NavigationSession) => Promise<void>;
}): Promise<void> {
	const harness = await startLocalAuthHarness({
		host: props.host,
		turnstileSecret: 'published-test',
		issuerHostname: 'localhost',
		...(props.centralWebSocketOrigin === undefined
			? {}
			: { centralWebSocketOrigin: props.centralWebSocketOrigin }),
		...(props.machineLogin === undefined ? {} : { machineLogin: props.machineLogin }),
	});
	let closing: Promise<void> | undefined;
	const closeHarness = (): Promise<void> => (closing ??= harness.close());
	await withNativeBrowserCleanup(async (): Promise<void> => {
		expect(harness.signInHost).toBe(props.host);
		const ownerSession = await setupNavigationOwnerSession(harness);
		await props.exercise({ harness, closeHarness, ...ownerSession });
	}, closeHarness);
}

export async function withFreshNavigationBrowser(
	props: NavigationBrowserRun<FreshNavigationBrowser>,
): Promise<void> {
	const evidence = await mkdtemp(path.join(tmpdir(), `2026-11-sign-in-navigation-${props.host}-`));
	// Every signed-in page opens a link for its waiting approvals, so these pages need a Central.
	const central = await startStandInCentralApprovals({
		views: [],
		endedAt: '2030-01-01T00:00:00Z',
	});
	await withNativeBrowserCleanup(
		() => exerciseFreshNavigationBrowser(props, evidence, central),
		central.close,
	);
}

async function exerciseFreshNavigationBrowser(
	props: NavigationBrowserRun<FreshNavigationBrowser>,
	evidence: string,
	central: FreshNavigationBrowser['central'],
): Promise<void> {
	const harness = await startLocalAuthHarness({
		host: props.host,
		turnstileSecret: 'published-test',
		issuerHostname: 'localhost',
		centralWebSocketOrigin: central.webSocketOrigin,
	});
	let proof: PlaywrightBrowserPage | undefined;
	let closing: Promise<void> | undefined;
	const closeHarness = (): Promise<void> => (closing ??= harness.close());
	await withNativeBrowserCleanup(
		async (): Promise<void> => {
			expect(harness.signInHost).toBe(props.host);
			proof = await launchProofBrowser({
				evidence,
				origin: harness.issuer,
				width: 1280,
				colorScheme: 'dark',
				scenarioSignal: props.signal,
			});
			// Chromium gives a document replayed by a held route no network address, and would then
			// refuse its socket to the loopback stand-in central.
			await proof.page
				.context()
				.grantPermissions(['local-network-access'], { origin: harness.issuer });
			process.stdout.write(
				`${JSON.stringify({ event: 'sign-in-navigation-browser', requestedHost: props.host, actualHarnessHost: harness.signInHost, evidence })}\n`,
			);
			await props.exercise({ harness, proof, central, signal: props.signal, closeHarness });
		},
		() =>
			withNativeBrowserCleanup(async (): Promise<void> => {
				await proof?.close();
			}, closeHarness),
	);
}

export async function withNavigationBrowser(
	props: NavigationBrowserRun<NavigationBrowser>,
): Promise<void> {
	await withFreshNavigationBrowser({
		host: props.host,
		signal: props.signal,
		exercise: async (browser): Promise<void> => {
			const { harness, proof } = browser;
			const ownerSession = await setupNavigationOwnerSession(harness);
			await installOrganizationBrowserCookie({
				page: proof,
				issuer: harness.issuer,
				cookie: ownerSession.ownerCookie,
			});
			await props.exercise({ ...browser, ...ownerSession });
		},
	});
}

/** How many signed-in documents have finished counting waiting approvals: each reads this list last. */
export function countedApprovalReads(browser: Pick<FreshNavigationBrowser, 'central'>): number {
	return browser.central.calls.filter(({ call }) => call === 'personSessionApproval').length;
}

/**
 * Waits for one more document to finish its count. A page closed while it still dials central asks
 * sign-in for one recovery token, which would then be open when the harness closes.
 */
export async function awaitApprovalReadsAfter(
	browser: Pick<FreshNavigationBrowser, 'central'>,
	before: number,
): Promise<void> {
	await expect
		.poll(() => countedApprovalReads(browser), { timeout: 10_000 })
		.toBeGreaterThan(before);
}

export async function visitNavigation(
	browser: NavigationBrowser,
	route: '/approvals' | '/me' | '/people',
): Promise<void> {
	const response = await browser.proof.page.goto(`${browser.harness.issuer}${route}`);
	expect(response?.status()).toBe(200);
	await browser.proof.page
		.locator(
			'[data-sign-in-island-mounted] [data-sb-frame="switchboard-shell"] [data-slot="dropdown-menu-trigger"][aria-label="Switch organization"]',
		)
		.waitFor();
	expect(new URL(browser.proof.page.url()).pathname).toBe(route);
}

export async function readActiveOrganization(browser: NavigationBrowser): Promise<string | null> {
	const cookie = await organizationBrowserCookie(browser.proof, browser.harness.issuer);
	const current = await readCurrentBrowserSession({ cookie, database: browser.harness.database });
	const rows = await browser.harness.database
		.select({ organizationId: session.activeOrganizationId })
		.from(session)
		.where(eq(session.id, current.id));
	return z.object({ organizationId: z.uuidv7().nullable() }).parse(rows[0]).organizationId;
}

export async function createNavigationMember(browser: NavigationBrowser): Promise<string> {
	const { harness, organization, ownerCookie } = browser;
	const invited = await peoplePost(
		harness,
		'invite-member',
		{
			organizationId: organization.id,
			email: navigationMemberEmail,
			role: 'member',
		},
		ownerCookie,
	);
	expect(invited.status).toBe(200);
	const { id } = z.object({ id: z.uuidv7() }).parse(await invited.json());
	await signInConfirmedPeopleBrowser({ harness, email: navigationMemberEmail });
	expect((await peoplePost(harness, 'accept-invitation', { invitationId: id })).status).toBe(200);
	expect(
		(await peoplePost(harness, 'set-active', { organizationId: organization.id })).status,
	).toBe(200);
	return harness.cookie();
}

/** These cases share one real browser and vary its state in causal order. */
export async function runNavigationSteps<TStep>(
	steps: readonly TStep[],
	runStep: (step: TStep) => Promise<void>,
): Promise<void> {
	await steps.reduce(async (previous: Promise<void>, step): Promise<void> => {
		await previous;
		await runStep(step);
	}, Promise.resolve());
}

export async function bootstrapNavigationAdmin(browser: NavigationSession): Promise<void> {
	const { harness, ownerCookie, organization, ownerId } = browser;
	const response = await harness.auth('/api/auth/owner/bootstrap', {
		method: 'POST',
		headers: { cookie: ownerCookie, 'content-type': 'application/json' },
		body: '{}',
	});
	expect(response.status).toBe(200);
	await harness.settleDeferredWork();
	expect(harness.centralProvisioning.hasFloors(organization.id, ownerId)).toBe(true);
}
