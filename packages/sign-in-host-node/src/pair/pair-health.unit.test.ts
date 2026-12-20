import { expect, it } from 'vitest';

import { checkPairHealth, type HealthTransport } from '#sign-in-host-node/pair/pair-health';

const origins = {
	issuer: 'https://lab.example.ts.net',
	centralOrigin: 'https://lab.example.ts.net:8443',
	webSocketOrigin: 'wss://lab.example.ts.net:8443',
	linkUrlTemplate: 'https://lab.example.ts.net:8443/v1/organizations/{organization_id}/link',
};
const organizationId = '11111111-1111-7111-8111-111111111111';
const target = {
	kind: 'local' as const,
	organizationId,
	machineName: 'lab.example.ts.net',
	readPin: () => Promise.resolve('lab.example.ts.net\n'),
};
function requestUrl(input: Parameters<typeof fetch>[0]): string {
	return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}
const transport: HealthTransport = {
	fetch(input): Promise<Response> {
		switch (requestUrl(input)) {
			case 'https://lab.example.ts.net/.well-known/fleet-login':
				return Promise.resolve(
					Response.json({
						client_id: '22222222-2222-7222-8222-222222222222',
						link_url: origins.linkUrlTemplate,
					}),
				);
			case 'https://lab.example.ts.net/api/auth/jwks':
				return Promise.resolve(
					Response.json({
						key_set_order: { restore_epoch: 0, generation: 1 },
						keys: [
							{
								kid: '019f0000-0000-7000-8000-000000000031',
								kty: 'AKP',
								alg: 'ML-DSA-65',
								use: 'sig',
								pub: 'A'.repeat(2603),
							},
						],
					}),
				);
			case `https://lab.example.ts.net:8443/v1/organizations/${organizationId}/link`:
			case 'https://lab.example.ts.net:8443/v1/organizations/00000000-0000-7000-8000-000000000000/link':
				return Promise.resolve(new Response(null, { status: 426 }));
			default:
				return Promise.reject(new Error('Unexpected URL'));
		}
	},
	upgrade(url, origin): Promise<number> {
		expect(origin).toBe('https://lab.example.ts.net');
		expect(url.href).toMatch(
			/^wss:\/\/lab\.example\.ts\.net:8443\/v1\/organizations\/[0-9a-f-]+\/ws\/web$/u,
		);
		return Promise.resolve(401);
	},
};

it('expects real refusal statuses and reads the local RP ID only in local mode', async (): Promise<void> => {
	expect(await checkPairHealth({ origins, target, transport })).toEqual([
		{ check: 'fleet-login', kind: 'passed' },
		{ check: 'jwks', kind: 'passed' },
		{ check: 'machine-link', kind: 'passed' },
		{ check: 'web-link', kind: 'passed' },
		{ check: 'rp-id', kind: 'passed' },
	]);
	const remote = await checkPairHealth({ origins, transport, target: { kind: 'remote' } });
	expect(remote.map(({ check }) => check)).toEqual([
		'fleet-login',
		'jwks',
		'machine-link',
		'web-link',
	]);
	expect(remote.every((result) => result.kind === 'passed')).toBe(true);
});

it('reports each wrong response, including an upgrade that unexpectedly opens', async (): Promise<void> => {
	const wrong: HealthTransport = {
		fetch(input): Promise<Response> {
			if (requestUrl(input).endsWith('fleet-login'))
				return Promise.resolve(
					Response.json({
						client_id: '22222222-2222-7222-8222-222222222222',
						link_url: `${origins.linkUrlTemplate}x`,
					}),
				);
			return Promise.resolve(new Response(null, { status: 404 }));
		},
		upgrade: () => Promise.resolve(101),
	};
	const results = await checkPairHealth({
		origins,
		target: { ...target, readPin: () => Promise.resolve('different.example.ts.net') },
		transport: wrong,
	});
	expect(results.map(({ check, kind }) => [check, kind])).toEqual([
		['fleet-login', 'failed'],
		['jwks', 'failed'],
		['machine-link', 'failed'],
		['web-link', 'failed'],
		['rp-id', 'failed'],
	]);
});

it('does not count an unreachable upgrade as a refusal', async (): Promise<void> => {
	const results = await checkPairHealth({
		origins,
		target,
		transport: {
			...transport,
			upgrade: () => Promise.reject(new Error('Connection refused')),
		},
	});
	expect(results[3]).toEqual({ check: 'web-link', kind: 'failed', detail: 'No usable response.' });
});
