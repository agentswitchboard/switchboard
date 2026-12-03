// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Mock } from 'vitest';

import {
	minimalOwnerPage,
	ownerAuthorizationResume,
} from '#sign-in-core/better-auth/minimal-owner-pages';
import {
	signInConfigurationSchema,
	type SignInConfiguration,
} from '#sign-in-core/contracts/deployment-configuration';
import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import { signInIslandStateSchema } from '#sign-in-core/pages/islands/sign-in-island-state';
import { mountSignInIslands } from '#sign-in-core/pages/islands/sign-in-pages-island';

/** Known random bytes 00…0f, so every page's nonce is the same fixed value. */
const fixedBytesCrypto: SignInCrypto = {
	getRandomValues: (bytes) => {
		bytes.set(Array.from({ length: bytes.byteLength }, (_, index) => index % 256));
		return bytes;
	},
	subtle: globalThis.crypto.subtle,
};

interface WidgetOptions {
	readonly sitekey: string;
	readonly action: string;
	readonly size: string;
	readonly theme: string;
	readonly callback: (token: string) => void;
	readonly 'expired-callback': () => void;
	readonly 'error-callback': () => void;
}

interface MountedOwnerPage {
	readonly response: Response;
	readonly clickPrimaryAction: () => Promise<void>;
	readonly render: Mock<(container: HTMLElement, options: WidgetOptions) => string>;
	readonly reset: Mock<(widgetId: string) => void>;
	readonly navigate: Mock<(url: string) => void>;
	readonly navigated: Promise<string>;
	readonly resetCompleted: Promise<void>;
	readonly issueToken: (token: string) => void;
}

const configuration = signInConfigurationSchema.parse({
	issuer: 'http://127.0.0.1:3000',
	mode: 'private',
	ownerEmail: 'owner@example.invalid',
	toolPortalOrigin: 'https://portal-test.invalid',
	managementAudience: 'https://portal-test.invalid/management',
	centralIdentityAudience: 'https://central.example.invalid/identity',
	centralAdminAudience: 'https://central.example.invalid/admin',
	centralWebLinkAudience: 'https://central.example.invalid/ws-web',
	centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
	centralWebSocketOrigin: 'wss://central.example.invalid',
	centralPublicOrigin: 'https://central.example.invalid',
	adminPageClientId: 'admin-page-local',
	ownerFleetCliClientId: 'owner-fleet-cli-local',
	organizationStatementLifetimeSeconds: 10_368_000,
	organizationIds: ['11111111-1111-7111-8111-111111111111'],
	ownerCliClientId: 'owner-cli-local',
	ownerCliRedirectUri: 'http://127.0.0.1/callback',
	turnstile: { kind: 'local', siteKey: '1x00000000000000000000AA' },
});

afterEach(() => {
	document.body.replaceChildren();
	Reflect.deleteProperty(window, 'turnstile');
	Reflect.deleteProperty(window, 'signInTurnstile');
	vi.unstubAllGlobals();
});

async function mountOwnerPage(props: {
	readonly ready: boolean;
	readonly resume?: string;
	readonly turnstile?: SignInConfiguration['turnstile'];
	readonly fetch: (pathname: string, init: RequestInit) => Promise<Response>;
}): Promise<MountedOwnerPage> {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('fetch', props.fetch);

	let widgetOptions: WidgetOptions | undefined;
	const resetCompleted = Promise.withResolvers<void>();
	const render = vi.fn((_container: HTMLElement, options: WidgetOptions): string => {
		widgetOptions = options;
		return 'social-widget';
	});
	const reset = vi.fn((_widgetId: string): void => resetCompleted.resolve());
	const navigated = Promise.withResolvers<string>();
	const navigate = vi.fn((url: string): void => navigated.resolve(url));
	vi.stubGlobal('location', {
		assign: navigate,
		replace: navigate,
		reload: vi.fn(),
		href: 'http://127.0.0.1:3000/sign-in',
		origin: 'http://127.0.0.1:3000',
		pathname: '/sign-in',
		search: '',
	});
	Reflect.set(window, 'turnstile', { render, reset });
	Reflect.set(window, 'signInTurnstile', 'ready');

	const page = minimalOwnerPage({
		crypto: fixedBytesCrypto,
		ready: props.ready,
		configuration: { ...configuration, turnstile: props.turnstile ?? configuration.turnstile },
		resume: props.resume ?? null,
	});
	document.open();
	document.write(await page.text());
	document.close();

	await React.act(async () => {
		mountSignInIslands(document);
		await Promise.resolve();
	});
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sign-in-island-mounted]')).not.toBeNull();
	});

	const clickPrimaryAction = async (): Promise<void> => {
		const buttons = [...document.querySelectorAll('button')];
		const target = props.ready
			? buttons.find((button) => /Continue to/iu.test(button.textContent ?? ''))
			: buttons.find((button) => /GitHub/iu.test(button.textContent ?? ''));
		if (target === undefined) {
			throw new Error(
				`Missing expected button (ready=${String(props.ready)}); buttons=${buttons.map((b) => b.textContent).join(', ')}`,
			);
		}
		await React.act(async () => {
			target.click();
			await Promise.resolve();
		});
	};

	return {
		response: page,
		clickPrimaryAction,
		render,
		reset,
		navigate,
		navigated: navigated.promise,
		resetCompleted: resetCompleted.promise,
		issueToken(token: string): void {
			if (widgetOptions === undefined) throw new Error('Widget did not render');
			widgetOptions.callback(token);
		},
	};
}

