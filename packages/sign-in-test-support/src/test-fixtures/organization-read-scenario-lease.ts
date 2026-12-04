import { epochMillisecondsSchema, type SignInClock } from '@agent-collaboration/sign-in-core';

import {
	captureRequestStorageRestoreSql,
	readRequestStorageRowCounts,
	wipeAndRestoreRequestStorage,
} from '#sign-in-test-support/fuzz/request-storage-snapshot';
import type { ControlledCentralStateSnapshot } from '#sign-in-test-support/test-fixtures/controlled-central-provisioning';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import type {
	OrganizationReadHarness,
	OrganizationReadScenario,
} from '#sign-in-test-support/test-fixtures/organization-read-scenario';
import {
	createSoftwareTotpAuthenticator,
	type SoftwareTotpSnapshot,
} from '#sign-in-test-support/test-fixtures/software-totp-authenticator';

interface CapturedOrganizationReadBaseline {
	readonly restoreSql: string;
	readonly rowCounts: Readonly<Record<string, number>>;
	readonly centralState: ControlledCentralStateSnapshot;
	readonly totpSnapshot: SoftwareTotpSnapshot;
	readonly ownerId: string;
	readonly ownerCookie: string;
	readonly ownerSessionId: string;
	readonly organizationId: string;
	readonly otherOrganizationId: string;
	readonly capturedClockMs: number;
	readonly capturedHostClockMs: number;
}

interface ActiveOrganizationReadLease {
	readonly harness: OrganizationReadHarness;
	readonly baseline: CapturedOrganizationReadBaseline;
}

