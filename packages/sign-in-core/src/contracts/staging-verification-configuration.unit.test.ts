import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import {
	isStagingVerificationIssuer,
	signInConfigurationSchema,
} from '#sign-in-core/contracts/deployment-configuration';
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
	'The staging verification entry requires a canonical loopback, HTTPS workers.dev or HTTPS tailnet origin';

it.each([
	'https://auth.getagentswitchboard.com',
	'https://auth.getagentswitchboard.dev',
	'https://getagentswitchboard.com',
	'https://getagentswitchboard.dev',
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
	'https://staging.workers.dev:443',
	'https://STAGING.workers.dev',
	'https://%73taging.workers.dev',
	'https://staging.workers.dev.',
	'https://xn--bcher-kva.workers.dev',
	'https://staging.xn--bcher-kva.workers.dev',
	'https://bücher.workers.dev',
	'https://a.ts.net',
	'https://a.b.c.ts.net',
	'https://a.b.ts.net.',
	'https://A.b.ts.net',
	'https://%61.b.ts.net',
	'https://a%2eb.ts.net',
	'https://ａ.b.ts.net',
	'https://xn--bcher-kva.b.ts.net',
	'https://a.xn--bcher-kva.ts.net',
	'https://a.b.ts.net:0443',
	'http://a.b.ts.net',
	'https://a.b.ts.net@auth.getagentswitchboard.com',
	'https://@a.b.ts.net',
	'https://a.b.ts.net?',
	'https://a.b.ts.net?q=1',
	'https://a.b.ts.net#',
	'https://a.b.ts.net#fragment',
	'https://a.b.ts.net/',
	'https://a.b.ts.net/path',
	'https:a.b.ts.net',
	'https:///a.b.ts.net',
	' https://a.b.ts.net',
	'https://a.b.ts.net\t',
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
	'http://LOCALHOST:9000',
	'http://127.1:9000',
	'http://[0:0:0:0:0:0:0:1]:9000',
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
	['https://staging-mac.proof-tailnet.ts.net', deployedConfiguration],
	['https://staging-mac.proof-tailnet.ts.net:8443', deployedConfiguration],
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

it('checks the normalized form when given a URL object', (): void => {
	expect(isStagingVerificationIssuer(new URL('https://a.b.ts.net:8443'))).toBe(true);
	for (const url of [
		'https://a.b.ts.net?',
		'https://a.b.ts.net#',
		'https://user@a.b.ts.net',
		'https://xn--bcher-kva.b.ts.net',
		'https://a.b.ts.net/other',
		'https://auth.getagentswitchboard.dev',
	])
		expect(isStagingVerificationIssuer(new URL(url)), url).toBe(false);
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

function offersStagingEntry(issuer: string): boolean {
	return signInConfigurationSchema.safeParse({ ...deployedConfiguration(issuer), ...enabled })
		.success;
}

it('Hegel: only canonical staging origins in the generated host families offer the entry', () => {
	hegel.test(
		(trial) => {
			const machine = trial.draw(
				generators.text({ alphabet: 'abcdefghijklmnopqrstuvwxyz', minSize: 1, maxSize: 63 }),
			);
			const domain = trial.draw(
				generators.text({
					alphabet: 'abcdefghijklmnopqrstuvwxyz0123456789',
					minSize: 1,
					maxSize: 63,
				}),
			);
			const port = trial.draw(generators.integers({ minValue: 444, maxValue: 65_535 }));
			const tailnet = `https://${machine}.${domain}.ts.net:${port}`;
			const worker = `https://${machine}.${domain}.workers.dev`;
			expect(offersStagingEntry(tailnet), tailnet).toBe(true);
			expect(offersStagingEntry(worker), worker).toBe(true);
			for (const spelling of [
				`https://${machine}.ts.net:${port}`,
				`https://${machine}.extra.${domain}.ts.net:${port}`,
				`https://${machine}.${domain}.ts.net.:${port}`,
				`https://${machine.toUpperCase()}.${domain}.ts.net:${port}`,
				`http://${machine}.${domain}.ts.net:${port}`,
				`${worker}:${port}`,
				`${tailnet}?`,
				`${worker}#`,
				`https://${machine}.${domain}.getagentswitchboard.com`,
				`https://${machine}.${domain}.getagentswitchboard.dev`,
			]) {
				expect(offersStagingEntry(spelling), spelling).toBe(false);
			}
		},
		{ testCases: 200, derandomize: true, database: hegel.Database.disabled },
	);
});
