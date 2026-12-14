// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs';

import { createBrowserHistory, createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import * as providerConfiguration from '#sign-in-core/better-auth/provider-configuration';
import {
	createSignInHttpHandler,
	type SignInHttpConfiguration,
	type SignInHttpHandlerOptions,
} from '#sign-in-core/better-auth/sign-in-http-handler';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import { organizationMembershipSchema } from '#sign-in-core/contracts/organization-membership';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';
import { availableStoreValue } from '#sign-in-core/storage/store-query-results';
import { signInPageJsAssets } from '#sign-in-page-assets';

import { signedInAppStateSchema } from './sign-in-island-state';
import { createSignedInApp, loadSignedInRoute } from './signed-in-app-factory';

const issuer = 'http://127.0.0.1:9000';
const organizationId = '22222222-2222-7222-8222-222222222222';

/** The front-door fixture uses sqlite-proxy. Only the identity and membership reads are scripted. */
function createTestHandler(
	options: SignInHttpHandlerOptions = {},
	configureStore: (store: SignInHttpConfiguration['store']) => SignInHttpConfiguration['store'] = (
		store,
	) => store,
): (request: Request) => Promise<Response> {
	const database = drizzle(async () => ({ rows: [] }), { schema: signInSchema });
	const platform = {
		requestLimiter: {
			allow: async ({ requestClass }) => {
				classes.push(requestClass);
				return { kind: 'allowed' };
			},
		},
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

const classes: string[] = [];
const personId = '11111111-1111-7111-8111-111111111113';
const assetPath = '/assets/synthetic-1111111111111111.js';
const source = 'export function mountSignInIslands(page){page.title="Synthetic"}';
const route = '/synthetic';
const contextPath = '/api/fleet/signed-in-route-context?route=';
function setupRouteAdmission(): {
	readonly session: { signedIn: boolean; active: boolean; owner: boolean; enrolled: boolean };
	readonly get: (href: string) => Promise<Response>;
} {
	const session = { signedIn: true, active: true, owner: true, enrolled: true };
	const now = new Date('2040-01-01T00:00:00Z');
	const createProvider = providerConfiguration.createSignInProvider;
	vi.spyOn(providerConfiguration, 'createSignInProvider').mockImplementation((props) => {
		const provider = createProvider(props);
		vi.spyOn(provider.api, 'getSession').mockImplementation(async (input) => {
			expect(input?.query).toEqual({ disableCookieCache: true, disableRefresh: true });
			return session.signedIn
				? {
						session: {
							id: '11111111-1111-7111-8111-111111111112',
							userId: personId,
							activeOrganizationId: session.active ? organizationId : null,
							expiresAt: now,
							createdAt: now,
							updatedAt: now,
							token: 'fixture',
							ipAddress: null,
							userAgent: null,
						},
						user: {
							id: personId,
							name: 'Fixture',
							email: 'owner@example.invalid',
							emailVerified: true,
							image: null,
							createdAt: now,
							updatedAt: now,
						},
					}
				: null;
		});
		return provider;
	});
	const handler = createTestHandler(
		{
			extraSignedInRoutes: [
				{
					id: 'synthetic',
					title: 'Example',
					pathMatcher: (path) => path === route,
					admit: ({ membership }) => membership.role === 'owner',
					embeddedAssetKey: assetPath,
					bootstrapAndCsp: { assets: new Map([[assetPath, source]]), navigationPage: '/me' },
				},
			],
		},
		(store) => ({
			...store,
			persons: { ...store.persons, isPersonSessionActive: async () => availableStoreValue(true) },
			organizations: {
				...store.organizations,
				membershipsForPerson: async () =>
					availableStoreValue([
						organizationMembershipSchema.parse({
							organizationId,
							organizationName: 'Example',
							personId,
							role: session.owner ? 'owner' : 'member',
						}),
					]),
			},
			factors: {
				...store.factors,
				readSession: async () =>
					availableStoreValue({
						confirmation: { kind: 'unconfirmed' } as const,
						enrollment: session.enrolled
							? { kind: 'enrolled' as const, setAt: null }
							: { kind: 'never-enrolled' as const },
					}),
			},
		}),
	);
	const get = (href: string): Promise<Response> => handler(new Request(new URL(href, issuer)));
	return { session, get };
}
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	classes.length = 0;
	document.body.replaceChildren();
});

it('admits a contributed document, reload and immutable entry through the real HTTP boundary', async () => {
	const { get, session } = setupRouteAdmission();
	const pages = await Promise.all([get(route), get(route)]);
	expect(classes).toEqual(['service-page', 'service-page']);
	await Promise.all(
		pages.map(async (page) => {
			expect(page.status).toBe(200);
			expect(page.headers.get('cache-control')).toBe('no-store');
			expect(page.headers.get('content-security-policy')?.split('; ')).toContain(
				"connect-src 'self' ws://127.0.0.1:9100",
			);
			const html = await page.text();
			expect(html).toContain(assetPath);
			expect(html).toContain('&quot;signed-in-app&quot;');
		}),
	);
	const asset = await get(assetPath);
	expect(asset.status).toBe(200);
	expect(asset.headers.get('cache-control')).toContain('immutable');
	expect(await asset.text()).toBe(source);
	session.owner = false;
	expect((await get(route)).status).toBe(403);
	expect((await get(contextPath + route)).status).toBe(403);
	session.signedIn = false;
	expect((await get(route)).headers.get('location')).toBe('/sign-in');
	expect((await get(contextPath + route)).status).toBe(401);
	expect((await createTestHandler()(new Request(issuer + route))).status).toBe(404);
});

it('revalidates membership, enrollment and active organization without caching or signing out a member', async () => {
	const { get, session } = setupRouteAdmission();
	const context = async (path: string, status: number): Promise<unknown> => {
		const response = await get(contextPath + encodeURIComponent(path));
		expect(response.status).toBe(status);
		expect(response.headers.get('cache-control')).toBe('no-store');
		return response.json();
	};
	expect(await context('/people', 200)).toMatchObject({
		navigation: { page: '/people', showOrganizationAdmin: true },
	});
	session.owner = false;
	expect(await context('/people', 403)).toEqual({ kind: 'refused' });
	expect(await context('/organization-admin', 200)).toMatchObject({
		initialRouteContext: {
			kind: 'organization-admin',
			operationId: '11111111-1111-7111-8111-111111111111',
			viewerPersonId: personId,
		},
		navigation: {
			page: '/organization-admin',
			showOrganizationAdmin: false,
			destinations: ['/approvals', '/me'],
		},
	});
	expect(await context('/me?client_id=test', 403)).toEqual({
		kind: 'redirect',
		location: '/owner-ready?client_id=test',
	});
	session.enrolled = false;
	expect(await context('/me', 403)).toEqual({ kind: 'redirect', location: '/owner-ready' });
	session.active = false;
	session.enrolled = true;
	expect(await context('/approvals/' + personId, 403)).toEqual({
		kind: 'redirect',
		location: '/owner-ready?approval=' + personId,
	});
});

it('keeps one live frame through actual router loads and only intercepts unmodified SPA clicks', async () => {
	const { get, session } = setupRouteAdmission();
	const history = createMemoryHistory({ initialEntries: ['/me'] });
	const state = signedInAppStateSchema.parse(await (await get(contextPath + '/me')).json());
	const replaceDocument = vi.fn();
	const { router, navItems } = createSignedInApp({
		history,
		initialState: state,
		replaceDocument,
		extraRoutes: [
			{
				kind: 'spa-route',
				id: 'synthetic',
				path: route,
				route: () => createElement('p', null, 'Synthetic view'),
				nav: { label: 'Example' },
			},
			{ kind: 'document-link', id: 'manual', href: '/manual', nav: { label: 'Manual' } },
		],
	});
	const memberEmail = 'visible-before-demotion@example.invalid';
	vi.stubGlobal('fetch', async (input: string | URL | Request): Promise<Response> => {
		const url = new URL(input instanceof Request ? input.url : input, issuer);
		if (url.pathname.startsWith('/api/fleet/')) return get(url.pathname + url.search);
		if (url.pathname === '/api/auth/organization/people-list')
			return Response.json({
				kind: 'available',
				members: [{ name: 'Test member', email: memberEmail, role: 'member' }],
				memberTotal: 1,
				nextOffset: null,
				invitations: [],
			});
		return Response.json([]);
	});
	vi.stubGlobal('scrollTo', vi.fn());
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		root.render(createElement(RouterProvider, { router }));
		const frame = await vi.waitFor(() => {
			const node = document.querySelector('[data-sb-frame="switchboard-shell"]');
			expect(node).not.toBeNull();
			return node;
		});
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-view="security"]')).not.toBeNull(),
		);
		function click(index: number, init: MouseEventInit): boolean {
			const item = navItems[index];
			if (!item) throw new Error('Missing contributed item');
			const link = document.createElement('a');
			link.href = item.href;
			expect(link.getAttribute('href')).toBe(index === 0 ? route : '/manual');
			link.addEventListener('click', item.onClick);
			const event = new MouseEvent('click', {
				bubbles: true,
				cancelable: true,
				button: 0,
				...init,
			});
			link.dispatchEvent(event);
			return event.defaultPrevented;
		}
		for (const init of [
			{ metaKey: true },
			{ ctrlKey: true },
			{ shiftKey: true },
			{ altKey: true },
			{ button: 1 },
		])
			expect(click(0, init)).toBe(false);
		expect(click(1, {})).toBe(false);
		expect(history.location.pathname).toBe('/me');
		expect(click(0, {})).toBe(true);
		await vi.waitFor(() => expect(document.body.textContent).toContain('Synthetic view'));
		expect(history.location.pathname).toBe(route);
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBe(frame);
		history.back();
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-view="security"]')).not.toBeNull(),
		);
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBe(frame);
		await router.navigate({ to: '/people' });
		await vi.waitFor(() =>
			expect(frame?.querySelector('table[aria-label="Members"]')?.textContent).toContain(
				memberEmail,
			),
		);
		session.owner = false;
		await router.navigate({ to: '/people' });
		await vi.waitFor(() =>
			expect(document.querySelector('[role="alert"]')?.textContent).toContain(
				'This page is unavailable',
			),
		);
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBe(frame);
		const alert = frame?.querySelector('[role="alert"][data-slot="card"]');
		expect(alert?.textContent).toContain(
			'You do not have access to this page in the current organization, or the link is not valid.',
		);
		expect(
			document.querySelector('[data-sb-view="people"], table[aria-label="Members"]'),
		).toBeNull();
		expect(document.querySelector('[data-sb-view="security"]')).toBeNull();
		expect(document.body.textContent).not.toContain(memberEmail);
		const security = alert?.querySelector('a');
		if (!(security instanceof HTMLAnchorElement)) throw new Error('Missing recovery link');
		expect(security.textContent).toBe('Go to Security');
		expect(security.getAttribute('href')).toBe('/me');
		for (const init of [
			{ metaKey: true },
			{ ctrlKey: true },
			{ shiftKey: true },
			{ altKey: true },
			{ button: 1 },
		]) {
			const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
			security.dispatchEvent(event);
			expect(event.defaultPrevented).toBe(false);
			expect(history.location.pathname).toBe('/people');
		}
		const primary = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
		security.dispatchEvent(primary);
		expect(primary.defaultPrevented).toBe(true);
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-view="security"]')).not.toBeNull(),
		);
		expect(history.location.pathname).toBe('/me');
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBe(frame);
		expect(replaceDocument).not.toHaveBeenCalled();
	} finally {
		root.unmount();
		history.destroy();
	}
});