export interface SharedOrganizationReadScenarioLease {
	/** Run one reset-qualified case on the per-file shared scenario, discarding on failure or clock drift. */
	readonly withScenario: <Result>(
		work: (scenario: OrganizationReadScenario) => Promise<Result>,
	) => Promise<Result>;
	/** Acquire a leased scenario directly; pair with `release(outcome)` in a `finally` block. */
	readonly acquire: () => Promise<OrganizationReadScenario>;
	/** Release the active lease, discarding and closing the harness on failure or host clock drift. */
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

function wrapLeasedHarness(
	ownedHarness: OrganizationReadHarness,
	totpSnapshot: SoftwareTotpSnapshot,
): OrganizationReadHarness {
	const caseId = controlledSignInIds.nextId();
	let browserKey = `${caseId}:owner`;
	ownedHarness.useBrowser(browserKey);
	const caseClock: SignInClock = {
		now: () => epochMillisecondsSchema.parse(ownedHarness.currentHostClockMs()),
	};
	return {
		...ownedHarness,
		totpAuthenticator: createSoftwareTotpAuthenticator(caseClock, totpSnapshot),
		useBrowser: (key): void => {
			browserKey = `${caseId}:${key}`;
			ownedHarness.useBrowser(browserKey);
		},
		auth: (pathname, init): Promise<Response> =>
			ownedHarness.authAsBrowser(browserKey, pathname, init),
	};
}

/**
 * Serial per-file lease for clean, reset-qualified People read scenarios.
 *
 * Isolation boundary:
 * - Boots one real `startLocalAuthHarness()` and runs the full native `createScenario()` setup once.
 * - Restores SQLite via atomic `wipeAndRestoreRequestStorage` + row-count verification and restores
 *   controlled Central peer state via `restorePeerState` before every subsequent leased case.
 * - Isolates browser quotas with a fresh per-case `caseId` browser address, clears and checks the
 *   cookie jar, and hydrates a fresh `SoftwareTotpAuthenticator` from `totpSnapshot`.
 * - Discards and closes the underlying harness immediately if a case throws, moves the host clock,
 *   or fails restore/settle.
 * - Fault-injecting, gateway/DO-mutating, and clock-moving cases remain strictly cold.
 */
export function buildSharedOrganizationReadScenarioLease(
	createScenario: () => Promise<OrganizationReadScenario>,
): SharedOrganizationReadScenarioLease {
	let active: ActiveOrganizationReadLease | undefined;
	let leased = false;

	async function discard(): Promise<void> {
		const previous = active;
		active = undefined;
		leased = false;
		await previous?.harness.close();
	}

	function clockMoved(current: ActiveOrganizationReadLease): boolean {
		return (
			current.harness.currentHostClockMs() !== current.baseline.capturedHostClockMs ||
			controlledSignInClock.now() !== current.baseline.capturedClockMs
		);
	}

	async function acquire(): Promise<OrganizationReadScenario> {
		if (leased) throw new Error('Organization read scenario lease is already checked out');
		if (active !== undefined && clockMoved(active)) await discard();

		if (active === undefined) {
			const created = await createScenario();
			try {
				await created.harness.settleDeferredWork();
				const captured = await captureRequestStorageRestoreSql(created.harness.database);
				const centralState = created.harness.centralProvisioning.snapshotPeerState();
				const totpSnapshot = created.harness.totpAuthenticator.snapshotEnrolledApps();
				created.harness.clearBrowserSession();
				if (created.harness.cookie() !== '')
					throw new Error('Organization read lease: retained browser cookie after setup');
				active = {
					harness: created.harness,
					baseline: {
						restoreSql: captured.restoreSql,
						rowCounts: captured.rowCounts,
						centralState,
						totpSnapshot,
						ownerId: created.ownerId,
						ownerCookie: created.ownerCookie,
						ownerSessionId: created.ownerSessionId,
						organizationId: created.organizationId,
						otherOrganizationId: created.otherOrganizationId,
						capturedClockMs: controlledSignInClock.now(),
						capturedHostClockMs: created.harness.currentHostClockMs(),
					},
				};
			} catch (error) {
				await created.harness.close();
				throw error;
			}
		} else {
			try {
				await active.harness.settleDeferredWork();
				active.harness.clearBrowserSession();
				await wipeAndRestoreRequestStorage(active.harness.database, active.baseline.restoreSql);
				assertOrganizationReadBaselineRowCounts(
					await readRequestStorageRowCounts(active.harness.database),
					active.baseline.rowCounts,
				);
				active.harness.centralProvisioning.restorePeerState(active.baseline.centralState);
				if (active.harness.cookie() !== '')
					throw new Error('Organization read lease: retained browser cookie');
				if (clockMoved(active))
					throw new Error('Organization read lease: host clock changed during restore');
			} catch (error) {
				await discard();
				throw error;
			}
		}

		leased = true;
		const { baseline, harness } = active;
		return {
			harness: wrapLeasedHarness(harness, baseline.totpSnapshot),
			ownerId: baseline.ownerId,
			ownerCookie: baseline.ownerCookie,
			ownerSessionId: baseline.ownerSessionId,
			organizationId: baseline.organizationId,
			otherOrganizationId: baseline.otherOrganizationId,
		};
	}

	async function release(outcome: 'passed' | 'failed'): Promise<void> {
		leased = false;
		if (active === undefined) return;
		if (outcome === 'failed' || clockMoved(active)) {
			await discard();
			return;
		}
		try {
			await active.harness.settleDeferredWork();
			active.harness.clearBrowserSession();
			if (clockMoved(active)) {
				await discard();
				return;
			}
			if (active.harness.cookie() !== '')
				throw new Error('Organization read lease: retained browser cookie on release');
		} catch (error) {
			await discard();
			throw error;
		}
	}

	async function withScenario<Result>(
		work: (scenario: OrganizationReadScenario) => Promise<Result>,
	): Promise<Result> {
		const scenario = await acquire();
		let outcome: 'passed' | 'failed' = 'failed';
		try {
			const result = await work(scenario);
			outcome = 'passed';
			return result;
		} finally {
			await release(outcome);
		}
	}

	return {
		withScenario,
		acquire,
		release,
		close: discard,
	};
}
