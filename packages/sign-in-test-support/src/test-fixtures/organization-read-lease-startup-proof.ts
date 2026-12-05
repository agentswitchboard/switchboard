import { expect } from 'vitest';

import type { MigrationCommandOverride } from '#sign-in-test-support/test-fixtures/local-d1-migrations';
import {
	createSharedOrganizationReadScenarioLease,
	requestOrganizationRead,
} from '#sign-in-test-support/test-fixtures/organization-read-scenario';
import {
	isProcessAlive,
	StartupAbortedError,
	StartupCleanupError,
} from '#sign-in-test-support/test-fixtures/startup-abort-race';

type OutcomeCapture =
	| { readonly kind: 'resolved' }
	| { readonly kind: 'rejected'; readonly error: unknown };

function captureOutcome(work: Promise<unknown>): Promise<OutcomeCapture> {
	return work.then(
		(): OutcomeCapture => ({ kind: 'resolved' }),
		(error: unknown): OutcomeCapture => ({ kind: 'rejected', error }),
	);
}

/**
 * Dual-host startup cancellation and cleanup qualification for `createSharedOrganizationReadScenarioLease`:
 * - R4-P1-1 / R5-P1-1: pre-readiness abort cancels via `startupSignal` without manual release,
 *   rejects specifically with `StartupAbortedError`, keeps replacement reusable, and closes cleanly;
 * - R5-P1-1: failed startup cleanup during pre-readiness abort still lets replacement succeed AND
 *   surfaces `StartupCleanupError` through `lease.close()` instead of swallowing it;
 * - R5-P1-2: stalled local D1 migration child process receives `SIGTERM` and exits (`ESRCH`) before
 *   abort settles, replacement boots cleanly, and `lease.close()` completes cleanly.
 */
