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
	kind: 'organization-admin',
	organizationId,
	organizationName: organization.organizationName,
	operationId: uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000a2'),
	showPeopleLink: true,
};
const approvals: SignInIslandState = {
	kind: 'signed-in-navigation',
	navigation: navigation('/approvals'),
};
const routes = [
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
		entry: 'me',
		state: { kind: 'signed-in-navigation', navigation: navigation('/me') },
	},
	{ route: '/organization-admin', entry: 'organization-admin', state: organizationAdmin },
	{
		route: '/people',
		entry: 'people',
		state: { kind: 'signed-in-navigation', navigation: navigation('/people') },
	},
	{ route: '/approvals', entry: 'approvals', state: approvals },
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

it.each(routes)(
	'serves the $entry module under the page nonce on $route',
	({ route, entry, state }) => {
		// Arrange
		const signIn = route === '/sign-in';
		const centralWebSocketOrigin =
			route === '/device' ? 'wss://central.example.invalid' : undefined;

		// Act
		const response = pageDocument({
			title: route,
			state,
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
			state,
			nonce,
			challenge: 'none',
			centralWebSocketOrigin: origin,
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
