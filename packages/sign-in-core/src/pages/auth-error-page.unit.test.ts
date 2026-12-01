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
	expect(page.querySelector('[data-error-code] code')?.textContent).toBe('not-allowed');
	const backLink = page.querySelector('a[href="/sign-in"]');
	expect(backLink?.textContent).toBe('Back to Sign in');
});

async function nextSteps(error: string | null): Promise<{
	readonly heading: string;
	readonly steps: readonly string[];
	readonly commands: readonly string[];
}> {
	const response = renderAuthErrorPage({ nonce: mintPageNonce(fixedCrypto), error });
	const page = new DOMParser().parseFromString(await response.text(), 'text/html');
	const list = page.querySelector('ul[aria-label="What to do next"]');
	return {
		heading: page.querySelector('[data-slot="card-title"]')?.textContent ?? '',
		steps: Array.from(list?.querySelectorAll('li') ?? [], (step) => step.textContent ?? ''),
		commands: Array.from(list?.querySelectorAll('code') ?? [], (code) => code.textContent ?? ''),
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

it('for account_not_linked, says to sign in with the first provider then link under Me → Linked accounts', async () => {
	// Act
	const { heading, steps, commands } = await nextSteps('account_not_linked');

	// Assert
	expect(heading).toBe("This login method isn't linked");
	expect(steps).toEqual([
		'Sign in with the provider you used first.',
		'Then link this provider under Me → Linked accounts, and it will work next time.',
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
	const html = await response.text();
	expect(html).not.toContain('<script>alert(1)</script>');
	expect(html).not.toContain('<img src=x');

	const page = new DOMParser().parseFromString(html, 'text/html');
	expect(page.querySelectorAll('script')).toHaveLength(0);
	expect(page.querySelectorAll('img')).toHaveLength(0);
	expect(page.querySelector('[data-error-code]')).toBeNull();
	expect(page.body.textContent).not.toContain('alert(');
});

async function parsedAuthErrorPage(error: string): Promise<Document> {
	const response = renderAuthErrorPage({ nonce: mintPageNonce(fixedCrypto), error });
	return new DOMParser().parseFromString(await response.text(), 'text/html');
}

it('does not echo attacker-chosen prose as an error code, but still shows slug-shaped codes', async () => {
	const spoofed = await parsedAuthErrorPage('Call support at +1-555-0100 to restore access');
	expect(spoofed.querySelector('[data-error-code]')).toBeNull();
	expect(spoofed.body.textContent).not.toContain('Error code');
	expect(spoofed.body.textContent).not.toContain('555-0100');
	expect(spoofed.body.textContent).toContain("Sign-in couldn't be completed");

	const overlong = await parsedAuthErrorPage('a'.repeat(65));
	expect(overlong.querySelector('[data-error-code]')).toBeNull();

	const unknownSlug = await parsedAuthErrorPage('Provider_Error-42');
	expect(unknownSlug.querySelector('[data-error-code] code')?.textContent).toBe(
		'Provider_Error-42',
	);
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
