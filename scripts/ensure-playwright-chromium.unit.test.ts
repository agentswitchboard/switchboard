import { type Mock, describe, expect, it, vi } from 'vitest';

import {
	buildInstallArgs,
	ensurePlaywrightChromium,
	formatSanitizedReason,
	runChromiumSetup,
} from './ensure-playwright-chromium.js';

function chromiumFixture(): {
	readonly actions: string[];
	readonly logger: Mock<(message: string) => void>;
	readonly runInstall: Mock<(force: boolean) => void>;
	readonly smokeLaunch: Mock<() => Promise<void>>;
} {
	const actions: string[] = [];
	const logger = vi.fn<(message: string) => void>();
	const runInstall = vi.fn((_force: boolean): void => {
		actions.push('install');
	});
	const smokeLaunch = vi.fn(async (): Promise<void> => {
		actions.push('launch');
	});
	return { actions, logger, runInstall, smokeLaunch };
}

describe('Playwright Chromium setup', () => {
	it('verifies an exact cache hit without running the installer', async () => {
		const fixture = chromiumFixture();
		const stderr = vi.fn();
		expect(await runChromiumSetup('true', fixture, stderr)).toBe(0);
		expect(stderr).not.toHaveBeenCalled();
		expect(fixture.actions).toEqual(['launch']);
		expect(fixture.logger).toHaveBeenCalledWith(
			'Playwright Chromium cache hit verified via headless launch smoke; skipping apt install.',
		);
	});

	it.each(['false', '', undefined, 'TRUE'])(
		'installs before launching on cache miss %s',
		async (hit) => {
			const fixture = chromiumFixture();
			await ensurePlaywrightChromium(hit, fixture);
			expect(fixture.actions).toEqual(['install', 'launch']);
			expect(fixture.runInstall).toHaveBeenCalledWith(false);
			expect(fixture.logger).toHaveBeenCalledWith(expect.stringContaining('miss'));
		},
	);

	it('repairs a failed cache launch once without logging raw browser diagnostics', async () => {
		const fixture = chromiumFixture();
		fixture.smokeLaunch.mockImplementationOnce(async (): Promise<void> => {
			fixture.actions.push('broken launch');
			throw new Error(
				"browserType.launch: Executable doesn't exist at /cache/chrome\nprivate browser diagnostics",
			);
		});
		await ensurePlaywrightChromium('true', fixture);
		expect(fixture.actions).toEqual(['broken launch', 'install', 'launch']);
		expect(fixture.runInstall).toHaveBeenCalledWith(true);
		expect(fixture.logger).toHaveBeenCalledWith(
			expect.stringContaining("Executable doesn't exist"),
		);
		expect(fixture.logger.mock.calls.flat().join(' ')).not.toContain('/cache/chrome');
		expect(fixture.logger.mock.calls.flat().join(' ')).not.toContain('private browser diagnostics');
	});

	it('forces a new download only on repair, even if an install marker remains', () => {
		const command = [
			'--filter',
			'./packages/sign-in-test-support',
			'exec',
			'playwright',
			'install',
		];
		const options = ['--with-deps', '--only-shell', 'chromium'];
		expect(buildInstallArgs(true)).toEqual([...command, '--force', ...options]);
		expect(buildInstallArgs(false)).toEqual([...command, ...options]);
	});

	it('retains the launch cause without ANSI, paths, environment values or long browser logs', () => {
		const error = new Error(
			'\u001b[31merror while\n loading shared libraries\u001b[0m: /cache/lib.so ' +
				'KEY=private-value\nBearer private-token\n' +
				'x'.repeat(500),
		);
		expect(formatSanitizedReason(error)).toBe('error while loading shared libraries');
		expect(formatSanitizedReason(new Error('KEY=private-value'))).not.toContain('private-value');
	});

	it('reports the sanitized installer failure and a nonzero exit code', async () => {
		const fixture = chromiumFixture();
		fixture.runInstall.mockImplementation((): never => {
			throw Object.assign(new Error('spawnSync pnpm\nKEY=private-value'), {
				code: 'ENOENT',
			});
		});
		const stderr = vi.fn();
		expect(await runChromiumSetup('false', fixture, stderr)).toBe(1);
		expect(stderr).toHaveBeenCalledWith(expect.stringContaining('ENOENT'));
		expect(stderr.mock.calls.flat().join(' ')).not.toContain('private-value');
	});

	it('keeps the installer exit status without echoing the failed command', () => {
		const error = Object.assign(new Error('Command failed: installer --token=private-value'), {
			status: 2,
		});
		expect(formatSanitizedReason(error)).toBe('Installer exited with status 2');
	});

	it('reports a sanitized fatal launch cause if the reinstalled browser still fails', async () => {
		const fixture = chromiumFixture();
		fixture.smokeLaunch.mockRejectedValue(
			new Error('Failed to launch the browser process.\n/cache/chrome --token=private-value'),
		);
		const stderr = vi.fn();
		expect(await runChromiumSetup('true', fixture, stderr)).toBe(1);
		expect(stderr).toHaveBeenCalledWith(
			expect.stringContaining('Failed to launch the browser process'),
		);
		expect(stderr.mock.calls.flat().join(' ')).not.toMatch(/private-value|\/cache/u);
		expect(fixture.runInstall).toHaveBeenCalledTimes(1);
	});

	it('fails without launching when installation fails', async () => {
		const fixture = chromiumFixture();
		fixture.runInstall.mockImplementation((): never => {
			throw new Error('install failed');
		});
		await expect(ensurePlaywrightChromium('false', fixture)).rejects.toThrow('install failed');
		expect(fixture.smokeLaunch).not.toHaveBeenCalled();
	});

	it.each(['true', 'false'])(
		'propagates failure after a single installation on hit=%s',
		async (hit) => {
			const fixture = chromiumFixture();
			fixture.smokeLaunch.mockRejectedValue(new Error('launch failed'));
			await expect(ensurePlaywrightChromium(hit, fixture)).rejects.toThrow('launch failed');
			expect(fixture.runInstall).toHaveBeenCalledTimes(1);
			expect(fixture.smokeLaunch).toHaveBeenCalledTimes(hit === 'true' ? 2 : 1);
		},
	);
});
