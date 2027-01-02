// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs';

import {
	ChunkErrorBoundary,
	lazyChunk,
	MAX_PHONE_TAB_COLUMNS,
} from '@agent-collaboration/switchboard-ui';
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
import { browserCodecs } from '#sign-in-core/person-link/browser-person-link-codecs';
import { tokenlessPersonSessionSchema } from '#sign-in-core/storage/models/person-session-records';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';
import { availableStoreValue } from '#sign-in-core/storage/store-query-results';
import { signInPageJsAssets } from '#sign-in-page-assets';

import { signedInPersonLink } from './live-switchboard-shell';
import {
	organizationId,
	scriptedCentral,
	overviewDefaultReply,
} from './organization-admin-test-harness';
import { signedInAppStateSchema } from './sign-in-island-state';
import * as factory from './signed-in-app-factory';
import {
	createSignedInApp,
	loadSignedInRoute,
	type RouteContribution,
} from './signed-in-app-factory';
import { renderSignedInApp } from './signed-in-app-island';

const issuer = 'http://127.0.0.1:9000';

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
function setupRouteAdmission(hasPasskey = false): {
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
		vi.spyOn(provider.api, 'readShellSession').mockImplementation(async ({ headers }) => {
			const current = await provider.api.getSession({
				headers,
				query: { disableCookieCache: true, disableRefresh: true },
			});
			return current === null
				? { kind: 'signed-out' }
				: { kind: 'session', value: tokenlessPersonSessionSchema.parse(current) };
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
			passkeys: {
				...store.passkeys,
				listForPerson: async (id) =>
					availableStoreValue(
						hasPasskey
							? [
									{
										id: uuid7Schema.parse(personId),
										personId: id,
										credentialId: 'synthetic-id',
										publicKey: 'AQ==',
										counter: 1,
									},
								]
							: [],
					),
			},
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

it.each([true, false])(
	'bootstraps owner passkey enrollment %s on Security and its context without exposing it to contributions',
	async (hasPasskey) => {
		const { get, session } = setupRouteAdmission(hasPasskey);
		const path = '/me?tab=signing-keys';
		const context = contextPath + encodeURIComponent(path);
		const html = await (await get(path)).text();
		expect(html).toContain('&quot;hasEnrolledPasskey&quot;:' + String(hasPasskey));
		expect(html).not.toContain('synthetic-id');
		expect(await (await get(context)).json()).toMatchObject({
			navigation: { page: '/me', hasEnrolledPasskey: hasPasskey },
		});
		expect(await (await get(contextPath + encodeURIComponent(route))).json()).not.toHaveProperty(
			'navigation.hasEnrolledPasskey',
		);
		session.owner = false;
		expect(await (await get(context)).json()).not.toHaveProperty('navigation.hasEnrolledPasskey');
	},
);
it('admits Machines documents and route context for owners and refuses both for members', async () => {
	const { get, session } = setupRouteAdmission();
	const path = '/machines?view=map';
	const context = contextPath + encodeURIComponent(path);
	expect((await get(path)).status).toBe(200);
	expect(await (await get(context)).json()).toMatchObject({
		navigation: { page: '/machines', destinations: expect.arrayContaining(['/machines']) },
	});
	session.owner = false;
	await Promise.all(
		[path, context].map(async (href) => {
			const response = await get(href);
			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({ kind: 'refused' });
		}),
	);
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

const exampleRoute = {
	kind: 'spa-route',
	id: 'synthetic',
	path: route,
	route: () => createElement('p', null, 'Synthetic view'),
	nav: { label: 'Example', icon: 'folder' },
} as const satisfies RouteContribution;
const manualLink = {
	kind: 'document-link',
	id: 'manual',
	href: '/manual',
	nav: { label: 'Manual', icon: 'external-link' },
} as const satisfies RouteContribution;

function shellLink(parent: ParentNode, selector: string): HTMLAnchorElement {
	const link = parent.querySelector(selector);
	if (!(link instanceof HTMLAnchorElement)) throw new Error('Missing shell link ' + selector);
	return link;
}

function clickLink(link: HTMLAnchorElement, init: MouseEventInit = {}): boolean {
	const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
	link.dispatchEvent(event);
	return event.defaultPrevented;
}

it('keeps one live frame through actual router loads and only intercepts unmodified SPA clicks', async () => {
	const { get, session } = setupRouteAdmission();
	const history = createMemoryHistory({ initialEntries: ['/me'] });
	const state = signedInAppStateSchema.parse(await (await get(contextPath + '/me')).json());
	const replaceDocument = vi.fn();
	const { router } = createSignedInApp({
		history,
		initialState: state,
		replaceDocument,
		extraRoutes: [exampleRoute, manualLink],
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
			if (!node) throw new Error('Missing live shell');
			return node;
		});
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-view="security"]')).not.toBeNull(),
		);
		const example = shellLink(frame, '[data-sb-rail] a[href="/synthetic"]');
		const manual = shellLink(frame, '[data-sb-rail] a[href="/manual"]');
		const coreSecurity = shellLink(frame, '[data-sb-rail] a[href="/me"]');
		expect(example.getAttribute('aria-label')).toBe('Example');
		expect(manual.getAttribute('aria-label')).toBe('Manual');
		expect(coreSecurity.getAttribute('aria-current')).toBe('page');
		for (const init of [
			{ metaKey: true },
			{ ctrlKey: true },
			{ shiftKey: true },
			{ altKey: true },
			{ button: 1 },
		]) {
			expect(clickLink(example, init)).toBe(false);
			expect(history.location.pathname).toBe('/me');
		}
		expect(clickLink(manual)).toBe(false);
		expect(history.location.pathname).toBe('/me');
		expect(clickLink(example)).toBe(true);
		await vi.waitFor(() => expect(document.body.textContent).toContain('Synthetic view'));
		expect(history.location.pathname).toBe(route);
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBe(frame);
		expect(
			frame.querySelector('[data-sb-top-bar="desktop"] [data-sb-page-title]')?.textContent,
		).toBe('Example');
		expect(example.getAttribute('aria-current')).toBe('page');
		expect(coreSecurity.hasAttribute('aria-current')).toBe(false);
		expect(frame.querySelectorAll('[data-sb-rail] [aria-current="page"]')).toHaveLength(1);
		history.back();
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-view="security"]')).not.toBeNull(),
		);
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBe(frame);
		expect(clickLink(shellLink(frame, '[data-sb-rail] a[href="/people"]'))).toBe(true);
		await vi.waitFor(() =>
			expect(frame?.querySelector('table[aria-label="Members"]')?.textContent).toContain(
				memberEmail,
			),
		);
		expect(history.location.pathname).toBe('/people');
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBe(frame);
		expect(
			frame.querySelector('[data-sb-rail] a[href="/people"]')?.getAttribute('aria-current'),
		).toBe('page');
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

it.each(['document', 'spa'])(
	'keeps the %s Machines link behavior when Manage updates the URL',
	async (entry) => {
		const { get } = setupRouteAdmission();
		const initialPath = entry === 'document' ? '/organization-admin' : '/me';
		const initialState = signedInAppStateSchema.parse(
			await (await get(contextPath + initialPath)).json(),
		);
		const original = window.location.href;
		window.history.replaceState({}, '', initialPath);
		const history = createBrowserHistory();
		const central = scriptedCentral({
			reply: (sent) => {
				if (sent.call === 'fetchPersonInbox')
					return { kind: 'answer', body: { items: [], next: null } };
				if (sent.call === 'listOrganizationMachines')
					return { kind: 'answer', body: { machines: [], next: null } };
				// The shell's badge reads all three approval lists on every page (R18).
				if (sent.call === 'listPersonApprovals')
					return { kind: 'answer', body: { kind: 'page', items: [], next: null } };
				if (sent.call === 'personSessionApproval')
					return { kind: 'answer', body: { result: 'page', approvals: [], next: null } };
				if (sent.call === 'mcpPerson')
					return { kind: 'answer', body: { result: 'approvals', approvals: [], next: null } };
				return overviewDefaultReply(sent);
			},
		});
		vi.spyOn(signedInPersonLink, 'openPersonLink').mockImplementation(central.ports.openPersonLink);
		vi.stubGlobal('scrollTo', vi.fn());
		vi.stubGlobal('fetch', async (input: string) =>
			input.startsWith(contextPath) ? get(input) : Response.json([]),
		);
		const app = createSignedInApp({ initialState, history });
		const root = createRoot(document.body.appendChild(document.createElement('div')));
		try {
			root.render(createElement(RouterProvider, { router: app.router }));
			if (entry === 'spa') {
				await vi.waitFor(() =>
					expect(document.querySelector('[data-sb-view="security"]')).not.toBeNull(),
				);
				await app.router.navigate({ to: '/organization-admin' });
			}
			await vi.waitFor(() =>
				expect(document.querySelector('[data-sb-view="boards-inbox"]')).not.toBeNull(),
			);
			expect(central.sent.some((item) => item.call === 'listOrganizationMachines')).toBe(false);
			const tab = Array.from(document.querySelectorAll('button')).find(
				(node) => node.textContent === 'Manage',
			);
			if (!tab) throw new Error('Missing Manage tab');
			tab.click();
			await vi.waitFor(() => {
				expect(location.search).toBe('?tab=manage');
				expect(app.router.state.isLoading).toBe(false);
				expect(document.querySelector('[data-workspaces-machines-summary]')?.textContent).toContain(
					'No machines enrolled yet.',
				);
			});
			const link = shellLink(document, '[data-workspaces-machines-summary] a[href="/machines"]');
			expect(clickLink(link)).toBe(entry === 'spa');
			if (entry === 'spa')
				await vi.waitFor(() => expect(history.location.pathname).toBe('/machines'));
			expect(central.linksOpened()).toBe(1);
		} finally {
			root.unmount();
			app.dispose();
			history.destroy();
			window.history.replaceState({}, '', original);
		}
	},
);

it('opens the seventh destination through the phone drawer without replacing the shell', async () => {
	const { get } = setupRouteAdmission();
	const history = createMemoryHistory({ initialEntries: ['/me'] });
	const initialState = signedInAppStateSchema.parse(await (await get(contextPath + '/me')).json());
	const replaceDocument = vi.fn();
	const { router } = createSignedInApp({
		history,
		initialState,
		replaceDocument,
		extraRoutes: [manualLink, exampleRoute],
	});
	vi.stubGlobal('fetch', async (input: string | URL | Request): Promise<Response> => {
		const url = new URL(input instanceof Request ? input.url : input, issuer);
		return url.pathname.startsWith('/api/fleet/')
			? get(url.pathname + url.search)
			: Response.json([]);
	});
	vi.stubGlobal('scrollTo', vi.fn());
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		root.render(createElement(RouterProvider, { router }));
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-view="security"]')).not.toBeNull(),
		);
		const frame = document.querySelector('[data-sb-frame="switchboard-shell"]');
		if (!frame) throw new Error('Missing phone shell');
		const tabs = frame.querySelectorAll('[data-sb-phone-tab-bar] a');
		expect(MAX_PHONE_TAB_COLUMNS).toBe(5);
		expect(tabs).toHaveLength(MAX_PHONE_TAB_COLUMNS);
		expect(Array.from(tabs, (tab) => tab.getAttribute('href'))).toEqual([
			'/approvals',
			'/organization-admin',
			'/machines',
			'/people',
			'/me',
		]);
		const menu = frame.querySelector('button[aria-label="Open menu"]');
		if (!(menu instanceof HTMLButtonElement)) throw new Error('Missing phone menu');
		expect(menu.getAttribute('data-sb-phone-overflow-count')).toBe('2');
		menu.click();
		const overflow = await vi.waitFor(() =>
			shellLink(
				document,
				'[role="dialog"] nav[aria-label="Signed-in navigation"] a[data-sb-nav-overflow="true"][href="/synthetic"]',
			),
		);
		expect(
			shellLink(document, '[role="dialog"] a[data-sb-nav-overflow="true"][href="/manual"]')
				.textContent,
		).toBe('Manual');
		expect(overflow.textContent).toBe('Example');
		expect(clickLink(overflow)).toBe(true);
		await vi.waitFor(() => expect(frame.textContent).toContain('Synthetic view'));
		expect(history.location.pathname).toBe(route);
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBe(frame);
		expect(frame.querySelector('[data-sb-top-bar="phone"] [data-sb-page-title]')?.textContent).toBe(
			'Example',
		);
		expect(frame.querySelector('[data-sb-phone-tab-bar] [aria-current="page"]')).toBeNull();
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
		'/machines',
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

it.each([true, false])('loads a refusal without a previous shell (stale=%s)', async (stale) => {
	const history = createMemoryHistory({ initialEntries: ['/people'] });
	const replaceDocument = vi.fn();
	const app = createSignedInApp({ history, replaceDocument, assetVersion: 'current' });
	vi.stubGlobal('fetch', async () =>
		Response.json(
			{ kind: 'refused' },
			{ status: 403, headers: { 'x-switchboard-asset-version': stale ? 'new' : 'current' } },
		),
	);
	vi.stubGlobal('scrollTo', vi.fn());
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		root.render(createElement(RouterProvider, { router: app.router }));
		if (stale) {
			await vi.waitFor(() => expect(replaceDocument).toHaveBeenCalledExactlyOnceWith('/people'));
			await vi.waitFor(() =>
				expect(app.router.state.matches.at(-1)?.loaderData).toEqual({ kind: 'reloading' }),
			);
			await vi.waitFor(() => expect(document.body.textContent).toContain('Loading page…'));
			expect(document.body.textContent).not.toMatch(
				/You do not have access|This page is unavailable/u,
			);
			expect(document.querySelector('[role="alert"]')).toBeNull();
		} else {
			await vi.waitFor(() =>
				expect(
					document
						.querySelector('[data-sb-frame="ceremony-frame"] [role="alert"] a')
						?.getAttribute('href'),
				).toBe('/me'),
			);
			expect(replaceDocument).not.toHaveBeenCalled();
		}
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBeNull();
	} finally {
		root.unmount();
		app.dispose();
		history.destroy();
	}
});

it.each([true, false])(
	'replaces the document only for a different asset version (changed=%s)',
	async (changed) => {
		const { get } = setupRouteAdmission();
		const initial = await get(contextPath + '/me');
		const version = initial.headers.get('x-switchboard-asset-version');
		if (!version) throw new Error('Missing asset version');
		const initialState = signedInAppStateSchema.parse(await initial.json());
		const replaceDocument = vi.fn();
		const history = createMemoryHistory({ initialEntries: ['/me'] });
		const app = createSignedInApp({
			history,
			initialState,
			assetVersion: changed ? 'previous' : version,
			replaceDocument,
		});
		vi.stubGlobal('fetch', async (input: string) =>
			input.startsWith(contextPath) ? get(input) : Response.json([]),
		);
		try {
			await app.router.load();
			await app.router.navigate({ to: '/people' });
			expect(replaceDocument).toHaveBeenCalledTimes(changed ? 1 : 0);
			if (changed) expect(replaceDocument).toHaveBeenCalledWith('/people');
			expect(app.router.state.matches.at(-1)?.loaderData).toMatchObject({
				kind: changed ? 'reloading' : 'signed-in-app',
			});
		} finally {
			app.dispose();
			history.destroy();
		}
	},
);

it('shows a manual update in the live shell after a badge codec import fails', async () => {
	const { get } = setupRouteAdmission();
	const initialState = signedInAppStateSchema.parse(await (await get(contextPath + '/me')).json());
	const history = createMemoryHistory({ initialEntries: ['/me'] });
	const central = scriptedCentral({ reply: overviewDefaultReply });
	vi.spyOn(signedInPersonLink, 'openPersonLink').mockImplementation(central.ports.openPersonLink);
	vi.spyOn(browserCodecs, 'listPersonApprovals').mockRejectedValue(new Error('missing chunk'));
	vi.stubGlobal('fetch', async () => Response.json([]));
	vi.stubGlobal('scrollTo', vi.fn());
	const reload = vi.fn();
	const app = createSignedInApp({
		history,
		initialState,
		assetVersion: 'previous',
		fetchAssetVersion: async () => 'new',

		reload,
	});
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		root.render(createElement(RouterProvider, { router: app.router }));
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-shell-banner]')?.textContent).toContain(
				'A new version of Switchboard is available.',
			),
		);
		expect(reload).not.toHaveBeenCalled();
		const button = document.querySelector<HTMLButtonElement>('[data-sb-shell-banner] button');
		expect(button?.textContent).toBe('Reload page');
		button?.click();
		expect(reload).toHaveBeenCalledOnce();
	} finally {
		root.unmount();
		app.dispose();
		history.destroy();
	}
});

