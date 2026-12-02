// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountOAuthConsentApp } from '../browser/entry.js';
import { renderWaitingForAccessPage } from './waiting-for-access-renderer.js';

const shellAssets = {
	stylesheet: 'oauth.1111111111111111.css',
	javascriptAssetName: 'oauth.1111111111111111.js',
	nonce: 'test-nonce-0123456789abcdef',
} as const;

function mountHtml(html: string): HTMLElement {
	const parsed = new DOMParser().parseFromString(html, 'text/html');
	document.documentElement.innerHTML = parsed.documentElement.innerHTML;
	act(() => {
		expect(mountOAuthConsentApp(document)).toBe(true);
	});
	return document.body;
}

describe('waiting for access page', () => {
	it('shows verified identity, organization owner wording, and a local retry link', () => {
		const html = renderWaitingForAccessPage({
			emailAddress: 'member@example.test',
			...shellAssets,
		});
		expect(html).toContain('name="viewport"');
		expect(html).toContain(`nonce="${shellAssets.nonce}"`);
		const body = mountHtml(html);
		expect(body.querySelector('[data-sb-frame="ceremony-frame"]')).not.toBeNull();
		expect(body.querySelector('[data-sb-view="oauth-consent"]')).not.toBeNull();
		expect(body.textContent).toContain('Signed in as member@example.test');
		expect(body.querySelector('h1')?.textContent).toBe('Waiting for access');
		expect(body.textContent).toContain('organization owner');
		expect(body.textContent).not.toContain('household administrator');
		expect(body.querySelector('a[href="/oauth/auth/start"]')?.textContent).toContain(
			'Check access again',
		);
	});

	it('rejects an external stylesheet', () => {
		expect(() =>
			renderWaitingForAccessPage({
				emailAddress: 'member@example.test',
				stylesheet: 'https://external.example/style.css',
				javascriptAssetName: shellAssets.javascriptAssetName,
				nonce: shellAssets.nonce,
			}),
		).toThrow();
	});

	it('renders bounded Access identity metadata when the assertion has no email claim', () => {
		const html = renderWaitingForAccessPage({
			...shellAssets,
		});
		const body = mountHtml(html);
		expect(body.textContent).toContain('Signed in as Authenticated Access user');
		expect(body.querySelector('h1')?.textContent).toBe('Waiting for access');
	});
});
