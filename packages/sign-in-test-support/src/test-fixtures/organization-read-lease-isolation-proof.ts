import { user } from '@agent-collaboration/sign-in-core';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';

import {
	readRequestStorageSnapshot,
	snapshotDigest,
} from '#sign-in-test-support/fuzz/request-storage-snapshot';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import {
	createOrganizationReadScenario,
	createSharedOrganizationReadScenarioLease,
	joinOrganizationReadPerson,
	organizationReadCounts,
	requestOrganizationRead,
	seedOrganizationReadInvitation,
	seedOrganizationReadMember,
	setOrganizationReadClock,
	type OrganizationReadHarness,
} from '#sign-in-test-support/test-fixtures/organization-read-scenario';

async function spendSignInSocialQuota(
	harness: OrganizationReadHarness,
	attempt = 1,
): Promise<{ readonly firstStatus: number; readonly limitedAttempt: number }> {
	const response = await harness.auth('/api/auth/sign-in/social', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{}',
	});
	if (response.status === 429) return { firstStatus: 429, limitedAttempt: attempt };
	if (attempt >= 40) return { firstStatus: response.status, limitedAttempt: 0 };
	const rest = await spendSignInSocialQuota(harness, attempt + 1);
	return {
		firstStatus: attempt === 1 ? response.status : rest.firstStatus,
		limitedAttempt: rest.limitedAttempt,
	};
}

/**
 * Dual-host qualification proof for `createSharedOrganizationReadScenarioLease`:
 * - Preserves cookie-to-browser routing when a second actor signs in (P1-1);
 * - Resets SQLite rows, SQL proof counters, Central push/exchange histories, Google OAuth
 *   exchanges, browser-address/session maps, and browser quotas between warm checkouts (P1-2);
 * - Matches a separately booted cold scenario on a real `people-list` read (P1-2);
 * - Discards and replaces the backing host on injected reset failure, host clock drift, thrown
 *   case error, and early-exiting/aborted holds whose callback never settled (P1-2, P1-4).
 */
