import { expect, it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { observeNativeFactorBrowser } from '#sign-in-test-support/test-fixtures/native-browser-scenario';
import {
	observeNativePasskeyBrowser,
	passkeyCliCancellationReason,
} from '#sign-in-test-support/test-fixtures/native-passkey-browser-scenario';
import {
	launchProofBrowser,
	runProofBrowserScenario,
} from '#sign-in-test-support/test-fixtures/playwright-browser';

const hosts = ['node', 'cloudflare'] as const;
const passkeyCases = [
	'journey',
	'no-user-verification',
	'cli-login',
	'script-failure',
	'turnstile-off',
] as const;
useControlledSignInClock();

it.each(hosts)('F native Better Auth factor and owner pages on %s', async (host): Promise<void> => {
	await runProofBrowserScenario((signal) => observeNativeFactorBrowser(host, signal));
});

it.each(hosts)(
	'Chrome reaches the controlled provider without loading Turnstile on %s',
	async (host): Promise<void> => {
		await runProofBrowserScenario(async (signal): Promise<void> => {
			const harness = await startLocalAuthHarness({
				host,
				turnstile: { kind: 'disabled-for-staging' },
				turnstileSecret: 'missing',
			});
			try {
				const browser = await launchProofBrowser({
					evidence: `turnstile-off-${host}`,
					origin: harness.issuer,
					scenarioSignal: signal,
				});
				try {
					const challengeRequests: string[] = [];
					await browser.page.route('https://challenges.cloudflare.com/**', async (route) => {
						challengeRequests.push(route.request().url());
						await route.abort();
					});
					await browser.page.route('https://accounts.google.com/**', async (route) => {
						const authorization = new URL(route.request().url());
						const callback = harness.providerCallback(
							'google',
							authorization,
							'owner@example.invalid',
							true,
						);
						expect(callback.origin).toBe(harness.issuer);
						await route.fulfill({ status: 200, body: 'Controlled provider sign-in' });
					});

					await browser.navigate(new URL('/sign-in', harness.issuer).toString());
					await browser.page.getByRole('button', { name: 'Continue with Google' }).waitFor();
					expect(
						await browser.page
							.locator('#sign-in-turnstile-script, #sign-in-captcha, #sign-in-passkey-captcha')
							.count(),
					).toBe(0);
					const socialRequest = browser.page.waitForRequest(
						(request) =>
							request.method() === 'POST' &&
							new URL(request.url()).pathname === '/api/auth/sign-in/social',
					);
					void socialRequest.catch(() => undefined);
					await browser.afterNavigation('/o/oauth2/v2/auth', () =>
						browser.click('button', 'Continue with Google'),
					);
					expect(await (await socialRequest).headerValue('x-captcha-response')).toBeNull();
					expect(await browser.page.locator('body').innerText()).toContain(
						'Controlled provider sign-in',
					);
					expect(challengeRequests).toEqual([]);
				} finally {
					await browser.close();
				}
			} finally {
				await harness.close();
			}
		});
	},
);

it.each(hosts.flatMap((host) => passkeyCases.map((scenario) => [scenario, host] as const)))(
	'passkey %s on %s',
	async (scenario, host): Promise<void> => {
		await runProofBrowserScenario((signal) => observeNativePasskeyBrowser(host, scenario, signal));
	},
);

it.each(hosts)(
	'passkey CLI cancellation closes the owning scenario on %s',
	async (host): Promise<void> => {
		await expect(
			runProofBrowserScenario((signal) =>
				observeNativePasskeyBrowser(host, 'cli-login', signal, true),
			),
		).rejects.toThrow(passkeyCliCancellationReason);
	},
);
