// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountOAuthConsentApp } from '../browser/entry.js';
import {
	oauthAccountPolicyPageSchema,
	renderOAuthAccountPolicyPage,
	renderOAuthOwnerIndex,
} from './oauth-account-policy-renderer.js';

const shellAssets = {
	stylesheet: 'oauth.0123456789abcdef.css',
	javascriptAssetName: 'oauth.0123456789abcdef.js',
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

describe('owner index presentation', () => {
	it('retains application selection only when there is a real choice and escapes identity text', () => {
		const html = renderOAuthOwnerIndex({
			...shellAssets,
			model: {
				signedInEmail: '<script>not markup</script>',
				csrfToken: 'n'.repeat(43),
				agents: [
					{
						agentId: 'sun',
						accounts: [{ accountAlias: 'Work Gmail', href: '/oauth/agents/sun/accounts/work' }],
						applications: [
							{ applicationId: 'gmail-app', label: 'Gmail' },
							{ applicationId: 'workspace-app', label: 'Drive' },
						],
					},
				],
			},
		});
		expect(html).not.toContain('<script>not markup</script>');
		const body = mountHtml(html);
		expect(body.querySelector('select[name="applicationId"]')).not.toBeNull();
		expect(body.textContent).toContain('1 connection');
		expect(body.textContent).toContain('Work Gmail');
		expect(body.textContent).toContain('Manage access');
		expect(body.textContent).toContain('<script>not markup</script>');
	});

	it('does not render a broken connect form when no application is enabled', () => {
		const html = renderOAuthOwnerIndex({
			...shellAssets,
			model: {
				signedInEmail: 'member@example.test',
				csrfToken: 'n'.repeat(43),
				agents: [{ agentId: 'sun', accounts: [], applications: [] }],
			},
		});
		const body = mountHtml(html);
		expect(body.textContent).toContain('No Google applications are enabled');
		expect(body.querySelector('form[action="/oauth/agents/sun/connect"]')).toBeNull();
	});

	it('shows verified identity, connection status and a direct single-application action', () => {
		const html = renderOAuthOwnerIndex({
			...shellAssets,
			model: {
				signedInEmail: 'member@example.test',
				csrfToken: 'n'.repeat(43),
				agents: [
					{
						agentId: 'sun',
						accounts: [],
						applications: [{ applicationId: 'gmail-app', label: 'Gmail' }],
					},
				],
			},
		});
		const body = mountHtml(html);
		expect(body.textContent).toContain('Signed in as');
		expect(body.textContent).toContain('member@example.test');
		expect(body.textContent).toContain('Switch account');
		expect(body.textContent).toContain('No accounts connected');
		expect(body.querySelector('select')).toBeNull();
		expect(body.querySelector<HTMLInputElement>('input[name="applicationId"]')?.value).toBe(
			'gmail-app',
		);
		expect(body.querySelector('form[action="/oauth/agents/sun/connect"]')).not.toBeNull();
		expect(body.textContent).toContain('Connect Google account');
	});
});

describe('account-policy form authority', () => {
	it.each([
		{ canEdit: false, state: 'active', preview: false },
		{ canEdit: false, state: 'active', preview: true },
		{ canEdit: true, state: 'applying', preview: false },
	])(
		'hides policy submit controls for $canEdit/$state/$preview even with stale form metadata',
		(scenario) => {
			const services = { gmail: { read: { kind: 'inherit' }, write: { kind: 'inherit' } } };
			const model = oauthAccountPolicyPageSchema.parse({
				agentId: 'ember',
				accountAlias: 'Test account',
				applicationLabel: 'Gmail',
				ownerLabel: 'Test owner',
				activities: [],
				services,
				defaults: { gmail: { read: 'ask', write: 'deny' } },
				maximums: { gmail: ['read'] },
				canEdit: scenario.canEdit,
				state: scenario.state,
				configRevision: 'test-config',
				overrideRevision: 1,
				formAction: '/oauth/policy/preview',
				csrfToken: 'c'.repeat(43),
				navigationCsrf: 'n'.repeat(43),
				history: [],
				connectionActions: [],
				...(scenario.preview ? { after: services } : {}),
			});
			const html = renderOAuthAccountPolicyPage({
				model,
				...shellAssets,
			});
			const body = mountHtml(html);
			expect(body.textContent).not.toContain('Preview changes');
			expect(body.textContent).not.toContain('Confirm this account policy');
			expect(body.querySelector('select')).toBeNull();
		},
	);
});
