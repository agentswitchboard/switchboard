import { expect, it } from 'vitest';

import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';

const configuration = {
	issuer: 'https://sign-in.example.invalid',
	mode: 'private',
	ownerEmail: 'owner@example.invalid',
	toolPortalOrigin: 'https://portal.example.invalid',
	managementAudience: 'https://portal.example.invalid/management',
	centralIdentityAudience: 'https://central.example.invalid/identity',
	centralAdminAudience: 'https://central.example.invalid/admin',
	centralWebLinkAudience: 'central-ws-web',
	centralCliLinkAudience: 'central-ws-cli',
	centralWebSocketOrigin: 'wss://central.example.invalid',
	centralPublicOrigin: 'https://central.example.invalid',
	adminPageClientId: 'admin-page-local',
	ownerFleetCliClientId: 'owner-fleet-cli-local',
	organizationStatementLifetimeSeconds: 10_368_000,
	organizationIds: ['11111111-1111-7111-8111-111111111111'],
	ownerCliClientId: 'owner-cli-local',
	ownerCliRedirectUri: 'http://127.0.0.1/callback',
	turnstile: { kind: 'deployed', siteKey: '1x00000000000000000000AA' },
} as const;
const machineLogin = {
	routerClientId: '019a3dce-2000-7000-8000-0000000000f1',
	machineAudience: 'https://central.example.invalid/machine',
	linkUrlTemplate: 'https://central.example.invalid/v1/organizations/{organization_id}/link',
};
const distinctAudiencesMessage =
	'The management, stamp, admin, web link, CLI link and configured machine audiences must be distinct';

it('accepts both person-link audiences and central person-link origin', (): void => {
	expect(signInConfigurationSchema.safeParse(configuration).success).toBe(true);
});

const firstPartyWebClient = {
	clientId: 'switchboard-app',
	origin: 'https://app.example.invalid',
	callbackPath: '/auth/callback',
	postLogoutRedirectPath: '/signed-out',
	audience: 'https://app.example.invalid',
	tokenEndpointAuthMethod: 'client_secret_basic',
	allowedAcrValues: ['urn:switchboard:2fa:any', 'urn:switchboard:2fa:passkey'],
} as const;

it('accepts the confidential first-party web client and split app origin', (): void => {
	expect(
		signInConfigurationSchema.safeParse({
			...configuration,
			appOrigin: firstPartyWebClient.origin,
			firstPartyWebClients: [firstPartyWebClient],
		}).success,
	).toBe(true);
});

it.each([
	{ origin: 'http://app.example.invalid', audience: 'http://app.example.invalid' },
	{ origin: 'https://app.example.invalid/' },
	{ origin: 'https://user@app.example.invalid' },
	{ audience: 'https://admin.example.invalid' },
	{ callbackPath: '//evil.example.invalid' },
	{ postLogoutRedirectPath: '//evil.example.invalid' },
	{ postLogoutRedirectPath: '/\\evil.example.invalid' },
	{ tokenEndpointAuthMethod: 'none' },
	{ allowedAcrValues: ['unknown'] },
])('refuses an invalid relying-party profile %j', (override): void => {
	expect(
		signInConfigurationSchema.safeParse({
			...configuration,
			firstPartyWebClients: [{ ...firstPartyWebClient, ...override }],
		}).success,
	).toBe(false);
});

it('refuses duplicate first-party IDs and audiences and collisions with system clients', (): void => {
	for (const clients of [
		[firstPartyWebClient, firstPartyWebClient],
		[firstPartyWebClient, { ...firstPartyWebClient, clientId: 'another-client' }],
		[{ ...firstPartyWebClient, clientId: configuration.ownerCliClientId }],
		[
			{
				...firstPartyWebClient,
				origin: configuration.centralAdminAudience,
				audience: configuration.centralAdminAudience,
			},
		],
	]) {
		expect(
			signInConfigurationSchema.safeParse({ ...configuration, firstPartyWebClients: clients })
				.success,
		).toBe(false);
	}
});

it.each(['centralWebLinkAudience', 'centralCliLinkAudience', 'centralWebSocketOrigin'] as const)(
	'requires %s: there is no off state',
	(field): void => {
		const { [field]: _required, ...without } = configuration;
		expect(signInConfigurationSchema.safeParse(without).success).toBe(false);
	},
);

it('refuses the retired single person-link audience', (): void => {
	expect(
		signInConfigurationSchema.safeParse({
			...configuration,
			centralPersonLinkAudience: 'https://central.example.invalid/person-link',
		}).success,
	).toBe(false);
});

