import { expect, it } from 'vitest';

import { createNodeOidcProviderIdentityResolver } from '#node-host/mcp-portal-server/node-oidc-provider-identity-resolver';
import type {
	NodeVaultIdentityRequest,
	NodeVaultOAuthOutboundPorts,
} from '#node-host/mcp-portal-server/node-vault-oauth-callback';
import { oidcSigningKey } from '#node-host/test-fixtures/oidc-signing-key';

const issuer = 'https://issuer.example.invalid/tenant/';
const discovery = issuer + '.well-known/openid-configuration';
const jwksUri = 'https://keys.example.invalid/set';
const metadata = { issuer, jwks_uri: jwksUri };
const claims = { iss: issuer, sub: 'account', aud: 'client', exp: 101, nbf: 100 };
const signer = oidcSigningKey('EdDSA');
const token = signer.issue(claims);
const unverified = { ok: false, reason: 'identity_unverified' };
const transient = { ok: false, reason: 'transient_upstream_error' };
const client: NodeVaultIdentityRequest['client'] = {
	connectorId: 'connector',
	clientConfigId: 'configuration',
	clientMode: 'platform_app',
	clientId: 'client',
	clientSecret: null,
	tokenEndpointUrl: 'https://auth.example.invalid/token',
	issuerUrl: issuer,
	allowedHosts: ['api.example.invalid'],
};
const publicAddresses = ['93.184.216.34'];

function resolveIdentity(
	options: {
		readonly idToken?: string | null;
		readonly keys?: unknown;
		readonly fetch?: NodeVaultOAuthOutboundPorts['fetch'];
		readonly dns?: NodeVaultOAuthOutboundPorts['resolveHostAddresses'];
		readonly signal?: AbortSignal;
		readonly timeoutMs?: number;
		readonly issuerUrl?: string;
		readonly scopes?: readonly string[];
	} = {},
): ReturnType<ReturnType<typeof createNodeOidcProviderIdentityResolver>> {
	const resolver = createNodeOidcProviderIdentityResolver({
		nowMs: () => 100000,
		sessionPersonId: 'person',
		timeoutMs: options.timeoutMs ?? 15000,
		outbound: {
			resolveHostAddresses: options.dns ?? (async () => publicAddresses),
			fetch:
				options.fetch ??
				(async (url) =>
					Response.json(url === discovery ? metadata : { keys: options.keys ?? [signer.jwk] })),
		},
	});
	return resolver({
		connectorId: client.connectorId,
		client: { ...client, issuerUrl: options.issuerUrl ?? issuer },
		signal: options.signal ?? new AbortController().signal,
		tokenResponse: {
			idToken: options.idToken === undefined ? token : options.idToken,
			accessToken: 'opaque',
			accessExpiresAtMs: null,
			tokenType: 'Bearer',
			refreshToken: null,
			grantedScopes: options.scopes ?? null,
		},
	});
}

it.each(['EdDSA', 'ES256', 'RS256'] as const)(
	'verifies %s and pins the configured API hosts',
	async (alg) => {
		const key = oidcSigningKey(alg);
		const calls: unknown[] = [];
		const result = await resolveIdentity({
			idToken: key.issue({ ...claims, aud: ['other', 'client'] }),
			scopes: ['read'],
			dns: async (host) => (host === 'keys.example.invalid' ? ['1.1.1.1'] : publicAddresses),
			fetch: async (url, init) => {
				calls.push([
					url,
					init.method,
					init.body,
					init.headers,
					init.redirect,
					init.resolvedAddresses,
				]);
				return Response.json(url === discovery ? metadata : { keys: [key.jwk] });
			},
		});
		expect(calls).toEqual([
			[discovery, 'GET', undefined, { accept: 'application/json' }, 'manual', publicAddresses],
			[jwksUri, 'GET', undefined, { accept: 'application/json' }, 'manual', ['1.1.1.1']],
		]);
		expect(result).toEqual({
			ok: true,
			providerSubject: 'account',
			allowedHosts: ['api.example.invalid'],
			ownerPersonId: 'person',
			grantedScopes: ['read'],
		});
	},
);

it('accepts a single audience with no granted scopes', async () => {
	expect(await resolveIdentity()).toMatchObject({ ok: true, grantedScopes: [] });
});

it('accepts a matching authorized party among multiple audiences', async () => {
	const idToken = signer.issue({ ...claims, aud: ['other', 'client'], azp: 'client' });
	expect(await resolveIdentity({ idToken })).toMatchObject({
		ok: true,
		providerSubject: 'account',
	});
});

it('refuses a valid RS256 signature from a 1024-bit RSA key', async () => {
	const key = oidcSigningKey('RS256', { rsaModulusLength: 1024 });
	expect(await resolveIdentity({ idToken: key.issue(claims), keys: [key.jwk] })).toEqual(
		unverified,
	);
});

it('refuses a wrong signature under the selected kid', async () => {
	expect(await resolveIdentity({ idToken: oidcSigningKey('EdDSA').issue(claims) })).toEqual(
		unverified,
	);
});

