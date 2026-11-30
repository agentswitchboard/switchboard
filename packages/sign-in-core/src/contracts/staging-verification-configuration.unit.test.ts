import { expect, it } from 'vitest';

import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import { parseStagingVerificationSecret } from '#sign-in-core/contracts/staging-verification-secret';

/** A deployed configuration on `issuer`, the shape every production deployment parses. */
function deployedConfiguration(issuer: string): Record<string, unknown> {
	return {
		issuer,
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
	};
}
function localConfiguration(issuer: string): Record<string, unknown> {
	return {
		...deployedConfiguration(issuer),
		turnstile: { kind: 'local', siteKey: '1x00000000000000000000AA' },
	};
}
const enabled = { stagingVerificationEntry: { kind: 'enabled' } } as const;
const stagingIssueMessage =
	'The staging verification entry is offered only on a loopback or https://*.workers.dev issuer';

it.each([
	'https://auth.getagentswitchboard.com',
	'https://auth.getagentswitchboard.dev',
	'https://sign-in.example.invalid',
	// Look-alikes of the staging suffix are custom domains too.
	'https://workers.dev',
	'https://staging.workers.dev.example.invalid',
	'https://staging-workers.dev',
	'https://evil.example.invalid/.workers.dev',
])('refuses the staging verification entry on the custom-domain issuer %s', (issuer): void => {
	// Act
	const parsed = signInConfigurationSchema.safeParse({
		...deployedConfiguration(issuer),
		...enabled,
	});

	// Assert: the configuration fails closed, on the entry itself.
	expect(parsed.success).toBe(false);
	expect(parsed.error?.issues).toContainEqual(
		expect.objectContaining({ path: ['stagingVerificationEntry'], message: stagingIssueMessage }),
	);
});

it('refuses the entry on a workers.dev issuer reached over cleartext http', (): void => {
	const parsed = signInConfigurationSchema.safeParse({
		...deployedConfiguration('http://staging-auth.agentswitchboard-staging.workers.dev'),
		...enabled,
	});
	expect(parsed.error?.issues).toContainEqual(
		expect.objectContaining({ path: ['stagingVerificationEntry'] }),
	);
});

it('accepts the entry on the staging workers.dev issuer and on loopback issuers', (): void => {
	// Act
	const staging = signInConfigurationSchema.safeParse({
		...deployedConfiguration('https://staging-auth.agentswitchboard-staging.workers.dev'),
		...enabled,
	});
	const loopback = ['http://127.0.0.1:9000', 'http://localhost:9000'].map((issuer) =>
		signInConfigurationSchema.safeParse({ ...localConfiguration(issuer), ...enabled }),
	);

	// Assert
	expect(staging.success).toBe(true);
	expect(staging.data?.stagingVerificationEntry).toEqual({ kind: 'enabled' });
	for (const parsed of loopback) expect(parsed.success).toBe(true);
});

it('leaves the entry absent by default, and refuses any other entry shape', (): void => {
	const production = signInConfigurationSchema.parse(
		deployedConfiguration('https://auth.getagentswitchboard.com'),
	);
	expect(production.stagingVerificationEntry).toBeUndefined();
	for (const entry of [{ kind: 'disabled' }, { kind: 'enabled', secret: 'x' }, true])
		expect(
			signInConfigurationSchema.safeParse({
				...localConfiguration('http://127.0.0.1:9000'),
				stagingVerificationEntry: entry,
			}).success,
		).toBe(false);
});

it('configures the staging secret only from 32 or more UTF-8 bytes with no whitespace', (): void => {
	const exactly32 = 'a'.repeat(32);
	// Eleven three-byte characters are 33 bytes but only 11 code units.
	const multibyte = '€'.repeat(11);

	expect(parseStagingVerificationSecret(undefined)).toEqual({ kind: 'absent' });
	expect(parseStagingVerificationSecret('')).toEqual({ kind: 'absent' });
	expect(parseStagingVerificationSecret(exactly32)).toEqual({
		kind: 'configured',
		secret: exactly32,
	});
	expect(parseStagingVerificationSecret(multibyte)).toEqual({
		kind: 'configured',
		secret: multibyte,
	});
	for (const refused of [
		'a'.repeat(31),
		`${'a'.repeat(32)} `,
		`${'a'.repeat(16)}\n${'a'.repeat(16)}`,
	])
		expect(parseStagingVerificationSecret(refused)).toEqual({
			kind: 'refused',
			reason: 'too-short-or-malformed',
		});
});
