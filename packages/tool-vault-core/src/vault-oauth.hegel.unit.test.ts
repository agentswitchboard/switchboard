import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { it, expect } from 'vitest';

import {
	centralAccountRequestSchema,
	mcpScopeSchema,
	wireCredentialStateOfVaultProjection,
} from '#tool-vault-core/central-portal-rpc-contracts';
import {
	saveOAuthClient,
	type VaultOAuthClientConfig,
} from '#tool-vault-core/vault-oauth-client-store';
import {
	derivePkceCodeChallengeS256,
	exchangeAuthorizationCode,
	refreshOAuthAccessToken,
	type OAuthTokenEndpointOptions,
} from '#tool-vault-core/vault-oauth-protocol';

const settings = {
	testCases: 1000,
	seed: 20261212,
	derandomize: true,
	database: hegel.Database.disabled,
} as const;
const unreserved = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~';
const organizationId = '01900000-0000-7000-8000-000000000001';
const accountId = '01900000-0000-7000-8000-000000000002';
const client: VaultOAuthClientConfig = {
	clientId: 'synthetic',
	clientSecret: null,
	connectorId: organizationId,
	clientConfigId: accountId,
	clientMode: 'mcp_dcr',
	allowedHosts: ['api.example.invalid'],
	issuerUrl: 'https://identity.example',
	tokenEndpointUrl: 'https://identity.example/token',
};

const forbidden = (): never => {
	throw new Error('Unexpected secret or storage access');
};

it('rejects malformed API hosts before reading secrets or entering storage', async () => {
	const context = {
		orgId: organizationId,
		vaultEnvironment: 'test',
		get rootWrapper(): never {
			return forbidden();
		},
		get resolver(): never {
			return forbidden();
		},
		get rootKeyRing(): never {
			return forbidden();
		},
		transactions: {
			get database(): never {
				return forbidden();
			},
			runInTransaction: forbidden,
		},
	};
	const seen = new Set<string>();
	await hegel.testAsync(async (tc) => {
		const label = tc.draw(generators.text({ alphabet: 'aBcDe0123', minSize: 1, maxSize: 63 }));
		const invalid = tc.draw(
			generators.sampledFrom(['https://', '@', ' ', ':', '/', '..', '_', '\t']),
		);
		const host = label + invalid + 'api.example.invalid';
		const allowedHosts = tc.draw(
			generators.sampledFrom([
				[host, 'good.invalid'],
				['good.invalid', host],
			]),
		);
		const result = await saveOAuthClient(context, {
			client: {
				...client,
				allowedHosts,
				get clientSecret(): never {
					return forbidden();
				},
			},
			nowMs: 0,
		});
		expect(result).toEqual({ ok: false, reason: 'invalid_allowed_hosts' });
		seen.add(invalid);
	}, settings);
	expect(seen.size).toBe(8);
});

function scopeAllowed(value: string): boolean {
	let bytes = 0;
	for (const char of value) {
		const code = char.codePointAt(0);
		if (
			code === undefined ||
			code <= 32 ||
			(code >= 127 && code <= 160) ||
			(code >= 0x2000 && code <= 0x200a) ||
			(code >= 0xd800 && code <= 0xdfff) ||
			[0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000].includes(code)
		)
			return false;
		bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
	}
	return bytes > 0 && bytes <= 256;
}
it('matches Rust scope byte and character limits without changing accepted values', () => {
	let accepted = 0;
	let rejected = 0;
	hegel.test((tc) => {
		const prefix = tc.draw(generators.text({ maxSize: 80 }));
		const suffix = tc.draw(
			generators.sampledFrom([
				'',
				'\u0000',
				'\u0085',
				'\u200b',
				'\ufeff',
				'\ud800',
				'\u3000',
				'😀',
				'é',
				'\u0301',
			]),
		);
		const padding = tc.draw(generators.integers({ minValue: 0, maxValue: 257 }));
		const value = prefix + suffix + 'a'.repeat(padding);
		const result = mcpScopeSchema.safeParse(value);
		if (scopeAllowed(value)) {
			expect(result).toEqual({ success: true, data: value });
			accepted++;
		} else {
			expect(result.success).toBe(false);
			rejected++;
		}
	}, settings);
	expect(accepted).toBeGreaterThan(0);
	expect(rejected).toBeGreaterThan(0);
});
it.each([0, 1, 255, 256, 257])('pins the exact UTF-8 limit at %i bytes', (count) => {
	const value = '😀'.repeat(Math.floor(count / 4)) + 'x'.repeat(count % 4);
	expect(mcpScopeSchema.safeParse(value).success).toBe(count > 0 && count <= 256);
});

