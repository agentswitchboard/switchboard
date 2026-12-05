import { epochMillisecondsSchema, type SignInClock } from '@agent-collaboration/sign-in-core';
import { onTestFinished } from 'vitest';

import {
	captureRequestStorageRestoreSql,
	readRequestStorageRowCounts,
	wipeAndRestoreRequestStorage,
} from '#sign-in-test-support/fuzz/request-storage-snapshot';
import type { ControlledCentralStateSnapshot } from '#sign-in-test-support/test-fixtures/controlled-central-provisioning';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import type { ControlledTurnstileStateSnapshot } from '#sign-in-test-support/test-fixtures/controlled-turnstile-protocol';
import type { SocialProviderProtocolSnapshot } from '#sign-in-test-support/test-fixtures/external-social-provider-protocol';
import type { MigrationCommandOverride } from '#sign-in-test-support/test-fixtures/local-d1-migrations';
import type {
	CreateOrganizationReadScenarioOptions,
	OrganizationReadHarness,
	OrganizationReadScenario,
} from '#sign-in-test-support/test-fixtures/organization-read-scenario';
import {
	createSoftwareTotpAuthenticator,
	type SoftwareTotpSnapshot,
} from '#sign-in-test-support/test-fixtures/software-totp-authenticator';
import {
	normalizeUnknownError,
	StartupCleanupError,
} from '#sign-in-test-support/test-fixtures/startup-abort-race';

const baselineOwnerEmail = 'owner@example.invalid';

