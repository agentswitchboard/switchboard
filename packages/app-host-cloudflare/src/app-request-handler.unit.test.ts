import { expect, it, vi } from 'vitest';

import { createAppRequestHandler } from '#app-host-cloudflare/index';
import {
	appSessionCookieName,
	encodeCookieBytes,
	sealAppSession,
} from '#app-host-cloudflare/session-cookie';
import type { AppWorkerBindings } from '#app-host-cloudflare/worker-configuration';

const now = 2_208_988_800_000;
const appOrigin = 'https://app.example.invalid';
const authOrigin = 'https://auth.example.invalid';
const keys = [{ keyId: 'primary', key: encodeCookieBytes(new Uint8Array(32).fill(1)) }];
function fixture(): {
	readonly bindings: AppWorkerBindings;
	readonly calls: ReturnType<typeof vi.fn>;
} {
	const calls = vi.fn();
	const refusal = (): {
		readonly ok: false;
		readonly refusal: { readonly kind: 'session-revoked' };
	} => {
		calls();
		return { ok: false, refusal: { kind: 'session-revoked' } };
	};
	const fetch = async (): Promise<Response> => {
		calls();
		return new Response(null, { status: 503 });
	};
	return {
		calls,
		bindings: {
			APP_CONFIGURATION: JSON.stringify({
				appOrigin,
				authOrigin,
				clientId: 'app-web',
				centralWebSocketOrigin: 'wss://central.example.invalid',
			}),
			APP_SESSION_KEYS: JSON.stringify(keys),
			APP_OAUTH_CLIENT_SECRET: 'synthetic-client-secret-'.repeat(2),
			AUTH_HTTP: { fetch },
			AUTH_JWKS: { fetch },
			COMPOSER_PROXY: { fetch },
			COMPOSER_REQUESTS: {
				limit: async () => {
					calls();
					return { success: true };
				},
			},
			AUTH_BFF: {
				verifySession: async () => refusal(),
				readSignedInRouteContext: async () => refusal(),
				mintPersonLinkWebToken: async () => refusal(),
				executeOrganizationAction: async () => refusal(),
				revokeSession: async () => refusal(),
			},
		},
	};
}

it('refuses every mutation before cookies, private bindings or composer when sibling, originless, cross-site or bearer-authenticated', async () => {
	const { bindings, calls } = fixture();
	const handler = createAppRequestHandler(bindings, { crypto, now: () => now });
	for (const pathname of [
		'/ws/web-token',
		'/api/ui/compose',
		'/api/auth/organization/invite-member',
		'/auth/sign-out',
	]) {
		for (const headers of [
			{ origin: authOrigin, 'sec-fetch-site': 'same-site' },
			{ 'sec-fetch-site': 'same-origin' },
			{ origin: appOrigin, 'sec-fetch-site': 'cross-site' },
			{ origin: appOrigin, 'sec-fetch-site': 'same-origin', authorization: 'Bearer synthetic' },
		]) {
			const response = await handler(
				new Request(appOrigin + pathname, { method: 'POST', headers, body: '{' }),
			);
			expect(response.status).toBe(403);
			expect(response.headers.has('set-cookie')).toBe(false);
		}
	}
	expect(calls).not.toHaveBeenCalled();
});

it('checks the canonical live session before compose so a still-valid encrypted cookie cannot retain revoked composer access', async () => {
	const { bindings, calls } = fixture();
	const sealed = await sealAppSession(
		{
			sub: '019f0000-0000-7000-8000-00000000d240',
			sid: '019f0000-0000-7000-8000-00000000d241',
			issuedAt: now,
			authSessionExpiresAtMs: now + 120_000,
		},
		{ keys, appOrigin, crypto },
	);
	const handler = createAppRequestHandler(bindings, { crypto, now: () => now });
	const response = await handler(
		new Request(appOrigin + '/api/ui/compose', {
			method: 'POST',
			headers: {
				origin: appOrigin,
				'sec-fetch-site': 'same-origin',
				cookie: `${appSessionCookieName}=${sealed.value}`,
			},
			body: '{}',
		}),
	);
	expect(response.status).toBe(401);
	expect(calls).toHaveBeenCalledTimes(1);
});

it('refuses malformed authenticated mutation bodies as invalid requests before invoking a private operation', async () => {
	const { bindings, calls } = fixture();
	const sealed = await sealAppSession(
		{
			sub: '019f0000-0000-7000-8000-00000000d240',
			sid: '019f0000-0000-7000-8000-00000000d241',
			issuedAt: now,
			authSessionExpiresAtMs: now + 120_000,
		},
		{ keys, appOrigin, crypto },
	);
	const handler = createAppRequestHandler(bindings, { crypto, now: () => now });
	for (const pathname of [
		'/ws/web-token',
		'/api/auth/organization/invite-member',
		'/api/fleet/organizations/not-a-uuid/ws/web-token',
	]) {
		const response = await handler(
			new Request(appOrigin + pathname, {
				method: 'POST',
				headers: {
					origin: appOrigin,
					'sec-fetch-site': 'same-origin',
					cookie: `${appSessionCookieName}=${sealed.value}`,
					'content-type': 'application/json',
				},
				body: '{',
			}),
		);
		expect(response.status).toBe(400);
	}
	expect(calls).not.toHaveBeenCalled();
});
