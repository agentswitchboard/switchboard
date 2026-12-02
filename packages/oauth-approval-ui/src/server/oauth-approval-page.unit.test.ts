// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountOAuthConsentApp } from '../browser/entry.js';
import { oauthApprovalPageModelSchema } from '../contracts.js';
import { loadOAuthApprovalAssetBundle, renderOAuthApprovalPage } from './index.js';

const assets = {
	assetBasePath: '/oauth/assets',
	javascriptAssetName: 'oauth.0123456789abcdef.js',
	stylesheetAssetName: 'oauth.0123456789abcdef.css',
	nonce: 'test-nonce-0123456789abcdef',
} as const;

const gmailApplication = {
	applicationId: 'gmail-app',
	description: 'Gmail account access.',
	label: 'Gmail',
	recommendedGroupIds: ['gmail.read'],
	selectedGroupIds: ['gmail.read'],
	suggestedGroupIds: ['gmail.write'],
	groups: [
		{
			groupId: 'gmail.read',
			serviceId: 'gmail',
			effect: 'read',
			label: 'Read Gmail',
			warning: 'Read your email.',
			offered: true,
		},
		{
			groupId: 'gmail.write',
			serviceId: 'gmail',
			effect: 'write',
			label: 'Write Gmail',
			warning: 'Includes reading, drafting and sending email.',
			offered: true,
		},
	],
};

function mountHtml(html: string): HTMLElement {
	const parsed = new DOMParser().parseFromString(html, 'text/html');
	document.documentElement.innerHTML = parsed.documentElement.innerHTML;
	act(() => {
		expect(mountOAuthConsentApp(document)).toBe(true);
	});
	return document.body;
}