it.each([
	['wrong audience', { aud: 'other' }],
	['wrong audience list', { aud: ['other'] }],
	['missing audience', { aud: undefined }],
	['mismatched azp', { azp: 'other' }],
	['mismatched azp among multiple audiences', { aud: ['client', 'other'], azp: 'other' }],
	['issuer mismatch', { iss: issuer + 'other' }],
	['missing expiry', { exp: undefined }],
	['expired', { exp: 100 }],
	['future nbf', { nbf: 101 }],
	['blank subject', { sub: '   ' }],
	['invalid expiry', { exp: '100' }],
] as const)('rejects a signed token with %s', async (_label, change) => {
	expect(await resolveIdentity({ idToken: signer.issue({ ...claims, ...change }) })).toEqual(
		unverified,
	);
});

it.each([
	['missing', null],
	['malformed', 'abc.def.ghi'],
	['extra segment', token + '.x'],
	['none', signer.issue(claims, { alg: 'none', kid: signer.jwk.kid })],
	['unknown alg', signer.issue(claims, { alg: 'Ed256', kid: signer.jwk.kid })],
	['missing kid', signer.issue(claims, { alg: 'EdDSA' })],
	['wrong kid', signer.issue(claims, { alg: 'EdDSA', kid: 'other' })],
	[
		'unknown critical header',
		signer.issue(claims, { alg: 'EdDSA', kid: signer.jwk.kid, crit: ['extension'] }),
	],
] as const)('refuses %s ID token', async (_label, idToken) => {
	expect(await resolveIdentity({ idToken })).toEqual(unverified);
});

it.each([
	['ambiguous', [signer.jwk, signer.jwk]],
	['empty', []],
	['wrong purpose', [{ ...signer.jwk, use: 'enc' }]],
	['wrong algorithm', [{ ...signer.jwk, alg: 'RS256' }]],
	['wrong operations', [{ ...signer.jwk, key_ops: ['sign'] }]],
	['wrong curve', [{ ...signer.jwk, crv: 'X25519' }]],
] as const)('refuses %s JWKS', async (_label, keys) => {
	expect(await resolveIdentity({ keys })).toEqual(unverified);
});

it.each([
	['discovery', 0],
	['JWKS', 1],
] as const)('checks every resolved %s address before contacting it', async (_label, index) => {
	const requests: string[] = [];
	const result = await resolveIdentity({
		dns: async () =>
			requests.length === index ? [...publicAddresses, '127.0.0.1'] : publicAddresses,
		fetch: async (url) => {
			requests.push(url);
			return Response.json(metadata);
		},
	});
	expect(requests).toEqual(index === 0 ? [] : [discovery]);
	expect(result).toEqual(unverified);
});

it.each([
	['wrong issuer', { ...metadata, issuer: issuer + 'other' }],
	['private keys URL', { ...metadata, jwks_uri: 'https://127.0.0.1/set' }],
	['unencrypted keys URL', { ...metadata, jwks_uri: 'http://keys.example.invalid/set' }],
] as const)('rejects %s without a second request', async (_label, document) => {
	const urls: string[] = [];
	expect(
		await resolveIdentity({
			fetch: async (url) => {
				urls.push(url);
				return Response.json(document);
			},
		}),
	).toEqual(unverified);
	expect(urls).toEqual([discovery]);
});

it.each([302, 400, 404, 429, 500, 503])('classifies discovery status %s', async (status) => {
	expect(await resolveIdentity({ fetch: async () => new Response(null, { status }) })).toEqual(
		status === 429 || status >= 500 ? transient : unverified,
	);
});

it.each(['declared', 'streamed', 'invalid JSON'] as const)(
	'rejects %s metadata before a key lookup',
	async (kind) => {
		const urls: string[] = [];
		expect(
			await resolveIdentity({
				fetch: async (url) => {
					urls.push(url);
					if (kind === 'invalid JSON') return new Response('{');
					if (kind === 'declared')
						return Response.json(metadata, { headers: { 'content-length': '65537' } });
					return Response.json({ ...metadata, padding: 'é'.repeat(32768) });
				},
			}),
		).toEqual(unverified);
		expect(urls).toEqual([discovery]);
	},
);

it('classifies empty DNS and network errors as transient', async () => {
	expect(await resolveIdentity({ dns: async () => [] })).toEqual(transient);
	expect(
		await resolveIdentity({
			fetch: async () => {
				throw new Error('offline');
			},
		}),
	).toEqual(transient);
});

it('returns a transient failure on caller abort while DNS is still pending', async () => {
	const controller = new AbortController();
	const lookupStarted = Promise.withResolvers<void>();
	const result = resolveIdentity({
		signal: controller.signal,
		dns: () => {
			lookupStarted.resolve();
			return new Promise(() => {});
		},
	});
	await lookupStarted.promise;
	controller.abort();
	expect(await result).toEqual(transient);
});

it.each([0, -1, 1.5])('classifies invalid timeoutMs %s as transient', async (timeoutMs) => {
	expect(await resolveIdentity({ timeoutMs })).toEqual(transient);
});

it('cancels an unfinished metadata stream on caller abort', async () => {
	const controller = new AbortController();
	const cancelled = Promise.withResolvers<void>();
	const reading = Promise.withResolvers<void>();
	const result = resolveIdentity({
		signal: controller.signal,
		fetch: async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					pull() {
						reading.resolve();
					},
					cancel() {
						cancelled.resolve();
					},
				}),
			),
	});
	await reading.promise;
	controller.abort();
	expect(await result).toEqual(transient);
	await cancelled.promise;
});
