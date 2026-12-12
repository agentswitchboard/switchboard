import { describe, it, expect } from 'vitest';

import type { VaultOAuthClientConfig } from '#tool-vault-core/vault-oauth-client-store';
import {
	derivePkceCodeChallengeS256,
	generatePkceVerifier,
	exchangeAuthorizationCode,
	refreshOAuthAccessToken,
	type OAuthTokenEndpointOptions,
	type OAuthTokenResult,
} from '#tool-vault-core/vault-oauth-protocol';
import type { OutboundRequestInit } from '#tool-vault-core/vault-outbound-guard';

const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
it('matches RFC 7636 Appendix B and generates unpadded 32-byte verifiers', async () => {
	expect(await derivePkceCodeChallengeS256(verifier)).toBe(
		'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
	);
	const generated = generatePkceVerifier();
	expect(generated).toMatch(/^[A-Za-z0-9_-]{43}$/u);
	expect(atob(generated.replaceAll('-', '+').replaceAll('_', '/') + '=')).toHaveLength(32);
});
it.each([
	'a'.repeat(42),
	'z'.repeat(129),
	verifier + '=',
	verifier + '/',
	verifier + '\n',
	verifier + '\ud800',
])('rejects invalid PKCE spelling %j', async (value) => {
	await expect(derivePkceCodeChallengeS256(value)).rejects.toThrow('Invalid PKCE verifier');
});

const endpoint = 'https://oauth.example.invalid/tokens';
const redirectUri = 'https://sign-in.example.invalid/callback';
const client: VaultOAuthClientConfig = {
	clientConfigId: '01900000-0000-7000-8000-000000000020',
	connectorId: '01900000-0000-7000-8000-000000000021',
	clientMode: 'org_byo_app',
	allowedHosts: ['api.example.invalid'],
	issuerUrl: 'https://oauth.example.invalid',
	tokenEndpointUrl: endpoint,
	clientId: 'test+client',
	clientSecret: 'synthetic +&%',
};
const addresses = ['93.184.216.34', '2606:4700:4700::1111'];

