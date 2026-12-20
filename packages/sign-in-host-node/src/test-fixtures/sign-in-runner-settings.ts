import { join } from 'node:path';

import type { z } from 'zod';

import type { nodeSignInSettingsSchema } from '#sign-in-host-node/sign-in-node-host';

type SignInRunnerSettings = Omit<
	z.input<typeof nodeSignInSettingsSchema>,
	'keyWrapKeks' | 'secret' | 'google' | 'github'
> & {
	readonly google: { readonly clientId: string };
	readonly github: { readonly clientId: string };
};

export const fixtureOrganizationId = '11111111-1111-7111-8111-111111111111';
export const fixtureStagingSecret = 'fixture-staging-secret-'.repeat(2);
export const fixtureSecrets = {
	keyWrapKeks: [
		{
			kek_id: '019f0000-0000-7000-8000-000000000002',
			role: 'write',
			generation: 1,
			key_b64url: 'A'.repeat(43),
		},
	],
	secret: 'planted-sign-in-secret-for-runner-proof',
	stagingVerificationSecret: fixtureStagingSecret,
	google: { clientSecret: 'fixture-google-secret' },
	github: { clientSecret: 'fixture-github-secret' },
};

export function signInRunnerSettings(props: {
	readonly root: string;
	readonly issuer?: string;
	readonly port?: number;
	readonly centralOrigin?: string;
}): SignInRunnerSettings {
	const centralOrigin = props.centralOrigin ?? 'https://central.example.invalid';
	return {
		dbIdentity: '019f0000-0000-7000-8000-000000000001',
		stateDirectory: join(props.root, 'state'),
		centralSocketPath: join(props.root, 'signin.sock'),
		hostname: '127.0.0.1',
		port: props.port ?? 0,
		configuration: {
			issuer: props.issuer ?? 'http://127.0.0.1:9000',
			mode: 'private',
			ownerEmail: 'owner@example.invalid',
			toolPortalOrigin: 'https://portal.example.invalid',
			managementAudience: 'https://portal.example.invalid/management',
			centralIdentityAudience: 'https://central.example.invalid/identity',
			centralAdminAudience: 'https://central.example.invalid/admin',
			centralWebLinkAudience: 'central-web-fixture',
			centralCliLinkAudience: 'central-cli-fixture',
			centralWebSocketOrigin: centralOrigin.replace(/^http/u, 'ws'),
			centralPublicOrigin: centralOrigin,
			adminPageClientId: 'fixture-admin-page',
			ownerFleetCliClientId: 'fixture-owner-fleet-cli',
			organizationStatementLifetimeSeconds: 10_368_000,
			organizationIds: [fixtureOrganizationId],
			ownerCliClientId: 'fixture-owner-cli',
			ownerCliRedirectUri: 'http://127.0.0.1/callback',
			turnstile: { kind: 'local', siteKey: 'fixture-site-key' },
		},
		google: { clientId: 'fixture-google-client' },
		github: { clientId: 'fixture-github-client' },
	};
}

export function settingsWithFixtureSecrets(
	settings: SignInRunnerSettings,
): z.input<typeof nodeSignInSettingsSchema> {
	return {
		...settings,
		...fixtureSecrets,
		google: { ...settings.google, ...fixtureSecrets.google },
		github: { ...settings.github, ...fixtureSecrets.github },
	};
}
