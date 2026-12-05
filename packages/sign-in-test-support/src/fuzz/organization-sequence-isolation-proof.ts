import { rm } from 'node:fs/promises';

import * as hegel from '@hegeldev/hegel';
import { expect, vi } from 'vitest';

import { boundShrinking, fuzzSettings } from '#sign-in-test-support/fuzz/fuzz-settings';
import type {
	OrganizationProjection,
	OrganizationReceipt,
} from '#sign-in-test-support/fuzz/organization-model';
import {
	createOrganizationSequenceHost,
	createSharedOrganizationSequenceHost,
	type OrganizationSequenceHost,
} from '#sign-in-test-support/fuzz/organization-sequence-host';
import type { StorageTestLeg } from '#sign-in-test-support/storage-cases/dual-storage-test-host';
import { storageCaseOwnerEmail } from '#sign-in-test-support/storage-cases/storage-case-context';
import { initialSignInTestTime } from '#sign-in-test-support/test-fixtures/controlled-sign-in-time';
import type { MigrationCommandOverride } from '#sign-in-test-support/test-fixtures/local-d1-migrations';
import {
	isProcessAlive,
	StartupAbortedError,
	StartupCleanupError,
} from '#sign-in-test-support/test-fixtures/startup-abort-race';

interface ParityRunResult {
	readonly initial: OrganizationProjection;
	readonly receipts: readonly OrganizationReceipt[];
}

async function runDeterministicSequence(
	host: OrganizationSequenceHost,
	includeExpiryPollution: boolean,
): Promise<ParityRunResult> {
	const initial = await host.reset();
	const owner = initial.people.find((person) => person.email === storageCaseOwnerEmail);
	const member = initial.people.find((person) => person.email !== storageCaseOwnerEmail);
	if (owner === undefined || member === undefined)
		throw new Error('S3 parity proof requires seeded owner and member');

	const receipts: OrganizationReceipt[] = [];
	const ownerSession = await host.execute({ kind: 'create-session', personId: owner.id });
	receipts.push(ownerSession);
	if (ownerSession.created.kind !== 'session')
		throw new Error('S3 parity proof owner session creation failed');

	const createdOrg = await host.execute({
		kind: 'create-organization',
		actorSessionId: ownerSession.created.id,
	});
	receipts.push(createdOrg);
	if (createdOrg.created.kind !== 'organization')
		throw new Error('S3 parity proof organization creation failed');

	const invited = await host.execute({
		kind: 'invite',
		actorSessionId: ownerSession.created.id,
		organizationId: createdOrg.created.id,
		personId: member.id,
	});
	receipts.push(invited);
	if (invited.created.kind !== 'invitation')
		throw new Error('S3 parity proof invitation creation failed');

	const memberSession = await host.execute({ kind: 'create-session', personId: member.id });
	receipts.push(memberSession);
	if (memberSession.created.kind !== 'session')
		throw new Error('S3 parity proof member session creation failed');

	const accepted = await host.execute({
		kind: 'accept',
		actorSessionId: memberSession.created.id,
		invitationId: invited.created.id,
	});
	receipts.push(accepted);

	if (includeExpiryPollution) {
		const expired = await host.execute({
			kind: 'expire-session',
			sessionId: memberSession.created.id,
		});
		receipts.push(expired);
	}
	return { initial, receipts };
}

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

/**
 * Qualification proof for `createSharedOrganizationSequenceHost` on a storage leg:
 * - Warm checkout after a polluted sequence matches a separately booted cold host on exact seeded
 *   person IDs, created entity IDs, timestamps, and projections (P1-3);
 * - Injected `clear()` failure disposes the backing host and hands the next caller a fresh host (P1-3, P1-4);
 * - Injected `reset()` failure during a Hegel campaign invalidates the backing host immediately so
 *   zero shrink replays touch the poisoned host, and the next caller gets a fresh host (P1-4);
 * - An abandoned checkout, post-allocation cold-boot stall, or stalled release is detached
 *   non-blockingly, closes the allocated resource immediately, lets the next caller proceed on a
 *   clean replacement host, and never lets late settlement clobber it (P1-4, R2-P1-2, R3-P1-3);
 * - Expected abort teardown produces zero close errors while an unexpected `close()` failure is
 *   surfaced loudly by `lease.close()` instead of being swallowed (R3-P1-2).
 */
