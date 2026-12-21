import { expect, it } from 'vitest';

import {
	signInConfigurationSchema,
	vaultAdminOperatorConfigurationSchema,
} from '#sign-in-core/contracts/deployment-configuration';

const issuer = 'https://auth.example.invalid';
const audience = 'https://vault-ops.example.invalid';
const sub = '019f0000-0000-7000-8000-00000000d241';
const organizationId = '019f0000-0000-7000-8000-00000000d242';

const configuration = {
	issuer,
	mode: 'private',
	ownerEmail: 'owner@example.invalid',
	toolPortalOrigin: issuer,
	managementAudience: issuer + '/management',
	centralIdentityAudience: issuer + '/identity',
	centralAdminAudience: issuer + '/fleet',
	centralWebLinkAudience: 'central-ws-web',
	centralCliLinkAudience: 'central-ws-cli',
	centralWebSocketOrigin: 'wss://auth.example.invalid',
	centralPublicOrigin: issuer,
	adminPageClientId: 'fixture-page',
	ownerFleetCliClientId: 'fixture-fleet',
	ownerCliClientId: 'fixture-owner',
	ownerCliRedirectUri: 'http://127.0.0.1/callback',
	organizationStatementLifetimeSeconds: 10_368_000,
	organizationIds: [organizationId],
	turnstile: { kind: 'deployed', siteKey: 'fixture' },
	vaultAdminOperator: { allowedPersonIds: [sub], allowedAudiences: [audience] },
};

it('allows explicit operator configuration alongside the existing HTTPS staging entry', (): void => {
	expect(signInConfigurationSchema.parse(configuration).vaultAdminOperator).toEqual(
		configuration.vaultAdminOperator,
	);
	expect(
		signInConfigurationSchema.safeParse({
			...configuration,
			issuer: 'https://localhost',
			turnstile: { kind: 'disabled-for-staging' },
			stagingVerificationEntry: { kind: 'enabled' },
		}).success,
	).toBe(true);
});

it('requires HTTPS even on otherwise eligible HTTP loopback issuers', (): void => {
	const local = {
		...configuration,
		issuer: 'http://127.0.0.1',
		turnstile: { kind: 'local', siteKey: 'fixture' },
	};
	expect(
		signInConfigurationSchema.safeParse({ ...local, vaultAdminOperator: undefined }).success,
	).toBe(true);
	expect(signInConfigurationSchema.safeParse(local)).toMatchObject({
		success: false,
		error: { issues: [{ path: ['vaultAdminOperator'] }] },
	});
});

it.each([
	{ allowedPersonIds: [] },
	{ allowedAudiences: [] },
	{ allowedPersonIds: [sub, sub] },
	{ allowedAudiences: [audience, audience] },
	{ allowedPersonIds: [sub.toUpperCase()] },
	{ allowedPersonIds: ['invalid'] },
	{ allowedAudiences: ['http://vault-ops.example.invalid'] },
	{ extra: true },
])('rejects invalid or duplicate allowlist entries %j', (values): void => {
	expect(
		vaultAdminOperatorConfigurationSchema.safeParse({
			...configuration.vaultAdminOperator,
			...values,
		}).success,
	).toBe(false);
});

it.each([
	'managementAudience',
	'centralIdentityAudience',
	'centralAdminAudience',
	'centralWebLinkAudience',
	'centralCliLinkAudience',
])('isolates operator audiences from %s', (field): void => {
	const candidate = { ...configuration, [field]: audience };
	expect(
		signInConfigurationSchema.safeParse({ ...candidate, vaultAdminOperator: undefined }).success,
	).toBe(true);
	expect(signInConfigurationSchema.safeParse(candidate).success).toBe(false);
});
