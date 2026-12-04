import { epochMillisecondsSchema, type SignInClock } from '@agent-collaboration/sign-in-core';
import { onTestFinished } from 'vitest';

import {
	captureRequestStorageRestoreSql,
	readRequestStorageRowCounts,
	wipeAndRestoreRequestStorage,
} from '#sign-in-test-support/fuzz/request-storage-snapshot';
import type { ControlledCentralStateSnapshot } from '#sign-in-test-support/test-fixtures/controlled-central-provisioning';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import type { SocialProviderProtocolSnapshot } from '#sign-in-test-support/test-fixtures/external-social-provider-protocol';
import type {
	OrganizationReadHarness,
	OrganizationReadScenario,
} from '#sign-in-test-support/test-fixtures/organization-read-scenario';
import {
	createSoftwareTotpAuthenticator,
	type SoftwareTotpSnapshot,
} from '#sign-in-test-support/test-fixtures/software-totp-authenticator';

const baselineOwnerEmail = 'owner@example.invalid';

interface CapturedOrganizationReadBaseline {
	readonly restoreSql: string;
	readonly rowCounts: Readonly<Record<string, number>>;
	readonly centralState: ControlledCentralStateSnapshot;
	readonly socialProvidersState: SocialProviderProtocolSnapshot;
	readonly totpSnapshot: SoftwareTotpSnapshot;
	readonly ownerId: string;
	readonly ownerCookie: string;
	readonly ownerSessionId: string;
	readonly organizationId: string;
	readonly otherOrganizationId: string;
	readonly capturedClockMs: number;
	readonly capturedHostClockMs: number;
	readonly capturedDeferredRejectedCount: number;
}

interface ActiveOrganizationReadLease {
	readonly harness: OrganizationReadHarness;
	readonly baseline: CapturedOrganizationReadBaseline;
}

interface ActiveCheckout {
	readonly id: symbol;
	readonly harness: OrganizationReadHarness;
}

export interface OrganizationReadLeaseOptions {
	/** Test-only hook invoked before a warm restore runs so isolation tests can inject reset failures. */
	readonly beforeWarmRestore?: () => Promise<void> | void;
}

export interface SharedOrganizationReadScenarioLease {
	/** Run one reset-qualified case on the per-file shared scenario, discarding on failure, abort, deferred rejection, or clock drift. */
	readonly withScenario: <Result>(
		work: (scenario: OrganizationReadScenario) => Promise<Result>,
	) => Promise<Result>;
	/** Acquire a leased scenario directly; pair with `release(outcome)` in a `finally` block. */
	readonly acquire: () => Promise<OrganizationReadScenario>;
	/** Release the active lease, keeping checkout locked until async settle or disposal finishes. */
	readonly release: (outcome: 'passed' | 'failed') => Promise<void>;
	/** Close any retained shared harness (call from `afterAll`). */
	readonly close: () => Promise<void>;
}

function assertOrganizationReadBaselineRowCounts(
	actual: Readonly<Record<string, number>>,
	expected: Readonly<Record<string, number>>,
): void {
	const actualKeys = Object.keys(actual);
	const expectedKeys = Object.keys(expected);
	if (actualKeys.length !== expectedKeys.length)
		throw new Error('Organization read lease: restored table inventory drifted');
	for (const table of expectedKeys) {
		if (actual[table] !== expected[table])
			throw new Error(
				`Organization read lease: row count drift in ${table} (expected ${String(expected[table])}, got ${String(actual[table])})`,
			);
	}
}

function assertCleanBrowserAddressMaps(harness: OrganizationReadHarness): void {
	const counts = harness.browserAddressMapCounts();
	if (counts.browsers !== 1 || counts.transports !== 1 || counts.sessions !== 1)
		throw new Error(
			`Organization read lease: browser address maps did not reset cleanly (${JSON.stringify(counts)})`,
		);
}

function bindBaselineBrowserTransport(harness: OrganizationReadHarness, ownerCookie: string): void {
	harness.resetBrowserAddresses({
		currentBrowserKey: baselineOwnerEmail,
		sessions: [{ cookie: ownerCookie, browserKey: baselineOwnerEmail }],
	});
	assertCleanBrowserAddressMaps(harness);
}

/**
 * Hydrate a fresh TOTP authenticator per case while preserving the harness's real `auth` and
 * cookie-to-browser routing (`proof-browser-addresses.ts`). Explicit session-cookie requests keep
 * routing to the browser address recorded when that cookie was issued.
 */
