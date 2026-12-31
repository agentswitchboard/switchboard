/** Repeatable Cloudflare Workers deploy helper for @agent-collaboration/sign-in-host-cloudflare. Use --help.
 * Input: --config <path> [--env staging|production] [--dry-run] [--skip-build] [--skip-migrations] [--smoke-origin <https://...>] [--evidence-dir <dir>] [--help].
 * Run from the repository root: pnpm exec tsx scripts/deploy-cloudflare-sign-in.ts --config /private/ops/wrangler.jsonc --env staging --smoke-origin https://auth.staging.example.invalid
 * Runs workspace build -> remote D1 migrations -> Wrangler 4 deploy -> optional read-only public smoke, resolving relative paths for external private Wrangler configs into a private 0700 temp directory cleaned up on exit. Leaves backfillAuthorizationRevisions() and interactive SO15/SO16 staging journeys to their separate steps.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { z } from 'zod';

import { stripJsonComments } from './jsonc-comments';
import {
	formatDeployedSmokeTable,
	normalizeSmokeOrigin,
	runDeployedSignInSmoke,
	writeDeployedSmokeReport,
} from './verify-auth/deployed-smoke';

const execFileAsync = promisify(execFile);

export type CloudflareDeployEnv = 'staging' | 'production';

export type ParsedDeployCloudflareArgs =
	| { readonly kind: 'help' }
	| {
			readonly kind: 'run';
			readonly configPath: string;
			readonly env?: CloudflareDeployEnv;
			readonly dryRun: boolean;
			readonly skipBuild: boolean;
			readonly skipMigrations: boolean;
			readonly smokeOrigin?: string;
			readonly evidenceDir?: string;
	  };

export type GitLsFilesRunner = (relativePath: string, repositoryRoot: string) => Promise<void>;

export interface ValidateDeployConfigPathOptions {
	readonly configPath: string;
	readonly dryRun: boolean;
	readonly cwd?: string;
	readonly repositoryRoot?: string;
	readonly fileExists?: (absPath: string) => boolean;
	readonly isGitTracked?: (absPath: string, repositoryRoot: string) => Promise<boolean>;
}

export interface ValidatedDeployConfig {
	readonly absConfigPath: string;
	readonly isExampleConfig: boolean;
}

export interface PreparedDeployConfig {
	readonly effectiveConfigPath: string;
	readonly tempDir: string | null;
	readonly cleanup: () => Promise<void>;
}

export interface CloudflareDeployCommandStep {
	readonly id: 'build' | 'd1-migrations' | 'wrangler-deploy';
	readonly label: string;
	readonly command: string;
	readonly args: readonly string[];
}

export interface BuildCloudflareDeployPlanOptions {
	readonly absConfigPath: string;
	readonly env?: CloudflareDeployEnv;
	readonly dryRun: boolean;
	readonly skipBuild: boolean;
	readonly skipMigrations: boolean;
	readonly dryRunOutdir?: string;
	readonly smokeOrigin?: string;
}

export interface CloudflareDeployPlan {
	readonly steps: readonly CloudflareDeployCommandStep[];
	readonly smokeOrigin: string | null;
}

const defaultRepositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cloudflarePackageFilter = '@agent-collaboration/sign-in-host-cloudflare';
const cloudflarePackageRelativeDir = path.join('packages', 'sign-in-host-cloudflare');

const d1DatabaseEntrySchema = z.looseObject({
	migrations_dir: z.string().optional(),
});

const wranglerEnvSectionSchema = z.looseObject({
	assets: z.looseObject({ directory: z.string().optional() }).optional(),
	main: z.string().optional(),
	d1_databases: z.array(d1DatabaseEntrySchema).optional(),
});

const wranglerConfigSchema = wranglerEnvSectionSchema.extend({
	env: z.record(z.string(), wranglerEnvSectionSchema).optional(),
});

const gitProcessErrorSchema = z.looseObject({
	code: z.union([z.number(), z.string()]).optional(),
	signal: z.string().nullable().optional(),
});

const helpText = `Deploy @agent-collaboration/sign-in-host-cloudflare with Wrangler 4.

Workflow:
  1. Workspace build (\`pnpm build\`, unless --skip-build)
  2. Remote D1 migrations (\`wrangler d1 migrations apply DB --remote\`, skipped in --dry-run or --skip-migrations)
  3. Wrangler 4 Worker deploy (\`wrangler deploy\`, or \`--dry-run --outdir <tmp>\` in --dry-run)
  4. Optional read-only public smoke against --smoke-origin (skipped in --dry-run)

Scope note:
  This helper covers build, remote D1 migrations, Worker deploy, and optional read-only public smoke.
  Post-deploy \`backfillAuthorizationRevisions()\` calls and interactive SO15/SO16 staging journeys remain separate steps.

Usage:
  pnpm exec tsx scripts/deploy-cloudflare-sign-in.ts \\
    --config <path/to/private-wrangler.jsonc> \\
    [--env staging|production] \\
    [--dry-run] \\
    [--skip-build] \\
    [--skip-migrations] \\
    [--smoke-origin <https://...>] \\
    [--evidence-dir <dir>] \\
    [--help]

Options:
  --config <path>         Required path to the Wrangler config file (private ops wrangler.jsonc for real deploys;
                          wrangler.example.jsonc is only permitted with --dry-run). When --config sits outside
                          packages/sign-in-host-cloudflare/, relative \`main\` and \`d1_databases[*].migrations_dir\`
                          paths are resolved against packages/sign-in-host-cloudflare/ into a private 0700/0600
                          temporary config file that is always removed on exit.
  --env <name>            Optional Wrangler environment: staging or production.
  --dry-run               Bundle and validate via \`wrangler deploy --dry-run --outdir <tmp>\` without applying
                          remote D1 migrations, uploading the Worker, or running live smoke.
  --skip-build            Skip \`pnpm build\` before deploying.
  --skip-migrations       Skip \`wrangler d1 migrations apply DB --remote\`.
  --smoke-origin <url>    Optional deployed origin to verify with read-only post-deploy smoke after deploy
                          (skipped during --dry-run).
  --evidence-dir <dir>    Optional output directory for deployed-smoke-report.json when --smoke-origin is set.
  --help                  Show this help text and exit 0.

Guardrails:
  - Refuses if --config does not exist.
  - Refuses deploying wrangler.example.jsonc unless --dry-run is set.
  - Refuses any non-example --config that is Git-tracked inside this public repository (fails closed if git fails).
`;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function stripTrailingCommasOutsideStrings(jsonText: string): string {
	let output = '';
	let inString = false;
	let escaped = false;

	for (let index = 0; index < jsonText.length; index += 1) {
		const character = jsonText[index];
		if (character === undefined) {
			continue;
		}
		if (inString) {
			output += character;
			if (escaped) {
				escaped = false;
				continue;
			}
			if (character === '\\') {
				escaped = true;
				continue;
			}
			if (character === '"') {
				inString = false;
			}
			continue;
		}
		if (character === '"') {
			inString = true;
			output += character;
			continue;
		}
		if (character === ',') {
			let lookahead = index + 1;
			while (
				lookahead < jsonText.length &&
				(jsonText[lookahead] === ' ' ||
					jsonText[lookahead] === '\t' ||
					jsonText[lookahead] === '\n' ||
					jsonText[lookahead] === '\r')
			) {
				lookahead += 1;
			}
			const nextNonSpace = jsonText[lookahead];
			if (nextNonSpace === '}' || nextNonSpace === ']') {
				continue;
			}
		}
		output += character;
	}

	return output;
}

function resolveSectionPaths<T extends z.infer<typeof wranglerEnvSectionSchema>>(
	section: T,
	packageDir: string,
): T {
	const resolvedMain =
		section.main !== undefined && !path.isAbsolute(section.main)
			? path.resolve(packageDir, section.main)
			: section.main;

	const directory = section.assets?.directory;
	const resolvedD1Databases =
		section.d1_databases === undefined
			? undefined
			: section.d1_databases.map((database) => {
					if (database.migrations_dir === undefined || path.isAbsolute(database.migrations_dir)) {
						return database;
					}
					return {
						...database,
						migrations_dir: path.resolve(packageDir, database.migrations_dir),
					};
				});

	return {
		...section,
		...(directory !== undefined && !path.isAbsolute(directory)
			? { assets: { ...section.assets, directory: path.resolve(packageDir, directory) } }
			: {}),
		...(resolvedMain === undefined ? {} : { main: resolvedMain }),
		...(resolvedD1Databases === undefined ? {} : { d1_databases: resolvedD1Databases }),
	};
}

export function resolveExternalWranglerConfig(rawJsonc: string, packageDir: string): string {
	const absPackageDir = path.resolve(packageDir);
	const stripped = stripTrailingCommasOutsideStrings(stripJsonComments(rawJsonc));
	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(stripped);
	} catch (error) {
		throw new Error(`Invalid Wrangler JSONC config: ${errorMessage(error)}`);
	}

	const validated = wranglerConfigSchema.safeParse(parsedJson);
	if (!validated.success) {
		throw new Error(`Invalid Wrangler config structure: ${validated.error.message}`);
	}

	const topResolved = resolveSectionPaths(validated.data, absPackageDir);
	const resolvedEnv =
		topResolved.env === undefined
			? undefined
			: Object.fromEntries(
					Object.entries(topResolved.env).map(([envName, envSection]) => [
						envName,
						resolveSectionPaths(envSection, absPackageDir),
					]),
				);

	const finalConfig = {
		...topResolved,
		...(resolvedEnv === undefined ? {} : { env: resolvedEnv }),
	};

	return `${JSON.stringify(finalConfig, null, '\t')}\n`;
}

export async function prepareEffectiveDeployConfig(options: {
	readonly absConfigPath: string;
	readonly packageDir: string;
}): Promise<PreparedDeployConfig> {
	const absPackageDir = path.resolve(options.packageDir);
	const absConfigPath = path.resolve(options.absConfigPath);
	if (path.dirname(absConfigPath) === absPackageDir) {
		return {
			effectiveConfigPath: absConfigPath,
			tempDir: null,
			cleanup: async (): Promise<void> => {},
		};
	}

	const rawConfig = await readFile(absConfigPath, 'utf8');
	const resolvedJson = resolveExternalWranglerConfig(rawConfig, absPackageDir);
	const tempDir = await mkdtemp(path.join(tmpdir(), 'switchboard-wrangler-config-'));
	await chmod(tempDir, 0o700);
	const effectiveConfigPath = path.join(tempDir, 'wrangler.resolved.json');
	try {
		await writeFile(effectiveConfigPath, resolvedJson, { encoding: 'utf8', mode: 0o600 });
		await chmod(effectiveConfigPath, 0o600);
	} catch (error) {
		await rm(tempDir, { recursive: true, force: true });
		throw error;
	}

	return {
		effectiveConfigPath,
		tempDir,
		cleanup: async (): Promise<void> => {
			await rm(tempDir, { recursive: true, force: true });
		},
	};
}

export function parseDeployCloudflareArgs(argv: readonly string[]): ParsedDeployCloudflareArgs {
	let configPath: string | undefined;
	let env: CloudflareDeployEnv | undefined;
	let dryRun = false;
	let skipBuild = false;
	let skipMigrations = false;
	let smokeOrigin: string | undefined;
	let evidenceDir: string | undefined;

	for (let index = 0; index < argv.length; index += 1) {
		const token = argv[index];
		if (token === '--help' || token === '-h') {
			return { kind: 'help' };
		}
		if (token === '--config') {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith('--')) {
				throw new Error('Missing value for --config');
			}
			configPath = value;
			index += 1;
			continue;
		}
		if (token === '--env') {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith('--')) {
				throw new Error('Missing value for --env');
			}
			if (value !== 'staging' && value !== 'production') {
				throw new Error(`--env must be "staging" or "production" (received "${value}")`);
			}
			env = value;
			index += 1;
			continue;
		}
		if (token === '--dry-run') {
			dryRun = true;
			continue;
		}
		if (token === '--skip-build') {
			skipBuild = true;
			continue;
		}
		if (token === '--skip-migrations') {
			skipMigrations = true;
			continue;
		}
		if (token === '--smoke-origin') {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith('--')) {
				throw new Error('Missing value for --smoke-origin');
			}
			smokeOrigin = normalizeSmokeOrigin(value);
			index += 1;
			continue;
		}
		if (token === '--evidence-dir') {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith('--')) {
				throw new Error('Missing value for --evidence-dir');
			}
			evidenceDir = value;
			index += 1;
			continue;
		}
		throw new Error(`Unknown argument: ${token ?? ''}`);
	}

	if (configPath === undefined) {
		throw new Error('Missing required flag --config <path>');
	}

	return {
		kind: 'run',
		configPath,
		...(env === undefined ? {} : { env }),
		dryRun,
		skipBuild,
		skipMigrations,
		...(smokeOrigin === undefined ? {} : { smokeOrigin }),
		...(evidenceDir === undefined ? {} : { evidenceDir }),
	};
}

function isPathInsideDirectory(targetPath: string, directoryPath: string): boolean {
	const relativePath = path.relative(directoryPath, targetPath);
	return (
		relativePath.length > 0 && !relativePath.startsWith('..') && !path.isAbsolute(relativePath)
	);
}

async function runDefaultGitLsFiles(relativePath: string, repositoryRoot: string): Promise<void> {
	await execFileAsync('git', ['ls-files', '--error-unmatch', '--', relativePath], {
		cwd: repositoryRoot,
	});
}

export async function isGitTrackedConfigPath(
	absPath: string,
	repositoryRoot: string,
	runGitLsFiles: GitLsFilesRunner = runDefaultGitLsFiles,
): Promise<boolean> {
	if (!isPathInsideDirectory(absPath, repositoryRoot)) {
		return false;
	}
	const relativePath = path.relative(repositoryRoot, absPath);
	try {
		await runGitLsFiles(relativePath, repositoryRoot);
		return true;
	} catch (error) {
		const parsedError = gitProcessErrorSchema.safeParse(error);
		if (
			parsedError.success &&
			parsedError.data.code === 1 &&
			(parsedError.data.signal === undefined || parsedError.data.signal === null)
		) {
			return false;
		}
		throw new Error(
			`Failed to verify Git tracking status for ${absPath} (failing closed): ${errorMessage(error)}`,
		);
	}
}

export async function validateDeployConfigPath(
	options: ValidateDeployConfigPathOptions,
): Promise<ValidatedDeployConfig> {
	const cwd = options.cwd ?? process.cwd();
	const repositoryRoot = path.resolve(options.repositoryRoot ?? defaultRepositoryRoot);
	const absConfigPath = path.resolve(cwd, options.configPath);
	const checkExists = options.fileExists ?? existsSync;
	const checkTracked = options.isGitTracked ?? isGitTrackedConfigPath;

	if (!checkExists(absConfigPath)) {
		throw new Error(`Wrangler config does not exist: ${absConfigPath}`);
	}

	const isExampleConfig = path.basename(absConfigPath) === 'wrangler.example.jsonc';
	if (isExampleConfig && !options.dryRun) {
		throw new Error(
			'Refusing to deploy wrangler.example.jsonc without --dry-run; pass a private ops wrangler.jsonc instead.',
		);
	}

	if (!isExampleConfig && isPathInsideDirectory(absConfigPath, repositoryRoot)) {
		const tracked = await checkTracked(absConfigPath, repositoryRoot);
		if (tracked) {
			throw new Error(
				`Refusing to deploy Git-tracked config inside this public repository: ${absConfigPath}. Keep private wrangler.jsonc files outside Git.`,
			);
		}
	}

	return {
		absConfigPath,
		isExampleConfig,
	};
}

export function buildCloudflareDeployPlan(
	options: BuildCloudflareDeployPlanOptions,
): CloudflareDeployPlan {
	const steps: CloudflareDeployCommandStep[] = [];
	const envArgs = options.env === undefined ? [] : ['--env', options.env];

	if (!options.skipBuild) {
		steps.push({
			id: 'build',
			label: 'Build workspace packages',
			command: 'pnpm',
			args: ['build'],
		});
	}

	if (!options.dryRun && !options.skipMigrations) {
		steps.push({
			id: 'd1-migrations',
			label: 'Apply remote D1 migrations',
			command: 'pnpm',
			args: [
				'--filter',
				cloudflarePackageFilter,
				'exec',
				'wrangler',
				'd1',
				'migrations',
				'apply',
				'DB',
				'--remote',
				'--config',
				options.absConfigPath,
				...envArgs,
			],
		});
	}

	const deployArgs: string[] = [
		'--filter',
		cloudflarePackageFilter,
		'exec',
		'wrangler',
		'deploy',
		'--config',
		options.absConfigPath,
		...envArgs,
	];

	if (options.dryRun) {
		if (options.dryRunOutdir === undefined || options.dryRunOutdir.trim().length === 0) {
			throw new Error('dryRunOutdir is required when building a --dry-run deploy plan');
		}
		deployArgs.push('--dry-run', '--outdir', options.dryRunOutdir);
	}

	steps.push({
		id: 'wrangler-deploy',
		label: options.dryRun ? 'Wrangler deploy dry-run' : 'Deploy Cloudflare Worker',
		command: 'pnpm',
		args: deployArgs,
	});

	const normalizedSmokeOrigin =
		!options.dryRun && options.smokeOrigin !== undefined
			? normalizeSmokeOrigin(options.smokeOrigin)
			: null;

	return {
		steps,
		smokeOrigin: normalizedSmokeOrigin,
	};
}

async function runDeployStep(
	step: CloudflareDeployCommandStep,
	repositoryRoot: string,
): Promise<void> {
	process.stdout.write(`\n==> ${step.label}\n$ ${step.command} ${step.args.join(' ')}\n`);
	await new Promise<void>((resolve, reject) => {
		const child = spawn(step.command, [...step.args], {
			cwd: repositoryRoot,
			env: { ...process.env, CI: 'true' },
			stdio: ['ignore', 'inherit', 'inherit'],
		});
		child.once('error', reject);
		child.once('close', (code, signal) => {
			if (code === 0 && signal === null) {
				resolve();
				return;
			}
			reject(
				new Error(
					`${step.label} failed (${signal !== null ? `signal ${signal}` : `exit ${String(code)}`})`,
				),
			);
		});
	});
}

export async function runDeployCli(props: {
	readonly argv: readonly string[];
	readonly repositoryRoot?: string;
	readonly runStep?: (step: CloudflareDeployCommandStep, repositoryRoot: string) => Promise<void>;
	readonly validateConfig?: typeof validateDeployConfigPath;
}): Promise<number> {
	const repositoryRoot = path.resolve(props.repositoryRoot ?? defaultRepositoryRoot);
	const packageDir = path.join(repositoryRoot, cloudflarePackageRelativeDir);
	const executeStep = props.runStep ?? runDeployStep;
	const validateConfig = props.validateConfig ?? validateDeployConfigPath;

	let dryRunOutdir: string | undefined;
	let preparedConfig: PreparedDeployConfig | undefined;

	try {
		const parsed = parseDeployCloudflareArgs(props.argv);
		if (parsed.kind === 'help') {
			process.stdout.write(helpText);
			return 0;
		}

		const validated = await validateConfig({
			configPath: parsed.configPath,
			dryRun: parsed.dryRun,
			repositoryRoot,
		});

		preparedConfig = await prepareEffectiveDeployConfig({
			absConfigPath: validated.absConfigPath,
			packageDir,
		});

		if (parsed.dryRun) {
			dryRunOutdir = await mkdtemp(path.join(tmpdir(), 'switchboard-wrangler-dry-run-'));
			await chmod(dryRunOutdir, 0o700);
		}

		const plan = buildCloudflareDeployPlan({
			absConfigPath: preparedConfig.effectiveConfigPath,
			...(parsed.env === undefined ? {} : { env: parsed.env }),
			dryRun: parsed.dryRun,
			skipBuild: parsed.skipBuild,
			skipMigrations: parsed.skipMigrations,
			...(dryRunOutdir === undefined ? {} : { dryRunOutdir }),
			...(parsed.smokeOrigin === undefined ? {} : { smokeOrigin: parsed.smokeOrigin }),
		});

		await plan.steps.reduce<Promise<void>>(async (previous, step) => {
			await previous;
			await executeStep(step, repositoryRoot);
		}, Promise.resolve());

		if (plan.smokeOrigin !== null) {
			process.stdout.write(`\n==> Post-deploy smoke (${plan.smokeOrigin})\n`);
			const report = await runDeployedSignInSmoke({ origin: plan.smokeOrigin });
			const reportPath = await writeDeployedSmokeReport({
				report,
				...(parsed.evidenceDir === undefined ? {} : { evidenceDir: parsed.evidenceDir }),
			});
			process.stdout.write(formatDeployedSmokeTable(report, reportPath));
			if (report.verdict !== 'PASS') {
				return 1;
			}
		}

		return 0;
	} catch (error) {
		process.stderr.write(`deploy-cloudflare-sign-in error: ${errorMessage(error)}\n`);
		return 1;
	} finally {
		if (preparedConfig !== undefined) {
			await preparedConfig.cleanup();
		}
		if (dryRunOutdir !== undefined) {
			await rm(dryRunOutdir, { recursive: true, force: true });
		}
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	const exitCode = await runDeployCli({ argv: process.argv.slice(2) });
	if (exitCode !== 0) {
		process.exitCode = exitCode;
	}
}
