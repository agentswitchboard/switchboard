import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { onTestFinished } from 'vitest';
import { z } from 'zod';

import {
	organizationProjectionSchema,
	organizationReceiptSchema,
	type OrganizationOperation,
	type OrganizationProjection,
	type OrganizationReceipt,
} from '#sign-in-test-support/fuzz/organization-model';
import { createOrganizationRuntime } from '#sign-in-test-support/fuzz/organization-runtime';
import { buildOrganizationSequenceMiniflareOptions } from '#sign-in-test-support/fuzz/organization-sequence-worker-config';
import type { StorageTestLeg } from '#sign-in-test-support/storage-cases/dual-storage-test-host';
import { openSqliteStorageTestHost } from '#sign-in-test-support/storage-cases/sqlite-storage-test-host';
import {
	applyLocalSignInMigrations,
	type MigrationCommandOverride,
} from '#sign-in-test-support/test-fixtures/local-d1-migrations';
import {
	closeAndRemoveDirectory,
	normalizeUnknownError,
	raceWithAbortSignal,
	runStartupCleanup,
	StartupAbortedError,
	StartupCleanupError,
} from '#sign-in-test-support/test-fixtures/startup-abort-race';

export interface OrganizationSequenceHost {
	readonly hostId: string;
	readonly reset: () => Promise<OrganizationProjection>;
	readonly clear: () => Promise<void>;
	readonly execute: (operation: OrganizationOperation) => Promise<OrganizationReceipt>;
	readonly close: () => Promise<void>;
}

export interface SharedOrganizationSequenceHostOptions {
	readonly leg: StorageTestLeg;
	readonly setNativeTime: (milliseconds: number) => void;
	/** Test-only hook invoked during acquisition before reusing or booting the backing host. */
	readonly beforeAcquire?: () => Promise<void> | void;
	/** Test-only hook invoked after SQLite/Miniflare is allocated and before readiness completes. */
	readonly beforeReady?: (signal: AbortSignal) => Promise<void>;
	/** Test-only migration command override (or per-attempt factory) for workerd child-process stall proofs. */
	readonly migrationCommandOverride?:
		| MigrationCommandOverride
		| (() => MigrationCommandOverride | undefined);
	/** Test-only callback fired once the local D1 migration child process spawns. */
	readonly onMigrationSpawned?: (pid: number) => void;
	/** Test-only temp directory remover seam for proving directory cleanup error propagation. */
	readonly removeDirectory?: (dirPath: string) => Promise<void>;
	/** Test-only hook invoked after SQLite/Miniflare is allocated and registered, before host creation returns. */
	readonly afterResourceAllocated?: () => Promise<void> | void;
	/** Test-only hook invoked before `reset()` on the backing host to prove immediate invalidation during shrinking. */
	readonly beforeReset?: () => Promise<void> | void;
	/** Test-only hook invoked before `clear()` on release to prove disposal or stall recovery. */
	readonly beforeClear?: () => Promise<void> | void;
	/** Test-only hook invoked when closing a host so isolation tests can inject unexpected close errors. */
	readonly beforeClose?: () => Promise<void> | void;
	/** Test-only hook invoked right after the backing host's close settles so isolation tests can observe disposal. */
	readonly afterClose?: () => void;
}

export interface SharedOrganizationSequenceHost {
	/** Run one test sequentially on the leg's shared host, verifying empty baseline on release and discarding on failure or abort. */
	readonly withHost: <Result>(
		work: (host: OrganizationSequenceHost) => Promise<Result>,
	) => Promise<Result>;
	readonly close: () => Promise<void>;
}

let cachedWorkerApplicationText: string | undefined;
let nextHostSequence = 0;

function allocateHostId(leg: StorageTestLeg): string {
	nextHostSequence += 1;
	return `s3-${leg}-${String(nextHostSequence)}`;
}

