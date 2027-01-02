// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';

import { expect, it, vi } from 'vitest';

import { pageNonceSchema } from '#sign-in-core/contracts/page-nonce';
import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';
import {
	pageAssetResponse,
	pageDocument,
	serveCachedPageAsset,
	signInFaviconPath,
} from '#sign-in-core/pages/page-document';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';
import {
	signInAssetsVersion,
	signInPageJsAssets,
	signInRouteModulePreloads,
	signedInPageModulePreloads,
	standaloneOrganizationAdminModulePreloads,
	jetbrainsMonoFontPath,
} from '#sign-in-page-assets';

const nonce = pageNonceSchema.parse('000102030405060708090a0b0c0d0e0f');
const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const organization = { organizationId, organizationName: 'Research', role: 'owner' } as const;
const turnstileOrigin = 'https://challenges.cloudflare.com';

function navigation(page: SignedInNavigationState['page']): SignedInNavigationState {
	return {
		page,
		activeOrganization: organization,
		choices: [organization],
		destinations: ['/approvals', '/me', '/people'],
		showOrganizationAdmin: true,
	};
}

const organizationAdmin: SignInIslandState = {
	kind: 'signed-in-app',
	navigation: navigation('/organization-admin'),
	centralWebSocketOrigin: null,
	initialRouteContext: {
		kind: 'organization-admin',
		operationId: uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000a2'),
	},
};
const approvals: SignInIslandState = {
	kind: 'signed-in-app',
	centralWebSocketOrigin: null,
	navigation: navigation('/approvals'),
};
const routes = [
	{
		route: '/owner-ready',
		entry: 'ceremony',
		state: {
			kind: 'owner-ready',
			callback: '/owner-ready',
			continueLocation: '/owner-ready',
			resume: null,
			createOrganization: false,
			noOrganization: false,
			showNavigationLink: true,
			showOrganizationAdmin: false,
			showPeopleLink: false,
			showMachinesLink: false,
			factorPage: 'confirmed',
			memberships: [organization],
			selectionRequired: false,
			activeOrganizationId: organizationId,
		},
	},
	{
		route: '/api/auth/organization/people',
		entry: 'ceremony',
		state: {
			kind: 'organization-people',
			organizationId,
			organizationName: organization.organizationName,
		},
	},
	{
		route: '/sign-in',
		entry: 'ceremony',
		state: {
			kind: 'sign-in',
			turnstile: { kind: 'widget', siteKey: 'fixture-widget-key' },
			callback: '/sign-in',
			continueLocation: '/owner-ready',
		},
	},
	{
		route: '/me',
		entry: 'signed-in-app',
		state: { kind: 'signed-in-app', centralWebSocketOrigin: null, navigation: navigation('/me') },
	},
	{ route: '/organization-admin', entry: 'signed-in-app', state: organizationAdmin },
	{
		route: '/people',
		entry: 'signed-in-app',
		state: {
			kind: 'signed-in-app',
			centralWebSocketOrigin: null,
			navigation: navigation('/people'),
		},
	},
	{ route: '/approvals', entry: 'signed-in-app', state: approvals },
	{
		route: '/device',
		entry: 'device',
		state: {
			kind: 'device-approval',
			navigation: navigation('/device'),
			device: { kind: 'enter', pending: [] },
		},
	},
] as const satisfies readonly {
	readonly route: string;
	readonly entry: string;
	readonly state: SignInIslandState;
}[];