describe.each(['exchange', 'refresh'] as const)('%s token endpoint', (mode) => {
	function setup(overrides: Partial<OAuthTokenEndpointOptions> = {}): {
		send: (url?: string) => Promise<OAuthTokenResult>;
		requests: { url: string; init: OutboundRequestInit }[];
		dns: string[];
		deadlines: number[];
		abort: AbortController;
	} {
		const requests: { url: string; init: OutboundRequestInit }[] = [];
		const dns: string[] = [];
		const deadlines: number[] = [];
		const abort = new AbortController();
		const options: OAuthTokenEndpointOptions = {
			nowMs: () => 1000,
			createDeadlineSignal: (ms) => {
				deadlines.push(ms);
				return abort.signal;
			},
			resolveHostAddresses: async (host) => {
				dns.push(host);
				return addresses;
			},
			...overrides,
			fetch: async (url, init) => {
				requests.push({ url, init });
				return overrides.fetch
					? await overrides.fetch(url, init)
					: Response.json({
							access_token: 'access',
							refresh_token: 'next',
							expires_in: 60,
							scope: 'read write',
							id_token: 'opaque',
						});
			},
		};
		function send(url = endpoint): Promise<OAuthTokenResult> {
			const config = { ...client, tokenEndpointUrl: url };
			return mode === 'exchange'
				? exchangeAuthorizationCode(options, {
						code: 'hello+&',
						redirectUri,
						pkceVerifier: verifier,
						client: config,
					})
				: refreshOAuthAccessToken(options, { client: config, refreshToken: 'hello+&' });
		}
		return { send, requests, dns, deadlines, abort };
	}

	it('pins public addresses, manual redirects and form fields on a successful POST', async () => {
		const { send, requests, dns, deadlines, abort } = setup();
		expect(await send()).toEqual({
			ok: true,
			tokenResponse: {
				accessToken: 'access',
				tokenType: 'Bearer',
				refreshToken: 'next',
				accessExpiresAtMs: 61000,
				grantedScopes: ['read', 'write'],
				idToken: 'opaque',
			},
		});
		expect(deadlines).toEqual([15000]);
		expect(dns).toEqual(['oauth.example.invalid']);
		expect(requests).toHaveLength(1);
		const first = requests[0];
		if (!first) throw new Error('Missing token request');
		expect(first.url).toBe(endpoint);
		expect(first.init.signal).toBe(abort.signal);
		expect(first.init.redirect).toBe('manual');
		expect(first.init.method).toBe('POST');
		expect(first.init.resolvedAddresses).toEqual(addresses);
		expect(first.init.headers['content-type']).toBe('application/x-www-form-urlencoded');
		expect(Object.fromEntries(new URLSearchParams(first.init.body))).toEqual({
			client_id: client.clientId,
			client_secret: client.clientSecret,
			...(mode === 'exchange'
				? {
						grant_type: 'authorization_code',
						code: 'hello+&',
						redirect_uri: redirectUri,
						code_verifier: verifier,
					}
				: { grant_type: 'refresh_token', refresh_token: 'hello+&' }),
		});
	});

	it.each([
		'not a URL',
		'http://auth.example/token',
		'https://user:pass@auth.example',
		'https://127.0.0.1',
		'https://169.254.169.254',
		'https://[::1]',
		'https://tenant.internal',
		'https://app.local',
		'https://app.localhost',
	])('refuses %s before DNS or fetch', async (url) => {
		const { send, dns, requests } = setup();
		expect(await send(url)).toEqual({ ok: false, reason: 'refused' });
		expect(dns).toEqual([]);
		expect(requests).toEqual([]);
	});

	it.each([[], ['93.184.216.34', '::1'], ['10.1.2.3'], ['bad']].map((answers) => ({ answers })))(
		'refuses unsafe DNS $answers before fetch',
		async ({ answers }) => {
			const { send, requests } = setup({ resolveHostAddresses: async () => answers });
			expect(await send()).toEqual({ ok: false, reason: 'refused' });
			expect(requests).toEqual([]);
		},
	);

	it('blocks a redirect after a single manual request', async () => {
		const { send, requests } = setup({
			fetch: async () => Response.redirect('https://other.invalid/', 302),
		});
		expect(await send()).toEqual({ ok: false, reason: 'blocked_redirect' });
		expect(requests.map((entry) => entry.init.redirect)).toEqual(['manual']);
	});

	it.each([
		[400, '{"error":"invalid_grant"}', 'invalid_grant'],
		[400, '{"error":"invalid_client"}', 'oauth_error'],
		[403, '{"error":"invalid_grant"}', 'oauth_error'],
		[429, '{}', 'transient_upstream_error'],
		[503, '{"error":"invalid_grant"}', 'transient_upstream_error'],
		[200, 'invalid', 'transient_upstream_error'],
		[200, '{"access_token":"a","scope":"bad\\tvalue"}', 'oauth_error'],
		[200, '{"access_token":"a","scope":"a  b"}', 'oauth_error'],
		[200, '{"access_token":"a","token_type":" "}', 'oauth_error'],
		[200, '{"access_token":"a","expires_in":0}', 'oauth_error'],
		[200, '{"access_token":"a","expires_in":1.2}', 'oauth_error'],
		[200, '{"access_token":"a","expires_in":9007199254740991}', 'oauth_error'],
	] as const)('classifies %i %s without returning payload', async (status, body, reason) => {
		const { send } = setup({ fetch: async () => new Response(body, { status }) });
		expect(await send()).toEqual({ ok: false, reason });
	});

	it('enforces the default 64 KiB limit on both advertised and streamed bytes', async () => {
		const replies = await Promise.all(
			[
				new Response('x'.repeat(65537)),
				new Response('{}', { headers: { 'content-length': '65537' } }),
			].map(async (response) => await setup({ fetch: async () => response }).send()),
		);
		expect(replies).toEqual([
			{ ok: false, reason: 'refused' },
			{ ok: false, reason: 'refused' },
		]);
	});

	it('does not start a late exchange after resolver timeout', async () => {
		const dns = Promise.withResolvers<readonly string[]>();
		const { send, abort, requests } = setup({ resolveHostAddresses: () => dns.promise });
		const answer = send();
		abort.abort();
		expect(await answer).toEqual({ ok: false, reason: 'transient_upstream_error' });
		dns.resolve(addresses);
		await dns.promise;
		expect(requests).toEqual([]);
	});

	it('classifies a network error without exposing the exception text', async () => {
		const { send } = setup({
			fetch: async () => {
				throw new Error('synthetic private data');
			},
		});
		expect(await send()).toEqual({ ok: false, reason: 'transient_upstream_error' });
	});
});
