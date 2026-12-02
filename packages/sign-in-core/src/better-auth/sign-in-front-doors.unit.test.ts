// @vitest-environment jsdom
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { afterEach, expect, it, vi } from 'vitest';

import {
	createSignInHttpHandler,
	type SignInHttpConfiguration,
} from '#sign-in-core/better-auth/sign-in-http-handler';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import { mountSignInIslands } from '#sign-in-core/pages/islands/sign-in-pages-island';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';

const issuer = 'http://127.0.0.1:9000';

/** Real HTTP handler backed by an empty sqlite-proxy (no session rows), for signed-out front-door checks. */
function createSignedOutHandler(): (request: Request) => Promise<Response> {
	const database = drizzle(async () => ({ rows: [] }), { schema: signInSchema });
	const platform = {
		requestLimiter: { allow: async () => ({ kind: 'allowed' }) },
		clock: { now: () => epochMillisecondsSchema.parse(2_208_988_800_000) },
		deadlines: {
			start: () => ({ signal: new AbortController().signal, cancel: (): void => undefined }),
		},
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
		issuer,
		mode: 'private',
		ownerEmail: 'owner@example.invalid',
		toolPortalOrigin: 'https://portal.invalid',
		managementAudience: 'https://portal.invalid/management',
		centralIdentityAudience: 'https://central.example.invalid/identity',
		centralAdminAudience: 'https://central.example.invalid/admin',
		centralWebLinkAudience: 'https://central.example.invalid/ws-web',
		centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
		centralWebSocketOrigin: 'ws://127.0.0.1:9100',
		centralPublicOrigin: 'http://127.0.0.1:9100',
		adminPageClientId: 'admin-page-local',
		ownerFleetCliClientId: 'owner-fleet-cli-local',
		organizationStatementLifetimeSeconds: 10_368_000,
		organizationIds: ['22222222-2222-7222-8222-222222222222'],
		ownerCliClientId: 'owner-cli',
		ownerCliRedirectUri: 'http://127.0.0.1/callback',
		turnstile: { kind: 'local', siteKey: 'test-only-site-key' },
	});
	const store = createSignInStore({
		openDatabase: () => database,
		platform,
		ownerEmail: configuration.ownerEmail,
	});
	const httpConfiguration: SignInHttpConfiguration = {
		openDatabase: () => database,
		store,
		platform,
		configuration,
		secret: 'test-only-provider-secret-'.repeat(3),
		turnstileSecret: { kind: 'missing' },
		google: { clientId: 'test-google', clientSecret: 'test-only-google-secret' },
		github: { clientId: 'test-github', clientSecret: 'test-only-github-secret' },
	};
	return createSignInHttpHandler(httpConfiguration);
}

afterEach(() => {
	document.body.replaceChildren();
});

it('redirects signed-out GET / to /sign-in instead of returning 404 JSON', async () => {
	const handler = createSignedOutHandler();
	const response = await handler(new Request(`${issuer}/`, { method: 'GET' }));
	expect(response.status).toBe(303);
	expect(response.headers.get('location')).toBe('/sign-in');
	expect(response.headers.get('cache-control')).toBe('no-store');
});

it('renders a clean escaped HTML error page on GET /api/auth/error instead of 404 JSON', async () => {
	const handler = createSignedOutHandler();
	const response = await handler(
		new Request(`${issuer}/api/auth/error?error=not-allowed`, { method: 'GET' }),
	);
	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
	const html = await response.text();
	document.open();
	document.write(html);
	document.close();
	mountSignInIslands(document);
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sb-view="auth-error"]')).not.toBeNull();
	});
	expect(document.body.textContent).toContain('Back to Sign in');
	expect(document.body.textContent).toContain('not-allowed');
});

it('neither injects nor echoes non-slug XSS payloads in GET /api/auth/error?error=...', async () => {
	const handler = createSignedOutHandler();
	const response = await handler(
		new Request(
			`${issuer}/api/auth/error?error=${encodeURIComponent('<script>alert(1)</script>')}`,
			{ method: 'GET' },
		),
	);
	expect(response.status).toBe(200);
	const html = await response.text();
	expect(html).not.toContain('<script>alert(1)</script>');
	expect(html).not.toContain('&lt;script&gt;');
	expect(html).not.toContain('alert(1)');
	document.open();
	document.write(html);
	document.close();
	mountSignInIslands(document);
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sb-view="auth-error"]')).not.toBeNull();
	});
	expect(document.querySelector('code')).toBeNull();
	expect(document.body.textContent).toContain('Something went wrong while signing you in.');
	expect(document.body.textContent).toContain('Back to Sign in');
});

it('redirects signed-out GET /consent to /sign-in instead of returning 404 JSON', async () => {
	const handler = createSignedOutHandler();
	const response = await handler(new Request(`${issuer}/consent`, { method: 'GET' }));
	expect(response.status).toBe(303);
	expect(response.headers.get('location')).toBe('/sign-in');
});

it('redirects unauthenticated GET /owner-ready to /sign-in instead of rendering signed-in UI', async () => {
	const handler = createSignedOutHandler();
	const response = await handler(new Request(`${issuer}/owner-ready`, { method: 'GET' }));
	expect(response.status).toBe(303);
	expect(response.headers.get('location')).toBe('/sign-in');
	expect(await response.text()).toBe('');
});
