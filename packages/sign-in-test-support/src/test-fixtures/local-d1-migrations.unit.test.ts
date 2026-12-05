import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
	runLiveLocalSignInMigrations,
	writeLocalSignInWranglerConfig,
} from '#sign-in-test-support/test-fixtures/local-d1-migration-process';
import {
	computeLocalD1MigrationInputDigest,
	getRegisteredPrebuiltLocalD1TemplateManifestPath,
	prebuiltD1TemplateManifestSchema,
	preparePrebuiltLocalD1Template,
	registerPrebuiltLocalD1TemplateManifest,
} from '#sign-in-test-support/test-fixtures/local-d1-migration-template';
import { applyLocalSignInMigrations } from '#sign-in-test-support/test-fixtures/local-d1-migrations';
import {
	isProcessAlive,
	StartupAbortedError,
} from '#sign-in-test-support/test-fixtures/startup-abort-race';

const repositoryRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const temporaryDirectories: string[] = [];

async function makeTempDirectory(prefix: string): Promise<string> {
	const directory = await mkdtemp(path.join(tmpdir(), prefix));
	temporaryDirectories.push(directory);
	return directory;
}

async function withIsolatedTemplateState(work: () => Promise<void>): Promise<void> {
	const previousManifestEnv = process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE;
	const previousDisableEnv = process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE;
	delete process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE;
	delete process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE;
	registerPrebuiltLocalD1TemplateManifest(null);
	try {
		await work();
	} finally {
		registerPrebuiltLocalD1TemplateManifest(null);
		if (previousManifestEnv === undefined) {
			delete process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE;
		} else {
			process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE = previousManifestEnv;
		}
		if (previousDisableEnv === undefined) {
			delete process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE;
		} else {
			process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE = previousDisableEnv;
		}
	}
}

interface SyntheticD1Repository {
	readonly repoRoot: string;
	readonly migrationsDir: string;
	readonly invocationsLogPath: string;
	readonly readInvocationCount: () => Promise<number>;
}

async function createSyntheticD1Repository(): Promise<SyntheticD1Repository> {
	const repoRoot = await makeTempDirectory('2026-12-d1-synth-repo-');
	const migrationsDir = path.join(repoRoot, 'packages/sign-in-core/drizzle');
	const metaDir = path.join(migrationsDir, 'meta');
	const wranglerDir = path.join(repoRoot, 'packages/sign-in-test-support/node_modules/wrangler');
	const wranglerBinDir = path.join(wranglerDir, 'bin');
	await Promise.all([
		mkdir(metaDir, { recursive: true }),
		mkdir(wranglerBinDir, { recursive: true }),
	]);
	await writeFile(
		path.join(migrationsDir, '0000_init.sql'),
		'CREATE TABLE items (id TEXT PRIMARY KEY, label TEXT NOT NULL);\n',
		'utf8',
	);
	await writeFile(path.join(metaDir, '_journal.json'), '{"entries":[]}\n', 'utf8');
	await writeFile(
		path.join(wranglerDir, 'package.json'),
		JSON.stringify({ name: 'wrangler', version: '4.124.0' }),
		'utf8',
	);

	const seedSqlitePath = path.join(repoRoot, 'seed.sqlite');
	const seedDb = new DatabaseSync(seedSqlitePath);
	try {
		seedDb.exec(
			"CREATE TABLE items (id TEXT PRIMARY KEY, label TEXT NOT NULL); INSERT INTO items (id, label) VALUES ('seed', 'initial');",
		);
	} finally {
		seedDb.close();
	}

	const invocationsLogPath = path.join(repoRoot, 'wrangler-invocations.log');
	const fakeWranglerScript = [
		"const fs = require('node:fs');",
		"const path = require('node:path');",
		'const args = process.argv.slice(2);',
		"const persistIndex = args.indexOf('--persist-to');",
		"if (persistIndex < 0 || !args[persistIndex + 1]) { process.stderr.write('missing --persist-to\\n'); process.exit(2); }",
		'const persistRoot = args[persistIndex + 1];',
		"const dbDir = path.join(persistRoot, 'v3', 'd1', 'miniflare-D1DatabaseObject');",
		'fs.mkdirSync(dbDir, { recursive: true });',
		`const dbFile = path.join(dbDir, 'db.sqlite');`,
		`if (!fs.existsSync(dbFile)) fs.copyFileSync(${JSON.stringify(seedSqlitePath)}, dbFile);`,
		`fs.appendFileSync(${JSON.stringify(invocationsLogPath)}, persistRoot + '\\n');`,
		"process.stdout.write('LIVE_WRANGLER_APPLIED\\n');",
	].join('\n');
	await writeFile(path.join(wranglerBinDir, 'wrangler.js'), fakeWranglerScript, 'utf8');

	async function readInvocationCount(): Promise<number> {
		try {
			const contents = await readFile(invocationsLogPath, 'utf8');
			return contents.split('\n').filter((line) => line.length > 0).length;
		} catch {
			return 0;
		}
	}

	return { repoRoot, migrationsDir, invocationsLogPath, readInvocationCount };
}

