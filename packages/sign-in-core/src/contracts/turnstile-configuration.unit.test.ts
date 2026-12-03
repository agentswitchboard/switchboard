import { expect, test } from 'vitest';

import {
	isStagingHostIssuer,
	signInConfigurationSchema,
} from '#sign-in-core/contracts/deployment-configuration';

const configuration = {
	issuer: 'https://sign-in.example.invalid',
	mode: 'private',
	ownerEmail: 'owner@example.invalid',
	toolPortalOrigin: 'https://portal.example.invalid',
	managementAudience: 'https://portal.example.invalid/management',
	centralIdentityAudience: 'https://central.example.invalid/identity',
	centralAdminAudience: 'https://central.example.invalid/admin',
	centralWebLinkAudience: 'https://central.example.invalid/ws-web',
	centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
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

test('Turnstile accepts a deployed issuer with mandatory site configuration', () => {
	expect(signInConfigurationSchema.safeParse(configuration).success).toBe(true);
});

test.each(['localhost', 'localhost.', 'app.localhost', '127.0.0.1', '127.2.3.4', '[::1]'])(
	'Turnstile refuses deployed configuration for loopback issuer %s',
	(hostname: string): void => {
		expect(
			signInConfigurationSchema.safeParse({
				...configuration,
				issuer: `http://${hostname}:3000`,
			}).success,
		).toBe(false);
	},
);

test.each(['localhost', '127.0.0.1', '[::1]'])(
	'Turnstile accepts explicitly local configuration for %s',
	(hostname: string): void => {
		expect(
			signInConfigurationSchema.safeParse({
				...configuration,
				issuer: `http://${hostname}:3000`,
				turnstile: { ...configuration.turnstile, kind: 'local' },
			}).success,
		).toBe(true);
	},
);

test('Turnstile refuses a local profile on a non-local issuer', () => {
	expect(
		signInConfigurationSchema.safeParse({
			...configuration,
			turnstile: { ...configuration.turnstile, kind: 'local' },
		}).success,
	).toBe(false);
});

test('Turnstile refuses a verifier override in deployed configuration', () => {
	expect(
		signInConfigurationSchema.safeParse({
			...configuration,
			turnstile: {
				...configuration.turnstile,
				siteVerifyURLOverride: 'http://127.0.0.1:3001/siteverify',
			},
		}).success,
	).toBe(false);
});

test('Turnstile accepts a local verifier and refuses an external override', () => {
	const local = {
		...configuration,
		issuer: 'http://127.0.0.1:3000',
		turnstile: {
			...configuration.turnstile,
			kind: 'local',
			siteVerifyURLOverride: 'http://127.0.0.1:3001/siteverify',
		},
	};
	expect(signInConfigurationSchema.safeParse(local).success).toBe(true);
	expect(
		signInConfigurationSchema.safeParse({
			...local,
			turnstile: {
				...local.turnstile,
				siteVerifyURLOverride: 'https://untrusted.example.invalid/siteverify',
			},
		}).success,
	).toBe(false);
});

test('Turnstile must be configured explicitly', () => {
	const { turnstile: _turnstile, ...withoutCaptcha } = configuration;
	expect(signInConfigurationSchema.safeParse(withoutCaptcha).success).toBe(false);
});

const turnstileOff = { ...configuration, turnstile: { kind: 'disabled-for-staging' } };

test.each([
	'http://localhost:3000',
	'https://127.0.0.1:9443',
	'http://[::1]:3000',
	'https://worker.workers.dev:443',
	'https://worker.account.workers.dev',
	'https://m.t.ts.net:9443',
	'https://münchen.tailnet.ts.net',
])('Turnstile can be switched off for staging issuer %s', (issuer): void => {
	expect(isStagingHostIssuer(new URL(issuer))).toBe(true);
	expect(signInConfigurationSchema.parse({ ...turnstileOff, issuer }).turnstile).toEqual({
		kind: 'disabled-for-staging',
	});
});

test.each([
	'https://auth.example.invalid',
	'https://localhost.evil.com',
	'http://127.0.0.2:3000',
	'http://app.localhost',
	'https://localhost.',
	'https://m.t.ts.net.',
	'https://ts.net',
	'https://tailnet.ts.net',
	'https://a.b.c.ts.net',
	'https://-m.t.ts.net',
	'https://m.t-.ts.net',
	'https://m_.t.ts.net',
	`https://${'a'.repeat(64)}.t.ts.net`,
	'https://worker.workers.dev:8443',
	'https://workers.dev',
	'https://a.b.c.workers.dev',
	'https://worker.workers.dev.evil.com',
	'https://m.t.ts.net.example.com',
	'https://m.t.ts.nët',
	'http://m.t.ts.net',
	'http://worker.workers.dev',
	'ftp://localhost',
	'https://user:password@m.t.ts.net',
	'https://user@worker.workers.dev',
])('Turnstile cannot be switched off for issuer %s', (issuer): void => {
	expect(isStagingHostIssuer(new URL(issuer))).toBe(false);
	const parsed = signInConfigurationSchema.safeParse({ ...turnstileOff, issuer });
	expect(parsed.error?.issues).toEqual([
		expect.objectContaining({
			path: ['turnstile', 'kind'],
			message:
				'Turnstile can be disabled only on a loopback, *.workers.dev or *.ts.net staging issuer',
		}),
	]);
});

test('the off variant has no site key or siteverify override', () => {
	const issuer = 'https://m.t.ts.net';
	expect(
		signInConfigurationSchema.safeParse({
			...turnstileOff,
			issuer,
			turnstile: { ...turnstileOff.turnstile, siteKey: 'test-only' },
		}).success,
	).toBe(false);
	expect(
		signInConfigurationSchema.safeParse({
			...turnstileOff,
			issuer,
			turnstile: {
				...turnstileOff.turnstile,
				siteVerifyURLOverride: 'http://localhost:1234/verify',
			},
		}).success,
	).toBe(false);
});

test.each(['https://m.t.ts.net', 'https://worker.workers.dev'])(
	'Turnstile off still requires wss for %s',
	(issuer) => {
		expect(
			signInConfigurationSchema.safeParse({
				...turnstileOff,
				issuer,
				centralWebSocketOrigin: 'ws://127.0.0.1:9000',
			}).error?.issues,
		).toEqual([expect.objectContaining({ path: ['centralWebSocketOrigin'] })]);
	},
);

test('Turnstile off accepts ws for a loopback issuer', () => {
	const centralWebSocketOrigin = 'ws://127.0.0.1:9000';
	expect(
		signInConfigurationSchema.safeParse({
			...turnstileOff,
			issuer: 'http://127.0.0.1:3000',
			centralWebSocketOrigin,
		}).success,
	).toBe(true);
});

test('D17 allows a canonical tailnet issuer to enable both staging settings', () => {
	const parsed = signInConfigurationSchema.parse({
		...turnstileOff,
		issuer: 'https://m.t.ts.net',
		stagingVerificationEntry: { kind: 'enabled' },
	});
	expect(parsed.turnstile).toEqual({ kind: 'disabled-for-staging' });
	expect(parsed.stagingVerificationEntry).toEqual({ kind: 'enabled' });
});
