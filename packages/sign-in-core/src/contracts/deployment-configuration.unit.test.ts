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

it.each([
	'ws://127.0.0.1:8787',
	'ws://localhost:8787',
	'ws://[::1]:8787',
	'wss://central.example.invalid:8443',
])('accepts the person-link origin %s', (origin): void => {
	expect(
		signInConfigurationSchema.safeParse({ ...configuration, centralWebSocketOrigin: origin })
			.success,
	).toBe(true);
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
