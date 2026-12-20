import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	openNodeSignInDatabase,
	createNodeSignInPqCrypto,
	type NodeSignInDatabase,
} from '@agent-collaboration/sign-in-host-node';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

import {
	executeScenario,
	type Scenario,
} from '#sign-in-test-support/signing-keys/custody-scenarios';
import { controlledWorkerDateScript } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { textBindings } from '#sign-in-test-support/test-fixtures/local-auth-configuration';
import {
	recoveryCaller,
	signingBindings,
} from '#sign-in-test-support/test-fixtures/signing-key-fixture';

export type Leg = 'node' | 'workerd';
export interface CustodyHost {
	readonly recoveryRuntime?: Miniflare;
	run(scenario: Scenario): Promise<unknown>;
	restart(): Promise<void>;
	scan(patterns: readonly Buffer[]): Promise<boolean[]>;
	close(): Promise<void>;
}
const migrationsFolder = fileURLToPath(new URL('../../../sign-in-core/drizzle', import.meta.url));
async function nodeDatabase(root: string, name: string): Promise<NodeSignInDatabase> {
	const result = await openNodeSignInDatabase({
		stateDirectory: path.join(root, name),
		migrationsFolder,
	});
	if (result.kind !== 'available') throw new Error('Node custody migration failed');
	return result.database;
}
async function nodeRuntime(
	root: string,
): Promise<Pick<CustodyHost, 'run' | 'close' | 'recoveryRuntime'>> {
	const old = await nodeDatabase(root, 'old');
	const restored = await nodeDatabase(root, 'restored');
	const pqCrypto = createNodeSignInPqCrypto();
	return {
		run: (scenario) => executeScenario({ old, restored, pqCrypto }, scenario),
		async close() {
			old.close();
			restored.close();
		},
	};
}
async function workerRuntime(
	root: string,
	migrate: boolean,
	phaseB: boolean,
): Promise<Pick<CustodyHost, 'run' | 'close' | 'recoveryRuntime'>> {
	const bundle = await build({
		entryPoints: [fileURLToPath(new URL('./custody-worker.ts', import.meta.url))],
		write: false,
		bundle: true,
		format: 'esm',
		platform: 'neutral',
		target: 'es2022',
		conditions: ['workerd', 'worker', 'browser'],
		mainFields: ['module', 'main'],
		external: ['cloudflare:workers', 'node:*'],
	});
	const module = bundle.outputFiles[0];
	if (!module) throw new Error('Missing custody worker');
	const runtime = new Miniflare({
		resourcePersistencePath: root,
		unsafeDevRegistryPath: path.join(root, 'registry'),
		telemetry: { enabled: false },
		logRequests: false,
		workers: [
			recoveryCaller('custody'),
			{
				config: {
					name: 'stamp-peer',
					compatibilityDate: '2026-08-15',
					manifest: {
						mainModule: 'central.mjs',
						modules: {
							'central.mjs': {
								type: 'esm',
								contents: `export default {async fetch(request){
 const body=await request.json();
 if(new URL(request.url).pathname!=='/internal/organization-provisioning'||!body.organizationStatement)return new Response(null,{status:400});
 return Response.json({result:'provisioned'});
 }};`,
							},
						},
					},
				},
			},
			{
				config: {
					name: 'custody',
					compatibilityDate: '2026-08-15',
					compatibilityFlags: ['nodejs_compat', 'webcrypto_modern_algorithms'],
					manifest: {
						mainModule: 'custody.mjs',
						modules: {
							'custody.mjs': {
								type: 'esm',
								contents: controlledWorkerDateScript() + '\n' + module.text,
							},
						},
					},
					env: {
						DB: { type: 'd1', id: '019f0000-0000-7000-8000-000000000021' },
						...(phaseB ? { CENTRAL: { type: 'worker' as const, worker: 'stamp-peer' } } : {}),
						...textBindings({
							...signingBindings,
							SIGN_IN_DB_IDENTITY: '019f0000-0000-7000-8000-000000000010',
							...(phaseB
								? {
										SIGN_IN_CONFIGURATION: JSON.stringify({
											issuer: 'https://auth.example.invalid',
											mode: 'private',
											ownerEmail: 'owner@example.invalid',
											toolPortalOrigin: 'https://portal.example.invalid',
											managementAudience: 'https://portal.example.invalid/management',
											centralIdentityAudience: 'https://central.example.invalid/identity',
											centralAdminAudience: 'https://central.example.invalid/admin',
											centralWebLinkAudience: 'central-web',
											centralCliLinkAudience: 'central-cli',
											centralWebSocketOrigin: 'wss://central.example.invalid',
											centralPublicOrigin: 'https://central.example.invalid',
											adminPageClientId: 'admin-page-local',
											ownerFleetCliClientId: 'owner-fleet-cli-local',
											organizationStatementLifetimeSeconds: 10368000,
											organizationIds: ['019f0000-0000-7000-8000-000000000011'],
											ownerCliClientId: 'owner-cli-local',
											ownerCliRedirectUri: 'http://127.0.0.1/callback',
											turnstile: { kind: 'deployed', siteKey: 'fixture-site-key' },
										}),
									}
								: { SIGN_IN_KEY_WRAP_KEK_SLOT_A: 'malformed' }),
						}),
						OLD: { type: 'd1', id: '019f0000-0000-7000-8000-000000000021' },
						RESTORED: { type: 'd1', id: '019f0000-0000-7000-8000-000000000022' },
					},
				},
			},
		],
	});
	try {
		await runtime.ready;
		if (migrate) {
			const migrations = readMigrationFiles({ migrationsFolder });
			await Promise.all(
				['OLD', 'RESTORED'].map(async (name) => {
					const binding = await runtime.getD1Database(name, 'custody');
					const statements = migrations
						.flatMap((migration) => migration.sql)
						.filter((query) => query.trim())
						.map((query) => binding.prepare(query));
					await binding.batch(statements);
				}),
			);
		}
		const worker = await runtime.getWorker('custody');
		return {
			recoveryRuntime: runtime,
			async run(scenario) {
				const response = await worker.fetch('https://custody.example.invalid/', {
					method: 'POST',
					body: JSON.stringify(scenario),
				});
				if (!response.ok) throw new Error('workerd custody scenario failed: ' + response.status);
				return response.json();
			},
			close: () => runtime.dispose(),
		};
	} catch (error) {
		await runtime.dispose();
		throw error;
	}
}
export async function startCustodyHost(
	leg: Leg,
	options: { organizationRecovery?: boolean } = {},
): Promise<CustodyHost> {
	const root = await mkdtemp(path.join(tmpdir(), 'signing-keys-'));
	const start = (migrate: boolean): ReturnType<typeof nodeRuntime> =>
		leg === 'node'
			? nodeRuntime(root)
			: workerRuntime(root, migrate, options.organizationRecovery === true);
	const cleanup = (): Promise<void> => rm(root, { recursive: true, force: true });
	try {
		let current = await start(true);
		return {
			...(current.recoveryRuntime ? { recoveryRuntime: current.recoveryRuntime } : {}),
			run: (scenario) => current.run(scenario),
			async restart() {
				await current.close();
				current = await start(false);
			},
			async scan(patterns) {
				const paths = (await readdir(root, { recursive: true })).filter((file) =>
					/\.sqlite(?:-wal|-journal)?$/u.test(file),
				);
				const files = await Promise.all(paths.map((file) => readFile(path.join(root, file))));
				if (!files.some((bytes) => bytes.includes('sign_in_signing_keys')))
					throw new Error('No migrated SQLite file scanned');
				return patterns.map((pattern) => files.some((bytes) => bytes.includes(pattern)));
			},
			async close() {
				try {
					await current.close();
				} finally {
					await cleanup();
				}
			},
		};
	} catch (error) {
		await cleanup();
		throw error;
	}
}
