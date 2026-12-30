import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, it } from 'vitest';
import { z } from 'zod';

import {
	buildCloudflareDeployPlan,
	isGitTrackedConfigPath,
	parseDeployCloudflareArgs,
	prepareEffectiveDeployConfig,
	resolveExternalWranglerConfig,
	runDeployCli,
	validateDeployConfigPath,
} from './deploy-cloudflare-sign-in';

const fakeRepoRoot = '/workspace/switchboard-public';
const privateConfigPath = '/private/ops/wrangler.jsonc';
const exampleConfigPath = path.join(
	fakeRepoRoot,
	'packages/sign-in-host-cloudflare/wrangler.example.jsonc',
);

it('keeps the default and production Worker template private and free of staging entry settings', async (): Promise<void> => {
	const template = new URL(
		'../packages/sign-in-host-cloudflare/wrangler.example.jsonc',
		import.meta.url,
	);
	const config = await readFile(template, 'utf8');
	const bindingSection = z.object({
		workers_dev: z.literal(false),
		preview_urls: z.literal(false),
		secrets: z.object({ required: z.array(z.string()) }),
		vars: z.looseObject({ SIGN_IN_CONFIGURATION: z.string() }),
	});
	const parsed = bindingSection
		.extend({ env: z.object({ production: bindingSection }) })
		.parse(JSON.parse(resolveExternalWranglerConfig(config, path.dirname(exampleConfigPath))));
	for (const section of [parsed, parsed.env.production]) {
		expect(section.secrets.required).not.toContain('STAGING_VERIFICATION_SECRET');
		expect(section.vars).not.toHaveProperty('STAGING_VERIFICATION_SECRET');
		expect(section.vars.SIGN_IN_CONFIGURATION).not.toContain('stagingVerificationEntry');
	}
});

it('builds a full deploy plan with build, remote migrations, deploy, and smoke origin', (): void => {
	const plan = buildCloudflareDeployPlan({
		absConfigPath: privateConfigPath,
		env: 'staging',
		dryRun: false,
		skipBuild: false,
		skipMigrations: false,
		smokeOrigin: 'https://auth.staging.example.invalid/',
	});

	expect(plan.steps).toEqual([
		{
			id: 'build',
			label: 'Build workspace packages',
			command: 'pnpm',
			args: ['build'],
		},
		{
			id: 'd1-migrations',
			label: 'Apply remote D1 migrations',
			command: 'pnpm',
			args: [
				'--filter',
				'@agent-collaboration/sign-in-host-cloudflare',
				'exec',
				'wrangler',
				'd1',
				'migrations',
				'apply',
				'DB',
				'--remote',
				'--config',
				privateConfigPath,
				'--env',
				'staging',
			],
		},
		{
			id: 'wrangler-deploy',
			label: 'Deploy Cloudflare Worker',
			command: 'pnpm',
			args: [
				'--filter',
				'@agent-collaboration/sign-in-host-cloudflare',
				'exec',
				'wrangler',
				'deploy',
				'--config',
				privateConfigPath,
				'--env',
				'staging',
			],
		},
	]);
	expect(plan.smokeOrigin).toBe('https://auth.staging.example.invalid');
});

it('skips remote migrations and smoke in --dry-run mode and passes --outdir', (): void => {
	const plan = buildCloudflareDeployPlan({
		absConfigPath: exampleConfigPath,
		env: 'production',
		dryRun: true,
		skipBuild: true,
		skipMigrations: false,
		dryRunOutdir: '/tmp/wrangler-dry-run-123',
		smokeOrigin: 'https://auth.example.invalid',
	});

	expect(plan.steps).toEqual([
		{
			id: 'wrangler-deploy',
			label: 'Wrangler deploy dry-run',
			command: 'pnpm',
			args: [
				'--filter',
				'@agent-collaboration/sign-in-host-cloudflare',
				'exec',
				'wrangler',
				'deploy',
				'--config',
				exampleConfigPath,
				'--env',
				'production',
				'--dry-run',
				'--outdir',
				'/tmp/wrangler-dry-run-123',
			],
		},
	]);
	expect(plan.smokeOrigin).toBeNull();
});

it('omits --env and migrations when --skip-migrations is set and no --env is provided', (): void => {
	const plan = buildCloudflareDeployPlan({
		absConfigPath: privateConfigPath,
		dryRun: false,
		skipBuild: true,
		skipMigrations: true,
	});

	expect(plan.steps).toEqual([
		{
			id: 'wrangler-deploy',
			label: 'Deploy Cloudflare Worker',
			command: 'pnpm',
			args: [
				'--filter',
				'@agent-collaboration/sign-in-host-cloudflare',
				'exec',
				'wrangler',
				'deploy',
				'--config',
				privateConfigPath,
			],
		},
	]);
	expect(plan.smokeOrigin).toBeNull();
});

it('refuses when --config does not exist', async (): Promise<void> => {
	await expect(
		validateDeployConfigPath({
			configPath: '/private/ops/missing.jsonc',
			dryRun: false,
			cwd: fakeRepoRoot,
			repositoryRoot: fakeRepoRoot,
			fileExists: () => false,
			isGitTracked: async () => false,
		}),
	).rejects.toThrow('Wrangler config does not exist');
});