it('passes the document asset version from the island root into the signed-in app', async () => {
	const { get } = setupRouteAdmission();
	const state = signedInAppStateSchema.parse(await (await get(contextPath + '/me')).json());
	const root = document.createElement('div');
	root.id = 'switchboard-root';
	root.setAttribute('data-asset-version', 'from-document');
	const create = vi.spyOn(factory, 'createSignedInApp');
	const history = createMemoryHistory({ initialEntries: ['/me'] });
	renderSignedInApp(state, history, root);
	try {
		expect(create).toHaveBeenCalledWith(expect.objectContaining({ assetVersion: 'from-document' }));
	} finally {
		const result = create.mock.results[0];
		if (result?.type === 'return') result.value.dispose();
		history.destroy();
	}
});

it.each([false, true])(
	'probes and offers a document reload for a rejected route chunk (nested=%s)',
	async (nested) => {
		const { get } = setupRouteAdmission();
		const initialState = signedInAppStateSchema.parse(
			await (await get(contextPath + route)).json(),
		);
		const history = createMemoryHistory({ initialEntries: [route] });
		const reload = vi.fn();
		const fetchAssetVersion = vi.fn(async () => 'new');
		const Missing = lazyChunk(async () => {
			throw new Error('missing section');
		});
		const app = createSignedInApp({
			history,
			initialState,
			assetVersion: 'current',
			fetchAssetVersion,
			reload,
			extraRoutes: [
				{
					...exampleRoute,
					route: () =>
						nested
							? createElement(ChunkErrorBoundary, null, createElement(Missing))
							: createElement(Missing),
				},
			],
		});
		vi.stubGlobal('fetch', async () => Response.json([]));
		vi.stubGlobal('scrollTo', vi.fn());
		const root = createRoot(document.body.appendChild(document.createElement('div')));
		try {
			root.render(createElement(RouterProvider, { router: app.router }));
			await vi.waitFor(() => expect(fetchAssetVersion).toHaveBeenCalledOnce());
			expect(reload).not.toHaveBeenCalled();
			await vi.waitFor(() =>
				expect(document.querySelector('[data-sb-shell-banner]')?.textContent).toContain(
					'A new version',
				),
			);
			const button = Array.from(document.querySelectorAll('[role="alert"]'))
				.find((node) => node.textContent?.includes('This section'))
				?.querySelectorAll('button');
			const reloadButton = Array.from(button ?? []).find(
				(node) => node.textContent === 'Reload page',
			);
			reloadButton?.click();
			expect(reload).toHaveBeenCalledOnce();
		} finally {
			root.unmount();
			app.dispose();
			history.destroy();
		}
	},
);