it.each([401, 303])('keeps the approval continuation after %i', async (status) => {
	const replaceDocument = vi.fn();
	vi.stubGlobal('fetch', async () => new Response(null, { status }));
	await loadSignedInRoute({
		href: '/approvals/' + personId,
		signal: new AbortController().signal,
		replaceDocument,
	});
	expect(replaceDocument).toHaveBeenCalledWith('/sign-in?approval=' + personId);
});

it('refuses malformed approval paths before fetching and redirects missing membership to setup', async () => {
	const replaceDocument = vi.fn();
	const request = vi.fn(async () =>
		Response.json({ kind: 'redirect', location: '/owner-ready' }, { status: 403 }),
	);
	vi.stubGlobal('fetch', request);
	const load = (href: string): ReturnType<typeof loadSignedInRoute> =>
		loadSignedInRoute({ href, signal: new AbortController().signal, replaceDocument });
	expect(await load('/approvals/NOT-UUID')).toEqual({ kind: 'refused' });
	expect(request).not.toHaveBeenCalled();
	await load('/people');
	expect(replaceDocument).toHaveBeenCalledExactlyOnceWith('/owner-ready');
});

it('publishes only the core routes and contains no downstream imports or identifiers', () => {
	const { router, navItems } = createSignedInApp({
		history: createMemoryHistory({ initialEntries: ['/me'] }),
	});
	expect(navItems).toEqual([]);
	expect(Object.keys(router.routesByPath).toSorted()).toEqual([
		'/approvals',
		'/approvals/$requestId',
		'/me',
		'/organization-admin',
		'/people',
	]);
	const downstream = /switchboard-cloud|portal-admin/iu;
	const base = 'packages/sign-in-core/';
	const files = readdirSync(base + 'src', { recursive: true, encoding: 'utf8' })
		.filter((path) => /\.tsx?$/u.test(path) && !path.includes('.test.'))
		.map((path) => 'src/' + path);
	for (const path of ['package.json', ...files])
		expect(downstream.test(readFileSync(base + path, 'utf8')), path).toBe(false);
	for (const [path, body] of signInPageJsAssets) expect(downstream.test(body), path).toBe(false);
});

