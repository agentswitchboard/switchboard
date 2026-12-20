import { organizationIdSchema } from '@agent-collaboration/sign-in-core';
import type { AuthBffRefusal, AuthBffService } from '@agent-collaboration/sign-in-core/better-auth';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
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
function fixture(overrides: Partial<AuthBffService> = {}): {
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
				postLogoutRedirectPath: '/signed-out',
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
				...overrides,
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

it('refuses DPoP on compose before checking the live app session', async () => {
	const { bindings, calls } = fixture();
	const response = await createAppRequestHandler(bindings, { crypto, now: () => now })(
		new Request(appOrigin + '/api/ui/compose', {
			method: 'POST',
			headers: {
				origin: appOrigin,
				'sec-fetch-site': 'same-origin',
				cookie: await validCookie(),
				dpop: 'synthetic',
			},
		}),
	);
	expect(response.status).toBe(403);
	expect(await response.json()).toMatchObject({ error: 'origin-refused' });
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

async function validCookie(): Promise<string> {
	const sealed = await sealAppSession(
		{
			sub: '019f0000-0000-7000-8000-00000000d240',
			sid: '019f0000-0000-7000-8000-00000000d241',
			issuedAt: now,
			authSessionExpiresAtMs: now + 120_000,
		},
		{ keys, appOrigin, crypto },
	);
	return `${appSessionCookieName}=${sealed.value}`;
}
function verifiedAccount(): Awaited<ReturnType<AuthBffService['verifySession']>> {
	const choice = {
		organizationId: organizationIdSchema.parse('019f0000-0000-7000-8000-00000000d242'),
		organizationName: 'Synthetic organization',
		role: 'owner' as const,
	};
	return {
		ok: true,
		account: {
			userId: '019f0000-0000-7000-8000-00000000d240',
			email: 'synthetic@example.invalid',
			choices: [choice],
			activeOrganization: choice,
			factorPage: 'confirmed',
		},
		activeOrganizationId: choice.organizationId,
		authSessionExpiresAtMs: now + 120_000,
	};
}

for (const stage of ['verifySession', 'readSignedInRouteContext'] as const) {
	it.each(['session-revoked', 'session-expired', 'not-member'] as const)(
		`recovers document load when ${stage} returns %s`,
		async (kind) => {
			const refusal: AuthBffRefusal = { kind };
			const { bindings } = fixture({
				verifySession: async () =>
					stage === 'verifySession' ? { ok: false, refusal } : verifiedAccount(),
				readSignedInRouteContext: async () => ({ ok: false, refusal }),
			});
			const response = await createAppRequestHandler(bindings, { crypto, now: () => now })(
				new Request(appOrigin + '/approvals', { headers: { cookie: await validCookie() } }),
			);
			expect(response.status).toBe(303);
			expect(response.headers.get('location')).toBe(
				kind === 'not-member' ? authOrigin + '/owner-ready' : '/auth/login?returnTo=%2Fapprovals',
			);
			if (kind !== 'not-member')
				expect(response.headers.get('set-cookie')).toContain(
					'__Host-sb_app_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0',
				);
		},
	);
}

for (const json of [true, false]) {
	it.each(['session-revoked', 'session-expired'] as const)(
		`signs out idempotently for %s with JSON=${String(json)}`,
		async (kind) => {
			const { bindings } = fixture({
				revokeSession: async () => ({ ok: false, refusal: { kind } }),
			});
			const response = await createAppRequestHandler(bindings, { crypto, now: () => now })(
				new Request(appOrigin + '/auth/sign-out', {
					method: 'POST',
					headers: {
						cookie: await validCookie(),
						origin: appOrigin,
						'sec-fetch-site': 'same-origin',
						accept: json ? 'application/json' : 'text/html',
					},
				}),
			);
			expect(response.status).toBe(json ? 200 : 303);
			expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
			if (json) expect(await response.json()).toEqual({ endSessionUrl: '/signed-out' });
			else expect(response.headers.get('location')).toBe('/signed-out');
		},
	);
}

it.each(['/favicon.ico', '/robots.txt', '/unknown-static.png', '/unknown'])(
	'rejects non-SPA document %s locally without private calls',
	async (path) => {
		const { bindings, calls } = fixture();
		const handler = createAppRequestHandler(bindings, { crypto, now: () => now });
		for (const cookie of [await validCookie(), '']) {
			const response = await handler(new Request(appOrigin + path, { headers: { cookie } }));
			expect(response.status).toBe(404);
			expect(response.headers.get('cache-control')).toBe('no-store');
		}
		expect(calls).not.toHaveBeenCalled();
	},
);

it('memoizes only parsed config by all three raw strings and retains current service bindings', async () => {
	const { bindings } = fixture();
	const configured = {
		...bindings,
		APP_CONFIGURATION: JSON.stringify({
			appOrigin,
			authOrigin,
			clientId: 'cache-proof',
			centralWebSocketOrigin: 'wss://central.example.invalid',
		}),
	};
	const parser = vi.spyOn(JSON, 'parse');
	try {
		createAppRequestHandler(configured, { crypto, now: () => now });
		expect(parser).toHaveBeenCalledTimes(2);
		createAppRequestHandler({ ...configured }, { crypto, now: () => now });
		expect(parser).toHaveBeenCalledTimes(2);
		const rotated = {
			...configured,
			APP_SESSION_KEYS: JSON.stringify([
				{ keyId: 'rotated', key: encodeCookieBytes(new Uint8Array(32).fill(2)) },
			]),
		};
		createAppRequestHandler(rotated, { crypto, now: () => now });
		expect(parser).toHaveBeenCalledTimes(4);
		const newSecret = {
			...rotated,
			APP_OAUTH_CLIENT_SECRET: 'synthetic-rotated-secret-'.repeat(2),
		};
		createAppRequestHandler(newSecret, { crypto, now: () => now });
		expect(parser).toHaveBeenCalledTimes(6);
		createAppRequestHandler(
			{
				...newSecret,
				APP_CONFIGURATION: configured.APP_CONFIGURATION.replace('cache-proof', 'cache-proof-next'),
			},
			{ crypto, now: () => now },
		);
		expect(parser).toHaveBeenCalledTimes(8);
	} finally {
		parser.mockRestore();
	}
	const fresh = fixture();
	const changed = fixture();
	createAppRequestHandler(fresh.bindings, { crypto, now: () => now });
	await createAppRequestHandler(changed.bindings, { crypto, now: () => now })(
		new Request(appOrigin + '/approvals', { headers: { cookie: await validCookie() } }),
	);
	expect(fresh.calls).not.toHaveBeenCalled();
	expect(changed.calls).toHaveBeenCalledTimes(1);
});

const signingPair = generateKeyPair('ML-DSA-65');
const passkeyAcr = 'urn:switchboard:2fa:passkey';
it.each([
	'login?fresh=1&acr_values=' + passkeyAcr,
	'step-up?fresh=1',
	'step-up?fresh=1&acr_values=urn:switchboard:2fa:any',
	'step-up?fresh=1&acr_values=' + passkeyAcr + '&max_age=60',
	'step-up?fresh=0&acr_values=' + passkeyAcr,
	'step-up?fresh=1&fresh=1&acr_values=' + passkeyAcr,
])('refuses invalid fresh transaction %s', async (path) => {
	const handler = createAppRequestHandler(fixture().bindings, { crypto, now: () => now });
	expect((await handler(new Request(appOrigin + '/auth/' + path))).status).toBe(400);
});
it.each([
	[-1, 0, 'passkey', 401],
	[0, 0, 'passkey', 303],
	[0, 60, 'passkey', 303],
	[0, 61, 'passkey', 401],
	[1, 0, 'passkey', 401],
	[0, 0, 'totp', 401],
	[0, 0, 'backup-code', 401],
] as const)(
	'enforces fresh callback with offset %i and elapsed %i seconds for %s',
	async (offset, elapsed, method, status) => {
		const { bindings } = fixture({ verifySession: async () => verifiedAccount() });
		const { privateKey, publicKey } = await signingPair;
		const start = now / 1000;
		const token = await new SignJWT({
			client_id: 'app-web',
			azp: 'app-web',
			sub: '019f0000-0000-7000-8000-00000000d240',
			sid: '019f0000-0000-7000-8000-00000000d241',
			second_factor_at: start + offset,
			second_factor_method: method,
		})
			.setProtectedHeader({
				alg: 'ML-DSA-65',
				kid: '01940000-0000-7000-8000-000000000004',
				typ: 'at+jwt',
			})
			.setIssuer(authOrigin)
			.setAudience(appOrigin)
			.setIssuedAt(start)
			.setExpirationTime(start + 300)
			.sign(privateKey);
		let time = now;
		const handler = createAppRequestHandler(
			{
				...bindings,
				AUTH_HTTP: { fetch: async () => Response.json({ access_token: token }) },
				AUTH_JWKS: {
					fetch: async () =>
						Response.json({
							key_set_order: { restore_epoch: 0, generation: 1 },
							keys: [
								{
									...(await exportJWK(publicKey)),
									alg: 'ML-DSA-65',
									use: 'sig',
									kid: '01940000-0000-7000-8000-000000000004',
								},
							],
						}),
				},
			},
			{ crypto, now: () => time },
		);
		const target = '/organization-admin?tab=signing-keys';
		const redirect = await handler(
			new Request(
				appOrigin +
					'/auth/step-up?fresh=1&acr_values=' +
					passkeyAcr +
					'&returnTo=' +
					encodeURIComponent(target),
			),
		);
		expect(redirect.status).toBe(303);
		const params = new URL(redirect.headers.get('location') ?? '').searchParams;
		expect(Object.fromEntries(params)).toMatchObject({
			max_age: '60',
			min_auth_time: String(start),
			acr_values: passkeyAcr,
		});
		time += elapsed * 1000;
		const response = await handler(
			new Request(appOrigin + '/auth/callback?code=test&state=' + String(params.get('state')), {
				headers: { cookie: redirect.headers.get('set-cookie')?.split(';')[0] ?? '' },
			}),
		);
		expect(response.status).toBe(status);
		if (status === 303) expect(response.headers.get('location')).toBe(target);
		else expect(response.headers.get('set-cookie')).not.toContain(appSessionCookieName);
	},
);

it('V12 rejects legacy and regressive key sets across callbacks from the same issuer', async () => {
	const origin = 'https://ordered-auth.example.invalid';
	const { bindings } = fixture({ verifySession: async () => verifiedAccount() });
	const kid = '01940000-0000-7000-8000-000000000006';
	const alg = 'ML-DSA-65';
	const { publicKey, privateKey } = await signingPair;
	const start = now / 1000;
	const claims = {
		iss: origin,
		aud: appOrigin,
		iat: start,
		exp: start + 300,
		client_id: 'app-web',
		azp: 'app-web',
		sub: '019f0000-0000-7000-8000-00000000d240',
		sid: '019f0000-0000-7000-8000-00000000d241',
	};
	const valid = await new SignJWT(claims)
		.setProtectedHeader({ kid, alg, typ: 'at+jwt' })
		.sign(privateKey);
	const legacy = await generateKeyPair('EdDSA');
	const old = await new SignJWT(claims)
		.setProtectedHeader({ kid, alg: 'EdDSA', typ: 'at+jwt' })
		.sign(legacy.privateKey);
	const key = { ...(await exportJWK(publicKey)), kid, alg, use: 'sig' };
	async function callback(token: string, generation: number, entries: unknown[]): Promise<number> {
		const handler = createAppRequestHandler(
			{
				...bindings,
				APP_CONFIGURATION: JSON.stringify({
					...JSON.parse(bindings.APP_CONFIGURATION),
					authOrigin: origin,
				}),
				AUTH_HTTP: { fetch: async () => Response.json({ access_token: token }) },
				AUTH_JWKS: {
					fetch: async () =>
						Response.json({ keys: entries, key_set_order: { restore_epoch: 0, generation } }),
				},
			},
			{ crypto, now: () => now },
		);
		const login = await handler(new Request(appOrigin + '/auth/login?returnTo=%2Fapprovals'));
		const state = new URL(login.headers.get('location') ?? '').searchParams.get('state');
		const response = await handler(
			new Request(appOrigin + '/auth/callback?code=test&state=' + state, {
				headers: { cookie: login.headers.get('set-cookie')?.split(';')[0] ?? '' },
			}),
		);
		return response.status;
	}
	expect(await callback(valid, 2, [key])).toBe(303);
	expect(await callback(valid, 1, [key])).toBe(503);
	expect(await callback(valid, 2, [{ ...key, pub: 'A'.repeat(2603) }])).toBe(503);
	expect(await callback(valid, 3, [key, key])).toBe(503);
	expect(
		await callback(old, 3, [
			{ ...(await exportJWK(legacy.publicKey)), kid, alg: 'EdDSA', use: 'sig' },
		]),
	).toBe(503);
});

it('redirects legacy signing-key bookmarks to Security before session admission and drops unrelated parameters', async () => {
	const { bindings, calls } = fixture();
	const handler = createAppRequestHandler(bindings, { crypto, now: () => now });
	const response = await handler(
		new Request(appOrigin + '/organization-admin?tab=signing-keys&extra=ignored'),
	);
	expect(response.status).toBe(303);
	expect(response.headers.get('location')).toBe(authOrigin + '/me?tab=signing-keys');
	expect(calls).not.toHaveBeenCalled();
});
