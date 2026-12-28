// @vitest-environment jsdom
import * as React from 'react';
import { renderSVG } from 'uqr';
import { afterEach, expect, it, vi } from 'vitest';

import {
	factorPageControls,
	renderFactorFormResponse,
} from '#sign-in-core/better-auth/factor-enrollment-page';
import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import { mountSignInIslands } from '#sign-in-core/pages/islands/sign-in-pages-island';

/** Known random bytes 00…0f, so every page's nonce is the same fixed value. */
const fixedBytesCrypto: SignInCrypto = {
	getRandomValues: (bytes) => {
		bytes.set(Array.from({ length: bytes.byteLength }, (_, index) => index % 256));
		return bytes;
	},
	subtle: globalThis.crypto.subtle,
};

const uri = 'otpauth://totp/Test:owner?secret=JBSWY3DPEHPK3PXP&issuer=Test';
function formRequest(path: string): Request {
	return new Request('https://sign-in.invalid/api/auth/two-factor/' + path, {
		method: 'POST',
		headers: { accept: 'text/html' },
	});
}

async function mountServedHtml(html: string): Promise<void> {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	document.open();
	document.write(html);
	document.close();
	await React.act(async () => {
		mountSignInIslands(document);
		await Promise.resolve();
	});
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sb-view="factor-setup"]')).not.toBeNull();
	});
}

