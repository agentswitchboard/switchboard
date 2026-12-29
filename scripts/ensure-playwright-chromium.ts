import { execFileSync } from 'node:child_process';

interface ChromiumSetup {
	readonly smokeLaunch: () => Promise<void>;
	readonly runInstall: () => void;
	readonly logger: (message: string) => void;
}

export async function ensurePlaywrightChromium(
	cacheHit: string | undefined,
	setup: ChromiumSetup,
): Promise<void> {
	const { smokeLaunch, runInstall, logger } = setup;
	if (cacheHit === 'true') {
		try {
			await smokeLaunch();
			logger(
				'Playwright Chromium cache hit verified via headless launch smoke; skipping apt install.',
			);
			return;
		} catch {
			logger('Cached Chromium launch failed. Installing Chromium and system dependencies.');
		}
	} else {
		logger('Playwright Chromium cache miss. Installing Chromium and system dependencies.');
	}
	runInstall();
	await smokeLaunch();
}

async function launchChromium(): Promise<void> {
	// Playwright resolves PLAYWRIGHT_BROWSERS_PATH when its module loads.
	const { chromium } = await import('playwright');
	const browser = await chromium.launch({ headless: true });
	await browser.close();
}

function installChromium(): void {
	execFileSync(
		'pnpm',
		[
			'--filter',
			'./packages/sign-in-test-support',
			'exec',
			'playwright',
			'install',
			'--with-deps',
			'--only-shell',
			'chromium',
		],
		{ stdio: 'inherit' },
	);
}

if (import.meta.main) {
	try {
		await ensurePlaywrightChromium(process.env.PLAYWRIGHT_CACHE_HIT, {
			smokeLaunch: launchChromium,
			runInstall: installChromium,
			logger: (message): void => {
				process.stdout.write(`${message}\n`);
			},
		});
	} catch {
		process.stderr.write('Playwright Chromium installation or post-install launch failed.\n');
		process.exitCode = 1;
	}
}
