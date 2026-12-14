// @vitest-environment jsdom
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { afterEach, expect, it, vi } from 'vitest';

import * as providerConfiguration from '#sign-in-core/better-auth/provider-configuration';
import {
	createSignInHttpHandler,
	type SignInHttpConfiguration,
	type SignInHttpHandlerOptions,
} from '#sign-in-core/better-auth/sign-in-http-handler';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import { organizationMembershipSchema } from '#sign-in-core/contracts/organization-membership';
import * as pageNonce from '#sign-in-core/contracts/page-nonce';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import type { SignInSpanAttributes, SignInTracer } from '#sign-in-core/contracts/sign-in-tracing';
import { mountSignInIslands } from '#sign-in-core/pages/islands/sign-in-pages-island';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';
import { availableStoreValue } from '#sign-in-core/storage/store-query-results';

const issuer = 'http://127.0.0.1:9000';
const organizationId = '22222222-2222-7222-8222-222222222222';

/** Real HTTP handler backed by an empty sqlite-proxy (no session rows), for signed-out front-door checks. */
function createTestHandler(
	options: SignInHttpHandlerOptions = {},
	configureStore: (store: SignInHttpConfiguration['store']) => SignInHttpConfiguration['store'] = (
		store,
	) => store,
): (request: Request) => Promise<Response> {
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
		organizationIds: [organizationId],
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
		store: configureStore(store),
		platform,
		configuration,
		secret: 'test-only-provider-secret-'.repeat(3),
		turnstileSecret: { kind: 'missing' },
		google: { clientId: 'test-google', clientSecret: 'test-only-google-secret' },
		github: { clientId: 'test-github', clientSecret: 'test-only-github-secret' },
	};
	return createSignInHttpHandler(httpConfiguration, options);
}