export async function expectPeopleReadLeaseStartupCancellationAndCleanup(): Promise<void> {
	let preReadyEntered: PromiseWithResolvers<void> | null = null;
	let preReadyAborted: PromiseWithResolvers<void> | null = null;
	let failNextStartupCleanup = false;
	let nextMigrationOverride: MigrationCommandOverride | undefined;
	let migrationSpawned: PromiseWithResolvers<number> | null = null;

	const lease = createSharedOrganizationReadScenarioLease({
		async beforeStartupReady(signal): Promise<void> {
			if (preReadyEntered === null) return;
			const entered = preReadyEntered;
			const aborted = preReadyAborted;
			preReadyEntered = null;
			preReadyAborted = null;
			expect(signal.aborted).toBe(false);
			signal.addEventListener(
				'abort',
				() => {
					aborted?.resolve();
				},
				{ once: true },
			);
			entered.resolve();
			// Intentionally never manually released: only startupSignal cancellation unwinds this hold.
			await new Promise<void>(() => undefined);
		},
		async beforeStartupCleanup(): Promise<void> {
			if (failNextStartupCleanup) {
				failNextStartupCleanup = false;
				throw new Error('Injected People startup cleanup failure');
			}
		},
		migrationCommandOverride(): MigrationCommandOverride | undefined {
			const override = nextMigrationOverride;
			nextMigrationOverride = undefined;
			return override;
		},
		onMigrationSpawned(pid): void {
			const waiter = migrationSpawned;
			migrationSpawned = null;
			waiter?.resolve(pid);
		},
	});

	try {
		// 1. Clean pre-readiness abort: must reject specifically with StartupAbortedError and close cleanly.
		const cleanEntered = Promise.withResolvers<void>();
		const cleanAborted = Promise.withResolvers<void>();
		preReadyEntered = cleanEntered;
		preReadyAborted = cleanAborted;
		const cleanAbortOutcome = captureOutcome(
			lease.withScenario(async (): Promise<void> => {
				throw new Error('Aborted pre-readiness cold boot must never execute callback');
			}),
		);
		await cleanEntered.promise;

		let afterPreReadyIssuer = '';
		await lease.withScenario(async (scenario): Promise<void> => {
			afterPreReadyIssuer = scenario.harness.issuer;
			expect((await requestOrganizationRead({ scenario, kind: 'list' })).status).toBe(200);
		});
		await cleanAborted.promise;
		const cleanAbortResult = await cleanAbortOutcome;
		expect(cleanAbortResult.kind).toBe('rejected');
		if (cleanAbortResult.kind === 'rejected')
			expect(cleanAbortResult.error).toBeInstanceOf(StartupAbortedError);

		await lease.withScenario(async (scenario): Promise<void> => {
			expect(scenario.harness.issuer).toBe(afterPreReadyIssuer);
			expect((await requestOrganizationRead({ scenario, kind: 'list' })).status).toBe(200);
		});
		await lease.close();

		// 2. Failed startup cleanup on pre-readiness abort: replacement succeeds AND lease.close() surfaces StartupCleanupError.
		const cleanupFailEntered = Promise.withResolvers<void>();
		const cleanupFailAborted = Promise.withResolvers<void>();
		preReadyEntered = cleanupFailEntered;
		preReadyAborted = cleanupFailAborted;
		failNextStartupCleanup = true;
		const cleanupFailOutcome = captureOutcome(
			lease.withScenario(async (): Promise<void> => {
				throw new Error('Aborted startup with failing cleanup must never execute callback');
			}),
		);
		await cleanupFailEntered.promise;

		await lease.withScenario(async (scenario): Promise<void> => {
			expect((await requestOrganizationRead({ scenario, kind: 'list' })).status).toBe(200);
		});
		await cleanupFailAborted.promise;
		const cleanupFailResult = await cleanupFailOutcome;
		expect(cleanupFailResult.kind).toBe('rejected');
		if (cleanupFailResult.kind === 'rejected') {
			expect(cleanupFailResult.error).toBeInstanceOf(StartupCleanupError);
			expect(String(cleanupFailResult.error)).toContain('Injected People startup cleanup failure');
		}

		let closeError: unknown;
		try {
			await lease.close();
		} catch (error) {
			closeError = error;
		}
		expect(closeError).toBeInstanceOf(StartupCleanupError);
		expect(String(closeError)).toContain('Injected People startup cleanup failure');

		// 3. Stalled migration child process: detach sends SIGTERM and joins child exit before rejecting with StartupAbortedError.
		const spawnedWaiter = Promise.withResolvers<number>();
		migrationSpawned = spawnedWaiter;
		nextMigrationOverride = {
			file: process.execPath,
			args: ['-e', 'setInterval(() => {}, 60000)'],
		};
		const stalledMigrationOutcome = captureOutcome(
			lease.withScenario(async (): Promise<void> => {
				throw new Error('Aborted stalled migration must never execute callback');
			}),
		);
		const stalledPid = await spawnedWaiter.promise;
		expect(isProcessAlive(stalledPid)).toBe(true);

		let afterMigrationAbortIssuer = '';
		await lease.withScenario(async (scenario): Promise<void> => {
			afterMigrationAbortIssuer = scenario.harness.issuer;
			expect((await requestOrganizationRead({ scenario, kind: 'list' })).status).toBe(200);
		});
		const migrationAbortResult = await stalledMigrationOutcome;
		expect(migrationAbortResult.kind).toBe('rejected');
		if (migrationAbortResult.kind === 'rejected')
			expect(migrationAbortResult.error).toBeInstanceOf(StartupAbortedError);
		expect(isProcessAlive(stalledPid)).toBe(false);

		await lease.withScenario(async (scenario): Promise<void> => {
			expect(scenario.harness.issuer).toBe(afterMigrationAbortIssuer);
			expect((await requestOrganizationRead({ scenario, kind: 'list' })).status).toBe(200);
		});
		await lease.close();
	} finally {
		await lease.close();
	}
}