it('recovers the SHA-256 digest bytes from every valid PKCE challenge', async () => {
	await hegel.testAsync(async (tc) => {
		const verifier = tc.draw(generators.text({ alphabet: unreserved, minSize: 43, maxSize: 128 }));
		const challenge = await derivePkceCodeChallengeS256(verifier);
		const digest = new Uint8Array(
			await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
		);
		const canonical = btoa(String.fromCharCode(...digest))
			.slice(0, -1)
			.replaceAll('/', '_')
			.replaceAll('+', '-');
		expect(challenge).toBe(canonical);
	}, settings);
});
it('rejects a forbidden character anywhere inside the PKCE length range', async () => {
	await hegel.testAsync(async (tc) => {
		const length = tc.draw(generators.integers({ minValue: 43, maxValue: 128 }));
		const index = tc.draw(generators.integers({ minValue: 0, maxValue: length - 1 }));
		const bad = tc.draw(generators.sampledFrom(['=', '/', '\n', '\r', ' ', 'é', '\ud800']));
		const value = 'a'.repeat(index) + bad + 'b'.repeat(length - index - 1);
		await expect(derivePkceCodeChallengeS256(value)).rejects.toThrow('Invalid PKCE verifier');
	}, settings);
});
it('keeps account generations and closed wire spelling across health projection encoding', () => {
	const codes = {
		active: 'active',
		degraded: 'degraded',
		reauth_required: 'reauthRequired',
	} as const;
	const seen = new Set<string>();
	hegel.test((tc) => {
		const projection = tc.draw(
			generators.sampledFrom(['active', 'degraded', 'reauth_required'] as const),
		);
		const accountGeneration = tc.draw(generators.integers({ minValue: 1, maxValue: 2 ** 31 }));
		const call = {
			operation: 'projectCredentialHealth',
			accountGeneration,
			accountId,
			credentialState: wireCredentialStateOfVaultProjection(projection),
		};
		expect(centralAccountRequestSchema.parse({ organizationId, call })).toEqual({
			organizationId,
			call: { ...call, credentialState: codes[projection] },
		});
		expect(
			centralAccountRequestSchema.safeParse({
				organizationId,
				call: { ...call, credentialState: 'reauth_required' },
			}).success,
		).toBe(false);
		seen.add(projection);
	}, settings);
	expect(seen.size).toBe(3);
});

it('applies a byte cap across arbitrary token response chunk boundaries on both grants', async () => {
	const seen = new Set<string>();
	await hegel.testAsync(async (tc) => {
		const payload = tc.draw(generators.text({ alphabet: 'aé😀雪', minSize: 1, maxSize: 36 }));
		const body = new TextEncoder().encode(JSON.stringify({ access_token: payload }));
		const split = tc.draw(generators.integers({ minValue: 0, maxValue: body.length }));
		const margin = tc.draw(generators.sampledFrom([-1, 0, 1]));
		const mode = tc.draw(generators.sampledFrom(['exchange', 'refresh']));
		const options: OAuthTokenEndpointOptions = {
			nowMs: () => 0,
			maxResponseBytes: body.length + margin,
			resolveHostAddresses: async () => ['93.184.216.34'],
			fetch: async () =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(body.slice(0, split));
							controller.enqueue(body.slice(split));
							controller.close();
						},
					}),
					{ headers: { 'content-length': '1' } },
				),
		};
		const result =
			mode === 'exchange'
				? await exchangeAuthorizationCode(options, {
						client,
						code: 'code',
						pkceVerifier: 'a'.repeat(43),
						redirectUri: 'https://sign-in.example/callback',
					})
				: await refreshOAuthAccessToken(options, { client, refreshToken: 'refresh' });
		expect(result).toEqual(
			margin < 0
				? { ok: false, reason: 'refused' }
				: {
						ok: true,
						tokenResponse: {
							accessToken: payload,
							tokenType: 'Bearer',
							refreshToken: null,
							grantedScopes: null,
							accessExpiresAtMs: null,
							idToken: null,
						},
					},
		);
		seen.add(`${mode}:${margin}`);
	}, settings);
	expect(seen.size).toBe(6);
});

it('projects successful lifetimes exactly or rejects an unrepresentable expiry', async () => {
	const seen = new Set<string>();
	await hegel.testAsync(async (tc) => {
		const seconds = tc.draw(
			generators.integers({ minValue: 0, maxValue: Number.MAX_SAFE_INTEGER }),
		);
		const now = tc.draw(generators.integers({ minValue: 0, maxValue: 2 ** 40 }));
		const expiry = BigInt(now) + BigInt(seconds) * 1000n;
		const response = await refreshOAuthAccessToken(
			{
				nowMs: () => now,
				resolveHostAddresses: async () => ['93.184.216.34'],
				fetch: async () => Response.json({ access_token: 'synthetic', expires_in: seconds }),
			},
			{ client, refreshToken: 'refresh' },
		);
		if (seconds > 0 && expiry <= 8640000000000000n) {
			expect(response.ok && response.tokenResponse.accessExpiresAtMs).toBe(Number(expiry));
			seen.add('accepted');
		} else {
			expect(response).toEqual({ ok: false, reason: 'oauth_error' });
			seen.add('refused');
		}
	}, settings);
	expect(seen.size).toBe(2);
});