test.each([
	{ token: '$&', suffix: '&state=$&x=1' },
	{ token: '$`', suffix: '&state=$`x=1' },
	// A special URL encodes an apostrophe in its query; its allowed fragment preserves it.
	{ token: "$'", suffix: "&state=literal#detail=$'x=1" },
	{ token: '$$', suffix: '&state=$$x=1' },
])(
	'owner bootstrap navigates to the exact validated continuation containing $token',
	async ({ token, suffix }) => {
		const authorization = new URL('/api/auth/oauth2/authorize', configuration.issuer);
		authorization.search = new URLSearchParams({
			client_id: configuration.ownerCliClientId,
			redirect_uri: configuration.ownerCliRedirectUri,
			response_type: 'code',
			scope: 'tool-portal:management',
			resource: configuration.managementAudience,
			code_challenge_method: 'S256',
			code_challenge: 'replacement-token-test',
		}).toString();
		const continuation = ownerAuthorizationResume(authorization.toString() + suffix, configuration);
		if (continuation.kind !== 'resume') throw new Error('Missing validated continuation');
		const resume = continuation.authorization;
		expect(resume).toContain(token);
		const page = await mountOwnerPage({
			ready: true,
			resume,
			fetch: async (): Promise<Response> => Response.json({ kind: 'complete' }),
		});
		await page.clickPrimaryAction();
		expect(await page.navigated).toBe(resume);
		expect(page.navigate).toHaveBeenCalledExactlyOnceWith(resume);
	},
);

test('owner page renders only the dark-theme social widget before a passkey click', async () => {
	const fetch = vi.fn(async (): Promise<Response> => Response.json({}));
	const page = await mountOwnerPage({ ready: false, fetch });
	expect(page.response.headers.get('content-security-policy')).toContain(
		'https://challenges.cloudflare.com',
	);
	expect(
		signInIslandStateSchema.parse(
			JSON.parse(
				document.querySelector('[data-island-state]')?.getAttribute('data-island-state') ?? 'null',
			),
		),
	).toMatchObject({
		kind: 'sign-in',
		turnstile: { kind: 'widget', siteKey: '1x00000000000000000000AA' },
	});
	const container = document.getElementById('sign-in-captcha');
	expect(container?.getAttribute('data-sitekey')).toBe('1x00000000000000000000AA');
	expect(container?.getAttribute('data-action')).toBe('sign_in_social');
	expect(document.getElementById('sign-in-passkey-captcha')?.getAttribute('data-sitekey')).toBe(
		'1x00000000000000000000AA',
	);
	expect(page.render).toHaveBeenCalledTimes(1);
	expect(page.render).toHaveBeenCalledWith(
		container,
		expect.objectContaining({
			sitekey: '1x00000000000000000000AA',
			action: 'sign_in_social',
			size: 'flexible',
			theme: 'dark',
		}),
	);
	expect(document.getElementById('sign-in-turnstile-script')?.getAttribute('src')).toBe(
		'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onSignInTurnstileReady&render=explicit',
	);
	await page.clickPrimaryAction();
	expect(fetch).not.toHaveBeenCalled();
	expect(document.body.textContent).toContain('Complete sign-in verification first.');
});

