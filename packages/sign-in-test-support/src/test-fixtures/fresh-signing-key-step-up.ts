import type { Page } from 'playwright';
import { expect } from 'vitest';
import { z } from 'zod';

import type { startSplitOriginAppRuntime } from '#sign-in-test-support/test-fixtures/split-origin-app-runtime';

export async function confirmFreshSigningKeyStepUp(
	page: Page,
	runtime: Awaited<ReturnType<typeof startSplitOriginAppRuntime>>,
): Promise<void> {
	await runtime.confirmFactor('app');
	const returnTo = '/people';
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
	await page.getByRole('table', { name: 'Members' }).waitFor();

	const signingRequests = (): readonly unknown[] =>
		runtime.central.calls
			.filter((call) => call.call === 'organizationTicketSigningKeys')
			.map((call) => call.body);

	// /auth/step-up above checks the passkey-only fresh=1 OAuth callback.
	// Start the in-place auth./me?tab=signing-keys journey on a fresh document.
	// Leaving People first ends its link, so the counters see only Security's.
	await page.goto('about:blank');
	let mints = 0;
	let sockets = 0;
	let stepUps = 0;
	let documents = 0;
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname;
		if (request.method() === 'POST' && path.endsWith('/ws/web-token')) mints++;
		if (path === '/auth/step-up') stepUps++;
		if (request.isNavigationRequest()) documents++;
	});
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).origin === runtime.centralOrigin) sockets++;
	});
	await runtime.demote('member');
	await page.goto(runtime.authOrigin + '/me?tab=signing-keys');
	await page.waitForURL(runtime.authOrigin + '/me');
	await page.getByRole('button', { name: 'Add passkey', exact: true }).waitFor();
	expect(await page.getByRole('tab', { name: 'Organization keys' }).count()).toBe(0);
	// Each document opens one link, for its count of waiting approvals.
	await expect.poll(() => ({ mints, sockets })).toEqual({ mints: 1, sockets: 1 });
	await runtime.demote('owner');
	await page.goto(runtime.authOrigin + '/me');
	await page.getByRole('tab', { name: 'Personal', selected: true }).waitFor();
	await page.getByRole('button', { name: 'Add passkey', exact: true }).waitFor();
	await expect.poll(() => ({ mints, sockets })).toEqual({ mints: 2, sockets: 2 });
	documents = 0;
	const sameWindow = await page.evaluateHandle(() => window);
	await page.getByRole('tab', { name: 'Organization keys' }).click();
	await page.waitForURL(runtime.authOrigin + '/me?tab=signing-keys');
	const create = page.getByRole('button', { name: 'Create first key' });
	await create.waitFor();
	// Organization keys reads over the link already open.
	expect({ mints, sockets }).toEqual({ mints: 2, sockets: 2 });
	const getCount = await page.evaluateHandle(() => {
		let count = 0;
		const original = navigator.credentials.get.bind(navigator.credentials);
		navigator.credentials.get = (options) => {
			if (options?.publicKey) count++;
			return original(options);
		};
		return () => count;
	});
	const confirmation = page.waitForResponse(
		(response) => new URL(response.url()).pathname === '/api/auth/passkey/confirm',
	);
	void confirmation.catch(() => undefined);
	await create.click();
	expect((await confirmation).status()).toBe(200);
	await page.getByText('Setup in progress · Step 2 of 3').waitFor();
	expect(await getCount.evaluate((count) => count())).toBe(1);
	expect(await sameWindow.evaluate((original) => original === window)).toBe(true);
	expect({ stepUps, documents }).toEqual({ stepUps: 0, documents: 0 });
	const calls = signingRequests();
	const stage = z
		.strictObject({ operation: z.literal('stage'), operationId: z.uuidv7() })
		.parse(calls[1]);
	expect(calls).toEqual([{ operation: 'list' }, stage, { operation: 'list' }]);
	await getCount.dispose();
	await sameWindow.dispose();
}
