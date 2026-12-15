import {
	stagingVerificationOwnerSessionPath,
	trustedSignInClientAddressHeader,
} from '@agent-collaboration/sign-in-core';
import { createSignInHttpHandler } from '@agent-collaboration/sign-in-core/better-auth';
import { expect, it, vi } from 'vitest';

import { signInWorkerConfiguration } from '#sign-in-host-cloudflare/worker-configuration';

const stagingSecret = 'fixture-staging-secret-'.repeat(2);

it.each([
	'https://getagentswitchboard.com',
	'https://auth.getagentswitchboard.com',
	'https://getagentswitchboard.dev',
	'https://auth.getagentswitchboard.dev',
])(
	'keeps the staging route unoffered on %s and refuses any supplied staging binding',
	async (issuer): Promise<void> => {
		const unexpectedStorage = vi.fn((): never => {
			throw new Error('The staging refusal must precede storage');
		});
		const limiter = { limit: async () => ({ success: true }) } satisfies RateLimit;
		const bindings = {
			DB: {
				prepare: unexpectedStorage,
				batch: unexpectedStorage,
				exec: unexpectedStorage,
				dump: unexpectedStorage,
				withSession: unexpectedStorage,
			},
			CENTRAL: { fetch: unexpectedStorage, connect: unexpectedStorage },
			SIGN_IN_ATTEMPTS: limiter,
			AUTH_REQUESTS: limiter,
			PERSON_LINK_TOKENS: limiter,
			SIGN_IN_CONFIGURATION: JSON.stringify({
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
				turnstile: { kind: 'deployed', siteKey: 'fixture-site-key' },
			}),
			GOOGLE_CLIENT_ID: 'fixture-google',
			GITHUB_CLIENT_ID: 'fixture-github',
			TURNSTILE_SECRET_KEY: 'fixture-turnstile-secret',
			AUTH_SECRET: 'fixture-auth-secret-'.repeat(2),
			GOOGLE_CLIENT_SECRET: 'fixture-google-secret',
			GITHUB_CLIENT_SECRET: 'fixture-github-secret',
		} satisfies AuthWorkerEnv;

		const production = signInWorkerConfiguration(bindings);
		expect(production.configuration.stagingVerificationEntry).toBeUndefined();
		expect(production.stagingVerificationSecret).toEqual({ kind: 'absent' });
		const response = await createSignInHttpHandler(production)(
			new Request(new URL(stagingVerificationOwnerSessionPath, issuer), {
				method: 'POST',
				headers: {
					authorization: `Bearer ${stagingSecret}`,
					'content-type': 'application/json',
					[trustedSignInClientAddressHeader]: '192.0.2.10',
				},
				body: '{}',
			}),
		);
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: 'not-found' });
		expect(response.headers.has('set-cookie')).toBe(false);

		for (const supplied of [stagingSecret, 'short-fixture', '', 123]) {
			const contaminated = { ...bindings, STAGING_VERIFICATION_SECRET: supplied };
			expect(() => signInWorkerConfiguration(contaminated)).toThrow(
				/^Remove the staging verification secret from the production Worker$/u,
			);
		}
		expect(unexpectedStorage).not.toHaveBeenCalled();
		const withSession = vi.fn((): D1DatabaseSession => ({
			prepare: unexpectedStorage,
			batch: unexpectedStorage,
			getBookmark: () => null,
		}));
		const requestBindings = { ...bindings, DB: { ...bindings.DB, withSession } };
		const firstRequest = signInWorkerConfiguration(requestBindings);
		const secondRequest = signInWorkerConfiguration(requestBindings);
		expect(firstRequest.openDatabase()).toBe(firstRequest.openDatabase());
		expect(withSession).toHaveBeenCalledTimes(1);
		expect(secondRequest.openDatabase()).not.toBe(firstRequest.openDatabase());
		expect(withSession).toHaveBeenCalledTimes(2);
		expect(secondRequest.configuration).toBe(firstRequest.configuration);
		expect(Object.isFrozen(firstRequest.configuration)).toBe(true);
	},
);