afterEach(async (): Promise<void> => {
	registerPrebuiltLocalD1TemplateManifest(null);
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

describe('applyLocalSignInMigrations', (): void => {
	it('rejects immediately with StartupAbortedError without spawning when signal is already aborted', async (): Promise<void> => {
		const runtimeDirectory = await makeTempDirectory('2026-12-d1-mig-preabort-');
		const controller = new AbortController();
		controller.abort();
		let spawned = false;
		await expect(
			applyLocalSignInMigrations({
				repositoryRoot,
				runtimeDirectory,
				signal: controller.signal,
				migrationCommandOverride: {
					file: process.execPath,
					args: ['-e', 'setInterval(() => {}, 60000)'],
				},
				onProcessSpawned(): void {
					spawned = true;
				},
			}),
		).rejects.toThrow(StartupAbortedError);
		expect(spawned).toBe(false);
	});

	it('terminates and joins a stalled migration child process before rejecting with StartupAbortedError', async (): Promise<void> => {
		const runtimeDirectory = await makeTempDirectory('2026-12-d1-mig-abort-');
		const controller = new AbortController();
		const spawned = Promise.withResolvers<number>();
		const migrationPromise = applyLocalSignInMigrations({
			repositoryRoot,
			runtimeDirectory,
			signal: controller.signal,
			migrationCommandOverride: {
				file: process.execPath,
				args: ['-e', 'setInterval(() => {}, 60000)'],
			},
			onProcessSpawned(pid): void {
				spawned.resolve(pid);
			},
		});

		const pid = await spawned.promise;
		expect(isProcessAlive(pid)).toBe(true);

		controller.abort();

		let caught: unknown;
		try {
			await migrationPromise;
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(StartupAbortedError);
		// Child process must already have exited before applyLocalSignInMigrations rejected.
		expect(isProcessAlive(pid)).toBe(false);
	});

	it('writes migration-apply.log and returns persistence path on normal exit 0', async (): Promise<void> => {
		const runtimeDirectory = await makeTempDirectory('2026-12-d1-mig-ok-');
		const persistPath = await applyLocalSignInMigrations({
			repositoryRoot,
			runtimeDirectory,
			migrationCommandOverride: {
				file: process.execPath,
				args: ['-e', 'console.log("migration-ok")'],
			},
		});
		expect(persistPath).toBe(path.join(runtimeDirectory, 'state', 'v3'));
		const log = await readFile(path.join(runtimeDirectory, 'migration-apply.log'), 'utf8');
		expect(log).toContain('migration-ok');
		expect(log).toContain('EXIT_CODE=0');
	});

	it('preserves genuine spawn errors instead of masking them as StartupAbortedError', async (): Promise<void> => {
		const runtimeDirectory = await makeTempDirectory('2026-12-d1-mig-enoent-');
		const configPath = await writeLocalSignInWranglerConfig({
			repositoryRoot,
			runtimeDirectory,
		});
		const controller = new AbortController();
		const missingBinary = path.join(runtimeDirectory, 'does-not-exist-wrangler-bin');
		const migrationPromise = runLiveLocalSignInMigrations({
			repositoryRoot,
			runtimeDirectory,
			configPath,
			persistRoot: path.join(runtimeDirectory, 'state'),
			signal: controller.signal,
			migrationCommandOverride: {
				file: missingBinary,
				args: [],
			},
		});
		// Abort synchronously right after child launch so aborted=true races with ENOENT error.
		controller.abort();

		let caught: unknown;
		try {
			await migrationPromise;
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(Error);
		expect(caught).not.toBeInstanceOf(StartupAbortedError);
		expect(String(caught)).toContain('ENOENT');
	});

	it('copies a verified prebuilt D1 template without spawning Wrangler and isolates caller SQLite copies', async (): Promise<void> => {
		await withIsolatedTemplateState(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			expect(await synth.readInvocationCount()).toBe(1);

			const manifestStats = await lstat(manifestPath);
			expect(manifestStats.mode & 0o777).toBe(0o600);
			const parsedManifest = prebuiltD1TemplateManifestSchema.parse(
				JSON.parse(await readFile(manifestPath, 'utf8')),
			);
			const liveDigest = await computeLocalD1MigrationInputDigest(synth.repoRoot);
			expect(parsedManifest.inputDigest).toBe(liveDigest.inputDigest);
			expect(parsedManifest.wranglerVersion).toBe('4.124.0');

			registerPrebuiltLocalD1TemplateManifest(manifestPath);
			expect(getRegisteredPrebuiltLocalD1TemplateManifestPath()).toBe(manifestPath);

			const callerADir = await makeTempDirectory('2026-12-d1-caller-a-');
			const callerBDir = await makeTempDirectory('2026-12-d1-caller-b-');

			const persistPathA = await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: callerADir,
			});
			const persistPathB = await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: callerBDir,
			});

			// Neither caller spawned Wrangler; count remains 1 from template preparation.
			expect(await synth.readInvocationCount()).toBe(1);
			expect(persistPathA).toBe(path.join(callerADir, 'state', 'v3'));
			expect(persistPathB).toBe(path.join(callerBDir, 'state', 'v3'));

			const [wranglerConfigA, logA, stateDirStatsA, sqliteStatsA] = await Promise.all([
				readFile(path.join(callerADir, 'wrangler.json'), 'utf8'),
				readFile(path.join(callerADir, 'migration-apply.log'), 'utf8'),
				lstat(path.join(callerADir, 'state')),
				lstat(path.join(persistPathA, 'd1', 'miniflare-D1DatabaseObject', 'db.sqlite')),
			]);
			expect(wranglerConfigA).toContain('00000000-0000-7000-8000-000000000001');
			expect(logA).toContain('LIVE_WRANGLER_APPLIED');
			expect(logA).toContain('EXIT_CODE=0');
			expect(stateDirStatsA.mode & 0o777).toBe(0o700);
			expect(sqliteStatsA.mode & 0o777).toBe(0o600);

			// Mutating caller A's SQLite database must not affect caller B or the template.
			const sqlitePathA = path.join(persistPathA, 'd1', 'miniflare-D1DatabaseObject', 'db.sqlite');
			const sqlitePathB = path.join(persistPathB, 'd1', 'miniflare-D1DatabaseObject', 'db.sqlite');
			const templateSqlitePath = path.join(
				templateDir,
				'state',
				'v3',
				'd1',
				'miniflare-D1DatabaseObject',
				'db.sqlite',
			);

			const dbA = new DatabaseSync(sqlitePathA);
			try {
				dbA.exec("INSERT INTO items (id, label) VALUES ('caller-a', 'mutated-only-in-a');");
			} finally {
				dbA.close();
			}

			const dbB = new DatabaseSync(sqlitePathB, { readOnly: true });
			const dbTemplate = new DatabaseSync(templateSqlitePath, { readOnly: true });
			try {
				const rowsB = dbB
					.prepare('SELECT id, label FROM items ORDER BY id')
					.all()
					.map((row) => ({ ...row }));
				const rowsTemplate = dbTemplate
					.prepare('SELECT id, label FROM items ORDER BY id')
					.all()
					.map((row) => ({ ...row }));
				expect(rowsB).toEqual([{ id: 'seed', label: 'initial' }]);
				expect(rowsTemplate).toEqual([{ id: 'seed', label: 'initial' }]);
			} finally {
				dbB.close();
				dbTemplate.close();
			}
		});
	});

	it('fails closed and falls back to live migration execution when a migration file or manifest digest changes', async (): Promise<void> => {
		await withIsolatedTemplateState(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-digest-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			registerPrebuiltLocalD1TemplateManifest(manifestPath);
			expect(await synth.readInvocationCount()).toBe(1);

			// Case 1: Mutating a SQL file in packages/sign-in-core/drizzle invalidates the input digest.
			const migrationFilePath = path.join(synth.migrationsDir, '0000_init.sql');
			const originalSql = await readFile(migrationFilePath, 'utf8');
			await writeFile(migrationFilePath, `${originalSql}-- changed migration\n`, 'utf8');

			const runtimeAfterSqlEdit = await makeTempDirectory('2026-12-d1-digest-sql-');
			const persistAfterSqlEdit = await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: runtimeAfterSqlEdit,
			});
			expect(persistAfterSqlEdit).toBe(path.join(runtimeAfterSqlEdit, 'state', 'v3'));
			expect(await synth.readInvocationCount()).toBe(2);

			// Restore SQL file, then corrupt manifest.inputDigest directly.
			await writeFile(migrationFilePath, originalSql, 'utf8');
			const parsedManifest = prebuiltD1TemplateManifestSchema.parse(
				JSON.parse(await readFile(manifestPath, 'utf8')),
			);
			await writeFile(
				manifestPath,
				JSON.stringify({ ...parsedManifest, inputDigest: '0'.repeat(64) }),
				{ mode: 0o600 },
			);

			const runtimeAfterManifestEdit = await makeTempDirectory('2026-12-d1-digest-manifest-');
			const persistAfterManifestEdit = await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: runtimeAfterManifestEdit,
			});
			expect(persistAfterManifestEdit).toBe(path.join(runtimeAfterManifestEdit, 'state', 'v3'));
			expect(await synth.readInvocationCount()).toBe(3);
		});
	});

	it('fails closed and falls back to live migration execution when a template file is corrupted or an unexpected file appears', async (): Promise<void> => {
		await withIsolatedTemplateState(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-corrupt-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			registerPrebuiltLocalD1TemplateManifest(manifestPath);
			expect(await synth.readInvocationCount()).toBe(1);

			// Case 1: Extra unexpected file inside manifest.stateDirectory fails closed.
			const extraFilePath = path.join(templateDir, 'state', 'unexpected-extra.txt');
			await writeFile(extraFilePath, 'stray-file', 'utf8');

			const runtimeAfterExtra = await makeTempDirectory('2026-12-d1-extra-file-');
			await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: runtimeAfterExtra,
			});
			expect(await synth.readInvocationCount()).toBe(2);

			// Remove extra file and instead flip a byte in the template SQLite file.
			await rm(extraFilePath, { force: true });
			const templateSqlitePath = path.join(
				templateDir,
				'state',
				'v3',
				'd1',
				'miniflare-D1DatabaseObject',
				'db.sqlite',
			);
			const originalBytes = await readFile(templateSqlitePath);
			const corruptedBytes = Buffer.from(originalBytes);
			const lastIndex = corruptedBytes.length - 1;
			const lastByte = corruptedBytes[lastIndex];
			if (lastByte === undefined) throw new Error('Expected non-empty sqlite template');
			corruptedBytes[lastIndex] = lastByte ^ 0xff;
			await writeFile(templateSqlitePath, corruptedBytes);

			const runtimeAfterCorruption = await makeTempDirectory('2026-12-d1-corrupt-byte-');
			await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: runtimeAfterCorruption,
			});
			expect(await synth.readInvocationCount()).toBe(3);
		});
	});

	it('bypasses the template and runs live migration when state/ already exists (upgrade path)', async (): Promise<void> => {
		await withIsolatedTemplateState(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-upgrade-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			registerPrebuiltLocalD1TemplateManifest(manifestPath);
			expect(await synth.readInvocationCount()).toBe(1);

			const runtimeDir = await makeTempDirectory('2026-12-d1-upgrade-runtime-');
			await mkdir(path.join(runtimeDir, 'state', 'v3'), { recursive: true });
			await writeFile(path.join(runtimeDir, 'state', 'v3', 'existing-marker.txt'), 'keep', 'utf8');

			const persistPath = await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: runtimeDir,
			});
			expect(persistPath).toBe(path.join(runtimeDir, 'state', 'v3'));
			expect(await synth.readInvocationCount()).toBe(2);
			expect(
				await readFile(path.join(runtimeDir, 'state', 'v3', 'existing-marker.txt'), 'utf8'),
			).toBe('keep');
		});
	});

	it('bypasses the template and runs live migration for a custom migrationsFolder (baseline / before-machine-login)', async (): Promise<void> => {
		await withIsolatedTemplateState(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-custom-dir-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			registerPrebuiltLocalD1TemplateManifest(manifestPath);
			expect(await synth.readInvocationCount()).toBe(1);

			const baselineMigrationsDir = await makeTempDirectory('2026-12-d1-baseline-migrations-');
			await writeFile(
				path.join(baselineMigrationsDir, '0000_baseline.sql'),
				'CREATE TABLE baseline_only (id TEXT PRIMARY KEY);\n',
				'utf8',
			);

			const runtimeDir = await makeTempDirectory('2026-12-d1-baseline-runtime-');
			const persistPath = await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: runtimeDir,
				migrationsFolder: baselineMigrationsDir,
			});
			expect(persistPath).toBe(path.join(runtimeDir, 'state', 'v3'));
			expect(await synth.readInvocationCount()).toBe(2);
			const wranglerConfig = await readFile(path.join(runtimeDir, 'wrangler.json'), 'utf8');
			expect(wranglerConfig).toContain(baselineMigrationsDir);
		});
	});

	it('bypasses the template when migrationCommandOverride or onProcessSpawned is provided', async (): Promise<void> => {
		await withIsolatedTemplateState(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-override-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			registerPrebuiltLocalD1TemplateManifest(manifestPath);
			expect(await synth.readInvocationCount()).toBe(1);

			const overrideRuntimeDir = await makeTempDirectory('2026-12-d1-override-runtime-');
			await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: overrideRuntimeDir,
				migrationCommandOverride: {
					file: process.execPath,
					args: ['-e', 'console.log("CUSTOM_OVERRIDE_RAN")'],
				},
			});
			const overrideLog = await readFile(
				path.join(overrideRuntimeDir, 'migration-apply.log'),
				'utf8',
			);
			expect(overrideLog).toContain('CUSTOM_OVERRIDE_RAN');
			expect(await synth.readInvocationCount()).toBe(1);

			const callbackRuntimeDir = await makeTempDirectory('2026-12-d1-callback-runtime-');
			let spawnedPid: number | null = null;
			await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: callbackRuntimeDir,
				onProcessSpawned(pid): void {
					spawnedPid = pid;
				},
			});
			expect(spawnedPid).toBeTypeOf('number');
			expect(await synth.readInvocationCount()).toBe(2);
		});
	});

	it('respects SWITCHBOARD_DISABLE_D1_TEMPLATE=1 and explicit SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE', async (): Promise<void> => {
		await withIsolatedTemplateState(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-env-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			expect(await synth.readInvocationCount()).toBe(1);

			// Explicit env var enables template copy even without in-process registration.
			process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE = manifestPath;
			const envHitDir = await makeTempDirectory('2026-12-d1-env-hit-');
			const envPersistPath = await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: envHitDir,
			});
			expect(envPersistPath).toBe(path.join(envHitDir, 'state', 'v3'));
			expect(await synth.readInvocationCount()).toBe(1);

			// Disable flag forces live migration even when both registration and env var are set.
			registerPrebuiltLocalD1TemplateManifest(manifestPath);
			process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE = '1';
			const disabledDir = await makeTempDirectory('2026-12-d1-env-disabled-');
			await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: disabledDir,
			});
			expect(await synth.readInvocationCount()).toBe(2);
		});
	});
});