afterEach(() => {
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

it('renders the encoder SVG as a data-URI <img> for exactly the native URI and exposes setup material only in the no-store setup response', async () => {
	// Expected bytes come from the admitted encoder, not from our page renderer.
	const response = await renderFactorFormResponse({
		crypto: fixedBytesCrypto,
		request: formRequest('enable'),
		response: Response.json({ method: 'totp', totpURI: uri, backupCodes: ['saved-code-one'] }),
	});
	const html = await response.text();
	expect(html).not.toContain('<canvas');
	expect(html).not.toContain('renderSVG(');
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('referrer-policy')).toBe('no-referrer');

	await mountServedHtml(html);

	const qrImage = document.querySelector('#factor-qr img');
	const qrSrc = qrImage?.getAttribute('src') ?? '';
	expect(qrSrc.startsWith('data:image/svg+xml;utf8,')).toBe(true);
	expect(decodeURIComponent(qrSrc.slice('data:image/svg+xml;utf8,'.length))).toBe(
		renderSVG(uri, {
			border: 2,
			ecc: 'M',
			pixelSize: 8,
			whiteColor: '#FFFFFF',
			blackColor: '#111418',
		}),
	);
	expect(document.getElementById('totp-uri')?.textContent).toBe(uri);
	expect(document.getElementById('totp-secret')?.textContent).toBe('JBSWY3DPEHPK3PXP');
	expect(
		Array.from(document.querySelectorAll('a'), (anchor) => anchor.getAttribute('href')),
	).toContain(uri);
	expect(document.body.textContent).toContain('saved-code-one');
	expect(document.querySelector('canvas')).toBeNull();
	expect(document.querySelector('[data-sb-frame="ceremony-frame"]')).not.toBeNull();
	expect(document.querySelector('[data-sb-view="factor-setup"]')).not.toBeNull();

	for (const state of ['hidden', 'enroll-app', 'confirm', 'confirmed'] as const) {
		expect(factorPageControls(state)).not.toContain('JBSWY3DPEHPK3PXP');
		expect(factorPageControls(state)).not.toContain('saved-code-one');
	}
});

it('leaves native JSON callers on the native response contract', async () => {
	const native = { method: 'totp', totpURI: uri, backupCodes: ['saved-code-one'] };
	const response = await renderFactorFormResponse({
		crypto: fixedBytesCrypto,
		request: new Request('https://sign-in.invalid/api/auth/two-factor/enable', { method: 'POST' }),
		response: Response.json(native),
	});
	expect(await response.json()).toEqual(native);
	expect(response.headers.get('content-type')).toContain('application/json');
	expect(response.headers.get('cache-control')).toBe('no-store');
});

it('preserves the native rotated cookie when a successful form confirmation returns to the current session page', async () => {
	const response = await renderFactorFormResponse({
		crypto: fixedBytesCrypto,
		request: formRequest('verify-totp'),
		response: Response.json(
			{ status: true },
			{ headers: { 'set-cookie': 'native-fixture-cookie=returned; Secure; HttpOnly' } },
		),
	});
	expect(response.status).toBe(303);
	expect(response.headers.get('location')).toBe('/owner-ready');
	expect(response.headers.getSetCookie()).toEqual([
		'native-fixture-cookie=returned; Secure; HttpOnly',
	]);
	expect(await response.text()).toBe('');
});

it('never reflects a provider error body into an HTML refusal', async () => {
	const response = await renderFactorFormResponse({
		crypto: fixedBytesCrypto,
		request: formRequest('enable'),
		response: Response.json({ message: uri }, { status: 503 }),
	});
	expect(response.status).toBe(503);
	expect(await response.text()).not.toContain('JBSWY3DPEHPK3PXP');
});

it('carries the validated pending authorization through setup, confirmation and the back link', async () => {
	const resume =
		'https://sign-in.invalid/api/auth/oauth2/authorize?client_id=owner-cli&response_type=code&scope=tool-portal%3Amanagement&resource=https%3A%2F%2Fportal.invalid%2Fmanagement&code_challenge_method=S256&code_challenge=test&redirect_uri=http%3A%2F%2F127.0.0.1%2Fcallback';
	const query = `?authorize=${encodeURIComponent(resume)}`;
	const setup = await renderFactorFormResponse({
		crypto: fixedBytesCrypto,
		request: formRequest('enable'),
		resume,
		response: Response.json({ method: 'totp', totpURI: uri, backupCodes: ['saved-code-one'] }),
	});
	const html = await setup.text();
	await mountServedHtml(html);

	const backLink = document.querySelector(`a[href="/owner-ready${query}"]`);
	expect(backLink).not.toBeNull();

	const confirmed = await renderFactorFormResponse({
		crypto: fixedBytesCrypto,
		request: formRequest('verify-totp'),
		resume,
		response: Response.json(
			{ status: true },
			{ headers: { 'set-cookie': 'rotated-native-cookie=kept; HttpOnly' } },
		),
	});
	expect(confirmed.status).toBe(303);
	expect(confirmed.headers.get('location')).toBe(`/owner-ready${query}`);
	expect(confirmed.headers.getSetCookie()).toEqual(['rotated-native-cookie=kept; HttpOnly']);
});

it('carries the bare /device return through setup, confirmation, refusal and rate-limit pages', async () => {
	const respond = (path: string, response: Response): Promise<Response> =>
		renderFactorFormResponse({
			crypto: fixedBytesCrypto,
			request: formRequest(path),
			deviceReturnTo: '/device',
			response,
		});
	const carried = '&quot;ownerReadyLocation&quot;:&quot;/owner-ready?returnTo=%2Fdevice&quot;';
	const pages = await Promise.all([
		respond(
			'enable',
			Response.json({ method: 'totp', totpURI: uri, backupCodes: ['saved-code-one'] }),
		),
		respond('generate-backup-codes', Response.json({ backupCodes: ['saved-code-one'] })),
		respond('verify-totp', Response.json({}, { status: 401 })),
		respond('verify-totp', Response.json({}, { status: 429 })),
	]);
	const pageHtml = await Promise.all(pages.map((page) => page.text()));
	for (const html of pageHtml) expect(html).toContain(carried);

	const redirects = await Promise.all(
		['verify-totp', 'verify-backup-code', 'remove-app'].map((path) =>
			respond(path, Response.json({ status: true })),
		),
	);
	for (const redirect of redirects) {
		expect(redirect.status).toBe(303);
		expect(redirect.headers.get('location')).toBe('/owner-ready?returnTo=%2Fdevice');
	}
});

/** Counts the host's random draws; each draw returns 0xcd bytes. */
function countingCrypto(): { readonly crypto: SignInCrypto; readonly draws: () => number } {
	let draws = 0;
	return {
		draws: () => draws,
		crypto: {
			getRandomValues: (bytes) => {
				draws += 1;
				return bytes.fill(0xcd);
			},
			subtle: globalThis.crypto.subtle,
		},
	};
}

it('a rendered factor page asks the host once, and its nonce is those bytes on the header and every script', async () => {
	// Arrange
	const host = countingCrypto();
	// Act
	const response = await renderFactorFormResponse({
		crypto: host.crypto,
		request: formRequest('enable'),
		response: Response.json({ method: 'totp', totpURI: uri, backupCodes: ['saved-code-one'] }),
	});
	// Assert
	const nonce = 'cd'.repeat(16);
	expect(host.draws()).toBe(1);
	expect(response.headers.get('content-security-policy')).toContain(`'nonce-${nonce}'`);
	const scripts = [...(await response.text()).matchAll(/<script\b[^>]*>/gu)].map(
		(match) => match[0],
	);
	expect(scripts.length).toBeGreaterThan(0);
	for (const script of scripts) expect(script).toContain(`nonce="${nonce}"`);
});

it.each([
	{
		name: 'a JSON reply',
		request: new Request('https://sign-in.invalid/api/auth/two-factor/enable', { method: 'POST' }),
		response: (): Response =>
			Response.json({ method: 'totp', totpURI: uri, backupCodes: ['saved-code-one'] }),
		status: 200,
	},
	{
		name: 'the 303 redirect',
		request: formRequest('verify-totp'),
		response: (): Response => Response.json({ status: true }),
		status: 303,
	},
	{
		name: 'a pass-through of a request that is not a POST',
		request: new Request('https://sign-in.invalid/api/auth/two-factor/enable', {
			headers: { accept: 'text/html' },
		}),
		response: (): Response => Response.json({ kept: true }),
		status: 200,
	},
	{
		name: 'a pass-through of a path the page does not offer',
		request: formRequest('disable'),
		response: (): Response => Response.json({ kept: true }),
		status: 200,
	},
])('$name asks the host for no random bytes', async ({ request, response, status }) => {
	// Arrange
	const host = countingCrypto();
	// Act
	const replied = await renderFactorFormResponse({
		crypto: host.crypto,
		request,
		response: response(),
	});
	// Assert
	expect(replied.status).toBe(status);
	expect(replied.headers.has('content-security-policy')).toBe(false);
	expect(host.draws()).toBe(0);
});
