// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';

import { expect, it, vi } from 'vitest';

import { pageNonceSchema } from '#sign-in-core/contracts/page-nonce';
import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';
import { pageAssetResponse, pageDocument } from '#sign-in-core/pages/page-document';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';
import { signInPageJsAssets } from '#sign-in-page-assets';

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
				redirect: 'manual',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: '{}',
			},
		);
		expect(browserWindow).toEqual({
			__switchboardPrebootWebToken: { organizationId, promise },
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