it('drives a focused path and a malformed path through browser history without stale privileged content', async () => {
	const { get } = setupRouteAdmission();
	const initialState = signedInAppStateSchema.parse(await (await get(contextPath + '/me')).json());
	const original = window.location.href;
	window.history.replaceState({}, '', '/me');
	const history = createBrowserHistory();
	const replaceDocument = vi.fn();
	const { router } = createSignedInApp({ initialState, history, replaceDocument });
	const requests: string[] = [];
	vi.stubGlobal('fetch', async (input: string) => {
		if (input.startsWith(contextPath)) {
			requests.push(input);
			return get(input);
		}
		return Response.json([]);
	});
	vi.stubGlobal('scrollTo', vi.fn());
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		root.render(createElement(RouterProvider, { router }));
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-view="security"]')).not.toBeNull(),
		);
		expect(requests).toEqual([]);
		const previousFrame = document.querySelector('[data-sb-frame="switchboard-shell"]');
		expect(previousFrame).not.toBeNull();
		window.history.pushState({}, '', '/approvals/NOT-UUID');
		await vi.waitFor(() =>
			expect(document.querySelector('[role="alert"]')?.textContent).toContain('unavailable'),
		);
		expect(requests).toEqual([]);
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBe(previousFrame);
		expect(previousFrame?.querySelector('[role="alert"] a')?.getAttribute('href')).toBe('/me');
		window.history.pushState({}, '', '/approvals/' + personId);
		await vi.waitFor(() =>
			expect(router.state.matches.at(-1)?.loaderData).toMatchObject({
				navigation: { page: '/approvals', focusedApprovalId: personId, hasEnrolledPasskey: false },
			}),
		);
		expect(requests).toEqual([contextPath + encodeURIComponent('/approvals/' + personId)]);
		expect(replaceDocument).not.toHaveBeenCalled();
	} finally {
		root.unmount();
		history.destroy();
		window.history.replaceState({}, '', original);
	}
});

it('uses the ceremony frame for a refused first load without a previous shell', async () => {
	const history = createMemoryHistory({ initialEntries: ['/people'] });
	const { router } = createSignedInApp({ history });
	vi.stubGlobal('fetch', async () => Response.json({ kind: 'refused' }, { status: 403 }));
	vi.stubGlobal('scrollTo', vi.fn());
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		root.render(createElement(RouterProvider, { router }));
		await vi.waitFor(() =>
			expect(
				document
					.querySelector('[data-sb-frame="ceremony-frame"] [role="alert"] a')
					?.getAttribute('href'),
			).toBe('/me'),
		);
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBeNull();
	} finally {
		root.unmount();
		history.destroy();
	}
});