async function loadOrganizationSequenceWorkerBundle(repositoryRoot: string): Promise<string> {
	if (cachedWorkerApplicationText !== undefined) return cachedWorkerApplicationText;
	const bundled = await build({
		absWorkingDir: repositoryRoot,
		entryPoints: ['packages/sign-in-test-support/src/fuzz/organization-sequence-worker.ts'],
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'neutral',
		target: 'es2022',
		conditions: ['workerd', 'worker', 'browser'],
		mainFields: ['module', 'main'],
		external: ['cloudflare:workers', 'node:*'],
		logLevel: 'silent',
	});
	const application = bundled.outputFiles[0];
	if (application === undefined) throw new Error('Organization sequence Worker bundle is empty');
	cachedWorkerApplicationText = application.text;
	return cachedWorkerApplicationText;
}

/** Extends the established dual-storage fixture with an isolated new command entry,
 * because its existing closed StorageCommand union cannot carry generated operations. */
export async function createOrganizationSequenceHost(props: {
	readonly leg: StorageTestLeg;
	readonly setNativeTime: (milliseconds: number) => void;
	readonly startupSignal?: AbortSignal;
	readonly beforeReady?: (signal: AbortSignal) => Promise<void>;
	readonly migrationCommandOverride?: MigrationCommandOverride;
	readonly onMigrationSpawned?: (pid: number) => void;
	readonly removeDirectory?: (dirPath: string) => Promise<void>;
	readonly onResourceAllocated?: (closeResource: () => Promise<void>) => void;
	readonly afterResourceAllocated?: () => Promise<void> | void;
}): Promise<OrganizationSequenceHost> {
	const abortedMessage = `S3 host for ${props.leg}: startup aborted before ready`;
	if (props.startupSignal?.aborted) throw new StartupAbortedError(abortedMessage);
	const repositoryRoot = fileURLToPath(new URL('../../../../', import.meta.url));
	const root = await realpath(
		await mkdtemp(path.join(tmpdir(), '2026-11-organization-sequences-')),
	);
	const removeRoot = (): Promise<void> =>
		props.removeDirectory !== undefined
			? props.removeDirectory(root)
			: rm(root, { recursive: true, force: true });
	if (props.leg === 'better-sqlite3') {
		const opened = await openSqliteStorageTestHost({
			databaseFile: path.join(root, 'sign-in.sqlite'),
			migrationsFolder: path.join(repositoryRoot, 'packages/sign-in-core/drizzle'),
			migrateBeforeServing: true,
		}).catch((error: unknown): Promise<never> =>
			runStartupCleanup([removeRoot], error, `S3 host (${props.leg}) startup cleanup failed`),
		);
		let closePromise: Promise<void> | undefined;
		const closeOnce = (): Promise<void> => {
			closePromise ??= closeAndRemoveDirectory({
				close: () => {
					opened.close();
				},
				removeDirectory: removeRoot,
				bothFailedLabel: `S3 host (${props.leg}) close and temp-dir cleanup both failed`,
			});
			return closePromise;
		};
		try {
			props.onResourceAllocated?.(closeOnce);
			if (props.beforeReady !== undefined) {
				const signal = props.startupSignal ?? new AbortController().signal;
				await raceWithAbortSignal(props.beforeReady(signal), props.startupSignal, abortedMessage);
			}
			if (props.startupSignal?.aborted) throw new StartupAbortedError(abortedMessage);
			await props.afterResourceAllocated?.();
			const runtime = createOrganizationRuntime({
				context: opened.context,
				setNativeTime: props.setNativeTime,
			});
			return {
				hostId: allocateHostId(props.leg),
				...runtime,
				close: closeOnce,
			};
		} catch (error) {
			return runStartupCleanup([closeOnce], error, `S3 host (${props.leg}) startup cleanup failed`);
		}
	}
	let persistencePath: string;
	let applicationText: string;
	try {
		persistencePath = await applyLocalSignInMigrations({
			repositoryRoot,
			runtimeDirectory: root,
			...(props.startupSignal === undefined ? {} : { signal: props.startupSignal }),
			...(props.migrationCommandOverride === undefined
				? {}
				: { migrationCommandOverride: props.migrationCommandOverride }),
			...(props.onMigrationSpawned === undefined
				? {}
				: { onProcessSpawned: props.onMigrationSpawned }),
		});
		if (props.startupSignal?.aborted) throw new StartupAbortedError(abortedMessage);
		applicationText = await loadOrganizationSequenceWorkerBundle(repositoryRoot);
		if (props.startupSignal?.aborted) throw new StartupAbortedError(abortedMessage);
	} catch (error) {
		return runStartupCleanup(
			[removeRoot],
			error,
			`S3 host (${props.leg}) early startup cleanup failed`,
		);
	}
	const miniflare = new Miniflare(
		buildOrganizationSequenceMiniflareOptions({ persistencePath, applicationText }),
	);
	void miniflare.ready.catch((): void => undefined);
	let disposePromise: Promise<void> | undefined;
	const disposeOnce = (): Promise<void> => {
		// Call miniflare.dispose() directly without awaiting miniflare.ready so Miniflare's own
		// startup AbortController cancels immediately even if readiness is stalled.
		disposePromise ??= closeAndRemoveDirectory({
			close: () => miniflare.dispose(),
			removeDirectory: removeRoot,
			bothFailedLabel: `S3 host (${props.leg}) Miniflare dispose and temp-dir cleanup both failed`,
		});
		return disposePromise;
	};
	let worker: Awaited<ReturnType<Miniflare['getWorker']>>;
	try {
		props.onResourceAllocated?.(disposeOnce);
		if (props.beforeReady !== undefined) {
			const signal = props.startupSignal ?? new AbortController().signal;
			await raceWithAbortSignal(props.beforeReady(signal), props.startupSignal, abortedMessage);
		}
		await raceWithAbortSignal(miniflare.ready, props.startupSignal, abortedMessage);
		await props.afterResourceAllocated?.();
		worker = await raceWithAbortSignal(
			miniflare.getWorker('organization-sequences'),
			props.startupSignal,
			abortedMessage,
		);
	} catch (error) {
		return runStartupCleanup([disposeOnce], error, `S3 host (${props.leg}) startup cleanup failed`);
	}
	async function send(
		command:
			| { readonly kind: 'reset' }
			| { readonly kind: 'clear' }
			| { readonly kind: 'execute'; readonly operation: OrganizationOperation },
	): Promise<unknown> {
		const response = await worker.fetch('https://organization-sequences.invalid/', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(command),
		});
		const result = z
			.discriminatedUnion('kind', [
				z.object({ kind: z.literal('result'), value: z.unknown() }),
				z.object({ kind: z.literal('case-error'), message: z.string() }),
			])
			.parse(await response.json());
		if (result.kind === 'case-error') throw new Error(result.message);
		return result.value;
	}
	return {
		hostId: allocateHostId(props.leg),
		reset: async (): Promise<OrganizationProjection> =>
			organizationProjectionSchema.parse(await send({ kind: 'reset' })),
		clear: async (): Promise<void> => {
			await send({ kind: 'clear' });
		},
		execute: async (operation: OrganizationOperation): Promise<OrganizationReceipt> =>
			organizationReceiptSchema.parse(await send({ kind: 'execute', operation })),
		close: disposeOnce,
	};
}