/** A loopback test deployment: a loopback issuer, which is what local Turnstile requires. */
const localConfiguration = {
	...configuration,
	issuer: 'http://127.0.0.1:9000',
	turnstile: { kind: 'local', siteKey: '1x00000000000000000000AA' },
} as const;

it.each(['ws://127.0.0.1:8787', 'ws://localhost:8787', 'ws://[::1]:8787', 'wss://127.0.0.1:8443'])(
	'accepts the loopback person-link origin %s for a local deployment',
	(origin): void => {
		expect(
			signInConfigurationSchema.safeParse({ ...localConfiguration, centralWebSocketOrigin: origin })
				.success,
		).toBe(true);
	},
);

it.each([
	'wss://central.example.invalid:8443',
	'wss://xn--bcher-kva.example',
	'wss://[2001:db8::1]',
])('accepts the person-link origin %s for a deployed deployment', (origin): void => {
	expect(
		signInConfigurationSchema.safeParse({ ...configuration, centralWebSocketOrigin: origin })
			.success,
	).toBe(true);
});

it.each(['ws://127.0.0.1:8787', 'ws://localhost:8787', 'ws://[::1]:8787'])(
	'refuses cleartext %s for a deployed (Turnstile deployed) deployment',
	(origin): void => {
		const parsed = signInConfigurationSchema.safeParse({
			...configuration,
			centralWebSocketOrigin: origin,
		});
		expect(parsed.success).toBe(false);
		expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toContain(
			'centralWebSocketOrigin',
		);
	},
);

it.each([
	['a semicolon', 'wss://central;script-src.example.invalid'],
	['a comma', 'wss://central,evil.example.invalid'],
	['a single quote', "wss://central'unsafe-inline'.example.invalid"],
	['a double quote', 'wss://central"x.example.invalid'],
	['a tab, which the URL parser drops', 'wss://cen\ttral.example.invalid'],
	['a newline, which the URL parser drops', 'wss://cen\ntral.example.invalid'],
	['a space', 'wss://central example.invalid'],
	['a control character', 'wss://central\u0001.example.invalid'],
	['leading whitespace', ' wss://central.example.invalid'],
])('refuses a person-link origin whose host has %s', (_case, origin): void => {
	expect(
		signInConfigurationSchema.safeParse({ ...configuration, centralWebSocketOrigin: origin })
			.success,
	).toBe(false);
});

it.each([
	['a wss wildcard scheme', 'wss:'],
	['an https origin', 'https://central.example.invalid'],
	['plain ws to a public host', 'ws://central.example.invalid'],
	['a trailing slash', 'wss://central.example.invalid/'],
	['a path', 'wss://central.example.invalid/v1'],
	['a query', 'wss://central.example.invalid?x=1'],
	['an uppercase host', 'wss://Central.example.invalid'],
	['the default port', 'wss://central.example.invalid:443'],
	['credentials', 'wss://user@central.example.invalid'],
	['a wildcard host', 'wss://*.example.invalid'],
])('refuses a person-link origin with %s', (_case, origin): void => {
	expect(
		signInConfigurationSchema.safeParse({ ...configuration, centralWebSocketOrigin: origin })
			.success,
	).toBe(false);
});

it.each([
	['centralWebLinkAudience', 'managementAudience'],
	['centralWebLinkAudience', 'centralIdentityAudience'],
	['centralWebLinkAudience', 'centralAdminAudience'],
	['centralCliLinkAudience', 'centralAdminAudience'],
	['centralCliLinkAudience', 'centralWebLinkAudience'],
] as const)('refuses %s equal to %s', (field, other): void => {
	const parsed = signInConfigurationSchema.safeParse({
		...configuration,
		[field]: configuration[other],
	});
	expect(parsed.success).toBe(false);
	expect(parsed.error?.issues.map((issue) => issue.message)).toContain(distinctAudiencesMessage);
});

it.each(['centralWebLinkAudience', 'centralCliLinkAudience'] as const)(
	'refuses %s equal to the configured machine audience',
	(field): void => {
		const distinct = signInConfigurationSchema.safeParse({ ...configuration, machineLogin });
		const shared = signInConfigurationSchema.safeParse({
			...configuration,
			machineLogin,
			[field]: machineLogin.machineAudience,
		});
		expect([distinct.success, shared.success]).toEqual([true, false]);
	},
);

it.each(['switchboard-mcp-portal', 'switchboard-mcp-connect'])(
	'reserves the MCP audience %s',
	(audience) => {
		expect(
			signInConfigurationSchema.safeParse({ ...configuration, centralCliLinkAudience: audience })
				.success,
		).toBe(false);
	},
);
