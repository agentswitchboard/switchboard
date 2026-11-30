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
	// A Worker hostname, but not one Cloudflare serves a Worker on: a port, three labels, a label
	// that starts or ends with a hyphen.
	'https://staging-auth.agentswitchboard-staging.workers.dev:8443',
	'https://a.staging-auth.agentswitchboard-staging.workers.dev',
	'https://-staging.workers.dev',
	'https://staging-.workers.dev',
	'https://owner:secret@staging-auth.agentswitchboard-staging.workers.dev',
])('refuses the staging verification entry on the deployed issuer %s', (issuer): void => {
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

it.each([
	// Loopback for local Turnstile, but not one of the exact loopback hosts the entry allows.
	'http://staging.localhost:9000',
	'http://localhost.:9000',
	'http://127.0.0.2:9000',
])('refuses the staging verification entry on the loopback-like issuer %s', (issuer): void => {
	const parsed = signInConfigurationSchema.safeParse({ ...localConfiguration(issuer), ...enabled });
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

it.each([{}, enabled])(
	'reports an issuer that is not a URL as a parse failure instead of throwing (%o)',
	(extra): void => {
		const parsed = signInConfigurationSchema.safeParse({
			...deployedConfiguration('not a url'),
			...extra,
		});
		expect(parsed.success).toBe(false);
		expect(parsed.error?.issues).toContainEqual(expect.objectContaining({ path: ['issuer'] }));
	},
);

it.each([
	['https://staging-auth.agentswitchboard-staging.workers.dev', deployedConfiguration],
	['https://staging-auth.workers.dev', deployedConfiguration],
	['http://127.0.0.1:9000', localConfiguration],
	['http://localhost:9000', localConfiguration],
	['http://[::1]:9000', localConfiguration],
] as const)('accepts the entry on the staging issuer %s', (issuer, shape): void => {
	const parsed = signInConfigurationSchema.safeParse({ ...shape(issuer), ...enabled });
	expect(parsed.success).toBe(true);
	expect(parsed.data?.stagingVerificationEntry).toEqual({ kind: 'enabled' });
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

it('configures the staging secret only from 32 or more visible ASCII characters with no comma', (): void => {
	const exactly32 = 'a'.repeat(32);
	const symbols = `${'A1'.repeat(14)}!~-_`;

	expect(parseStagingVerificationSecret(undefined)).toEqual({ kind: 'absent' });
	expect(parseStagingVerificationSecret('')).toEqual({ kind: 'absent' });
	expect(parseStagingVerificationSecret(exactly32)).toEqual({
		kind: 'configured',
		secret: exactly32,
	});
	expect(parseStagingVerificationSecret(symbols)).toEqual({ kind: 'configured', secret: symbols });
	for (const refused of [
		'a'.repeat(31),
		`${'a'.repeat(32)} `,
		`${'a'.repeat(16)}\n${'a'.repeat(16)}`,
		`${'a'.repeat(16)},${'a'.repeat(16)}`,
		// Eleven three-byte characters: 33 bytes, but not ASCII.
		'€'.repeat(11),
	])
		expect(parseStagingVerificationSecret(refused)).toEqual({
			kind: 'refused',
			reason: 'malformed',
		});
});

it.each([123, true, { secret: 'a'.repeat(32) }, null])(
	'refuses a staging secret binding that is not text (%o) without throwing',
	(binding): void => {
		expect(parseStagingVerificationSecret(binding)).toEqual({
			kind: 'refused',
			reason: 'not-text',
		});
	},
);
