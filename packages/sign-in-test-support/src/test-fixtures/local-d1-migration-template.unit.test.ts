import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	prebuiltD1TemplateManifestSchema,
	preparePrebuiltLocalD1Template,
	registerPrebuiltLocalD1TemplateManifest,
} from '#sign-in-test-support/test-fixtures/local-d1-migration-template';
import { applyLocalSignInMigrations } from '#sign-in-test-support/test-fixtures/local-d1-migrations';

const temporaryDirectories: string[] = [];

async function makeTempDirectory(prefix: string): Promise<string> {
	const directory = await mkdtemp(path.join(tmpdir(), prefix));
	temporaryDirectories.push(directory);
	return directory;
}

async function withIsolatedTemplateAndTraceEnv(work: () => Promise<void>): Promise<void> {
	const previousManifestEnv = process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE;
	const previousDisableEnv = process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE;
	const previousTraceEnv = process.env.SWITCHBOARD_D1_TEMPLATE_TRACE;
	delete process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE;
	delete process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE;
	delete process.env.SWITCHBOARD_D1_TEMPLATE_TRACE;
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
		if (previousTraceEnv === undefined) {
			delete process.env.SWITCHBOARD_D1_TEMPLATE_TRACE;
		} else {
			process.env.SWITCHBOARD_D1_TEMPLATE_TRACE = previousTraceEnv;
		}
	}
}

interface SyntheticD1Repository {
	readonly repoRoot: string;
	readonly readInvocationCount: () => Promise<number>;
}

async function createSyntheticD1Repository(): Promise<SyntheticD1Repository> {
	const repoRoot = await makeTempDirectory('2026-12-d1-tpl-edge-repo-');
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
		"const dbFile = path.join(dbDir, 'db.sqlite');",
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

	return { repoRoot, readInvocationCount };
}

function parseJsonLine(line: string): unknown {
	return JSON.parse(line);
}

function captureStdoutLines(work: () => Promise<void>): Promise<readonly string[]> {
	const chunks: string[] = [];
	const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk): boolean => {
		chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
		return true;
	});
	return work()
		.then(() =>
			chunks
				.join('')
				.split('\n')
				.filter((line) => line.length > 0),
		)
		.finally(() => {
			spy.mockRestore();
		});
}