interface CapturedOrganizationReadBaseline {
	readonly restoreSql: string;
	readonly rowCounts: Readonly<Record<string, number>>;
	readonly centralState: ControlledCentralStateSnapshot;
	readonly socialProvidersState: SocialProviderProtocolSnapshot;
	readonly turnstileState: ControlledTurnstileStateSnapshot;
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

interface OrganizationReadSlot {
	readonly generation: number;
	readonly startupAbort: AbortController;
	state: 'acquiring' | 'checked-out' | 'releasing' | 'idle' | 'detached';
	harness: OrganizationReadHarness | undefined;
	baseline: CapturedOrganizationReadBaseline | undefined;
	disposalPromise: Promise<void> | undefined;
}

export interface OrganizationReadLeaseOptions {
	/** Test-only hook invoked during cold acquisition before booting a new scenario. */
	readonly beforeAcquire?: () => Promise<void> | void;
	/** Test-only hook invoked after listeners and Miniflare are allocated and before readiness completes. */
	readonly beforeStartupReady?: (signal: AbortSignal) => Promise<void>;
	/** Test-only hook invoked during failed/aborted startup cleanup so witnesses can inject cleanup failures. */
	readonly beforeStartupCleanup?: () => Promise<void>;
	/** Test-only migration command override (or per-attempt factory) for deterministic child-process stall proofs. */
	readonly migrationCommandOverride?:
		| MigrationCommandOverride
		| (() => MigrationCommandOverride | undefined);
	/** Test-only callback fired once the local D1 migration child process spawns. */
	readonly onMigrationSpawned?: (pid: number) => void;
	/** Test-only hook invoked after a cold harness is allocated and registered, before setup runs. */
	readonly afterHarnessCreated?: (harness: OrganizationReadHarness) => Promise<void> | void;
	/** Test-only hook invoked before a warm restore runs so isolation tests can inject failures or stalls. */
	readonly beforeWarmRestore?: () => Promise<void> | void;
	/** Test-only hook invoked during release before deferred work settlement so isolation tests can inject stalls. */
	readonly beforeRelease?: () => Promise<void> | void;
	/** Test-only hook invoked when closing an owned harness so isolation tests can inject unexpected close errors. */
	readonly beforeClose?: (harness: OrganizationReadHarness) => Promise<void> | void;
	/** Test-only hook invoked right after `harness.close()` settles so isolation tests can observe disposal completion. */
	readonly afterClose?: (harness: OrganizationReadHarness) => void;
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

function clockMoved(
	harness: OrganizationReadHarness,
	baseline: CapturedOrganizationReadBaseline,
): boolean {
	return (
		harness.currentHostClockMs() !== baseline.capturedHostClockMs ||
		controlledSignInClock.now() !== baseline.capturedClockMs
	);
}

function deferredWorkRejected(
	harness: OrganizationReadHarness,
	baseline: CapturedOrganizationReadBaseline,
): boolean {
	return harness.deferredWorkRejectedCount() !== baseline.capturedDeferredRejectedCount;
}

/**
 * Serial per-file lease for clean, reset-qualified People read scenarios.
 *
 * Isolation boundary:
 * - Boots one real `startLocalAuthHarness()` and runs the full native `createScenario()` setup once.
 * - Restores SQLite atomically via `wipeAndRestoreRequestStorage` + row-count verification, resets
 *   SQL proof counters/observations on both hosts, restores Central stamps/floors/histories/modes,
 *   restores controlled Google/GitHub OAuth peer state and Turnstile peer state, and resets
 *   browser-address & signed-session maps with a fresh per-case owner address bound to `ownerCookie`
 *   (preserving cookie-to-browser routing when additional actors sign in).
 * - Establishes generation-guarded slot ownership and Vitest `onTestFinished` cleanup synchronously
 *   before awaiting async acquisition, registers allocated harness handles immediately upon creation
 *   so post-allocation stalls are closed right away on detach, tracks in-flight cold boots and
 *   disposals for `close()`, detaches stalled acquisitions/releases non-blockingly, and retains
 *   unexpected `close()` rejections so teardown never silently swallows them.
 * - Fault-injecting, gateway/DO-mutating, and clock-moving cases remain strictly cold.
 */
export function buildSharedOrganizationReadScenarioLease(
	createScenario: (
		options?: CreateOrganizationReadScenarioOptions,
	) => Promise<OrganizationReadScenario>,
	options?: OrganizationReadLeaseOptions,
): SharedOrganizationReadScenarioLease {
	let currentSlot: OrganizationReadSlot | null = null;
	let nextGeneration = 0;
	const pendingAcquisitions = new Set<Promise<void>>();
	const pendingDisposals = new Set<Promise<void>>();
	const unexpectedCloseErrors: Error[] = [];

	async function closeOwnedHarness(harness: OrganizationReadHarness): Promise<void> {
		let closeHookError: unknown = null;
		try {
			await options?.beforeClose?.(harness);
		} catch (error) {
			closeHookError = error;
		}
		await harness.close();
		options?.afterClose?.(harness);
		if (closeHookError !== null) throw closeHookError;
	}

	function trackDisposal(closeWork: Promise<void>): Promise<void> {
		const tracked = closeWork
			.catch((error: unknown): void => {
				unexpectedCloseErrors.push(normalizeUnknownError(error));
			})
			.finally((): void => {
				pendingDisposals.delete(tracked);
			});
		pendingDisposals.add(tracked);
		return tracked;
	}

	function trackAcquisition<Result>(work: Promise<Result>): Promise<Result> {
		const tracked = work
			.then(
				(): void => undefined,
				(error: unknown): void => {
					if (error instanceof StartupCleanupError) unexpectedCloseErrors.push(error);
				},
			)
			.finally((): void => {
				pendingAcquisitions.delete(tracked);
			});
		pendingAcquisitions.add(tracked);
		return work;
	}

	function throwRecordedCloseErrors(): void {
		if (unexpectedCloseErrors.length === 0) return;
		const recorded = unexpectedCloseErrors.splice(0, unexpectedCloseErrors.length);
		if (recorded.length === 1) {
			const single = recorded[0];
			if (single !== undefined) throw single;
		}
		throw new AggregateError(
			recorded,
			`Organization read lease teardown recorded ${String(recorded.length)} unexpected close errors`,
		);
	}

	function detachSlot(entry: OrganizationReadSlot): Promise<void> {
		if (currentSlot === entry) currentSlot = null;
		entry.state = 'detached';
		entry.startupAbort.abort();
		const ownedHarness = entry.harness;
		entry.harness = undefined;
		entry.baseline = undefined;
		if (entry.disposalPromise !== undefined) return entry.disposalPromise;
		if (ownedHarness === undefined) return Promise.resolve();
		entry.disposalPromise = trackDisposal(closeOwnedHarness(ownedHarness));
		return entry.disposalPromise;
	}

	function registerTestCleanup(entry: OrganizationReadSlot): void {
		try {
			onTestFinished(async (): Promise<void> => {
				if (currentSlot === entry && entry.state !== 'idle') {
					await detachSlot(entry);
					await drainPendingWork();
					throwRecordedCloseErrors();
				}
			});
		} catch {
			// Outside a Vitest test context (e.g. standalone unit helper); re-acquire and close() still guard disposal.
		}
	}

	function assertAcquiring(entry: OrganizationReadSlot): void {
		if (currentSlot !== entry || entry.state !== 'acquiring')
			throw new Error('Organization read lease: checkout was superseded during acquisition');
	}

	async function drainPendingWork(): Promise<void> {
		if (pendingAcquisitions.size === 0 && pendingDisposals.size === 0) return;
		await Promise.allSettled([...pendingAcquisitions, ...pendingDisposals]);
		if (pendingAcquisitions.size > 0 || pendingDisposals.size > 0) await drainPendingWork();
	}

	async function acquireWithSlot(): Promise<{
		readonly scenario: OrganizationReadScenario;
		readonly slot: OrganizationReadSlot;
	}> {
		let reusedHarness: OrganizationReadHarness | undefined;
		let reusedBaseline: CapturedOrganizationReadBaseline | undefined;
		if (currentSlot !== null) {
			const previous = currentSlot;
			if (
				previous.state === 'idle' &&
				previous.harness !== undefined &&
				previous.baseline !== undefined &&
				!clockMoved(previous.harness, previous.baseline) &&
				!deferredWorkRejected(previous.harness, previous.baseline)
			) {
				reusedHarness = previous.harness;
				reusedBaseline = previous.baseline;
				previous.harness = undefined;
				previous.baseline = undefined;
				previous.state = 'detached';
				currentSlot = null;
			} else {
				// Non-blocking forced detach: stalled acquire/release/callback never blocks next checkout.
				void detachSlot(previous);
			}
		}

		nextGeneration += 1;
		const entry: OrganizationReadSlot = {
			generation: nextGeneration,
			startupAbort: new AbortController(),
			state: 'acquiring',
			harness: reusedHarness,
			baseline: reusedBaseline,
			disposalPromise: undefined,
		};
		currentSlot = entry;
		registerTestCleanup(entry);

		if (entry.harness === undefined || entry.baseline === undefined) {
			try {
				await options?.beforeAcquire?.();
				assertAcquiring(entry);
				const resolvedMigrationOverride =
					typeof options?.migrationCommandOverride === 'function'
						? options.migrationCommandOverride()
						: options?.migrationCommandOverride;
				const created = await trackAcquisition(
					createScenario({
						startupSignal: entry.startupAbort.signal,
						...(options?.beforeStartupReady === undefined
							? {}
							: { beforeStartupReady: options.beforeStartupReady }),
						...(options?.beforeStartupCleanup === undefined
							? {}
							: { beforeStartupCleanup: options.beforeStartupCleanup }),
						...(resolvedMigrationOverride === undefined
							? {}
							: { migrationCommandOverride: resolvedMigrationOverride }),
						...(options?.onMigrationSpawned === undefined
							? {}
							: { onMigrationSpawned: options.onMigrationSpawned }),
						onHarnessCreated(allocated): void {
							if (currentSlot !== entry || entry.state !== 'acquiring') {
								void trackDisposal(closeOwnedHarness(allocated));
								throw new Error(
									'Organization read lease: checkout was superseded during acquisition',
								);
							}
							entry.harness = allocated;
						},
						async afterHarnessCreated(): Promise<void> {
							const allocated = entry.harness;
							if (allocated !== undefined) await options?.afterHarnessCreated?.(allocated);
							assertAcquiring(entry);
						},
					}),
				);
				if (currentSlot !== entry || entry.state !== 'acquiring') {
					await trackDisposal(closeOwnedHarness(created.harness));
					throw new Error('Organization read lease: checkout was superseded during acquisition');
				}
				entry.harness = created.harness;
				await created.harness.settleDeferredWork();
				assertAcquiring(entry);
				if (created.harness.deferredWorkRejectedCount() !== 0)
					throw new Error('Organization read lease: deferred work rejected during setup');
				await created.harness.resetDatabaseProofState();
				assertAcquiring(entry);
				const captured = await captureRequestStorageRestoreSql(created.harness.database);
				assertAcquiring(entry);
				const centralState = created.harness.centralProvisioning.snapshotPeerState();
				const socialProvidersState = created.harness.snapshotSocialProviders();
				const turnstileState = created.harness.turnstile.snapshotState();
				const totpSnapshot = created.harness.totpAuthenticator.snapshotEnrolledApps();
				created.harness.clearBrowserSession();
				if (created.harness.cookie() !== '')
					throw new Error('Organization read lease: retained browser cookie after setup');
				bindBaselineBrowserTransport(created.harness, created.ownerCookie);
				entry.baseline = {
					restoreSql: captured.restoreSql,
					rowCounts: captured.rowCounts,
					centralState,
					socialProvidersState,
					turnstileState,
					totpSnapshot,
					ownerId: created.ownerId,
					ownerCookie: created.ownerCookie,
					ownerSessionId: created.ownerSessionId,
					organizationId: created.organizationId,
					otherOrganizationId: created.otherOrganizationId,
					capturedClockMs: controlledSignInClock.now(),
					capturedHostClockMs: created.harness.currentHostClockMs(),
					capturedDeferredRejectedCount: created.harness.deferredWorkRejectedCount(),
				};
			} catch (error) {
				await detachSlot(entry);
				throw error;
			}
		} else {
			const warmHarness = entry.harness;
			const warmBaseline = entry.baseline;
			try {
				await options?.beforeWarmRestore?.();
				assertAcquiring(entry);
				await warmHarness.settleDeferredWork();
				assertAcquiring(entry);
				if (deferredWorkRejected(warmHarness, warmBaseline))
					throw new Error('Organization read lease: deferred work rejected prior to restore');
				warmHarness.clearBrowserSession();
				await wipeAndRestoreRequestStorage(warmHarness.database, warmBaseline.restoreSql);
				assertAcquiring(entry);
				assertOrganizationReadBaselineRowCounts(
					await readRequestStorageRowCounts(warmHarness.database),
					warmBaseline.rowCounts,
				);
				assertAcquiring(entry);
				await warmHarness.resetDatabaseProofState();
				assertAcquiring(entry);
				warmHarness.centralProvisioning.restorePeerState(warmBaseline.centralState);
				warmHarness.restoreSocialProviders(warmBaseline.socialProvidersState);
				warmHarness.turnstile.restoreState(warmBaseline.turnstileState);
				bindBaselineBrowserTransport(warmHarness, warmBaseline.ownerCookie);
				if (warmHarness.cookie() !== '')
					throw new Error('Organization read lease: retained browser cookie');
				if (clockMoved(warmHarness, warmBaseline))
					throw new Error('Organization read lease: host clock changed during restore');
			} catch (error) {
				await detachSlot(entry);
				throw error;
			}
		}

		assertAcquiring(entry);
		const harness = entry.harness;
		const baseline = entry.baseline;
		if (harness === undefined || baseline === undefined)
			throw new Error('Organization read lease: missing baseline after acquisition');
		entry.state = 'checked-out';
		return {
			slot: entry,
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

	async function releaseSlot(
		expectedSlot: OrganizationReadSlot | undefined,
		outcome: 'passed' | 'failed',
	): Promise<void> {
		const target = expectedSlot ?? currentSlot;
		if (target === null || currentSlot !== target || target.state !== 'checked-out') return;
		target.state = 'releasing';
		const ownedHarness = target.harness;
		const ownedBaseline = target.baseline;
		if (
			ownedHarness === undefined ||
			ownedBaseline === undefined ||
			outcome === 'failed' ||
			clockMoved(ownedHarness, ownedBaseline) ||
			deferredWorkRejected(ownedHarness, ownedBaseline)
		) {
			await detachSlot(target);
			return;
		}
		try {
			await options?.beforeRelease?.();
			if (currentSlot !== target || target.state !== 'releasing') return;
			await ownedHarness.settleDeferredWork();
			if (currentSlot !== target || target.state !== 'releasing') return;
			ownedHarness.clearBrowserSession();
			if (
				clockMoved(ownedHarness, ownedBaseline) ||
				deferredWorkRejected(ownedHarness, ownedBaseline)
			) {
				await detachSlot(target);
				return;
			}
			if (ownedHarness.cookie() !== '')
				throw new Error('Organization read lease: retained browser cookie on release');
			target.state = 'idle';
		} catch (error) {
			if (currentSlot === target && target.state === 'releasing') {
				await detachSlot(target);
				throw error;
			}
		}
	}

	async function withScenario<Result>(
		work: (scenario: OrganizationReadScenario) => Promise<Result>,
	): Promise<Result> {
		const { scenario, slot } = await acquireWithSlot();
		let outcome: 'passed' | 'failed' = 'failed';
		try {
			const result = await work(scenario);
			outcome = 'passed';
			return result;
		} finally {
			await releaseSlot(slot, outcome);
		}
	}

	async function closeLease(): Promise<void> {
		if (currentSlot !== null) void detachSlot(currentSlot);
		await drainPendingWork();
		throwRecordedCloseErrors();
	}

	return {
		withScenario,
		acquire: async (): Promise<OrganizationReadScenario> => (await acquireWithSlot()).scenario,
		release: (outcome: 'passed' | 'failed'): Promise<void> => releaseSlot(undefined, outcome),
		close: closeLease,
	};
}
