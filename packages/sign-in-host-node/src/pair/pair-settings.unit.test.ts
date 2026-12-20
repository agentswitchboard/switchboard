import { expect, it } from 'vitest';

import {
	derivePairConfigs,
	parsePairInput,
	resolvePairSettings,
	tailnetStatusSchema,
	type PairIds,
} from '#sign-in-host-node/pair/pair-settings';

const ids: PairIds = {
	dbIdentity: '019f0000-0000-7000-8000-000000000001',
	genesisOpId: '019f0000-0000-7000-8000-000000000003',
	serviceId: '33333333-3333-7333-8333-333333333333',
	organizationId: '11111111-1111-7111-8111-111111111111',
	routerClientId: '22222222-2222-7222-8222-222222222222',
	adminPageClientId: 'switchboard-admin-page-lab',
	ownerFleetCliClientId: 'switchboard-fleet-cli-lab',
	ownerCliClientId: 'switchboard-owner-cli-lab',
};
const config = {
	name: 'lab',
	centralBinary: '/bin/codex-router',
	ownerEmail: 'owner@example.invalid',
	google: { clientId: 'google-client' },
	github: { clientId: 'github-client' },
	turnstileSiteKey: 'site-key',
};

it('derives the two host configurations from the same issuer, socket, audiences and IDs', (): void => {
	const input = parsePairInput(JSON.stringify(config));
	const settings = resolvePairSettings({
		input,
		home: '/Users/test',
		nodeBinary: '/bin/node',
		machineName: 'lab.tailnet.ts.net',
	});
	expect(derivePairConfigs(settings, ids)).toEqual({
		central: {
			listen: '127.0.0.1:9300',
			root: '/Users/test/.switchboard-pair/lab/central',
			signIn: {
				issuer: 'https://lab.tailnet.ts.net',
				allowedWebOrigin: 'https://lab.tailnet.ts.net',
				publicOrigin: 'https://lab.tailnet.ts.net:8443',
				audience: 'https://lab.tailnet.ts.net:8443/aud/identity',
				adminAudience: 'https://lab.tailnet.ts.net:8443/aud/admin',
				webLinkAudience: 'https://lab.tailnet.ts.net:8443/aud/web-link',
				cliLinkAudience: 'https://lab.tailnet.ts.net:8443/aud/cli-link',
				machineAudience: 'https://lab.tailnet.ts.net:8443/aud/machine',
				jwksUrl: 'https://lab.tailnet.ts.net/api/auth/jwks',
				serviceId: '33333333-3333-7333-8333-333333333333',
			},
		},
		signIn: {
			dbIdentity: ids.dbIdentity,
			stateDirectory: '/Users/test/.switchboard-pair/lab/sign-in',
			centralSocketPath: '/Users/test/.switchboard-pair/lab/central/signin.sock',
			secretsFile: '/Users/test/.switchboard-pair/lab/config/sign-in.secrets.json',
			hostname: '127.0.0.1',
			port: 9200,
			configuration: {
				issuer: 'https://lab.tailnet.ts.net',
				mode: 'private',
				ownerEmail: 'owner@example.invalid',
				toolPortalOrigin: 'https://lab.tailnet.ts.net',
				managementAudience: 'https://lab.tailnet.ts.net/aud/management',
				centralIdentityAudience: 'https://lab.tailnet.ts.net:8443/aud/identity',
				centralAdminAudience: 'https://lab.tailnet.ts.net:8443/aud/admin',
				centralWebLinkAudience: 'https://lab.tailnet.ts.net:8443/aud/web-link',
				centralCliLinkAudience: 'https://lab.tailnet.ts.net:8443/aud/cli-link',
				centralPublicOrigin: 'https://lab.tailnet.ts.net:8443',
				centralWebSocketOrigin: 'wss://lab.tailnet.ts.net:8443',
				adminPageClientId: 'switchboard-admin-page-lab',
				ownerFleetCliClientId: 'switchboard-fleet-cli-lab',
				ownerCliClientId: 'switchboard-owner-cli-lab',
				ownerCliRedirectUri: 'http://127.0.0.1/callback',
				organizationStatementLifetimeSeconds: 10368000,
				organizationIds: ['11111111-1111-7111-8111-111111111111'],
				turnstile: { kind: 'deployed', siteKey: 'site-key' },
				machineLogin: {
					routerClientId: '22222222-2222-7222-8222-222222222222',
					machineAudience: 'https://lab.tailnet.ts.net:8443/aud/machine',
					linkUrlTemplate:
						'https://lab.tailnet.ts.net:8443/v1/organizations/{organization_id}/link',
				},
			},
			google: { clientId: 'google-client' },
			github: { clientId: 'github-client' },
			clientAddress: {
				kind: 'trusted-proxy',
				peers: ['127.0.0.1', '::1'],
				header: 'x-forwarded-for',
			},
		},
	});
});

it('rejects unknown keys, duplicate listener ports and invalid machine names', (): void => {
	expect(() => parsePairInput(JSON.stringify({ ...config, secret: 'unexpected' }))).toThrow(
		/secret/u,
	);
	expect(() => parsePairInput(JSON.stringify({ ...config, ports: { central: 9200 } }))).toThrow(
		/distinct/u,
	);
	expect(() =>
		parsePairInput(JSON.stringify({ ...config, machineName: 'host.ts.net:443' })),
	).toThrow(/machineName/u);
});

it('keeps a non-default Sign-in HTTPS port and omits the default Central HTTPS port', (): void => {
	const input = parsePairInput(
		JSON.stringify({ ...config, ports: { httpsSignIn: 9443, httpsCentral: 443 } }),
	);
	const settings = resolvePairSettings({
		input,
		home: '/Users/test',
		nodeBinary: '/bin/node',
		machineName: 'lab.tailnet.ts.net',
	});
	expect(derivePairConfigs(settings, ids)).toMatchObject({
		central: {
			signIn: {
				issuer: 'https://lab.tailnet.ts.net:9443',
				publicOrigin: 'https://lab.tailnet.ts.net',
			},
		},
		signIn: {
			configuration: {
				issuer: 'https://lab.tailnet.ts.net:9443',
				centralPublicOrigin: 'https://lab.tailnet.ts.net',
				centralWebSocketOrigin: 'wss://lab.tailnet.ts.net',
			},
		},
	});
});

it('normalizes a Tailscale DNS name and requires HTTPS certificate domains', (): void => {
	const self = { DNSName: 'LAB.tailnet.ts.net.' };
	expect(
		tailnetStatusSchema.parse({
			Self: self,
			CertDomains: ['lab.tailnet.ts.net'],
		}).Self.DNSName,
	).toBe('lab.tailnet.ts.net');
	expect(tailnetStatusSchema.safeParse({ Self: self, CertDomains: [] }).success).toBe(false);
});

it('measures socket paths in bytes and rejects 103 bytes', (): void => {
	const input = parsePairInput(JSON.stringify({ ...config, root: `/${'é'.repeat(40)}/a` }));
	expect(() =>
		derivePairConfigs(
			resolvePairSettings({
				input,
				home: '/Users/test',
				nodeBinary: '/bin/node',
				machineName: 'lab.tailnet.ts.net',
			}),
			ids,
		),
	).toThrow(/103 bytes/u);
});