test('a hand-built configuration cannot render Turnstile off on a non-staging issuer', () => {
	expect(() =>
		minimalOwnerPage({
			crypto: fixedBytesCrypto,
			ready: false,
			configuration: {
				...configuration,
				issuer: 'https://auth.example.invalid',
				turnstile: { kind: 'disabled-for-staging' },
			},
			resume: null,
		}),
	).toThrow('Turnstile can be disabled only on a staging issuer');
});

test('the staging page projects Turnstile off and starts social sign-in without a widget or token', async () => {
	const providerUrl = 'https://provider.example.invalid/authorize';
	const fetch = vi.fn(async (_pathname: string, _init: RequestInit): Promise<Response> =>
		Response.json({ url: providerUrl }),
	);
	const page = await mountOwnerPage({
		ready: false,
		turnstile: { kind: 'disabled-for-staging' },
		fetch,
	});

	const policy = page.response.headers.get('content-security-policy');
	expect(policy).toBeTruthy();
	expect(policy).not.toContain('https://challenges.cloudflare.com');
	expect(
		signInIslandStateSchema.parse(
			JSON.parse(
				document.querySelector('[data-island-state]')?.getAttribute('data-island-state') ?? 'null',
			),
		),
	).toMatchObject({
		kind: 'sign-in',
		turnstile: { kind: 'disabled-for-staging' },
	});
	expect(document.getElementById('sign-in-turnstile-script')).toBeNull();
	expect(document.getElementById('sign-in-captcha')).toBeNull();
	expect(document.getElementById('sign-in-passkey-captcha')).toBeNull();
	expect(document.querySelector('script')?.textContent).not.toContain('onSignInTurnstileReady');
	window.dispatchEvent(new Event('sign-in-turnstile-failed'));
	expect(page.render).not.toHaveBeenCalled();

	await page.clickPrimaryAction();
	expect(fetch).toHaveBeenCalledTimes(1);
	const call = fetch.mock.calls[0];
	if (call === undefined) throw new Error('Social request was not sent');
	expect(call[0]).toBe('/api/auth/sign-in/social');
	expect(new Headers(call[1].headers).has('x-captcha-response')).toBe(false);
	expect(page.navigate).toHaveBeenCalledExactlyOnceWith(providerUrl);
});

test('owner social submission forwards the widget token once and resets only after completion', async () => {
	const entered = Promise.withResolvers<void>();
	const reply = Promise.withResolvers<Response>();
	const fetch = vi.fn((_pathname: string, _init: RequestInit): Promise<Response> => {
		entered.resolve();
		return reply.promise;
	});
	const page = await mountOwnerPage({ ready: false, fetch });
	page.issueToken('first-widget-token');
	await page.clickPrimaryAction();
	await entered.promise;
	await page.clickPrimaryAction();
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(page.reset).not.toHaveBeenCalled();
	const call = fetch.mock.calls[0];
	if (call === undefined) throw new Error('Social request was not sent');
	expect(call[0]).toBe('/api/auth/sign-in/social');
	expect(new Headers(call[1].headers).get('x-captcha-response')).toBe('first-widget-token');
	await React.act(async () => {
		reply.resolve(Response.json({ url: 'https://provider.example.invalid/authorize' }));
		await page.resetCompleted;
	});
	expect(page.navigate).toHaveBeenCalledWith('https://provider.example.invalid/authorize');
	expect(page.reset).toHaveBeenCalledExactlyOnceWith('social-widget');
	await page.clickPrimaryAction();
	expect(fetch).toHaveBeenCalledTimes(1);
});

test.each(['http-refusal', 'network-failure'])(
	'owner social submission resets after %s without navigating or reusing a token',
	async (failure: string): Promise<void> => {
		const entered = Promise.withResolvers<void>();
		const reply = Promise.withResolvers<Response>();
		const fetch = vi.fn((_pathname: string, _init: RequestInit): Promise<Response> => {
			entered.resolve();
			return reply.promise;
		});
		const page = await mountOwnerPage({ ready: false, fetch });
		page.issueToken('failed-widget-token');
		await page.clickPrimaryAction();
		await entered.promise;
		await React.act(async () => {
			if (failure === 'http-refusal')
				reply.resolve(Response.json({ code: 'VERIFICATION_FAILED' }, { status: 403 }));
			else reply.reject(new Error('Controlled verification transport failed'));
			await page.resetCompleted;
		});
		expect(page.reset).toHaveBeenCalledExactlyOnceWith('social-widget');
		expect(page.navigate).not.toHaveBeenCalled();
		expect(document.querySelector('[role="alert"]')?.textContent?.length).toBeGreaterThan(0);
		await page.clickPrimaryAction();
		expect(fetch).toHaveBeenCalledTimes(1);
	},
);

