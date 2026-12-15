import { expect } from 'vitest';
import { z } from 'zod';

import type { startSplitOriginAppRuntime } from '#sign-in-test-support/test-fixtures/split-origin-app-runtime';

/** Exercises native registration freshness and real TLS metadata forwarding before Chromium. */
export async function assertSplitOriginRegistrationTransport(
	runtime: Awaited<ReturnType<typeof startSplitOriginAppRuntime>>,
): Promise<void> {
	const registrationOptions = await runtime.dispatch(
		runtime.authOrigin + '/api/auth/passkey/generate-register-options',
		{
			headers: {
				cookie: `${runtime.cookie.name}=${runtime.cookie.value}`,
				'sec-fetch-site': 'same-origin',
			},
		},
	);
	expect(registrationOptions.status).toBe(403);
	expect(await registrationOptions.json()).toMatchObject({ code: 'SESSION_NOT_FRESH' });
	const freshRegistrationOptions = await runtime.dispatch(
		runtime.authOrigin + '/api/auth/passkey/generate-register-options',
		{
			headers: { cookie: runtime.otherSession.cookie, 'sec-fetch-site': 'same-origin' },
		},
	);
	expect(freshRegistrationOptions.status, await freshRegistrationOptions.clone().text()).toBe(200);
	expect(
		z.object({ rp: z.object({ id: z.string() }) }).parse(await freshRegistrationOptions.json()).rp
			.id,
	).toBe('auth.switchboard.test');
	const registrationOverTls = await runtime.httpsRequest(
		'auth.switchboard.test',
		'/api/auth/passkey/generate-register-options',
		{
			headers: { cookie: runtime.otherSession.cookie, 'sec-fetch-site': 'same-origin' },
		},
	);
	expect(registrationOverTls.status, registrationOverTls.body).toBe(200);
	expect(
		z.object({ rp: z.object({ id: z.string() }) }).parse(JSON.parse(registrationOverTls.body)).rp
			.id,
	).toBe('auth.switchboard.test');
	const sibling = await runtime.httpsRequest('auth.switchboard.test', '/__split-origin/sibling');
	expect(sibling.status).toBe(200);
	expect(sibling.body).toContain('Sibling-origin request fixture');
	for (const [hostname, origin, site] of [
		['auth.switchboard.test', runtime.authOrigin, 'same-origin'],
		['app.switchboard.test', runtime.authOrigin, 'same-site'],
	] as const) {
		const received = await runtime.httpsRequest(hostname, '/__split-origin/headers', {
			headers: { origin, 'sec-fetch-site': site, 'sec-fetch-mode': 'cors' },
		});
		expect(received.status).toBe(200);
		expect(JSON.parse(received.body)).toEqual({ origin, site, mode: 'cors' });
	}
	for (const [origin, site, status] of [
		[runtime.appOrigin, 'same-origin', 401],
		[runtime.authOrigin, 'same-site', 403],
	] as const) {
		const mutation = await runtime.httpsRequest('app.switchboard.test', '/api/ui/compose', {
			method: 'POST',
			headers: { origin, 'sec-fetch-site': site, 'content-type': 'application/json' },
			body: '{}',
		});
		expect(mutation.status).toBe(status);
	}
}