export async function expectPeopleReadLeaseIsolationAndParity(): Promise<void> {
	let failNextWarmRestore = false;
	const isolatedLease = createSharedOrganizationReadScenarioLease({
		beforeWarmRestore(): void {
			if (failNextWarmRestore) {
				failNextWarmRestore = false;
				throw new Error('Injected People lease warm restore failure');
			}
		},
	});
	try {
		let baselineDigest = '';
		let firstIssuer = '';
		let firstOwnerId = '';
		let baselineCentralPushCount = 0;
		let baselineCentralExchangeCount = 0;
		let baselineGoogleExchanges = 0;
		let warmListStatus = 0;
		let warmListCacheControl: string | null = null;
		let warmListBody: unknown;

		// Case 1: capture clean baseline, prove two-cookie transport separation, then poison every mutable surface.
		await isolatedLease.withScenario(async (scenario): Promise<void> => {
			firstIssuer = scenario.harness.issuer;
			firstOwnerId = scenario.ownerId;
			expect(scenario.harness.cookie()).toBe('');
			expect(await organizationReadCounts(scenario.harness)).toEqual({ lookup: 0, list: 0 });
			expect(scenario.harness.browserAddressMapCounts()).toEqual({
				browsers: 1,
				transports: 1,
				sessions: 1,
			});
			baselineCentralPushCount = scenario.harness.centralProvisioning.pushes.length;
			baselineCentralExchangeCount = scenario.harness.centralProvisioning.exchanges.length;
			baselineGoogleExchanges = scenario.harness.googleExchanges();
			baselineDigest = snapshotDigest(await readRequestStorageSnapshot(scenario.harness.database));

			// Poison storage rows, SQL counters, Central push history, Google OAuth count, and browser/session maps.
			await scenario.harness.database
				.update(user)
				.set({ image: 'mutated-lease-canary' })
				.where(eq(user.id, scenario.ownerId));
			await seedOrganizationReadMember({ scenario, index: 1 });
			await seedOrganizationReadInvitation({ scenario, email: 'leaked-invite@example.invalid' });
			const joined = await joinOrganizationReadPerson({
				scenario,
				email: 'leaked-member@example.invalid',
			});

			// P1-1 sensitivity: joining a member switches current browser, yet explicit owner-cookie
			// requests must still route from the owner's browser address, not the member's address.
			const memberBrowserAddress = scenario.harness.browserAddress();
			const ownerRead = await requestOrganizationRead({
				scenario,
				kind: 'list',
				cookie: scenario.ownerCookie,
			});
			expect(ownerRead.status).toBe(200);
			const ownerForwardedAddress = scenario.harness.lastForwardedClientAddress();
			const memberRead = await requestOrganizationRead({
				scenario,
				kind: 'list',
				cookie: joined.cookie,
			});
			expect(memberRead.status).toBe(403);
			const memberForwardedAddress = scenario.harness.lastForwardedClientAddress();
			expect(ownerForwardedAddress).not.toBeNull();
			expect(memberForwardedAddress).toBe(memberBrowserAddress);
			expect(ownerForwardedAddress).not.toBe(memberForwardedAddress);

			expect((await organizationReadCounts(scenario.harness)).list).toBeGreaterThan(0);
			expect(scenario.harness.centralProvisioning.pushes.length).toBeGreaterThan(
				baselineCentralPushCount,
			);
			expect(scenario.harness.googleExchanges()).toBeGreaterThan(baselineGoogleExchanges);
			expect(scenario.harness.browserAddressMapCounts().browsers).toBeGreaterThan(1);
			expect(scenario.harness.browserAddressMapCounts().sessions).toBeGreaterThan(1);

			// Exhaust the live sign-in quota on a named browser key.
			scenario.harness.useBrowser('quota-spender');
			const quotaResult = await spendSignInSocialQuota(scenario.harness);
			expect(quotaResult.firstStatus).toBe(400);
			expect(quotaResult.limitedAttempt).toBeGreaterThan(0);
			expect(snapshotDigest(await readRequestStorageSnapshot(scenario.harness.database))).not.toBe(
				baselineDigest,
			);
		});

		// Case 2: warm checkout must observe exact clean baseline across every fixture surface and match a cold read.
		await isolatedLease.withScenario(async (scenario): Promise<void> => {
			expect(scenario.harness.issuer).toBe(firstIssuer);
			expect(scenario.ownerId).toBe(firstOwnerId);
			expect(scenario.harness.cookie()).toBe('');
			expect(snapshotDigest(await readRequestStorageSnapshot(scenario.harness.database))).toBe(
				baselineDigest,
			);
			expect(await organizationReadCounts(scenario.harness)).toEqual({ lookup: 0, list: 0 });
			expect(scenario.harness.centralProvisioning.pushes.length).toBe(baselineCentralPushCount);
			expect(scenario.harness.centralProvisioning.exchanges.length).toBe(
				baselineCentralExchangeCount,
			);
			expect(scenario.harness.googleExchanges()).toBe(baselineGoogleExchanges);
			expect(scenario.harness.browserAddressMapCounts()).toEqual({
				browsers: 1,
				transports: 1,
				sessions: 1,
			});

			// Same logical browser key must get a fresh address and exact 400 (not 429 or unrelated error).
			scenario.harness.useBrowser('quota-spender');
			const freshBrowserResponse = await scenario.harness.auth('/api/auth/sign-in/social', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{}',
			});
			expect(freshBrowserResponse.status).toBe(400);
			expect(await scenario.harness.totpAuthenticator.currentCode('owner@example.invalid')).toMatch(
				/^\d{6}$/u,
			);

			const warmResponse = await requestOrganizationRead({ scenario, kind: 'list' });
			warmListStatus = warmResponse.status;
			warmListCacheControl = warmResponse.headers.get('cache-control');
			warmListBody = await warmResponse.json();
		});

		// Cold-vs-warm parity check on a separately booted cold scenario.
		const cold = await createOrganizationReadScenario();
		try {
			const coldResponse = await requestOrganizationRead({ scenario: cold, kind: 'list' });
			expect(warmListStatus).toBe(coldResponse.status);
			expect(warmListStatus).toBe(200);
			expect(warmListCacheControl).toBe(coldResponse.headers.get('cache-control'));
			expect(warmListBody).toStrictEqual(await coldResponse.json());
		} finally {
			await cold.harness.close();
		}

		// Injected warm restore failure must dispose the host so the next checkout boots a fresh host.
		failNextWarmRestore = true;
		await expect(
			isolatedLease.withScenario(async (): Promise<void> => {
				throw new Error('Callback must not run when warm restore fails');
			}),
		).rejects.toThrow('Injected People lease warm restore failure');

		let afterRestoreFailureIssuer = '';
		let afterRestoreFailureOwnerId = '';
		await isolatedLease.withScenario(async (scenario): Promise<void> => {
			afterRestoreFailureIssuer = scenario.harness.issuer;
			afterRestoreFailureOwnerId = scenario.ownerId;
			expect(afterRestoreFailureIssuer).not.toBe(firstIssuer);
			expect(afterRestoreFailureOwnerId).not.toBe(firstOwnerId);
			// Host clock drift must force disposal on release.
			await setOrganizationReadClock(scenario.harness, controlledSignInClock.now() + 60_000);
		});

		let afterClockDriftIssuer = '';
		let afterClockDriftOwnerId = '';
		await expect(
			isolatedLease.withScenario(async (scenario): Promise<void> => {
				afterClockDriftIssuer = scenario.harness.issuer;
				afterClockDriftOwnerId = scenario.ownerId;
				expect(afterClockDriftIssuer).not.toBe(afterRestoreFailureIssuer);
				expect(afterClockDriftOwnerId).not.toBe(afterRestoreFailureOwnerId);
				expect(scenario.harness.currentHostClockMs()).toBe(controlledSignInClock.now());
				throw new Error('forced leased case failure');
			}),
		).rejects.toThrow('forced leased case failure');

		// Early-exiting/aborted hold whose callback remains unsettled must not strand the next checkout.
		const holdArmed = Promise.withResolvers<string>();
		const abortedOutcome = isolatedLease
			.withScenario(async (scenario): Promise<void> => {
				const key = controlledSignInIds.nextId();
				expect(
					(await scenario.harness.auth(`/__auth-proof/hold/arm?key=${key}`, { method: 'POST' }))
						.status,
				).toBe(200);
				holdArmed.resolve(scenario.harness.issuer);
				// Blocks until barrier server closes during forced lease disposal.
				await scenario.harness.auth(`/__auth-proof/hold/entered?key=${key}`);
			})
			.then(
				() => ({ kind: 'settled' as const }),
				() => ({ kind: 'settled' as const }),
			);
		const stuckIssuer = await holdArmed.promise;
		expect(stuckIssuer).not.toBe(afterClockDriftIssuer);

		await isolatedLease.withScenario(async (scenario): Promise<void> => {
			expect(scenario.harness.issuer).not.toBe(stuckIssuer);
			const response = await requestOrganizationRead({ scenario, kind: 'list' });
			expect(response.status).toBe(200);
		});
		expect(await abortedOutcome).toEqual({ kind: 'settled' });
	} finally {
		await isolatedLease.close();
	}
}