test('owner-ready bootstrap loads no widget and sends no captcha header', async () => {
	const entered = Promise.withResolvers<void>();
	const reply = Promise.withResolvers<Response>();
	const fetch = vi.fn((_pathname: string, _init: RequestInit): Promise<Response> => {
		entered.resolve();
		return reply.promise;
	});
	const resume =
		'http://127.0.0.1:3000/api/auth/oauth2/authorize?client_id=owner-cli-local&response_type=code';
	const page = await mountOwnerPage({ ready: true, resume, fetch });
	expect(document.getElementById('sign-in-captcha')).toBeNull();
	expect(document.querySelector('script[src]')).toBeNull();
	await page.clickPrimaryAction();
	await entered.promise;
	const call = fetch.mock.calls[0];
	if (call === undefined) throw new Error('Bootstrap request was not sent');
	expect(call[0]).toBe('/api/auth/owner/bootstrap');
	expect(new Headers(call[1].headers).has('x-captcha-response')).toBe(false);
	await React.act(async () => {
		reply.resolve(Response.json({ kind: 'complete' }));
		await Promise.resolve();
	});
	expect(await page.navigated).toBe(resume);
	expect(page.render).not.toHaveBeenCalled();
	expect(page.reset).not.toHaveBeenCalled();
});

test('renders Turnstile exactly once whether sign-in-turnstile-ready fires before or after mount and resets on submit (F9)', async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ code: 'VERIFICATION_FAILED' }, { status: 403 })),
	);

	// Case A: ready fires AFTER mount (plus a repeated ready event)
	let widgetOptions: WidgetOptions | undefined;
	const renderAfter = vi.fn((_container: HTMLElement, options: WidgetOptions): string => {
		widgetOptions = options;
		return 'widget-after';
	});
	const resetAfter = vi.fn();
	Reflect.set(window, 'turnstile', { render: renderAfter, reset: resetAfter });
	Reflect.set(window, 'signInTurnstile', 'loading');

	const served = minimalOwnerPage({
		crypto: fixedBytesCrypto,
		ready: false,
		configuration,
		resume: null,
	});
	const html = await served.text();
	expect(html).not.toContain('window.turnstile.render(');

	document.open();
	document.write(html);
	document.close();
	await React.act(async () => {
		mountSignInIslands(document);
		await Promise.resolve();
	});
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sign-in-island-mounted]')).not.toBeNull();
	});
	expect(renderAfter).toHaveBeenCalledTimes(0);

	await React.act(async () => {
		Reflect.set(window, 'signInTurnstile', 'ready');
		window.dispatchEvent(new Event('sign-in-turnstile-ready'));
		window.dispatchEvent(new Event('sign-in-turnstile-ready'));
	});
	expect(renderAfter).toHaveBeenCalledTimes(1);
	widgetOptions?.callback('tok-after');
	const githubAfter = [...document.querySelectorAll('button')].find((button) =>
		/GitHub/iu.test(button.textContent ?? ''),
	);
	await React.act(async () => {
		githubAfter?.click();
		await Promise.resolve();
	});
	await vi.waitFor(() => {
		expect(resetAfter).toHaveBeenCalledExactlyOnceWith('widget-after');
	});

	// Case B: ready fires BEFORE mount (plus an extra ready event after mount)
	const renderBefore = vi.fn((): string => 'widget-before');
	const resetBefore = vi.fn();
	Reflect.set(window, 'turnstile', { render: renderBefore, reset: resetBefore });
	Reflect.set(window, 'signInTurnstile', 'ready');
	document.open();
	document.write(html);
	document.close();
	await React.act(async () => {
		mountSignInIslands(document);
		await Promise.resolve();
	});
	await React.act(async () => {
		window.dispatchEvent(new Event('sign-in-turnstile-ready'));
	});
	expect(renderBefore).toHaveBeenCalledTimes(1);
});