afterEach(() => {
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

it('redirects signed-out GET / to /sign-in instead of returning 404 JSON', async () => {
	const handler = createTestHandler();
	const response = await handler(new Request(`${issuer}/`, { method: 'GET' }));
	expect(response.status).toBe(303);
	expect(response.headers.get('location')).toBe('/sign-in');
	expect(response.headers.get('cache-control')).toBe('no-store');
});

it('renders a clean escaped HTML error page on GET /api/auth/error instead of 404 JSON', async () => {
	const handler = createTestHandler();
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
	const handler = createTestHandler();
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
	const handler = createTestHandler();
	const response = await handler(new Request(`${issuer}/consent`, { method: 'GET' }));
	expect(response.status).toBe(303);
	expect(response.headers.get('location')).toBe('/sign-in');
});

it('redirects unauthenticated GET /owner-ready to /sign-in instead of rendering signed-in UI', async () => {
	const handler = createTestHandler();
	const response = await handler(new Request(`${issuer}/owner-ready`, { method: 'GET' }));
	expect(response.status).toBe(303);
	expect(response.headers.get('location')).toBe('/sign-in');
	expect(await response.text()).toBe('');
});

it('traces both request paths without changing their responses, even when the tracer throws', async (): Promise<void> => {
	const sessionId = '11111111-1111-7111-8111-111111111112';
	const personId = '11111111-1111-7111-8111-111111111113';
	const email = 'owner@example.invalid';
	const now = new Date('2040-01-01T00:00:00Z');
	const membership = organizationMembershipSchema.parse({
		organizationId,
		organizationName: 'Fixture',
		personId,
		role: 'owner',
	});
	const membershipsForPerson = vi.fn(async () => availableStoreValue([membership]));
	const configureStore = (
		store: SignInHttpConfiguration['store'],
	): SignInHttpConfiguration['store'] => ({
		...store,
		organizations: { ...store.organizations, membershipsForPerson },
		persons: { ...store.persons, isPersonSessionActive: async () => availableStoreValue(true) },
	});
	const createProvider = providerConfiguration.createSignInProvider;
	vi.spyOn(providerConfiguration, 'createSignInProvider').mockImplementation((props) => {
		const provider = createProvider(props);
		vi.spyOn(provider.api, 'getSession').mockImplementation(async (input) =>
			new Headers(input?.headers).get('cookie') === 'better-auth.session_token=admin-fixture'
				? {
						session: {
							id: sessionId,
							userId: personId,
							activeOrganizationId: organizationId,
							expiresAt: now,
							createdAt: now,
							updatedAt: now,
							token: 'session-fixture',
						},
						user: {
							id: personId,
							name: 'Fixture',
							email,
							emailVerified: true,
							createdAt: now,
							updatedAt: now,
						},
					}
				: null,
		);
		vi.spyOn(provider.api, 'hasPermission').mockResolvedValue({ success: true, error: null });
		return provider;
	});
	vi.spyOn(pageNonce, 'mintPageNonce').mockReturnValue(
		pageNonce.pageNonceSchema.parse('0'.repeat(32)),
	);
	const spans: { readonly name: string; readonly attributes: SignInSpanAttributes }[] = [];
	const tracer: SignInTracer = {
		async withSpan<TResult>(
			name: string,
			attributes: SignInSpanAttributes,
			run: () => Promise<TResult>,
		): Promise<TResult> {
			spans.push({ name, attributes });
			if (name === 'sign-in.org-admin.session') throw new Error('trace start failed');
			await run();
			throw new Error('trace finalization failed');
		},
	};
	const baseline = createTestHandler({}, configureStore);
	const traced = createTestHandler({ tracer }, configureStore);
	const adminRequest = new Request(`${issuer}/organization-admin?email=${email}`, {
		headers: { cookie: 'better-auth.session_token=admin-fixture' },
	});
	const mintRequest = new Request(
		`${issuer}/api/fleet/organizations/${organizationId}/ws/web-token?token=fixture`,
		{
			method: 'POST',
			headers: {
				cookie: 'better-auth.session_token=mint-fixture',
				origin: issuer,
				'content-type': 'application/json',
			},
			body: '{}',
		},
	);

	const tracedAdmin = await traced(adminRequest.clone());
	const tracedMint = await traced(mintRequest.clone());
	const baselineAdmin = await baseline(adminRequest);
	const baselineMint = await baseline(mintRequest);

	expect([tracedAdmin.status, tracedMint.status]).toEqual([200, 401]);
	await Promise.all(
		(
			[
				[tracedAdmin, baselineAdmin],
				[tracedMint, baselineMint],
			] as const
		).map(async ([observed, expected]): Promise<void> => {
			expect(observed.status).toBe(expected.status);
			expect([...observed.headers]).toEqual([...expected.headers]);
			expect(await observed.text()).toBe(await expected.text());
		}),
	);
	expect(membershipsForPerson).toHaveBeenCalledTimes(2);
	expect(spans).toEqual([
		{ name: 'sign-in.org-admin.session', attributes: { 'url.route': '/organization-admin' } },
		{ name: 'sign-in.org-admin.memberships', attributes: { 'url.route': '/organization-admin' } },
		{ name: 'sign-in.org-admin.permission', attributes: { 'url.route': '/organization-admin' } },
		{
			name: 'sign-in.person-link-mint.browser-session',
			attributes: { 'url.route': '/api/fleet/organizations/:id/ws/web-token' },
		},
		{
			name: 'sign-in.person-link-mint.authorize-and-sign',
			attributes: { 'url.route': '/api/fleet/organizations/:id/ws/web-token' },
		},
	]);
});

it.each([
	['/me', 401, { kind: 'signed-out', signInLocation: '/sign-in' }],
	[
		'/approvals/' + organizationId,
		401,
		{ kind: 'signed-out', signInLocation: '/sign-in?approval=' + organizationId },
	],
	['/approvals/NOT-UUID', 404, { kind: 'refused' }],
	['//other.invalid', 404, { kind: 'refused' }],
] as const)('serves uncached context for %s without a session', async (route, status, expected) => {
	const response = await createTestHandler()(
		new Request(issuer + '/api/fleet/signed-in-route-context?route=' + encodeURIComponent(route)),
	);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.status).toBe(status);
	expect(await response.json()).toEqual(expected);
});
it('refuses bearer authorization before any cookie session lookup', async () => {
	const response = await createTestHandler()(
		new Request(issuer + '/api/fleet/signed-in-route-context?route=/me', {
			headers: { authorization: 'Bearer fixture' },
		}),
	);
	expect(response.status).toBe(403);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(await response.json()).toEqual({ kind: 'refused' });
});