interface SequenceSlot {
	readonly generation: number;
	readonly startupAbort: AbortController;
	state: 'acquiring' | 'checked-out' | 'releasing' | 'idle' | 'detached';
	host: OrganizationSequenceHost | undefined;
	abortClose: (() => Promise<void>) | undefined;
	disposalPromise: Promise<void> | undefined;
}

/**
 * Serial per-leg lease for `organization-sequences.host.e2e.test.ts`: boots one real
 * `better-sqlite3` or `d1-workerd` storage host per leg across the campaign and witnesses,
 * resets DB + request/ID execution state and verifies an empty baseline + initial clock between
 * tests, establishes generation-guarded slot ownership and Vitest `onTestFinished` cleanup
 * synchronously before awaiting acquisition, registers allocated resource teardown handles right
 * at allocation so post-allocation stalls are closed immediately on detach, tracks in-flight cold
 * boots and disposals for `close()`, detaches stalled acquisitions/releases non-blockingly, retains
 * unexpected `close()` rejections instead of suppressing them, and immediately invalidates the
 * backing host if `reset()` or `clear()` fails (preventing shrink replays on a poisoned host).
 */
export function createSharedOrganizationSequenceHost(
	props: SharedOrganizationSequenceHostOptions,
): SharedOrganizationSequenceHost {
	let currentSlot: SequenceSlot | null = null;
	let nextGeneration = 0;
	const pendingAcquisitions = new Set<Promise<void>>();
	const pendingDisposals = new Set<Promise<void>>();
	const unexpectedCloseErrors: Error[] = [];

	async function closeWithHook(closeResource: () => Promise<void>): Promise<void> {
		let closeHookError: unknown = null;
		try {
			await props.beforeClose?.();
		} catch (error) {
			closeHookError = error;
		}
		await closeResource();
		props.afterClose?.();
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

	function trackAcquisition<Result>(entry: SequenceSlot, work: Promise<Result>): Promise<Result> {
		const tracked = work
			.then(
				(): void => undefined,
				(error: unknown): void => {
					if (error instanceof StartupCleanupError && entry.disposalPromise === undefined)
						unexpectedCloseErrors.push(error);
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
			`S3 host lease for ${props.leg} recorded ${String(recorded.length)} unexpected close errors`,
		);
	}

	function detachSlot(entry: SequenceSlot): Promise<void> {
		if (currentSlot === entry) currentSlot = null;
		entry.state = 'detached';
		entry.startupAbort.abort();
		const ownedHost = entry.host;
		const ownedAbortClose = entry.abortClose;
		entry.host = undefined;
		entry.abortClose = undefined;
		if (entry.disposalPromise !== undefined) return entry.disposalPromise;
		const closeFn =
			ownedHost !== undefined ? (): Promise<void> => ownedHost.close() : ownedAbortClose;
		if (closeFn === undefined) return Promise.resolve();
		entry.disposalPromise = trackDisposal(closeWithHook(closeFn));
		return entry.disposalPromise;
	}

	function registerTestCleanup(entry: SequenceSlot): void {
		try {
			onTestFinished(async (): Promise<void> => {
				if (currentSlot === entry && entry.state !== 'idle') {
					await detachSlot(entry);
					await drainPendingWork();
					throwRecordedCloseErrors();
				}
			});
		} catch {
			// Outside a Vitest test context; re-acquire and close() still enforce disposal.
		}
	}

	function assertAcquiring(entry: SequenceSlot): void {
		if (currentSlot !== entry || entry.state !== 'acquiring')
			throw new Error(`S3 host for ${props.leg}: checkout was superseded during acquisition`);
	}

	async function drainPendingWork(): Promise<void> {
		if (pendingAcquisitions.size === 0 && pendingDisposals.size === 0) return;
		await Promise.allSettled([...pendingAcquisitions, ...pendingDisposals]);
		if (pendingAcquisitions.size > 0 || pendingDisposals.size > 0) await drainPendingWork();
	}

	async function releaseSlot(
		entry: SequenceSlot,
		activeHost: OrganizationSequenceHost,
		outcome: 'passed' | 'failed',
	): Promise<void> {
		if (currentSlot !== entry || entry.state !== 'checked-out') return;
		entry.state = 'releasing';
		if (outcome === 'failed' || entry.host !== activeHost) {
			await detachSlot(entry);
			return;
		}
		try {
			await props.beforeClear?.();
			if (currentSlot !== entry || entry.state !== 'releasing') return;
			await activeHost.clear();
			if (currentSlot !== entry || entry.state !== 'releasing') return;
			entry.state = 'idle';
		} catch (error) {
			if (currentSlot === entry && entry.state === 'releasing') {
				await detachSlot(entry);
				throw error;
			}
		}
	}

	async function withHost<Result>(
		work: (host: OrganizationSequenceHost) => Promise<Result>,
	): Promise<Result> {
		let reusedHost: OrganizationSequenceHost | undefined;
		if (currentSlot !== null) {
			const previous = currentSlot;
			if (previous.state === 'idle' && previous.host !== undefined) {
				reusedHost = previous.host;
				previous.host = undefined;
				previous.abortClose = undefined;
				previous.state = 'detached';
				currentSlot = null;
			} else {
				// Non-blocking forced detach: stalled acquire/release/callback never blocks next checkout.
				void detachSlot(previous);
			}
		}

		nextGeneration += 1;
		const entry: SequenceSlot = {
			generation: nextGeneration,
			startupAbort: new AbortController(),
			state: 'acquiring',
			host: reusedHost,
			abortClose: undefined,
			disposalPromise: undefined,
		};
		currentSlot = entry;
		registerTestCleanup(entry);

		try {
			await props.beforeAcquire?.();
			assertAcquiring(entry);
			if (entry.host === undefined) {
				const resolvedMigrationOverride =
					typeof props.migrationCommandOverride === 'function'
						? props.migrationCommandOverride()
						: props.migrationCommandOverride;
				const created = await trackAcquisition(
					entry,
					createOrganizationSequenceHost({
						leg: props.leg,
						setNativeTime: props.setNativeTime,
						startupSignal: entry.startupAbort.signal,
						...(props.beforeReady === undefined ? {} : { beforeReady: props.beforeReady }),
						...(resolvedMigrationOverride === undefined
							? {}
							: { migrationCommandOverride: resolvedMigrationOverride }),
						...(props.onMigrationSpawned === undefined
							? {}
							: { onMigrationSpawned: props.onMigrationSpawned }),
						...(props.removeDirectory === undefined
							? {}
							: { removeDirectory: props.removeDirectory }),
						onResourceAllocated(closeResource): void {
							if (currentSlot !== entry || entry.state !== 'acquiring') {
								void trackDisposal(closeWithHook(closeResource));
								throw new Error(
									`S3 host for ${props.leg}: checkout was superseded during acquisition`,
								);
							}
							entry.abortClose = closeResource;
						},
						async afterResourceAllocated(): Promise<void> {
							await props.afterResourceAllocated?.();
							assertAcquiring(entry);
						},
					}),
				);
				if (currentSlot !== entry || entry.state !== 'acquiring') {
					await trackDisposal(closeWithHook(() => created.close()));
					throw new Error(`S3 host for ${props.leg}: checkout was superseded during acquisition`);
				}
				entry.host = created;
				entry.abortClose = created.close;
			}
		} catch (error) {
			await detachSlot(entry);
			throw error;
		}

		assertAcquiring(entry);
		const backingHost = entry.host;
		if (backingHost === undefined)
			throw new Error(`S3 host for ${props.leg}: missing backing host after acquisition`);
		entry.state = 'checked-out';

		let invalidated = false;
		let fatalInfrastructureError: unknown = null;

		async function invalidateOnInfrastructureFailure(error: unknown): Promise<void> {
			if (fatalInfrastructureError === null) fatalInfrastructureError = error;
			invalidated = true;
			await detachSlot(entry);
		}

		function assertUsable(): void {
			if (
				!invalidated &&
				currentSlot === entry &&
				entry.state === 'checked-out' &&
				entry.host === backingHost
			)
				return;
			if (fatalInfrastructureError instanceof Error) throw fatalInfrastructureError;
			throw new Error(`S3 host for ${props.leg} was invalidated; refusing reuse`);
		}

		const guardedHost: OrganizationSequenceHost = {
			hostId: backingHost.hostId,
			async reset(): Promise<OrganizationProjection> {
				assertUsable();
				try {
					await props.beforeReset?.();
					return await backingHost.reset();
				} catch (error) {
					await invalidateOnInfrastructureFailure(error);
					throw error;
				}
			},
			async clear(): Promise<void> {
				assertUsable();
				try {
					await props.beforeClear?.();
					await backingHost.clear();
				} catch (error) {
					await invalidateOnInfrastructureFailure(error);
					throw error;
				}
			},
			async execute(operation: OrganizationOperation): Promise<OrganizationReceipt> {
				assertUsable();
				return backingHost.execute(operation);
			},
			close: (): Promise<void> => detachSlot(entry),
		};

		let outcome: 'passed' | 'failed' = 'failed';
		try {
			const result = await work(guardedHost);
			outcome = invalidated ? 'failed' : 'passed';
			return result;
		} catch (error) {
			if (fatalInfrastructureError !== null) throw fatalInfrastructureError;
			throw error;
		} finally {
			await releaseSlot(entry, backingHost, outcome);
		}
	}

	async function closeLease(): Promise<void> {
		if (currentSlot !== null) void detachSlot(currentSlot);
		await drainPendingWork();
		throwRecordedCloseErrors();
	}

	return {
		withHost,
		close: closeLease,
	};
}
