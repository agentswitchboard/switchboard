import type { Page } from 'playwright';
import { expect } from 'vitest';

import type { startSplitOriginAppRuntime } from '#sign-in-test-support/test-fixtures/split-origin-app-runtime';

export async function confirmFreshSigningKeyStepUp(
	page: Page,
	runtime: Awaited<ReturnType<typeof startSplitOriginAppRuntime>>,
): Promise<void> {
	await runtime.confirmFactor('app');
	const returnTo = '/organization-admin?tab=signing-keys';
	const url = new URL('/auth/step-up', runtime.appOrigin);
	url.search = new URLSearchParams({
		acr_values: 'urn:switchboard:2fa:passkey',
		fresh: '1',
		returnTo,
	}).toString();
	await page.goto(url.href);
	await page.waitForURL(
		(location) => location.origin === runtime.authOrigin && location.pathname === '/owner-ready',
	);
	const authorization = new URL(new URL(page.url()).searchParams.get('authorize') ?? '');
	expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
		max_age: '60',
		min_auth_time: String(Math.floor(runtime.now() / 1000)),
		acr_values: 'urn:switchboard:2fa:passkey',
	});
	const button = page.getByRole('button', { name: 'Confirm with passkey', exact: true });
	await button.waitFor();
	expect(
		await page.locator('[data-sb-step-up-switch], #step-up-app, #step-up-recovery').count(),
	).toBe(0);
	const [callback] = await Promise.all([
		page.waitForResponse((response) =>
			response.url().startsWith(runtime.appOrigin + '/auth/callback?'),
		),
		button.click(),
	]);
	expect(callback.status()).toBe(303);
	await page.waitForURL(runtime.appOrigin + returnTo);
	await page.getByRole('tab', { name: 'Signing keys', selected: true }).waitFor();
	await page.getByText('Signing keys are unavailable. Refresh to try again.').waitFor();
	expect(
		runtime.central.calls
			.filter((call) => call.call === 'organizationTicketSigningKeys')
			.map((call) => call.body),
	).toEqual([{ operation: 'list' }]);
}
