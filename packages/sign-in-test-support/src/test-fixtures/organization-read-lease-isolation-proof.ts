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
import { organizationReadProbeHeader } from '#sign-in-test-support/test-fixtures/organization-read-proof';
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

interface ControlledStallGate {
	readonly entered: PromiseWithResolvers<void>;
	readonly release: PromiseWithResolvers<void>;
}

function createControlledStallGate(): ControlledStallGate {
	return {
		entered: Promise.withResolvers<void>(),
		release: Promise.withResolvers<void>(),
	};
}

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
 *   exchanges, Turnstile verification history/tokens/counter, browser-address/session maps,
 *   and browser quotas between warm checkouts (P1-2, R2-P1-1);
 * - Matches a separately booted cold scenario on a real `people-list` read (P1-2);
 * - Discards and replaces the backing host on injected reset failure, host clock drift, thrown
 *   case error, real held-read aborts, stalled cold/warm acquisition, and stalled release —
 *   without blocking the next caller or allowing late-settling work to clobber the replacement
 *   host (P1-2, P1-4, R2-P1-2).
 */
export async function expectPeopleReadLeaseIsolationAndParity(): Promise<void> {
	let failNextWarmRestore = false;
	let coldAcquireStall: ControlledStallGate | null = null;
	let warmRestoreStall: ControlledStallGate | null = null;
	let releaseStall: ControlledStallGate | null = null;

	const isolatedLease = createSharedOrganizationReadScenarioLease({
		async beforeAcquire(): Promise<void> {
			if (coldAcquireStall === null) return;
			const gate = coldAcquireStall;
			coldAcquireStall = null;
			gate.entered.resolve();
			await gate.release.promise;
		},
		async beforeWarmRestore(): Promise<void> {
			if (warmRestoreStall !== null) {
				const gate = warmRestoreStall;
				warmRestoreStall = null;
				gate.entered.resolve();
				await gate.release.promise;
				return;
			}
			if (failNextWarmRestore) {
				failNextWarmRestore = false;
				throw new Error('Injected People lease warm restore failure');
			}
		},
		async beforeRelease(): Promise<void> {
			if (releaseStall === null) return;
			const gate = releaseStall;
			releaseStall = null;
			gate.entered.resolve();
			await gate.release.promise;
		},
	});
	try {
		let baselineDigest = '';
		let firstIssuer = '';
		let firstOwnerId = '';
		let baselineCentralPushCount = 0;
		let baselineCentralExchangeCount = 0;
		let baselineGoogleExchanges = 0;
		let baselineTurnstileRequests = 0;
		let leakedUnspentTurnstileToken = '';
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
			baselineTurnstileRequests = scenario.harness.turnstile.requests().length;
			baselineDigest = snapshotDigest(await readRequestStorageSnapshot(scenario.harness.database));

			// Poison Turnstile with an extra unspent accepted token (before joinOrganizationReadPerson also verifies).
			leakedUnspentTurnstileToken = scenario.harness.turnstile.issueToken({
				action: 'sign_in_social',
				hostname: new URL(scenario.harness.issuer).hostname,
				verdict: 'accepted',
			});

			// Poison storage rows, SQL counters, Central push history, Google OAuth count, Turnstile, and browser/session maps.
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
			expect(scenario.harness.turnstile.requests().length).toBeGreaterThan(
				baselineTurnstileRequests,
			);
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
			expect(scenario.harness.turnstile.requests().length).toBe(baselineTurnstileRequests);
			expect(scenario.harness.browserAddressMapCounts()).toEqual({
				browsers: 1,
				transports: 1,
				sessions: 1,
			});

			// R2-P1-1: prior-case unspent Turnstile token must be refused, and sequence counter must rewind to baseline.
			const leakedTokenResponse = await scenario.harness.auth('/api/auth/sign-in/social', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-captcha-response': leakedUnspentTurnstileToken,
				},
				body: JSON.stringify({
					provider: 'google',
					callbackURL: new URL('/owner-ready', scenario.harness.issuer).toString(),
				}),
			});
			expect(leakedTokenResponse.status).toBe(403);
			expect(await leakedTokenResponse.json()).toMatchObject({ code: 'VERIFICATION_FAILED' });
			expect(
				scenario.harness.turnstile.issueToken({
					action: 'sign_in_social',
					hostname: new URL(scenario.harness.issuer).hostname,
					verdict: 'accepted',
				}),
			).toBe(leakedUnspentTurnstileToken);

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

		// R2-P1-2 (cold): stalled cold acquisition must be detached non-blockingly and never clobber replacement.
		const stalledColdGate = createControlledStallGate();
		coldAcquireStall = stalledColdGate;
		const stalledColdOutcome = isolatedLease
			.withScenario(async (): Promise<void> => {
				throw new Error('Superseded cold acquisition must never execute callback');
			})
			.then(
				() => 'resolved' as const,
				() => 'rejected' as const,
			);
		await stalledColdGate.entered.promise;

		let afterColdStallIssuer = '';
		await isolatedLease.withScenario(async (scenario): Promise<void> => {
			afterColdStallIssuer = scenario.harness.issuer;
			expect(afterColdStallIssuer).not.toBe(afterClockDriftIssuer);
			expect((await requestOrganizationRead({ scenario, kind: 'list' })).status).toBe(200);
		});
		stalledColdGate.release.resolve();
		expect(await stalledColdOutcome).toBe('rejected');

		// Verify late-settling cold acquisition did not clobber the replacement host, then trigger a real held-GET abort.
		const holdEntered = Promise.withResolvers<string>();
		let pendingHeldRead: Promise<void> = Promise.resolve();
		const abortedOutcome = isolatedLease
			.withScenario(async (scenario): Promise<void> => {
				expect(scenario.harness.issuer).toBe(afterColdStallIssuer);
				const key = controlledSignInIds.nextId();
				expect(
					(await scenario.harness.auth(`/__auth-proof/hold/arm?key=${key}`, { method: 'POST' }))
						.status,
				).toBe(200);
				pendingHeldRead = requestOrganizationRead({
					scenario,
					kind: 'list',
					headers: {
						[organizationReadProbeHeader]: JSON.stringify({
							kind: 'list',
							organizationId: scenario.organizationId,
							key,
						}),
					},
				}).then(
					() => undefined,
					() => undefined,
				);
				const entered = await scenario.harness.auth(`/__auth-proof/hold/entered?key=${key}`);
				expect(await entered.json()).toEqual({ point: 'organization-read', kind: 'list' });
				holdEntered.resolve(scenario.harness.issuer);
				// Remains suspended on the real held GET until forced disposal closes the abandoned harness.
				await pendingHeldRead;
			})
			.then(
				() => ({ kind: 'settled' as const }),
				() => ({ kind: 'settled' as const }),
			);
		const stuckIssuer = await holdEntered.promise;
		expect(stuckIssuer).toBe(afterColdStallIssuer);

		let afterHoldAbortIssuer = '';
		await isolatedLease.withScenario(async (scenario): Promise<void> => {
			afterHoldAbortIssuer = scenario.harness.issuer;
			expect(afterHoldAbortIssuer).not.toBe(stuckIssuer);
			const response = await requestOrganizationRead({ scenario, kind: 'list' });
			expect(response.status).toBe(200);
		});
		await pendingHeldRead;
		expect(await abortedOutcome).toEqual({ kind: 'settled' });

		// R2-P1-2 (warm): stalled warm acquisition must be detached non-blockingly and never clobber replacement.
		const stalledWarmGate = createControlledStallGate();
		warmRestoreStall = stalledWarmGate;
		const stalledWarmOutcome = isolatedLease
			.withScenario(async (): Promise<void> => {
				throw new Error('Superseded warm acquisition must never execute callback');
			})
			.then(
				() => 'resolved' as const,
				() => 'rejected' as const,
			);
		await stalledWarmGate.entered.promise;

		let afterWarmStallIssuer = '';
		await isolatedLease.withScenario(async (scenario): Promise<void> => {
			afterWarmStallIssuer = scenario.harness.issuer;
			expect(afterWarmStallIssuer).not.toBe(afterHoldAbortIssuer);
			expect((await requestOrganizationRead({ scenario, kind: 'list' })).status).toBe(200);
		});
		stalledWarmGate.release.resolve();
		expect(await stalledWarmOutcome).toBe('rejected');

		// R2-P1-2 (release): stalled release must be detached non-blockingly and late settlement must not clobber replacement.
		const stalledReleaseGate = createControlledStallGate();
		releaseStall = stalledReleaseGate;
		let stalledReleaseIssuer = '';
		const stalledReleaseOutcome = isolatedLease
			.withScenario(async (scenario): Promise<void> => {
				expect(scenario.harness.issuer).toBe(afterWarmStallIssuer);
				stalledReleaseIssuer = scenario.harness.issuer;
			})
			.then(
				() => 'resolved' as const,
				() => 'rejected' as const,
			);
		await stalledReleaseGate.entered.promise;

		let afterReleaseStallIssuer = '';
		await isolatedLease.withScenario(async (scenario): Promise<void> => {
			afterReleaseStallIssuer = scenario.harness.issuer;
			expect(afterReleaseStallIssuer).not.toBe(stalledReleaseIssuer);
			expect((await requestOrganizationRead({ scenario, kind: 'list' })).status).toBe(200);
		});
		stalledReleaseGate.release.resolve();
		expect(await stalledReleaseOutcome).toBe('resolved');

		// Confirm replacement host remains warm and intact after late-settling release completed.
		await isolatedLease.withScenario(async (scenario): Promise<void> => {
			expect(scenario.harness.issuer).toBe(afterReleaseStallIssuer);
			expect((await requestOrganizationRead({ scenario, kind: 'list' })).status).toBe(200);
		});
	} finally {
		await isolatedLease.close();
	}
}