it.each([200, 403])(
	'shows only a transition while replacing a stale %i document',
	async (status) => {
		const { get } = setupRouteAdmission();
		const initialState = signedInAppStateSchema.parse(
			await (await get(contextPath + '/me')).json(),
		);
		const history = createMemoryHistory({ initialEntries: ['/me'] });
		const replaceDocument = vi.fn();
		const app = createSignedInApp({ initialState, history, replaceDocument, assetVersion: 'old' });
		const frames: string[] = [];
		const observer = new MutationObserver(() => frames.push(document.body.textContent ?? ''));
		vi.stubGlobal('fetch', async (input: string) =>
			input.startsWith(contextPath)
				? Response.json(
						{ kind: 'refused' },
						{ status, headers: { 'x-switchboard-asset-version': 'new' } },
					)
				: Response.json([]),
		);
		vi.stubGlobal('scrollTo', vi.fn());
		const root = createRoot(document.body.appendChild(document.createElement('div')));
		try {
			root.render(createElement(RouterProvider, { router: app.router }));
			await vi.waitFor(() =>
				expect(document.querySelector('[data-sb-view="security"]')).not.toBeNull(),
			);
			observer.observe(document.body, { childList: true, subtree: true, characterData: true });
			await app.router.navigate({ to: '/people' });
			expect(replaceDocument).toHaveBeenCalledExactlyOnceWith('/people');
			expect(app.router.state.matches.at(-1)?.loaderData).toEqual({ kind: 'reloading' });
			await vi.waitFor(() => expect(document.body.textContent).toContain('Loading page…'));
			expect([...frames, document.body.textContent].join('\n')).not.toMatch(
				/You do not have access|This page is unavailable|A new version/u,
			);
		} finally {
			observer.disconnect();
			root.unmount();
			app.dispose();
			history.destroy();
		}
	},
);
it('offers manual reload when the standalone admin import fails', async () => {
	vi.doMock('./organization-admin-island', () => {
		throw new Error('missing admin');
	});
	const reload = vi.fn();
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		root.render(
			renderSignedInApp({
				kind: 'organization-admin',
				organizationId,
				organizationName: 'Test',
				operationId: uuid7Schema.parse(personId),
				showPeopleLink: true,
			}),
		);
		const button = await vi.waitFor(() => {
			const node = Array.from(document.querySelectorAll('button')).find(
				(b) => b.textContent === 'Reload page',
			);
			if (!node) throw new Error('missing reload');
			return node;
		});
		vi.stubGlobal('location', { reload });
		button.click();
		expect(reload).toHaveBeenCalledOnce();
	} finally {
		root.unmount();
		vi.doUnmock('./organization-admin-island');
	}
});