it('emits the Switchboard SVG favicon link and serves both /assets/favicon-v1.svg and /favicon.ico with proper caching', async () => {
	expect(signInFaviconPath).toBe('/assets/favicon-v1.svg');
	const { html, headers } = pageDocument({
		title: 'Approvals',
		state: approvals,
		nonce,
		challenge: 'none',
	});
	expect(signInAssetsVersion).toMatch(/^[a-f0-9]{16}$/u);
	expect(headers.get('x-switchboard-asset-version')).toBe(signInAssetsVersion);
	expect(html).toContain(`data-asset-version="${signInAssetsVersion}"`);
	const page = new DOMParser().parseFromString(html, 'text/html');
	const icon = page.head.querySelector('link[rel="icon"]');
	expect(icon?.getAttribute('type')).toBe('image/svg+xml');
	expect(icon?.getAttribute('href')).toBe('/assets/favicon-v1.svg');

	const svgGet = pageAssetResponse(
		new Request('https://sign-in.example.invalid/assets/favicon-v1.svg'),
	);
	expect(svgGet?.status).toBe(200);
	expect(svgGet?.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8');
	expect(svgGet?.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
	expect(svgGet?.headers.get('x-content-type-options')).toBe('nosniff');
	const svgBody = await svgGet?.text();
	expect(svgBody).toContain('<svg');
	expect(svgBody).toContain('>S<');

	const svgHead = pageAssetResponse(
		new Request('https://sign-in.example.invalid/assets/favicon-v1.svg', { method: 'HEAD' }),
	);
	expect(svgHead?.status).toBe(200);
	expect(await svgHead?.text()).toBe('');

	const icoGet = pageAssetResponse(new Request('https://sign-in.example.invalid/favicon.ico'));
	expect(icoGet?.status).toBe(200);
	expect(icoGet?.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8');
	expect(icoGet?.headers.get('cache-control')).toBe('public, max-age=86400');
	expect(icoGet?.headers.get('cache-control')).not.toContain('immutable');
	expect(icoGet?.headers.get('x-content-type-options')).toBe('nosniff');
	const icoBody = await icoGet?.text();
	expect(icoBody).toContain('<svg');
	expect(icoBody).toContain('>S<');

	const icoHead = pageAssetResponse(
		new Request('https://sign-in.example.invalid/favicon.ico', { method: 'HEAD' }),
	);
	expect(icoHead?.status).toBe(200);
	expect(await icoHead?.text()).toBe('');

	expect(
		pageAssetResponse(
			new Request('https://sign-in.example.invalid/favicon.ico', { method: 'POST' }),
		),
	).toBeNull();

	// serveCachedPageAsset (Cloudflare Worker path) serves both favicon paths too.
	const cachedIco = await serveCachedPageAsset(
		new Request('https://sign-in.example.invalid/favicon.ico'),
		undefined,
		() => undefined,
	);
	expect(cachedIco?.status).toBe(200);
	expect(cachedIco?.headers.get('cache-control')).toBe('public, max-age=86400');
	expect(cachedIco?.headers.get('x-content-type-options')).toBe('nosniff');

	const cachedSvg = await serveCachedPageAsset(
		new Request('https://sign-in.example.invalid/assets/favicon-v1.svg'),
		undefined,
		() => undefined,
	);
	expect(cachedSvg?.status).toBe(200);
	expect(cachedSvg?.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
});

it('covers the safe area and locks app zoom to the initial scale', () => {
	const { html } = pageDocument({ title: 'Approvals', state: approvals, nonce, challenge: 'none' });
	const page = new DOMParser().parseFromString(html, 'text/html');
	const viewports = page.querySelectorAll('meta[name="viewport"]');
	expect(viewports).toHaveLength(1);
	expect(viewports[0]?.getAttribute('content')).toBe(
		'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover',
	);
});

it.each(routes)(
	'serves the $entry module under the page nonce on $route',
	({ route, entry, state }) => {
		// Arrange
		const signIn = route === '/sign-in';
		const centralWebSocketOrigin = ['/device', '/people', '/me'].includes(route)
			? 'wss://central.example.invalid'
			: undefined;

		// Act
		const response = pageDocument({
			title: route,
			state:
				state.kind === 'signed-in-app'
					? { ...state, centralWebSocketOrigin: centralWebSocketOrigin ?? null }
					: state,
			nonce,
			challenge: signIn ? 'turnstile' : 'none',
			...(centralWebSocketOrigin === undefined ? {} : { centralWebSocketOrigin }),
		});
		const page = new DOMParser().parseFromString(response.html, 'text/html');

		// Assert
		const scripts = [...page.querySelectorAll('script')];
		expect(scripts.map((script) => [script.type, script.nonce])).toEqual([['module', nonce]]);
		expect(scripts[0]?.textContent).toMatch(
			new RegExp(
				`^import \\{ mountSignInIslands \\} from "/assets/${entry}-island-[a-f0-9]{16}\\.js"; mountSignInIslands\\(document\\);$`,
				'u',
			),
		);
		expect(page.querySelector('link[rel="preconnect"]')).toBeNull();
		expect(response.headers.get('content-security-policy')?.split('; ')).toContain(
			`script-src 'nonce-${nonce}'${signIn ? ` ${turnstileOrigin}` : ''}`,
		);
	},
);

it.each([
	{
		state: organizationAdmin,
		origin: 'wss://central.example.invalid',
		expected: 'https://central.example.invalid',
	},
	{ state: approvals, origin: 'ws://127.0.0.1:9091', expected: 'http://127.0.0.1:9091' },
])(
	'starts the same-origin web token mint before the $state.kind entry',
	({ state, origin, expected }) => {
		// Act
		const response = pageDocument({
			title: 'Switchboard',
			state: { ...state, centralWebSocketOrigin: origin },
			nonce,
			challenge: 'none',
		});
		const page = new DOMParser().parseFromString(response.html, 'text/html');

		// Assert
		const preconnect = page.head.querySelector('link[rel="preconnect"]');
		expect(preconnect?.getAttribute('href')).toBe(expected);
		expect(preconnect?.getAttribute('crossorigin')).toBe('');
		const scripts = [...page.querySelectorAll('script')];
		expect(scripts.map((script) => [script.type, script.nonce])).toEqual([
			['', nonce],
			['module', nonce],
		]);
		const stylesheet = page.head.querySelector('link[rel="stylesheet"]');
		if (!stylesheet) throw new Error('Missing stylesheet');
		expect(scripts[0]?.compareDocumentPosition(stylesheet)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		const preboot = scripts[0]?.textContent ?? '';
		const browserWindow = {};
		expect((): void => {
			runInNewContext(preboot, { window: browserWindow });
		}).not.toThrow();
		expect(browserWindow).toEqual({});

		const promise = Promise.resolve(new Response());
		const fetchToken = vi.fn((): Promise<Response> => promise);
		runInNewContext(preboot, { window: browserWindow, fetch: fetchToken });
		expect(fetchToken).toHaveBeenCalledExactlyOnceWith(
			`/api/fleet/organizations/${organizationId}/ws/web-token`,
			{
				method: 'POST',
				priority: 'high',
				redirect: 'manual',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: '{}',
			},
		);
		expect(browserWindow).toEqual({
			__switchboardPrebootPersonLink: {
				organizationId,
				tokenResponsePromise: promise,
				socketAttemptPromise: expect.anything(),
				abort: expect.any(Function),
			},
		});
		expect(response.headers.get('content-security-policy')?.split('; ')).toContain(
			`script-src 'nonce-${nonce}'`,
		);
	},
);

it('serves each embedded JavaScript asset at the fingerprint of the bytes it returns', async () => {
	// Arrange
	expect(signInPageJsAssets.length).toBeGreaterThan(routes.length);

	for (const [assetPath, source] of signInPageJsAssets) {
		// Act
		const response = pageAssetResponse(new Request(`https://sign-in.example.invalid${assetPath}`));
		const body = await response?.text();

		// Assert
		const fingerprint = createHash('sha256').update(source).digest('hex').slice(0, 16);
		expect(assetPath.endsWith(`-${fingerprint}.js`)).toBe(true);
		expect(response?.status).toBe(200);
		expect(response?.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
		expect(response?.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
		expect(body).toBe(source);
	}
});

it.each(routes)(
	'preloads only the static first-load modules on $route, with CSP nonces after CSS',
	({ state }) => {
		const page = new DOMParser().parseFromString(
			pageDocument({ title: 'Switchboard', state, nonce, challenge: 'none' }).html,
			'text/html',
		);
		const links = [...page.querySelectorAll('link[rel="modulepreload"]')];
		const expected =
			state.kind === 'signed-in-app'
				? signedInPageModulePreloads[state.navigation.page]
				: signInRouteModulePreloads[state.kind === 'device-approval' ? 'device' : 'ceremony'];
		expect(page.querySelector('[data-sb-static-shell]') !== null).toBe(
			state.kind === 'signed-in-app',
		);
		expect(page.querySelector('link[rel="stylesheet"]')?.getAttribute('fetchpriority')).toBe(
			'high',
		);
		expect(page.querySelector('script[type="module"]')?.getAttribute('fetchpriority')).toBe('high');
		expect(links[0]?.getAttribute('fetchpriority')).toBe('high');
		expect(links.map((link) => link.getAttribute('href'))).toEqual(expected);
		const stylesheet = page.querySelector('link[rel="stylesheet"]');
		for (const link of links) {
			expect(link.getAttribute('nonce')).toBe(nonce);
			expect(link.hasAttribute('crossorigin')).toBe(false);
			expect(stylesheet?.compareDocumentPosition(link)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		}
		const mono = page.querySelector(`link[as="font"][href="${jetbrainsMonoFontPath}"]`);
		expect(mono !== null).toBe(state.kind === 'signed-in-app' || state.kind === 'device-approval');
	},
);

it('preloads only the shell for contributions, only their entry for overrides, and no boards for standalone Manage', () => {
	const contribution: SignInIslandState = {
		kind: 'signed-in-app',
		centralWebSocketOrigin: null,
		navigation: navigation('/me'),
		initialRouteContext: { kind: 'contribution', id: 'synthetic' },
	};
	const standalone: SignInIslandState = {
		kind: 'organization-admin',
		organizationId,
		organizationName: 'Research',
		operationId: uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000a2'),
	};
	for (const [state, entryPath, expected] of [
		[contribution, undefined, signInRouteModulePreloads['signed-in-app']],
		[
			contribution,
			'/assets/synthetic-1111111111111111.js',
			['/assets/synthetic-1111111111111111.js'],
		],
		[standalone, undefined, standaloneOrganizationAdminModulePreloads],
	] as const) {
		const page = new DOMParser().parseFromString(
			pageDocument({
				title: 'Switchboard',
				state,
				nonce,
				challenge: 'none',
				...(entryPath === undefined ? {} : { entryPath }),
			}).html,
			'text/html',
		);
		expect(
			[...page.querySelectorAll('link[rel="modulepreload"]')].map((link) =>
				link.getAttribute('href'),
			),
		).toEqual(expected);
		expect(expected.some((path) => path.includes('workspace-boards-tab-'))).toBe(false);
	}
});