function wrapLeasedHarness(
	ownedHarness: OrganizationReadHarness,
	totpSnapshot: SoftwareTotpSnapshot,
): OrganizationReadHarness {
	const caseClock: SignInClock = {
		now: () => epochMillisecondsSchema.parse(ownedHarness.currentHostClockMs()),
	};
	return {
		...ownedHarness,
		totpAuthenticator: createSoftwareTotpAuthenticator(caseClock, totpSnapshot),
	};
}

/**
 * Serial per-file lease for clean, reset-qualified People read scenarios.
 *
 * Isolation boundary:
 * - Boots one real `startLocalAuthHarness()` and runs the full native `createScenario()` setup once.
 * - Restores SQLite atomically via `wipeAndRestoreRequestStorage` + row-count verification, resets
 *   SQL proof counters/observations on both hosts, restores Central stamps/floors/histories/modes,
 *   restores controlled Google/GitHub OAuth peer state, and resets browser-address & signed-session
 *   maps with a fresh per-case owner address bound to `ownerCookie` (preserving cookie-to-browser
 *   routing when additional actors sign in).
 * - Keeps checkout locked until async cleanup/disposal completes, tracks deferred work rejections,
 *   and ties unsettled checkouts to Vitest `onTestFinished` + forced re-acquire discard so timed-out
 *   or aborted holds never strand subsequent tests.
 * - Fault-injecting, gateway/DO-mutating, and clock-moving cases remain strictly cold.
 */
