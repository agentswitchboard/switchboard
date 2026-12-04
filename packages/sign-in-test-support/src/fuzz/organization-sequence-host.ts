import { mkdtemp, realpath } from 'node:fs/promises';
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
import type { StorageTestLeg } from '#sign-in-test-support/storage-cases/dual-storage-test-host';
import { openSqliteStorageTestHost } from '#sign-in-test-support/storage-cases/sqlite-storage-test-host';
import { initialSignInTestTime } from '#sign-in-test-support/test-fixtures/controlled-sign-in-time';
import {
	applyLocalSignInMigrations,
	localSignInDatabaseId,
} from '#sign-in-test-support/test-fixtures/local-d1-migrations';
import { turnstileTestSiteKey } from '#sign-in-test-support/test-fixtures/turnstile-test-keys';
import {
	clockedWorkerManifest,
	proofStartupModuleSource,
} from '#sign-in-test-support/test-fixtures/worker-module-manifest';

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
	/** Test-only hook invoked before `reset()` on the backing host to prove immediate invalidation during shrinking. */
	readonly beforeReset?: () => Promise<void> | void;
	/** Test-only hook invoked before `clear()` on release to prove disposal after a clear failure. */
	readonly beforeClear?: () => Promise<void> | void;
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
}): Promise<OrganizationSequenceHost> {
	const repositoryRoot = fileURLToPath(new URL('../../../../', import.meta.url));
	const root = await realpath(
		await mkdtemp(path.join(tmpdir(), '2026-11-organization-sequences-')),
	);
	if (props.leg === 'better-sqlite3') {
		const opened = await openSqliteStorageTestHost({
			databaseFile: path.join(root, 'sign-in.sqlite'),
			migrationsFolder: path.join(repositoryRoot, 'packages/sign-in-core/drizzle'),
			migrateBeforeServing: true,
		});
		const runtime = createOrganizationRuntime({
			context: opened.context,
			setNativeTime: props.setNativeTime,
		});
		return {
			hostId: allocateHostId(props.leg),
			...runtime,
			close: async (): Promise<void> => {
				opened.close();
			},
		};
	}
	const persistencePath = await applyLocalSignInMigrations({
		repositoryRoot,
		runtimeDirectory: root,
	});
	const applicationText = await loadOrganizationSequenceWorkerBundle(repositoryRoot);
	const configuration = {
		issuer: 'https://storage-sign-in.invalid',
		mode: 'private',
		ownerEmail: 'storage-owner@example.invalid',
		toolPortalOrigin: 'https://storage-portal.invalid',
		managementAudience: 'https://storage-portal.invalid/management',
		centralIdentityAudience: 'https://central.example.invalid/identity',
		centralAdminAudience: 'https://central.example.invalid/admin',
		centralWebLinkAudience: 'https://central.example.invalid/ws-web',
		centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
		centralWebSocketOrigin: 'wss://central.example.invalid',
		centralPublicOrigin: 'https://central.example.invalid',
		adminPageClientId: 'admin-page-local',
		ownerFleetCliClientId: 'owner-fleet-cli-local',
		organizationStatementLifetimeSeconds: 10_368_000,
		organizationIds: ['11111111-1111-7111-8111-111111111111'],
		ownerCliClientId: 'storage-owner-cli',
		ownerCliRedirectUri: 'http://127.0.0.1/callback',
		accessTokenSeconds: 300,
		managementHumanCheck: 'remembered-login',
		turnstile: { kind: 'deployed', siteKey: turnstileTestSiteKey },
	};
	const textBindings = {
		SIGN_IN_CONFIGURATION: JSON.stringify(configuration),
		AUTH_SECRET: 'test-only-sequence-secret-'.repeat(3),
		GOOGLE_CLIENT_ID: 'fixture-google',
		GOOGLE_CLIENT_SECRET: 'fixture-google-secret',
		GITHUB_CLIENT_ID: 'fixture-github',
		GITHUB_CLIENT_SECRET: 'fixture-github-secret',
	};
	const clock = `globalThis.organizationFuzzTime = ${initialSignInTestTime};
	globalThis.Date = new Proxy(Date, {
		apply(target) { return Reflect.construct(target, [globalThis.organizationFuzzTime]).toString(); },
		construct(target, args) { return Reflect.construct(target, args.length === 0 ? [globalThis.organizationFuzzTime] : args); },
		get(target, key, receiver) { return key === 'now' ? () => globalThis.organizationFuzzTime : Reflect.get(target, key, receiver); }
	});`;
	const miniflare = new Miniflare({
		resourcePersistencePath: persistencePath,
		telemetry: { enabled: false },
		logRequests: false,
		workers: [
			{
				config: {
					type: 'worker',
					name: 'organization-sequences',
					manifest: clockedWorkerManifest({
						kind: 'storage-proof',
						startup: proofStartupModuleSource,
						application: applicationText,
						clock,
					}),
					compatibilityDate: '2026-08-15',
					compatibilityFlags: ['nodejs_compat'],
					env: {
						DB: { type: 'd1', id: localSignInDatabaseId },
						...Object.fromEntries(
							Object.entries(textBindings).map(([key, value]) => [key, { type: 'text', value }]),
						),
					},
				},
			},
		],
	});
	await miniflare.ready;
	const worker = await miniflare.getWorker('organization-sequences');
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
		close: (): Promise<void> => miniflare.dispose(),
	};
}