afterEach(async (): Promise<void> => {
	registerPrebuiltLocalD1TemplateManifest(null);
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

describe('local D1 template fail-closed edge cases and trace events', (): void => {
	it('bypasses a valid registered template when bypassTemplate is true', async (): Promise<void> => {
		await withIsolatedTemplateAndTraceEnv(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-bypass-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			registerPrebuiltLocalD1TemplateManifest(manifestPath);
			expect(await synth.readInvocationCount()).toBe(1);

			process.env.SWITCHBOARD_D1_TEMPLATE_TRACE = '1';
			const runtimeDir = await makeTempDirectory('2026-12-d1-bypass-runtime-');
			const lines = await captureStdoutLines(async (): Promise<void> => {
				const persistPath = await applyLocalSignInMigrations({
					repositoryRoot: synth.repoRoot,
					runtimeDirectory: runtimeDir,
					bypassTemplate: true,
				});
				expect(persistPath).toBe(path.join(runtimeDir, 'state', 'v3'));
			});

			expect(await synth.readInvocationCount()).toBe(2);
			expect(lines.map(parseJsonLine)).toEqual([
				{ event: 'local-d1-migration', mode: 'live-wrangler', reason: 'bypass-template' },
			]);
		});
	});

	it('rejects symlinked template manifests and symlinked template state roots or entries fail-closed', async (): Promise<void> => {
		await withIsolatedTemplateAndTraceEnv(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-symlink-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			expect(await synth.readInvocationCount()).toBe(1);

			// Case 1: Symlinked manifest path fails closed to live Wrangler.
			const symlinkManifestDir = await makeTempDirectory('2026-12-d1-symlink-manifest-');
			const symlinkManifestPath = path.join(symlinkManifestDir, 'manifest-link.json');
			await symlink(manifestPath, symlinkManifestPath);
			registerPrebuiltLocalD1TemplateManifest(symlinkManifestPath);

			const runtimeAfterManifestSymlink = await makeTempDirectory('2026-12-d1-sym-man-run-');
			await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: runtimeAfterManifestSymlink,
			});
			expect(await synth.readInvocationCount()).toBe(2);

			// Case 2: Symlinked stateDirectory root in manifest fails closed to live Wrangler.
			const parsedManifest = prebuiltD1TemplateManifestSchema.parse(
				JSON.parse(await readFile(manifestPath, 'utf8')),
			);
			const symlinkStateRoot = path.join(symlinkManifestDir, 'state-link');
			await symlink(parsedManifest.stateDirectory, symlinkStateRoot);
			const manifestWithSymlinkStatePath = path.join(symlinkManifestDir, 'manifest-state-sym.json');
			await writeFile(
				manifestWithSymlinkStatePath,
				JSON.stringify({ ...parsedManifest, stateDirectory: symlinkStateRoot }),
				{ mode: 0o600 },
			);
			registerPrebuiltLocalD1TemplateManifest(manifestWithSymlinkStatePath);

			const runtimeAfterStateRootSymlink = await makeTempDirectory('2026-12-d1-sym-root-run-');
			await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: runtimeAfterStateRootSymlink,
			});
			expect(await synth.readInvocationCount()).toBe(3);

			// Case 3: Symlinked entry inside stateDirectory fails closed to live Wrangler.
			registerPrebuiltLocalD1TemplateManifest(manifestPath);
			const externalTarget = path.join(symlinkManifestDir, 'external.txt');
			await writeFile(externalTarget, 'outside', 'utf8');
			const nestedSymlinkPath = path.join(parsedManifest.stateDirectory, 'nested-link.txt');
			await symlink(externalTarget, nestedSymlinkPath);

			const runtimeAfterNestedSymlink = await makeTempDirectory('2026-12-d1-sym-entry-run-');
			await applyLocalSignInMigrations({
				repositoryRoot: synth.repoRoot,
				runtimeDirectory: runtimeAfterNestedSymlink,
			});
			expect(await synth.readInvocationCount()).toBe(4);
		});
	});

	it('falls back to live Wrangler when a declared state file is missing from the template', async (): Promise<void> => {
		await withIsolatedTemplateAndTraceEnv(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-missing-file-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			registerPrebuiltLocalD1TemplateManifest(manifestPath);
			expect(await synth.readInvocationCount()).toBe(1);

			const templateSqlitePath = path.join(
				templateDir,
				'state',
				'v3',
				'd1',
				'miniflare-D1DatabaseObject',
				'db.sqlite',
			);
			await rm(templateSqlitePath);

			process.env.SWITCHBOARD_D1_TEMPLATE_TRACE = '1';
			const runtimeDir = await makeTempDirectory('2026-12-d1-missing-file-runtime-');
			const lines = await captureStdoutLines(async (): Promise<void> => {
				await applyLocalSignInMigrations({
					repositoryRoot: synth.repoRoot,
					runtimeDirectory: runtimeDir,
				});
			});

			expect(await synth.readInvocationCount()).toBe(2);
			expect(lines.map(parseJsonLine)).toEqual([
				{
					event: 'local-d1-migration',
					mode: 'live-wrangler',
					reason: 'template-unavailable-or-invalid',
				},
			]);
		});
	});

	it('emits structured trace events only when SWITCHBOARD_D1_TEMPLATE_TRACE=1 and stays silent otherwise', async (): Promise<void> => {
		await withIsolatedTemplateAndTraceEnv(async (): Promise<void> => {
			const synth = await createSyntheticD1Repository();
			const templateDir = await makeTempDirectory('2026-12-d1-trace-template-');
			const manifestPath = await preparePrebuiltLocalD1Template(synth.repoRoot, templateDir);
			registerPrebuiltLocalD1TemplateManifest(manifestPath);

			// Silent when SWITCHBOARD_D1_TEMPLATE_TRACE is unset.
			const silentDir = await makeTempDirectory('2026-12-d1-trace-silent-');
			const silentLines = await captureStdoutLines(async (): Promise<void> => {
				await applyLocalSignInMigrations({
					repositoryRoot: synth.repoRoot,
					runtimeDirectory: silentDir,
				});
			});
			expect(silentLines).toEqual([]);

			// Emits exact mode + reason across template-copy and live-wrangler paths when enabled.
			process.env.SWITCHBOARD_D1_TEMPLATE_TRACE = '1';
			const copyDir = await makeTempDirectory('2026-12-d1-trace-copy-');
			const upgradeDir = await makeTempDirectory('2026-12-d1-trace-upgrade-');
			await mkdir(path.join(upgradeDir, 'state', 'v3'), { recursive: true });
			const customMigrationsDir = await makeTempDirectory('2026-12-d1-trace-custom-mig-');
			const customDir = await makeTempDirectory('2026-12-d1-trace-custom-');
			const overrideDir = await makeTempDirectory('2026-12-d1-trace-override-');
			const callbackDir = await makeTempDirectory('2026-12-d1-trace-callback-');

			const traceLines = await captureStdoutLines(async (): Promise<void> => {
				await applyLocalSignInMigrations({
					repositoryRoot: synth.repoRoot,
					runtimeDirectory: copyDir,
				});
				await applyLocalSignInMigrations({
					repositoryRoot: synth.repoRoot,
					runtimeDirectory: upgradeDir,
				});
				await applyLocalSignInMigrations({
					repositoryRoot: synth.repoRoot,
					runtimeDirectory: customDir,
					migrationsFolder: customMigrationsDir,
				});
				await applyLocalSignInMigrations({
					repositoryRoot: synth.repoRoot,
					runtimeDirectory: overrideDir,
					migrationCommandOverride: { file: process.execPath, args: ['-e', ''] },
				});
				await applyLocalSignInMigrations({
					repositoryRoot: synth.repoRoot,
					runtimeDirectory: callbackDir,
					onProcessSpawned(): void {},
				});
			});

			expect(traceLines.map(parseJsonLine)).toEqual([
				{ event: 'local-d1-migration', mode: 'template-copy', reason: 'verified-template' },
				{ event: 'local-d1-migration', mode: 'live-wrangler', reason: 'existing-state-upgrade' },
				{ event: 'local-d1-migration', mode: 'live-wrangler', reason: 'custom-migrations-folder' },
				{ event: 'local-d1-migration', mode: 'live-wrangler', reason: 'command-override' },
				{ event: 'local-d1-migration', mode: 'live-wrangler', reason: 'spawn-callback' },
			]);
		});
	});
});
