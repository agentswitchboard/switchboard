import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { expect, it } from 'vitest';

import { createSignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';

it.each(['deployed', 'disabled-for-staging'] as const)(
	'assembles the provider with its native limiter when Turnstile is %s',
	(turnstileMode) => {
		// This process-local storage stand-in never reaches a real database. The
		// claim is the real provider's configuration, independent of storage startup.
		const database = drizzle(
			async () => {
				throw new Error('Provider option test must not query storage');
			},
			{ schema: signInSchema },
		);
		const platform = {
			// The test claims native provider configuration, outside the outer port.
			requestLimiter: { allow: async () => ({ kind: 'allowed' }) },
			clock: { now: () => epochMillisecondsSchema.parse(2_208_988_800_000) },
			ids: { nextId: () => uuid7Schema.parse('11111111-1111-7111-8111-111111111111') },
			runAtomically: async () => ({ kind: 'failed', reason: 'database-error' }),
			centralClient: {
				readStatementDigest: async () => ({ kind: 'unavailable', reason: 'unavailable' }),
				pushAuthorizationRevision: async () => ({ kind: 'unknown', reason: 'unavailable' }),
				provisionOrganization: async () => ({ kind: 'unknown', reason: 'unavailable' }),
			},
			log: (): void => undefined,
			crypto: globalThis.crypto,
		} satisfies SignInPlatform;
		const configuration = signInConfigurationSchema.parse({
			issuer: 'https://proof.workers.dev',
			mode: 'private',
			ownerEmail: 'owner@example.invalid',
			toolPortalOrigin: 'https://portal.invalid',
			managementAudience: 'https://portal.invalid/management',
			centralIdentityAudience: 'https://central.example.invalid/identity',
			centralAdminAudience: 'https://central.example.invalid/admin',
			centralWebLinkAudience: 'https://central.example.invalid/ws-web',
			centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
			centralWebSocketOrigin: 'wss://central.example.invalid',
			centralPublicOrigin: 'https://central.example.invalid',
			adminPageClientId: 'admin-page-local',
			ownerFleetCliClientId: 'owner-fleet-cli-local',
			organizationStatementLifetimeSeconds: 10_368_000,
			organizationIds: ['22222222-2222-7222-8222-222222222222'],
			ownerCliClientId: 'owner-cli',
			ownerCliRedirectUri: 'http://127.0.0.1/callback',
			turnstile:
				turnstileMode === 'deployed'
					? { kind: 'deployed', siteKey: 'test-only-site-key' }
					: { kind: 'disabled-for-staging' },
		});
		const provider = createSignInProvider({
			openDatabase: () => database,
			store: createSignInStore({
				openDatabase: () => database,
				platform,
				ownerEmail: configuration.ownerEmail,
			}),
			platform,
			configuration,
			secret: 'test-only-provider-secret-'.repeat(3),
			turnstileSecret: { kind: 'missing' },
			google: { clientId: 'test-google', clientSecret: 'test-only-google-secret' },
			github: { clientId: 'test-github', clientSecret: 'test-only-github-secret' },
			authority: { kind: 'public' },
			requestState: createProviderRequestState(),
		});
		// R52 explicitly fixes this layer even in tests/development. Native defaults
		// instead depend on NODE_ENV and therefore do not meet that requirement.
		expect(provider.options.rateLimit).toMatchObject({
			enabled: true,
			storage: 'memory',
			window: 10,
			max: 100,
		});
		const pluginIds = provider.options.plugins.map((plugin): string => plugin.id);
		expect(pluginIds.filter((id) => id === 'captcha')).toHaveLength(
			turnstileMode === 'deployed' ? 2 : 0,
		);
		expect(pluginIds).toContain('oauth-provider');
		expect(pluginIds).toContain('passkey');
	},
);