export async function expectOrganizationSequenceHostIsolation(leg: StorageTestLeg): Promise<void> {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(initialSignInTestTime);

	let failNextClear = false;
	let failNextReset = false;
	let failNextClose = false;
	let failNextRemoveDir = false;
	let resetHookAttempts = 0;
	let preReadyStallEntered: PromiseWithResolvers<void> | null = null;
	let preReadySignalAborted: PromiseWithResolvers<void> | null = null;
	let nextMigrationOverride: MigrationCommandOverride | undefined;
	let migrationSpawned: PromiseWithResolvers<number> | null = null;
	let postAllocColdStall: ControlledStallGate | null = null;
	let watchedCloseCompleted: PromiseWithResolvers<void> | null = null;
	let clearStall: ControlledStallGate | null = null;
	const activeGates: ControlledStallGate[] = [];

	function registerStallGate(): ControlledStallGate {
		const gate = createControlledStallGate();
		activeGates.push(gate);
		return gate;
	}

	const lease = createSharedOrganizationSequenceHost({
		leg,
		setNativeTime: (milliseconds): void => {
			vi.setSystemTime(milliseconds);
		},
		async beforeReady(signal): Promise<void> {
			if (preReadyStallEntered === null) return;
			const entered = preReadyStallEntered;
			const aborted = preReadySignalAborted;
			preReadyStallEntered = null;
			preReadySignalAborted = null;
			expect(signal.aborted).toBe(false);
			signal.addEventListener(
				'abort',
				() => {
					aborted?.resolve();
				},
				{ once: true },
			);
			entered.resolve();
			// Intentionally never manually released: only startupSignal abort + direct miniflare.dispose() unwind this hold.
			await new Promise<void>(() => undefined);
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
		async removeDirectory(dirPath): Promise<void> {
			await rm(dirPath, { recursive: true, force: true });
			if (failNextRemoveDir) {
				failNextRemoveDir = false;
				throw new Error('Injected S3 root removal failure');
			}
		},
		async afterResourceAllocated(): Promise<void> {
			if (postAllocColdStall === null) return;
			const gate = postAllocColdStall;
			postAllocColdStall = null;
			gate.entered.resolve();
			await gate.release.promise;
		},
		beforeReset(): void {
			if (failNextReset) {
				resetHookAttempts += 1;
				failNextReset = false;
				throw new Error('Injected S3 reset failure');
			}
		},
		async beforeClear(): Promise<void> {
			if (clearStall !== null) {
				const gate = clearStall;
				clearStall = null;
				gate.entered.resolve();
				await gate.release.promise;
				return;
			}
			if (failNextClear) {
				failNextClear = false;
				throw new Error('Injected S3 clear failure');
			}
		},
		beforeClose(): void {
			if (failNextClose) {
				failNextClose = false;
				throw new Error('Injected S3 host close failure');
			}
		},
		afterClose(): void {
			if (watchedCloseCompleted !== null) {
				const pending = watchedCloseCompleted;
				watchedCloseCompleted = null;
				pending.resolve();
			}
		},
	});

	let coldHost: OrganizationSequenceHost | undefined;
	try {
		// 1. Pollute the warm host (tables, cookies, clock, requestNumber, ID sequence & issuedIds).
		let firstHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			firstHostId = host.hostId;
			await runDeterministicSequence(host, true);
		});

		// 2. Warm checkout after clear must reuse the same host and match a separately booted cold host byte for byte.
		let warmResult: ParityRunResult | undefined;
		await lease.withHost(async (host): Promise<void> => {
			expect(host.hostId).toBe(firstHostId);
			warmResult = await runDeterministicSequence(host, false);
		});

		coldHost = await createOrganizationSequenceHost({
			leg,
			setNativeTime: (milliseconds): void => {
				vi.setSystemTime(milliseconds);
			},
		});
		const coldResult = await runDeterministicSequence(coldHost, false);
		expect(warmResult).toBeDefined();
		expect(warmResult?.initial).toStrictEqual(coldResult.initial);
		expect(warmResult?.receipts).toStrictEqual(coldResult.receipts);

		// 3. Injected clear() failure must dispose the host so the next checkout boots a fresh host.
		failNextClear = true;
		await expect(
			lease.withHost(async (host): Promise<void> => {
				expect(host.hostId).toBe(firstHostId);
				await host.reset();
			}),
		).rejects.toThrow('Injected S3 clear failure');

		let afterClearFailureHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterClearFailureHostId = host.hostId;
			expect(afterClearFailureHostId).not.toBe(firstHostId);
			await host.reset();
		});

		// 4. Injected reset() failure inside a Hegel run must invalidate the host immediately before shrink replay.
		failNextReset = true;
		resetHookAttempts = 0;
		await expect(
			lease.withHost(async (host): Promise<void> => {
				expect(host.hostId).toBe(afterClearFailureHostId);
				await hegel.testAsync(
					boundShrinking(async (): Promise<void> => {
						await host.reset();
					}),
					fuzzSettings(5),
				);
			}),
		).rejects.toThrow('Injected S3 reset failure');
		expect(resetHookAttempts).toBe(1);

		let afterResetFailureHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterResetFailureHostId = host.hostId;
			expect(afterResetFailureHostId).not.toBe(afterClearFailureHostId);
			await host.reset();
		});

		// 5. Expected-abort checkout: unsettled callback is forcibly detached without close errors.
		const enteredAbandoned = Promise.withResolvers<string>();
		const releaseAbandoned = Promise.withResolvers<void>();
		const abandonedOutcome = lease
			.withHost(async (host): Promise<'expected-abort'> => {
				enteredAbandoned.resolve(host.hostId);
				await releaseAbandoned.promise;
				return 'expected-abort';
			})
			.then(
				(result) => result,
				(error: unknown) => `unexpected-rejection:${String(error)}`,
			);
		const abandonedHostId = await enteredAbandoned.promise;
		expect(abandonedHostId).toBe(afterResetFailureHostId);

		let afterAbandonedHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterAbandonedHostId = host.hostId;
			expect(afterAbandonedHostId).not.toBe(abandonedHostId);
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		releaseAbandoned.resolve();
		expect(await abandonedOutcome).toBe('expected-abort');

		// Close cleanly to prove expected abort produced zero close errors and leave slot empty for cold boot test.
		await lease.close();

		// 6. R3-P1-3: cold boot stalled AFTER SQLite/Miniflare allocation must close that allocated
		// resource immediately on detach, let replacement proceed, and never clobber replacement.
		const stalledColdGate = registerStallGate();
		const abandonedColdClosed = Promise.withResolvers<void>();
		watchedCloseCompleted = abandonedColdClosed;
		postAllocColdStall = stalledColdGate;
		const stalledColdOutcome = lease
			.withHost(async (): Promise<void> => {
				throw new Error('Superseded post-allocation S3 cold boot must never execute callback');
			})
			.then(
				() => 'resolved' as const,
				() => 'rejected' as const,
			);
		await stalledColdGate.entered.promise;

		let afterStalledColdHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterStalledColdHostId = host.hostId;
			expect(afterStalledColdHostId).not.toBe(afterAbandonedHostId);
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		// Prove the abandoned allocated SQLite/Miniflare actually closed on detach before unblocking the stale boot.
		await abandonedColdClosed.promise;
		watchedCloseCompleted = null;
		stalledColdGate.release.resolve();
		expect(await stalledColdOutcome).toBe('rejected');

		// 7. R2-P1-2: stalled release must be detached non-blockingly and late settlement must not clobber replacement.
		const stalledClearGate = registerStallGate();
		clearStall = stalledClearGate;
		let stalledReleaseHostId = '';
		const stalledReleaseOutcome = lease
			.withHost(async (host): Promise<void> => {
				expect(host.hostId).toBe(afterStalledColdHostId);
				stalledReleaseHostId = host.hostId;
				await host.reset();
			})
			.then(
				() => 'resolved' as const,
				() => 'rejected' as const,
			);
		await stalledClearGate.entered.promise;

		let afterStalledReleaseHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterStalledReleaseHostId = host.hostId;
			expect(afterStalledReleaseHostId).not.toBe(stalledReleaseHostId);
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		stalledClearGate.release.resolve();
		expect(await stalledReleaseOutcome).toBe('resolved');

		// Confirm the replacement host stays warm and intact, and closing produces zero close errors.
		await lease.withHost(async (host): Promise<void> => {
			expect(host.hostId).toBe(afterStalledReleaseHostId);
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		await lease.close();

		// 7b. R4-P1-1 / R5-P1-1: cold boot stalled AFTER SQLite/Miniflare allocation and BEFORE readiness
		// must cancel via startupSignal with StartupAbortedError, dispose directly without awaiting readiness
		// or manually releasing the hold, keep the replacement reusable, and let lease.close() settle cleanly.
		const preReadyEntered = Promise.withResolvers<void>();
		const preReadyAborted = Promise.withResolvers<void>();
		const abandonedPreReadyClosed = Promise.withResolvers<void>();
		watchedCloseCompleted = abandonedPreReadyClosed;
		preReadyStallEntered = preReadyEntered;
		preReadySignalAborted = preReadyAborted;
		const preReadyOutcome = lease
			.withHost(async (): Promise<void> => {
				throw new Error('Aborted pre-readiness S3 cold boot must never execute callback');
			})
			.then(
				() => ({ kind: 'resolved' as const }),
				(error: unknown) => ({ kind: 'rejected' as const, error }),
			);
		await preReadyEntered.promise;

		let afterPreReadyHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterPreReadyHostId = host.hostId;
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		await preReadyAborted.promise;
		await abandonedPreReadyClosed.promise;
		watchedCloseCompleted = null;
		const preReadyResult = await preReadyOutcome;
		expect(preReadyResult.kind).toBe('rejected');
		if (preReadyResult.kind === 'rejected')
			expect(preReadyResult.error).toBeInstanceOf(StartupAbortedError);

		await lease.withHost(async (host): Promise<void> => {
			expect(host.hostId).toBe(afterPreReadyHostId);
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		await lease.close();

		if (leg === 'd1-workerd') {
			// 7c. R5-P1-2: stalled local D1 migration child process on workerd receives SIGTERM and exits
			// (ESRCH) before StartupAbortedError settles; replacement workerd host succeeds and stays reusable.
			const spawnedWaiter = Promise.withResolvers<number>();
			migrationSpawned = spawnedWaiter;
			nextMigrationOverride = {
				file: process.execPath,
				args: ['-e', 'setInterval(() => {}, 60000)'],
			};
			const stalledMigOutcome = lease
				.withHost(async (): Promise<void> => {
					throw new Error('Aborted workerd migration must never execute callback');
				})
				.then(
					() => ({ kind: 'resolved' as const }),
					(error: unknown) => ({ kind: 'rejected' as const, error }),
				);
			const stalledPid = await spawnedWaiter.promise;
			expect(isProcessAlive(stalledPid)).toBe(true);

			let afterMigAbortHostId = '';
			await lease.withHost(async (host): Promise<void> => {
				afterMigAbortHostId = host.hostId;
				const projection = await host.reset();
				expect(projection.people).toHaveLength(3);
			});
			const migAbortResult = await stalledMigOutcome;
			expect(migAbortResult.kind).toBe('rejected');
			if (migAbortResult.kind === 'rejected')
				expect(migAbortResult.error).toBeInstanceOf(StartupAbortedError);
			expect(isProcessAlive(stalledPid)).toBe(false);

			await lease.withHost(async (host): Promise<void> => {
				expect(host.hostId).toBe(afterMigAbortHostId);
				const projection = await host.reset();
				expect(projection.people).toHaveLength(3);
			});
			await lease.close();

			// 7d. R5-P1-1: directory removal failure during early migration abort propagates StartupCleanupError.
			const cleanupSpawned = Promise.withResolvers<number>();
			migrationSpawned = cleanupSpawned;
			nextMigrationOverride = {
				file: process.execPath,
				args: ['-e', 'setInterval(() => {}, 60000)'],
			};
			failNextRemoveDir = true;
			const earlyCleanupOutcome = lease
				.withHost(async (): Promise<void> => {
					throw new Error('Aborted early cleanup boot must never execute callback');
				})
				.then(
					() => ({ kind: 'resolved' as const }),
					(error: unknown) => ({ kind: 'rejected' as const, error }),
				);
			const cleanupPid = await cleanupSpawned.promise;
			expect(isProcessAlive(cleanupPid)).toBe(true);

			await lease.withHost(async (host): Promise<void> => {
				const projection = await host.reset();
				expect(projection.people).toHaveLength(3);
			});
			const earlyCleanupResult = await earlyCleanupOutcome;
			expect(earlyCleanupResult.kind).toBe('rejected');
			if (earlyCleanupResult.kind === 'rejected')
				expect(earlyCleanupResult.error).toBeInstanceOf(StartupCleanupError);
			expect(isProcessAlive(cleanupPid)).toBe(false);
			let earlyCloseErr: unknown;
			try {
				await lease.close();
			} catch (error) {
				earlyCloseErr = error;
			}
			expect(earlyCloseErr).toBeInstanceOf(StartupCleanupError);
			expect(String(earlyCloseErr)).toContain('Injected S3 root removal failure');
		}

		// 8. R3-P1-2: unexpected close() failure during background forced detach must NOT block replacement
		// AND must be surfaced loudly (never swallowed) at lease teardown.
		const closeErrorClearGate = registerStallGate();
		clearStall = closeErrorClearGate;
		let failedCloseHostId = '';
		const failedCloseCheckout = lease
			.withHost(async (host): Promise<void> => {
				failedCloseHostId = host.hostId;
				await host.reset();
			})
			.then(
				() => 'resolved' as const,
				() => 'rejected' as const,
			);
		await closeErrorClearGate.entered.promise;

		failNextClose = true;
		await lease.withHost(async (host): Promise<void> => {
			expect(host.hostId).not.toBe(failedCloseHostId);
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		closeErrorClearGate.release.resolve();
		expect(await failedCloseCheckout).toBe('resolved');
		await expect(lease.close()).rejects.toThrow('Injected S3 host close failure');

		// 9. R5-P1-1: temp-directory removal failure during host close must propagate out of lease.close().
		await lease.withHost(async (host): Promise<void> => {
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		failNextRemoveDir = true;
		await expect(lease.close()).rejects.toThrow('Injected S3 root removal failure');
	} finally {
		for (const gate of activeGates) gate.release.resolve();
		try {
			await coldHost?.close();
			await lease.close();
		} finally {
			vi.useRealTimers();
		}
	}
}
