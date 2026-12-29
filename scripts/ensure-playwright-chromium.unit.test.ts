import { type Mock, describe, expect, it, vi } from 'vitest';

import { ensurePlaywrightChromium } from './ensure-playwright-chromium.js';

function chromiumFixture(): {
	readonly actions: string[];
	readonly logger: Mock<(message: string) => void>;
	readonly runInstall: Mock<() => void>;
	readonly smokeLaunch: Mock<() => Promise<void>>;
} {
	const actions: string[] = [];
	const logger = vi.fn<(message: string) => void>();
	const runInstall = vi.fn((): void => {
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
		await ensurePlaywrightChromium('true', fixture);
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
			expect(fixture.logger).toHaveBeenCalledWith(expect.stringContaining('miss'));
		},
	);

	it('repairs a failed cache launch once without logging raw browser diagnostics', async () => {
		const fixture = chromiumFixture();
		fixture.smokeLaunch.mockImplementationOnce(async (): Promise<void> => {
			fixture.actions.push('broken launch');
			throw new Error('private browser diagnostics');
		});
		await ensurePlaywrightChromium('true', fixture);
		expect(fixture.actions).toEqual(['broken launch', 'install', 'launch']);
		expect(fixture.logger).toHaveBeenCalledWith(expect.stringContaining('failed'));
		expect(fixture.logger.mock.calls.flat().join(' ')).not.toContain('private browser diagnostics');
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
