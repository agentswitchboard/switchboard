/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

interface ChromiumSetup {
	readonly smokeLaunch: () => Promise<void>;
	readonly runInstall: (force: boolean) => void;
	readonly logger: (message: string) => void;
}

// Playwright errors can include the entire command line and browser logs. Emit
// only known causes, never the surrounding paths, arguments or environment.
const setupCauses = [
	"Executable doesn't exist",
	'Host system is missing dependencies',
	'error while loading shared libraries',
	'Library not loaded',
	'Exec format error',
	'Permission denied',
	'No such file or directory',
	'No space left on device',
	'Cannot allocate memory',
	'ENOENT',
	'EACCES',
	'ENOEXEC',
	'ENOSPC',
	'ENOMEM',
	'ETIMEDOUT',
	'SIGSEGV',
	'SIGKILL',
	'Failed to launch the browser process',
	'Target page, context or browser has been closed',
	'Failed to launch',
	'Timeout',
] as const;

export function formatSanitizedReason(error: unknown): string {
	if (
		error instanceof Error &&
		'status' in error &&
		typeof error.status === 'number' &&
		Number.isInteger(error.status)
	) {
		return `Installer exited with status ${error.status}`;
	}
	const code = error instanceof Error && 'code' in error ? error.code : undefined;
	const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
	const normalized = stripVTControlCharacters(message).replace(/\s+/gu, ' ').toLowerCase();
	return (
		setupCauses.find((cause) => code === cause || normalized.includes(cause.toLowerCase())) ??
		'Unrecognized Chromium setup error'
	);
}

export async function ensurePlaywrightChromium(
	cacheHit: string | undefined,
	setup: ChromiumSetup,
): Promise<void> {
	const { smokeLaunch, runInstall, logger } = setup;
	if (cacheHit === 'true') {
		try {
			await smokeLaunch();
		} catch (error) {
			logger(
				`Cached Chromium launch failed (${formatSanitizedReason(error)}). Reinstalling Chromium and system dependencies.`,
			);
			runInstall(true);
			return smokeLaunch();
		}
		logger(
			'Playwright Chromium cache hit verified via headless launch smoke; skipping apt install.',
		);
		return;
	}
	logger('Playwright Chromium cache miss. Installing Chromium and system dependencies.');
	runInstall(false);
	await smokeLaunch();
}

async function launchChromium(): Promise<void> {
	// Playwright resolves PLAYWRIGHT_BROWSERS_PATH when its module loads.
	const { chromium } = await import('playwright');
	const browser = await chromium.launch({ headless: true });
	await browser.close();
}

export function buildInstallArgs(force: boolean): string[] {
	return [
		'--filter',
		'./packages/sign-in-test-support',
		'exec',
		'playwright',
		'install',
		...(force ? ['--force'] : []),
		'--with-deps',
		'--only-shell',
		'chromium',
	];
}

function installChromium(force: boolean): void {
	execFileSync('pnpm', buildInstallArgs(force), { stdio: 'inherit' });
}

export async function runChromiumSetup(
	cacheHit: string | undefined,
	setup: ChromiumSetup,
	reportFailure: (message: string) => void,
): Promise<0 | 1> {
	try {
		await ensurePlaywrightChromium(cacheHit, setup);
		return 0;
	} catch (error) {
		reportFailure(
			`Playwright Chromium installation or post-install launch failed (${formatSanitizedReason(error)}).`,
		);
		return 1;
	}
}

if (import.meta.main) {
	process.exitCode = await runChromiumSetup(
		process.env.PLAYWRIGHT_CACHE_HIT,
		{
			smokeLaunch: launchChromium,
			runInstall: installChromium,
			logger: (message): void => {
				process.stdout.write(`${message}\n`);
			},
		},
		(message): void => {
			process.stderr.write(`${message}\n`);
		},
	);
}
