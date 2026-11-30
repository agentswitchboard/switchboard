// @vitest-environment jsdom
import { expect, it } from 'vitest';

import { mintPageNonce } from '#sign-in-core/contracts/page-nonce';
import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import { renderAuthErrorPage, renderConsentPage } from '#sign-in-core/pages/auth-error-page';

const fixedCrypto: SignInCrypto = {
	getRandomValues: (bytes) => {
		bytes.set(Array.from({ length: bytes.byteLength }, (_, index) => index % 256));
		return bytes;
	},
	subtle: globalThis.crypto.subtle,
};

it('renders a friendly HTML error page for not-allowed with a Back to Sign in link and strict security headers', async () => {
	const response = renderAuthErrorPage({
		nonce: mintPageNonce(fixedCrypto),
		error: 'not-allowed',
	});
	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");

	const page = new DOMParser().parseFromString(await response.text(), 'text/html');
	expect(page.body.textContent).toContain("Sign-in wasn't allowed");
	expect(page.querySelector('code')?.textContent).toBe('not-allowed');
	const backLink = page.querySelector('a[href="/sign-in"]');
	expect(backLink?.textContent).toBe('Back to Sign in');
});

it('escapes untrusted error query parameters so no XSS markup is injected', async () => {
	const xssPayload = '<script>alert(1)</script><img src=x onerror=alert(2)>';
	const response = renderAuthErrorPage({
		nonce: mintPageNonce(fixedCrypto),
		error: xssPayload,
	});
	const html = await response.text();
	expect(html).not.toContain('<script>alert(1)</script>');
	expect(html).not.toContain('<img src=x');

	const page = new DOMParser().parseFromString(html, 'text/html');
	expect(page.querySelectorAll('script')).toHaveLength(0);
	expect(page.querySelectorAll('img')).toHaveLength(0);
	expect(page.querySelector('code')?.textContent).toBe(xssPayload);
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

	const page = new DOMParser().parseFromString(await response.text(), 'text/html');
	const hrefs = [...page.querySelectorAll('a')].map((link) => link.getAttribute('href'));
	expect(hrefs).toEqual(['/organization-admin', '/people', '/device', '/me']);
});