it('refuses deploying wrangler.example.jsonc unless --dry-run is set', async (): Promise<void> => {
	await expect(
		validateDeployConfigPath({
			configPath: 'packages/sign-in-host-cloudflare/wrangler.example.jsonc',
			dryRun: false,
			cwd: fakeRepoRoot,
			repositoryRoot: fakeRepoRoot,
			fileExists: () => true,
			isGitTracked: async () => true,
		}),
	).rejects.toThrow('Refusing to deploy wrangler.example.jsonc without --dry-run');

	await expect(
		validateDeployConfigPath({
			configPath: 'packages/sign-in-host-cloudflare/wrangler.example.jsonc',
			dryRun: true,
			cwd: fakeRepoRoot,
			repositoryRoot: fakeRepoRoot,
			fileExists: () => true,
			isGitTracked: async () => true,
		}),
	).resolves.toEqual({
		absConfigPath: exampleConfigPath,
		isExampleConfig: true,
	});
});

it('refuses a Git-tracked non-example config inside the repository', async (): Promise<void> => {
	await expect(
		validateDeployConfigPath({
			configPath: 'packages/sign-in-host-cloudflare/wrangler.jsonc',
			dryRun: false,
			cwd: fakeRepoRoot,
			repositoryRoot: fakeRepoRoot,
			fileExists: () => true,
			isGitTracked: async () => true,
		}),
	).rejects.toThrow('Refusing to deploy Git-tracked config inside this public repository');

	await expect(
		validateDeployConfigPath({
			configPath: 'packages/sign-in-host-cloudflare/wrangler.jsonc',
			dryRun: true,
			cwd: fakeRepoRoot,
			repositoryRoot: fakeRepoRoot,
			fileExists: () => true,
			isGitTracked: async () => true,
		}),
	).rejects.toThrow('Refusing to deploy Git-tracked config inside this public repository');
});

it('allows a private config outside the repository without consulting git ls-files', async (): Promise<void> => {
	let gitChecked = false;
	const validated = await validateDeployConfigPath({
		configPath: privateConfigPath,
		dryRun: false,
		cwd: fakeRepoRoot,
		repositoryRoot: fakeRepoRoot,
		fileExists: () => true,
		isGitTracked: async () => {
			gitChecked = true;
			return true;
		},
	});

	expect(gitChecked).toBe(false);
	expect(validated).toEqual({
		absConfigPath: privateConfigPath,
		isExampleConfig: false,
	});
});

it('parses and validates CLI flags', (): void => {
	expect(parseDeployCloudflareArgs(['--help'])).toEqual({ kind: 'help' });
	expect(
		parseDeployCloudflareArgs([
			'--config',
			privateConfigPath,
			'--env',
			'staging',
			'--dry-run',
			'--skip-build',
			'--skip-migrations',
			'--smoke-origin',
			'https://auth.staging.example.invalid/',
			'--evidence-dir',
			'/tmp/smoke-out',
		]),
	).toEqual({
		kind: 'run',
		configPath: privateConfigPath,
		env: 'staging',
		dryRun: true,
		skipBuild: true,
		skipMigrations: true,
		smokeOrigin: 'https://auth.staging.example.invalid',
		evidenceDir: '/tmp/smoke-out',
	});

	expect(() => parseDeployCloudflareArgs([])).toThrow('Missing required flag --config');
	expect(() => parseDeployCloudflareArgs(['--config', privateConfigPath, '--env', 'dev'])).toThrow(
		'--env must be "staging" or "production"',
	);
	expect(() =>
		parseDeployCloudflareArgs(['--config', privateConfigPath, '--smoke-origin', 'not-a-url']),
	).toThrow('Invalid --origin URL');
});

it('resolves relative main and d1 migrations_dir across top-level and envs while preserving URL strings and absolute paths', (): void => {
	const packageDir = path.join(fakeRepoRoot, 'packages/sign-in-host-cloudflare');
	const rawJsonc = `{
		// Top-level comment with https://ignored.example.invalid
		"name": "agent-sign-in-private",
		"main": "dist/index.js",
 "assets":{"directory":"./dist/public","html_handling":"none"},
		/* Multi-line comment */
		"d1_databases": [
			{
				"binding": "DB",
				"database_name": "sign-in-db",
				"migrations_dir": "../sign-in-core/drizzle",
			},
		],
		"vars": {
			"SIGN_IN_CONFIGURATION": "{\\"issuer\\":\\"https://auth.example.invalid\\",\\"centralWebSocketOrigin\\":\\"wss://central.example.invalid\\"}",
		},
		"env": {
			"staging": {
				"d1_databases": [
					{
						"binding": "DB",
						"database_name": "sign-in-db-staging",
						"migrations_dir": "../sign-in-core/drizzle",
					},
				],
			},
			"production": {
				"main": "/already/absolute/index.js",
 "assets":{"directory":"/already/absolute/public"},
				"d1_databases": [
					{
						"binding": "DB",
						"database_name": "sign-in-db-production",
						"migrations_dir": "/already/absolute/drizzle",
					},
				],
			},
		},
	}`;

	const resolved = JSON.parse(resolveExternalWranglerConfig(rawJsonc, packageDir));
	expect(resolved.main).toBe(path.join(packageDir, 'dist/index.js'));
	expect(resolved.assets).toEqual({
		directory: path.join(packageDir, 'dist/public'),
		html_handling: 'none',
	});
	expect(resolved.env.production.assets.directory).toBe('/already/absolute/public');
	expect(resolved.d1_databases[0].migrations_dir).toBe(
		path.join(fakeRepoRoot, 'packages/sign-in-core/drizzle'),
	);
	expect(resolved.vars.SIGN_IN_CONFIGURATION).toBe(
		'{"issuer":"https://auth.example.invalid","centralWebSocketOrigin":"wss://central.example.invalid"}',
	);
	expect(resolved.env.staging.d1_databases[0].migrations_dir).toBe(
		path.join(fakeRepoRoot, 'packages/sign-in-core/drizzle'),
	);
	expect(resolved.env.production.main).toBe('/already/absolute/index.js');
	expect(resolved.env.production.d1_databases[0].migrations_dir).toBe('/already/absolute/drizzle');
});