describe('Zero-SSR OAuth approval page + Switchboard client consent app (R3/V3)', () => {
	it('loads memory-embedded CSS, JS, and self-hosted .woff2 fonts from loadOAuthApprovalAssetBundle', async () => {
		const bundle = await loadOAuthApprovalAssetBundle();
		const cssBytes = bundle.files[bundle.manifest.css];
		const jsBytes = bundle.files[bundle.manifest.javascript];
		expect(ArrayBuffer.isView(cssBytes)).toBe(true);
		expect(cssBytes?.byteLength).toBeGreaterThan(100);
		expect(ArrayBuffer.isView(jsBytes)).toBe(true);
		expect(jsBytes?.byteLength).toBeGreaterThan(100);
		const fontFiles = Object.keys(bundle.files).filter((key) => key.endsWith('.woff2'));
		expect(fontFiles.length).toBeGreaterThanOrEqual(2);
	});

	it.each([
		{
			label: 'initial Off',
			selectedGroupIds: [],
			selectionMode: undefined,
			checkedRead: true,
			checkedWrite: false,
			summary: 'No Google access selected.',
		},
		{
			label: 'explicitly cleared Custom',
			selectedGroupIds: [],
			selectionMode: 'custom',
			checkedRead: false,
			checkedWrite: false,
			summary: 'No Google access selected.',
		},
		{
			label: 'edits retained while Off',
			selectedGroupIds: ['gmail.write'],
			selectionMode: 'off',
			checkedRead: false,
			checkedWrite: true,
			summary: 'No Google access selected.',
		},
		{
			label: 'Recommended with retained Custom edits',
			selectedGroupIds: ['gmail.write'],
			selectionMode: 'recommended',
			checkedRead: false,
			checkedWrite: true,
			summary: '1 permission group selected across 1 application.',
		},
	])('mounts $label with exact default selections and live summary', (scenario) => {
		const model = oauthApprovalPageModelSchema.parse({
			agentId: 'sun',
			ownerLabel: 'Personal Google',
			kind: 'permission-selection',
			applications: [
				{
					...gmailApplication,
					selectedGroupIds: scenario.selectedGroupIds,
					selectionMode: scenario.selectionMode,
				},
			],
		});
		const html = renderOAuthApprovalPage({
			...assets,
			csrfToken: 'c'.repeat(43),
			formAction: '/oauth/permissions',
			model,
		});
		expect(html).toContain(`nonce="${assets.nonce}"`);
		const body = mountHtml(html);
		expect(body.querySelector('[data-sb-frame="ceremony-frame"]')).not.toBeNull();
		expect(body.querySelector('[data-sb-view="oauth-consent"]')).not.toBeNull();

		const readInput = body.querySelector<HTMLInputElement>('input[value="gmail.read"]');
		const writeInput = body.querySelector<HTMLInputElement>('input[value="gmail.write"]');
		expect(readInput?.checked).toBe(scenario.checkedRead);
		expect(writeInput?.checked).toBe(scenario.checkedWrite);
		expect(body.querySelector('[data-permission-summary]')?.textContent).toContain(
			scenario.summary,
		);
	});

	it('renders semantic permission controls and labels agent suggestions as advisory without legacy Hermes copy', () => {
		const html = renderOAuthApprovalPage({
			...assets,
			cancelAction: '/oauth/transactions/transaction/cancel',
			csrfToken: 'c'.repeat(43),
			formAction: '/oauth/transactions/transaction/permissions',
			model: oauthApprovalPageModelSchema.parse({
				agentId: 'sun',
				ownerLabel: 'Personal Google',
				applications: [gmailApplication],
				kind: 'permission-selection',
			}),
		});
		expect(html).not.toContain('accessToken');
		expect(html).not.toContain('oauthState');
		expect(html).not.toContain('Hermes');

		const body = mountHtml(html);
		expect(body.querySelector('fieldset')).not.toBeNull();
		expect(body.textContent).toContain('gmail');
		expect(body.textContent).toContain('Agent suggestions are advisory. You decide.');
		expect(body.textContent).toContain('Includes reading, drafting and sending email.');
		expect(body.textContent).toContain('Recommended');
		expect(body.textContent).toContain('Custom');
		expect(body.querySelector('input[type="checkbox"]')).not.toBeNull();
		expect(body.querySelector('input[type="radio"]')).not.toBeNull();
		expect(body.querySelector('input[name="csrfToken"]')).not.toBeNull();
		expect(body.querySelector('form[method="post"]')).not.toBeNull();
	});

	it('escapes account labels and renders errors through an alert summary', () => {
		const html = renderOAuthApprovalPage({
			...assets,
			csrfToken: 'c'.repeat(43),
			formAction: '/oauth/transactions/transaction/permissions',
			model: oauthApprovalPageModelSchema.parse({
				agentId: 'sun',
				ownerLabel: '<script>alert(1)</script>',
				applications: [gmailApplication],
				errors: [
					{
						applicationId: 'gmail-app',
						message: 'Select at least one service.',
						serviceId: 'gmail',
					},
				],
				kind: 'permission-selection',
			}),
		});
		expect(html).not.toContain('<script>alert(1)</script>');
		const body = mountHtml(html);
		expect(body.textContent).toContain('<script>alert(1)</script>');
		expect(body.querySelector('#permission-error-summary[role="alert"]')).not.toBeNull();
		expect(
			body.querySelector('[aria-describedby="permission-error-gmail-app-gmail"]'),
		).not.toBeNull();
	});

	it('renders progress and partial retry with HTTPS navigation and CSRF POST forms', () => {
		const progressHtml = renderOAuthApprovalPage({
			...assets,
			cancelAction: '/oauth/transactions/progress-id/cancel',
			continueUrl: 'https://accounts.google.test/authorize-next',
			csrfToken: 'c'.repeat(43),
			model: oauthApprovalPageModelSchema.parse({
				applications: [
					{ applicationId: 'gmail-app', label: 'Gmail', status: 'completed' },
					{ applicationId: 'workspace-app', label: 'Workspace', status: 'authorizing' },
				],
				kind: 'application-progress',
			}),
		});
		const progressBody = mountHtml(progressHtml);
		expect(
			progressBody.querySelector('a[href="https://accounts.google.test/authorize-next"]'),
		).not.toBeNull();
		expect(
			progressBody.querySelector('form[action="/oauth/transactions/progress-id/cancel"]'),
		).not.toBeNull();
		expect(progressBody.querySelector('input[name="csrfToken"]')).not.toBeNull();

		const partialHtml = renderOAuthApprovalPage({
			...assets,
			cancelAction: '/oauth/transactions/retry-id/cancel',
			csrfToken: 'c'.repeat(43),
			formAction: '/oauth/completions/retry-id/retry',
			model: oauthApprovalPageModelSchema.parse({
				completed: ['Gmail'],
				kind: 'partial-completion',
				retryable: ['Workspace'],
			}),
		});
		const partialBody = mountHtml(partialHtml);
		expect(
			partialBody.querySelector('form[action="/oauth/completions/retry-id/retry"]'),
		).not.toBeNull();
		expect(partialBody.textContent).toContain('Retry Google authorization');
	});

	it('renders account confirmation, explicit before/after diff, and alias input', () => {
		const html = renderOAuthApprovalPage({
			...assets,
			cancelAction: '/oauth/completions/completion-id/cancel',
			csrfToken: 'c'.repeat(43),
			formAction: '/oauth/completions/completion-id/confirm',
			model: oauthApprovalPageModelSchema.parse({
				accountLabel: 'human@example.test',
				applicationLabel: 'Gmail',
				previousPermissionLabels: ['Read Gmail', 'Read calendars'],
				grantedPermissionLabels: ['Read Gmail', 'Write Gmail'],
				kind: 'account-confirmation',
			}),
		});
		const body = mountHtml(html);
		expect(
			body.querySelector('form[action="/oauth/completions/completion-id/confirm"]'),
		).not.toBeNull();
		expect(body.querySelector<HTMLInputElement>('input[name="accountAlias"]')?.value).toBe(
			'human@example.test',
		);
		expect(body.textContent).toContain('Permission changes');
		expect(body.textContent).toContain('Before');
		expect(body.textContent).toContain('After');
		expect(body.textContent).toContain('Write Gmail');
		expect(body.textContent).toContain('Read calendars');
	});

	it.each([
		{ accountLabel: 'Personal Google', kind: 'completed' },
		{ kind: 'expired', message: 'Start again from your application.' },
		{ kind: 'cancelled', message: 'Nothing was changed.' },
		{ kind: 'failed', message: 'Google authorization failed.' },
	] as const)('renders terminal $kind state without requiring a form', (model) => {
		const html = renderOAuthApprovalPage({
			...assets,
			model: oauthApprovalPageModelSchema.parse(model),
		});
		expect(html).toContain('<!doctype html>');
		const body = mountHtml(html);
		expect(body.querySelector('input[name="csrfToken"]')).toBeNull();
		expect(body.textContent).not.toContain('Hermes');
	});
});
