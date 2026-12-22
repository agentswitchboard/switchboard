import { expect, it, vi } from 'vitest';

import { executeOAuthRefreshExchange } from '#tool-vault-core/vault-oauth-coordinator';
import type { OAuthRefreshRequest } from '#tool-vault-core/vault-oauth-protocol';

const request: OAuthRefreshRequest = {
	client: {
		clientConfigId: '01900000-0000-7000-8000-000000000020',
		connectorId: '01900000-0000-7000-8000-000000000021',
		clientMode: 'platform_app',
		allowedHosts: ['api.example.invalid'],
		issuerUrl: 'https://oauth.example.invalid',
		tokenEndpointUrl: 'https://oauth.example.invalid/token',
		clientId: 'fixture-client',
		clientSecret: null,
	},
	refreshToken: 'fixture-refresh',
};

function exchangePorts(): Parameters<typeof executeOAuthRefreshExchange>[0] & {
	readonly abort: AbortController;
} {
	const abort = new AbortController();
	const createDeadlineSignal = vi.fn((_ms: number) => abort.signal);
	const fetch = vi.fn(async () => Response.json({ access_token: 'next' }));
	return {
		abort,
		createDeadlineSignal,
		fetch,
		nowMs: () => 1000,
		resolveHostAddresses: async () => ['93.184.216.34'],
		revalidateLeaseBeforeSend: async () => true,
	};
}

it('refuses at exact expiry even if the clock later moves back', async () => {
	const ports = exchangePorts();
	const nowMs = vi.fn(() => 999).mockReturnValueOnce(1000);
	const resolveHostAddresses = vi.fn(ports.resolveHostAddresses);
	const result = await executeOAuthRefreshExchange(
		{ ...ports, resolveHostAddresses, nowMs },
		{ ...request, expiresAt: 1000 },
	);
	expect(result).toEqual({ ok: false, reason: 'lease_lost' });
	expect(resolveHostAddresses).not.toHaveBeenCalled();
	expect(ports.fetch).not.toHaveBeenCalled();
});

it('revalidates after DNS and never sends a refresh token under a lost lease', async () => {
	const ports = exchangePorts();
	let owned = true;
	const result = await executeOAuthRefreshExchange(
		{
			...ports,
			resolveHostAddresses: async () => {
				owned = false;
				return ['93.184.216.34'];
			},
			revalidateLeaseBeforeSend: async () => owned,
		},
		{ ...request, expiresAt: 2000 },
	);
	expect(ports.fetch).not.toHaveBeenCalled();
	expect(result).toEqual({ ok: false, reason: 'lease_lost' });
});

it('honors a deadline that aborts during successful revalidation', async () => {
	const ports = exchangePorts();
	const result = await executeOAuthRefreshExchange(
		{
			...ports,
			revalidateLeaseBeforeSend: async () => {
				ports.abort.abort();
				return true;
			},
		},
		{ ...request, expiresAt: 2000 },
	);
	expect(ports.fetch).not.toHaveBeenCalled();
	expect(result).toEqual({ ok: false, reason: 'transient_upstream_error' });
});

it.each([
	[1001, 5000, 1],
	[9000, 5000, 5000],
	[20000, undefined, 15000],
])('clamps the deadline for expiry %i and timeout %s', async (expiresAt, timeoutMs, expected) => {
	const ports = exchangePorts();
	const result = await executeOAuthRefreshExchange(
		{ ...ports, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
		{ ...request, expiresAt },
	);
	expect(result).toMatchObject({ ok: true, tokenResponse: { accessToken: 'next' } });
	expect(ports.createDeadlineSignal).toHaveBeenCalledWith(expected);
	expect(ports.fetch).toHaveBeenCalledTimes(1);
});