it('creates a private resolved temp config for external configs and cleans it up on step failure', async (): Promise<void> => {
	const externalDir = await mkdtemp(path.join(tmpdir(), 'deploy-external-config-test-'));
	const externalConfigPath = path.join(externalDir, 'wrangler.jsonc');
	const packageDir = path.join(fakeRepoRoot, 'packages/sign-in-host-cloudflare');
	try {
		await writeFile(
			externalConfigPath,
			`{
				// External private config
				"name": "agent-sign-in-ext",
				"main": "dist/index.js",
				"d1_databases": [{ "binding": "DB", "migrations_dir": "../sign-in-core/drizzle" }],
			}`,
			'utf8',
		);

		const prepared = await prepareEffectiveDeployConfig({
			absConfigPath: externalConfigPath,
			packageDir,
		});
		expect(prepared.tempDir).not.toBeNull();
		expect(existsSync(prepared.effectiveConfigPath)).toBe(true);
		const written = JSON.parse(await readFile(prepared.effectiveConfigPath, 'utf8'));
		expect(written.main).toBe(path.join(packageDir, 'dist/index.js'));
		expect(written.d1_databases[0].migrations_dir).toBe(
			path.join(fakeRepoRoot, 'packages/sign-in-core/drizzle'),
		);
		await prepared.cleanup();
		expect(existsSync(prepared.effectiveConfigPath)).toBe(false);

		let observedConfigArg: string | undefined;
		let observedOutdirArg: string | undefined;
		const exitCode = await runDeployCli({
			argv: ['--config', externalConfigPath, '--dry-run', '--skip-build'],
			repositoryRoot: fakeRepoRoot,
			validateConfig: async () => ({
				absConfigPath: externalConfigPath,
				isExampleConfig: false,
			}),
			runStep: async (step) => {
				const configIndex = step.args.indexOf('--config');
				observedConfigArg = configIndex >= 0 ? step.args[configIndex + 1] : undefined;
				const outdirIndex = step.args.indexOf('--outdir');
				observedOutdirArg = outdirIndex >= 0 ? step.args[outdirIndex + 1] : undefined;
				expect(observedConfigArg).toBeDefined();
				expect(observedConfigArg !== externalConfigPath).toBe(true);
				expect(existsSync(observedConfigArg ?? '')).toBe(true);
				throw new Error('simulated wrangler failure');
			},
		});

		expect(exitCode).toBe(1);
		expect(observedConfigArg).toBeDefined();
		expect(existsSync(observedConfigArg ?? '')).toBe(false);
		expect(existsSync(path.dirname(observedConfigArg ?? ''))).toBe(false);
		expect(observedOutdirArg).toBeDefined();
		expect(existsSync(observedOutdirArg ?? '')).toBe(false);
	} finally {
		await rm(externalDir, { recursive: true, force: true });
	}
});

it('treats only git ls-files exit code 1 as untracked and fails closed on other git errors', async (): Promise<void> => {
	const candidate = path.join(fakeRepoRoot, 'packages/sign-in-host-cloudflare/wrangler.jsonc');

	await expect(isGitTrackedConfigPath(candidate, fakeRepoRoot, async () => {})).resolves.toBe(true);

	await expect(
		isGitTrackedConfigPath(candidate, fakeRepoRoot, async () => {
			throw Object.assign(new Error('not tracked'), { code: 1, signal: null });
		}),
	).resolves.toBe(false);

	await expect(
		isGitTrackedConfigPath(candidate, fakeRepoRoot, async () => {
			throw Object.assign(new Error('fatal: not a git repository'), { code: 128, signal: null });
		}),
	).rejects.toThrow('Failed to verify Git tracking status');

	await expect(
		isGitTrackedConfigPath(candidate, fakeRepoRoot, async () => {
			throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' });
		}),
	).rejects.toThrow('Failed to verify Git tracking status');
});
