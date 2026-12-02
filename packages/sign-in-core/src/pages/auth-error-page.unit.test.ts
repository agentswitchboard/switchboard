// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { mintPageNonce } from '#sign-in-core/contracts/page-nonce';
import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import { renderAuthErrorPage, renderConsentPage } from '#sign-in-core/pages/auth-error-page';
import { mountSignInIslands } from '#sign-in-core/pages/islands/sign-in-pages-island';

const fixedCrypto: SignInCrypto = {
	getRandomValues: (bytes) => {
		bytes.set(Array.from({ length: bytes.byteLength }, (_, index) => index % 256));
		return bytes;
	},
	subtle: globalThis.crypto.subtle,
};

async function mountServedResponse(response: Response): Promise<{ readonly html: string }> {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const html = await response.clone().text();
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
	return { html };
}

afterEach(() => {
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

it('renders a friendly HTML error page for not-allowed with a Back to Sign in link and strict security headers', async () => {
	const response = renderAuthErrorPage({
		nonce: mintPageNonce(fixedCrypto),
		error: 'not-allowed',
	});
	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
	expect(response.headers.get('content-security-policy')).toContain("font-src 'self'");

	await mountServedResponse(response);
	expect(document.querySelector('[data-sb-frame="ceremony-frame"]')).not.toBeNull();
	expect(document.querySelector('[data-sb-view="auth-error"]')).not.toBeNull();
	expect(document.body.textContent).toContain("Sign-in wasn't allowed");
	expect(document.querySelector('[data-error-code] code')?.textContent).toBe('not-allowed');
	const backLink = document.querySelector('a[href="/sign-in"]');
	expect(backLink?.textContent).toBe('Back to Sign in');
});

async function nextSteps(error: string | null): Promise<{
	readonly heading: string;
	readonly steps: readonly string[];
	readonly commands: readonly string[];
}> {
	const response = renderAuthErrorPage({ nonce: mintPageNonce(fixedCrypto), error });
	await mountServedResponse(response);
	const list = document.querySelector('ul[aria-label="What to do next"]');
	return {
		heading: document.querySelector('h1')?.textContent ?? '',
		steps: Array.from(list?.querySelectorAll('li') ?? [], (step) => step.textContent ?? ''),
		commands: Array.from(list?.querySelectorAll('kbd') ?? [], (code) => code.textContent ?? ''),
	};
}

it.each(['state_mismatch', 'state_not_found', 'invalid_code'])(
	'explains an expired or cross-session link for %s and tells browser and command-line users how to start over',
	async (error) => {
		// Act
		const { heading, steps, commands } = await nextSteps(error);

		// Assert
		expect(heading).toBe('Sign-in link expired');
		expect(steps[0]).toBe('Start again from the sign-in page in this browser.');
		expect(steps[1]).toContain('Signing in from the command line?');
		expect(commands).toEqual(['codex-router central login']);
	},
);

it('for account_not_linked, says to sign in with the first provider then link under Security → Linked accounts', async () => {
	// Act
	const { heading, steps, commands } = await nextSteps('account_not_linked');

	// Assert
	expect(heading).toBe("This login method isn't linked");
	expect(steps).toEqual([
		'Sign in with the provider you used first.',
		'Then link this provider under Security → Linked accounts, and it will work next time.',
	]);
	expect(commands).toEqual([]);
});

it.each(['not-allowed', 'access_denied', 'signup_disabled'])(
	'for %s, keeps the invited-account guidance and adds the command-line retry',
	async (error) => {
		// Act
		const { heading, steps, commands } = await nextSteps(error);

		// Assert
		expect(heading).toBe("Sign-in wasn't allowed");
		expect(steps[0]).toContain('the account your invitation was sent to');
		expect(commands).toEqual(['codex-router central login']);
	},
);

it('escapes untrusted error query parameters so no XSS markup is injected', async () => {
	const xssPayload = '<script>alert(1)</script><img src=x onerror=alert(2)>';
	const response = renderAuthErrorPage({
		nonce: mintPageNonce(fixedCrypto),
		error: xssPayload,
	});
	const { html } = await mountServedResponse(response);
	expect(html).not.toContain('<script>alert(1)</script>');
	expect(html).not.toContain('<img src=x');

	expect(document.querySelectorAll('img')).toHaveLength(0);
	expect(document.querySelector('[data-error-code]')).toBeNull();
	expect(document.body.textContent).not.toContain('alert(');
});

it('does not echo attacker-chosen prose as an error code, but still shows slug-shaped codes', async () => {
	await mountServedResponse(
		renderAuthErrorPage({
			nonce: mintPageNonce(fixedCrypto),
			error: 'Call support at +1-555-0100 to restore access',
		}),
	);
	expect(document.querySelector('[data-error-code]')).toBeNull();
	expect(document.body.textContent).not.toContain('Error code');
	expect(document.body.textContent).not.toContain('555-0100');
	expect(document.body.textContent).toContain("Sign-in couldn't be completed");

	await mountServedResponse(
		renderAuthErrorPage({
			nonce: mintPageNonce(fixedCrypto),
			error: 'a'.repeat(65),
		}),
	);
	expect(document.querySelector('[data-error-code]')).toBeNull();

	await mountServedResponse(
		renderAuthErrorPage({
			nonce: mintPageNonce(fixedCrypto),
			error: 'Provider_Error-42',
		}),
	);
	expect(document.querySelector('[data-error-code] code')?.textContent).toBe('Provider_Error-42');
});

it('renders a clean consent page with navigation links for signed-in users', async () => {
	const response = renderConsentPage({
		nonce: mintPageNonce(fixedCrypto),
		hasActiveOrganization: true,
		showOrganizationAdmin: true,
		showPeopleLink: true,
		showMachinesLink: true,
	});
	expect(response.status).toBe(200);
	expect(response.headers.get('cache-control')).toBe('no-store');

	await mountServedResponse(response);
	expect(document.querySelector('[data-sb-view="consent-notice"]')).not.toBeNull();
	const hrefs = [...document.querySelectorAll('a')].map((link) => link.getAttribute('href'));
	expect(hrefs).toEqual(['/approvals', '/organization-admin', '/people', '/device', '/me']);
});