export function buildSharedOrganizationReadScenarioLease(
	createScenario: () => Promise<OrganizationReadScenario>,
	options?: OrganizationReadLeaseOptions,
): SharedOrganizationReadScenarioLease {
	let active: ActiveOrganizationReadLease | undefined;
	let checkout: ActiveCheckout | null = null;
	let pendingCleanup: Promise<void> = Promise.resolve();

	function clockMoved(current: ActiveOrganizationReadLease): boolean {
		return (
			current.harness.currentHostClockMs() !== current.baseline.capturedHostClockMs ||
			controlledSignInClock.now() !== current.baseline.capturedClockMs
		);
	}

	function deferredWorkRejected(current: ActiveOrganizationReadLease): boolean {
		return (
			current.harness.deferredWorkRejectedCount() !== current.baseline.capturedDeferredRejectedCount
		);
	}

	function runSerializedCleanup(work: () => Promise<void>): Promise<void> {
		const next = pendingCleanup.catch(() => undefined).then(work);
		pendingCleanup = next.catch(() => undefined);
		return next;
	}

	async function closeRetainedHarness(): Promise<void> {
		const previous = active;
		active = undefined;
		await previous?.harness.close();
	}

	function forceDiscardCheckout(expectedCheckoutId?: symbol): Promise<void> {
		return runSerializedCleanup(async (): Promise<void> => {
			if (expectedCheckoutId !== undefined && checkout?.id !== expectedCheckoutId) return;
			try {
				await closeRetainedHarness();
			} finally {
				if (expectedCheckoutId === undefined || checkout?.id === expectedCheckoutId)
					checkout = null;
			}
		});
	}

	function registerTestCleanup(checkoutId: symbol): void {
		try {
			onTestFinished(async (): Promise<void> => {
				if (checkout?.id === checkoutId) await forceDiscardCheckout(checkoutId);
			});
		} catch {
			// Outside a Vitest test context (e.g. standalone unit helper); re-acquire and close() still guard disposal.
		}
	}

	async function acquireWithToken(): Promise<{
		readonly scenario: OrganizationReadScenario;
		readonly checkoutId: symbol;
	}> {
		await pendingCleanup;
		if (checkout !== null) await forceDiscardCheckout(checkout.id);
		if (active !== undefined && (clockMoved(active) || deferredWorkRejected(active)))
			await forceDiscardCheckout();

		if (active === undefined) {
			const created = await createScenario();
			try {
				await created.harness.settleDeferredWork();
				if (created.harness.deferredWorkRejectedCount() !== 0)
					throw new Error('Organization read lease: deferred work rejected during setup');
				await created.harness.resetDatabaseProofState();
				const captured = await captureRequestStorageRestoreSql(created.harness.database);
				const centralState = created.harness.centralProvisioning.snapshotPeerState();
				const socialProvidersState = created.harness.snapshotSocialProviders();
				const totpSnapshot = created.harness.totpAuthenticator.snapshotEnrolledApps();
				created.harness.clearBrowserSession();
				if (created.harness.cookie() !== '')
					throw new Error('Organization read lease: retained browser cookie after setup');
				bindBaselineBrowserTransport(created.harness, created.ownerCookie);
				active = {
					harness: created.harness,
					baseline: {
						restoreSql: captured.restoreSql,
						rowCounts: captured.rowCounts,
						centralState,
						socialProvidersState,
						totpSnapshot,
						ownerId: created.ownerId,
						ownerCookie: created.ownerCookie,
						ownerSessionId: created.ownerSessionId,
						organizationId: created.organizationId,
						otherOrganizationId: created.otherOrganizationId,
						capturedClockMs: controlledSignInClock.now(),
						capturedHostClockMs: created.harness.currentHostClockMs(),
						capturedDeferredRejectedCount: created.harness.deferredWorkRejectedCount(),
					},
				};
			} catch (error) {
				await created.harness.close();
				throw error;
			}
		} else {
			try {
				await options?.beforeWarmRestore?.();
				await active.harness.settleDeferredWork();
				if (deferredWorkRejected(active))
					throw new Error('Organization read lease: deferred work rejected prior to restore');
				active.harness.clearBrowserSession();
				await wipeAndRestoreRequestStorage(active.harness.database, active.baseline.restoreSql);
				assertOrganizationReadBaselineRowCounts(
					await readRequestStorageRowCounts(active.harness.database),
					active.baseline.rowCounts,
				);
				await active.harness.resetDatabaseProofState();
				active.harness.centralProvisioning.restorePeerState(active.baseline.centralState);
				active.harness.restoreSocialProviders(active.baseline.socialProvidersState);
				bindBaselineBrowserTransport(active.harness, active.baseline.ownerCookie);
				if (active.harness.cookie() !== '')
					throw new Error('Organization read lease: retained browser cookie');
				if (clockMoved(active))
					throw new Error('Organization read lease: host clock changed during restore');
			} catch (error) {
				await closeRetainedHarness();
				throw error;
			}
		}

		const checkoutId = Symbol('organization-read-lease-checkout');
		const { baseline, harness } = active;
		checkout = { id: checkoutId, harness };
		registerTestCleanup(checkoutId);
		return {
			checkoutId,
			scenario: {
				harness: wrapLeasedHarness(harness, baseline.totpSnapshot),
				ownerId: baseline.ownerId,
				ownerCookie: baseline.ownerCookie,
				ownerSessionId: baseline.ownerSessionId,
				organizationId: baseline.organizationId,
				otherOrganizationId: baseline.otherOrganizationId,
			},
		};
	}

	function releaseCheckout(
		expectedCheckoutId: symbol | undefined,
		outcome: 'passed' | 'failed',
	): Promise<void> {
		return runSerializedCleanup(async (): Promise<void> => {
			if (checkout === null) return;
			if (expectedCheckoutId !== undefined && checkout.id !== expectedCheckoutId) return;
			const current = active;
			try {
				if (current === undefined) return;
				if (outcome === 'failed' || clockMoved(current) || deferredWorkRejected(current)) {
					await closeRetainedHarness();
					return;
				}
				try {
					await current.harness.settleDeferredWork();
					current.harness.clearBrowserSession();
					if (clockMoved(current) || deferredWorkRejected(current)) {
						await closeRetainedHarness();
						return;
					}
					if (current.harness.cookie() !== '')
						throw new Error('Organization read lease: retained browser cookie on release');
				} catch (error) {
					await closeRetainedHarness();
					throw error;
				}
			} finally {
				if (expectedCheckoutId === undefined || checkout?.id === expectedCheckoutId)
					checkout = null;
			}
		});
	}

	async function withScenario<Result>(
		work: (scenario: OrganizationReadScenario) => Promise<Result>,
	): Promise<Result> {
		const { scenario, checkoutId } = await acquireWithToken();
		let outcome: 'passed' | 'failed' = 'failed';
		try {
			const result = await work(scenario);
			outcome = 'passed';
			return result;
		} finally {
			await releaseCheckout(checkoutId, outcome);
		}
	}

	return {
		withScenario,
		acquire: async (): Promise<OrganizationReadScenario> => (await acquireWithToken()).scenario,
		release: (outcome: 'passed' | 'failed'): Promise<void> => releaseCheckout(undefined, outcome),
		close: (): Promise<void> => forceDiscardCheckout(),
	};
}