interface ActiveSequenceCheckout {
	readonly id: symbol;
	readonly host: OrganizationSequenceHost;
}

/**
 * Serial per-leg lease for `organization-sequences.host.e2e.test.ts`: boots one real
 * `better-sqlite3` or `d1-workerd` storage host per leg across the campaign and witnesses,
 * resets DB + request/ID execution state and verifies an empty baseline + initial clock between
 * tests, keeps checkout locked until async cleanup finishes, immediately invalidates the backing
 * host if `reset()` or `clear()` fails (preventing shrink replays on a poisoned host), and ties
 * unsettled checkouts to Vitest `onTestFinished` + forced re-acquire discard.
 */
export function createSharedOrganizationSequenceHost(
	props: SharedOrganizationSequenceHostOptions,
): SharedOrganizationSequenceHost {
	let current: OrganizationSequenceHost | undefined;
	let checkout: ActiveSequenceCheckout | null = null;
	let pendingCleanup: Promise<void> = Promise.resolve();

	function runSerializedCleanup(work: () => Promise<void>): Promise<void> {
		const next = pendingCleanup.catch(() => undefined).then(work);
		pendingCleanup = next.catch(() => undefined);
		return next;
	}

	async function closeRetainedHost(): Promise<void> {
		const previous = current;
		current = undefined;
		await previous?.close();
	}

	function forceDiscardCheckout(expectedCheckoutId?: symbol): Promise<void> {
		return runSerializedCleanup(async (): Promise<void> => {
			if (expectedCheckoutId !== undefined && checkout?.id !== expectedCheckoutId) return;
			try {
				await closeRetainedHost();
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
			// Outside a Vitest test context; re-acquire and close() still enforce disposal.
		}
	}

	function releaseCheckout(
		expectedCheckoutId: symbol,
		activeHost: OrganizationSequenceHost,
		outcome: 'passed' | 'failed',
	): Promise<void> {
		return runSerializedCleanup(async (): Promise<void> => {
			if (checkout?.id !== expectedCheckoutId) return;
			try {
				if (outcome === 'failed' || current !== activeHost) {
					await closeRetainedHost();
					return;
				}
				try {
					await props.beforeClear?.();
					await activeHost.clear();
				} catch (error) {
					await closeRetainedHost();
					throw error;
				}
			} finally {
				if (checkout?.id === expectedCheckoutId) checkout = null;
			}
		});
	}

	async function withHost<Result>(
		work: (host: OrganizationSequenceHost) => Promise<Result>,
	): Promise<Result> {
		await pendingCleanup;
		if (checkout !== null) await forceDiscardCheckout(checkout.id);
		if (current === undefined) {
			current = await createOrganizationSequenceHost({
				leg: props.leg,
				setNativeTime: props.setNativeTime,
			});
		}
		const backingHost = current;
		const checkoutId = Symbol(`s3-host-checkout-${props.leg}`);
		checkout = { id: checkoutId, host: backingHost };
		registerTestCleanup(checkoutId);

		let invalidated = false;
		let fatalInfrastructureError: unknown = null;

		async function invalidateOnInfrastructureFailure(error: unknown): Promise<void> {
			if (fatalInfrastructureError === null) fatalInfrastructureError = error;
			invalidated = true;
			await forceDiscardCheckout(checkoutId);
		}

		function assertUsable(): void {
			if (!invalidated && checkout?.id === checkoutId && current === backingHost) return;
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
			close: (): Promise<void> => forceDiscardCheckout(checkoutId),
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
			await releaseCheckout(checkoutId, backingHost, outcome);
		}
	}

	return {
		withHost,
		close: (): Promise<void> => forceDiscardCheckout(),
	};
}
