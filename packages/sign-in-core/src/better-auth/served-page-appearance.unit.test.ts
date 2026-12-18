// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderFactorFormResponse } from '#sign-in-core/better-auth/factor-enrollment-page';
import { minimalOwnerPage } from '#sign-in-core/better-auth/minimal-owner-pages';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import { pageNonceSchema } from '#sign-in-core/contracts/page-nonce';
import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import { mountSignInIslands } from '#sign-in-core/pages/islands/sign-in-pages-island';
import { renderSignedInNavigationPage } from '#sign-in-core/pages/signed-in-navigation-page';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const firstOrganizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const secondOrganizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a2');

/** Known random bytes 00…0f, so every page's nonce is a fixed value. */
const fixedBytesCrypto: SignInCrypto = {
	getRandomValues: (bytes) => {
		bytes.set(Array.from({ length: bytes.byteLength }, (_, index) => index % 256));
		return bytes;
	},
	subtle: globalThis.crypto.subtle,
};

const configuration = signInConfigurationSchema.parse({
	issuer: 'http://127.0.0.1:3000',
	mode: 'private',
	ownerEmail: 'owner@example.invalid',
	toolPortalOrigin: 'https://portal.invalid',
	managementAudience: 'https://portal.invalid/management',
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

it('preboots the Machines person link without fetching the topology stylesheet', async () => {
	const activeOrganization = {
		organizationId: firstOrganizationId,
		organizationName: 'Research',
		role: 'owner',
	} satisfies { organizationId: string; organizationName: string; role: 'owner' };
	const response = renderSignedInNavigationPage({
		nonce: pageNonceSchema.parse('000102030405060708090a0b0c0d0e0f'),
		centralWebSocketOrigin: 'wss://central.example.invalid',
		state: {
			page: '/machines',
			activeOrganization,
			choices: [activeOrganization],
			destinations: ['/machines'],
			showOrganizationAdmin: true,
		},
	});
	const html = await response.text();
	const page = new DOMParser().parseFromString(html, 'text/html');
	expect(page.title).toBe('Machines');
	expect(page.head.querySelector('link[rel=preconnect]')?.getAttribute('href')).toBe(
		'https://central.example.invalid',
	);
	expect(html).toContain('/api/fleet/organizations/' + firstOrganizationId + '/ws/web-token');
	expect(page.head.innerHTML).not.toContain('/assets/topology-');
});

async function mountServedDocument(response: Response): Promise<{
	readonly rawPage: Document;
}> {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const html = await response.clone().text();
	const rawPage = new DOMParser().parseFromString(html, 'text/html');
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
	return { rawPage };
}

afterEach(() => {
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

it.each([
	{
		ready: false,
		factorPage: 'hidden',
		chooseOrganization: false,
		expectedTitle: 'Sign-in',
		expectedHeading: 'Sign in to Switchboard',
	},
	{
		ready: true,
		factorPage: 'hidden',
		chooseOrganization: false,
		expectedTitle: 'Your account',
		expectedHeading: 'Your account',
	},
	{
		ready: true,
		factorPage: 'enroll-app',
		chooseOrganization: false,
		expectedTitle: 'Set up your second factor',
		expectedHeading: 'Add a security factor',
	},
	{
		ready: true,
		factorPage: 'confirm',
		chooseOrganization: false,
		expectedTitle: 'Confirm your changes',
		expectedHeading: 'Confirm your changes',
	},
	{
		ready: true,
		factorPage: 'confirmed',
		chooseOrganization: false,
		expectedTitle: 'Your account',
		expectedHeading: 'Your account',
	},
	{
		ready: true,
		factorPage: 'confirmed',
		chooseOrganization: true,
		expectedTitle: 'Choose your organization',
		expectedHeading: 'Choose your organization',
	},
] as const)(
	'names the $factorPage page as $expectedTitle and renders $expectedHeading on mount',
	async ({ ready, factorPage, chooseOrganization, expectedTitle, expectedHeading }) => {
		const response = minimalOwnerPage({
			crypto: fixedBytesCrypto,
			ready,
			factorPage,
			configuration,
			resume: null,
			selectionRequired: chooseOrganization,
			memberships: chooseOrganization
				? [
						{
							organizationId: firstOrganizationId,
							organizationName: 'My organization',
							role: 'owner',
						},
					]
				: [],
		});
		const { rawPage } = await mountServedDocument(response);
		expect(rawPage.title).toBe(expectedTitle);
		expect(document.querySelector('h1')?.textContent).toBe(expectedHeading);
	},
);

async function expectPanelDocument(response: Response): Promise<Document> {
	const { rawPage } = await mountServedDocument(response);
	expect(
		rawPage.head
			.querySelector('link[rel="preload"][as="font"][type="font/woff2"][crossorigin]')
			?.getAttribute('href'),
	).toMatch(/^\/assets\/fonts\/inter-[a-f0-9]+\.woff2$/u);
	expect(rawPage.querySelector('link[rel="stylesheet"]')?.getAttribute('href')).toMatch(
		/^\/assets\/sign-in-[a-f0-9]+\.css$/u,
	);
	expect(document.querySelector('[data-sb-frame="ceremony-frame"]')).not.toBeNull();
	expect(document.querySelector('button, a')).not.toBeNull();
	expect(rawPage.querySelector('meta[name="viewport"]')?.getAttribute('content')).toContain(
		'initial-scale=1',
	);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('referrer-policy')).toBe('no-referrer');
	expect(response.headers.get('x-content-type-options')).toBe('nosniff');
	const policy = response.headers.get('content-security-policy') ?? '';
	expect(policy).toContain("style-src 'self'");
	expect(policy).toContain("font-src 'self'");
	expect(policy).not.toContain('unsafe-inline');
	for (const script of rawPage.querySelectorAll('script')) {
		expect(script.nonce.length).toBeGreaterThan(20);
		expect(policy).toContain(`'nonce-${script.nonce}'`);
	}
	return rawPage;
}

it.each(['hidden', 'enroll-app', 'confirm', 'confirmed'] as const)(
	'uses Switchboard ceremony views for the %s owner setup state and offers organization creation only once confirmed',
	async (factorPage) => {
		const response = minimalOwnerPage({
			crypto: fixedBytesCrypto,
			ready: factorPage !== 'hidden',
			configuration,
			resume: null,
			factorPage,
			createOrganization: true,
		});
		await expectPanelDocument(response);
		if (factorPage === 'confirmed') {
			expect(
				document.querySelector('input[name="organizationName"]')?.getAttribute('data-slot'),
			).toBe('input');
			expect(document.querySelector('[data-sb-view="create-organization"]')).not.toBeNull();
		} else {
			expect(document.querySelector('#create-organization')).toBeNull();
		}
	},
);

/** One flow keeps its steps: the factor step has one title in every state. */
it.each([
	{ factorPage: 'enroll-app', factorStatus: 'current' },
	{ factorPage: 'confirm', factorStatus: 'current' },
	{ factorPage: 'confirmed', factorStatus: 'done' },
] as const)(
	'titles the factor step the same while it is $factorStatus ($factorPage)',
	async ({ factorPage, factorStatus }) => {
		const response = minimalOwnerPage({
			crypto: fixedBytesCrypto,
			ready: true,
			configuration,
			resume: null,
			factorPage,
			createOrganization: true,
		});
		await mountServedDocument(response);
		const steps = [...document.querySelectorAll('ol li')];
		expect(steps.map((step) => step.querySelector('h2')?.textContent)).toEqual([
			'Your second factor',
			'Create your organization',
		]);
		expect(steps[0]?.getAttribute('aria-current') === 'step').toBe(factorStatus === 'current');
		const confirmAgain = document.getElementById('confirm-second-factor-again');
		expect(confirmAgain).toBeNull();
	},
);

it('renders untrusted organization labels in the chooser as text', async () => {
	const response = minimalOwnerPage({
		crypto: fixedBytesCrypto,
		ready: true,
		configuration,
		resume: null,
		factorPage: 'confirmed',
		selectionRequired: true,
		memberships: [
			{
				organizationId: firstOrganizationId,
				organizationName: '<script>untrusted()</script>',
				role: 'member',
			},
			{
				organizationId: secondOrganizationId,
				organizationName: 'Second organization',
				role: 'owner',
			},
		],
	});
	const rawPage = await expectPanelDocument(response);
	const row = document.querySelector(
		'#choose-organization button[name="organizationId"][value="019a3dce-2000-7000-8000-0000000000a1"]',
	);
	expect(row?.textContent).toContain('<script>untrusted()</script>');
	expect(row?.textContent).toContain('Member');
	expect(row?.querySelector('script')).toBeNull();
	for (const script of rawPage.querySelectorAll('script'))
		expect(script.textContent).not.toContain('untrusted()');
});

it.each([
	{
		path: 'enable',
		status: 200,
		body: {
			method: 'totp',
			totpURI: 'otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP',
			backupCodes: ['one', 'two'],
		},
	},
	{ path: 'generate-backup-codes', status: 200, body: { backupCodes: ['one', 'two'] } },
	{ path: 'enable', status: 403, body: { message: 'private upstream detail' } },
	{ path: 'enable', status: 429, body: { message: 'private upstream detail' } },
])(
	'styles factor response $path / $status without disclosing provider errors',
	async ({ path, status, body }) => {
		const response = await renderFactorFormResponse({
			crypto: fixedBytesCrypto,
			request: new Request(`https://sign-in.invalid/api/auth/two-factor/${path}`, {
				method: 'POST',
				headers: { accept: 'text/html' },
			}),
			response: Response.json(body, { status }),
		});
		await expectPanelDocument(response);
		expect(response.status).toBe(status);
		expect(document.body.textContent).not.toContain('private upstream detail');
		if (status >= 400) expect(document.querySelector('[data-slot="alert"]')).not.toBeNull();
	},
);

it('names the Turnstile origin only in the sign-in page policy, and frames only blob: on signed-in pages', async () => {
	const signIn = minimalOwnerPage({
		crypto: fixedBytesCrypto,
		ready: false,
		configuration,
		resume: null,
	});
	const signInPolicy = signIn.headers.get('content-security-policy') ?? '';
	expect(signInPolicy).toMatch(
		/script-src 'nonce-[a-f0-9]+' https:\/\/challenges\.cloudflare\.com;/u,
	);
	expect(signInPolicy).toContain("font-src 'self';");
	expect(signInPolicy).toContain("connect-src 'self' https://challenges.cloudflare.com;");
	expect(signInPolicy).toContain('frame-src https://challenges.cloudflare.com;');
	expect(signInPolicy).not.toContain('blob:');

	const signedInPages = [
		...(['hidden', 'enroll-app', 'confirm', 'confirmed'] as const).map((factorPage) =>
			minimalOwnerPage({
				crypto: fixedBytesCrypto,
				ready: true,
				configuration,
				resume: null,
				factorPage,
				createOrganization: true,
			}),
		),
		minimalOwnerPage({
			crypto: fixedBytesCrypto,
			ready: true,
			configuration,
			resume: null,
			factorPage: 'confirmed',
			selectionRequired: true,
			memberships: [
				{ organizationId: firstOrganizationId, organizationName: 'One', role: 'owner' },
				{ organizationId: secondOrganizationId, organizationName: 'Two', role: 'member' },
			],
		}),
		...(await Promise.all(
			[
				{ path: 'enable', status: 403 },
				{ path: 'enable', status: 429 },
				{ path: 'generate-backup-codes', status: 200 },
			].map(({ path, status }) =>
				renderFactorFormResponse({
					crypto: fixedBytesCrypto,
					request: new Request(`https://sign-in.invalid/api/auth/two-factor/${path}`, {
						method: 'POST',
						headers: { accept: 'text/html' },
					}),
					response: Response.json(status === 200 ? { backupCodes: ['one'] } : {}, { status }),
				}),
			),
		)),
	];
	for (const page of signedInPages) {
		const policy = page.headers.get('content-security-policy') ?? '';
		expect(policy.replace(/'nonce-[a-f0-9]+'/u, "'nonce'")).toBe(
			"default-src 'none'; script-src 'nonce'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
		);
	}
});

const fixedNonce = '000102030405060708090a0b0c0d0e0f';

it('the owner page nonce is the host bytes, on the policy header and on every script', async () => {
	// Arrange / Act
	const pages = [
		minimalOwnerPage({ crypto: fixedBytesCrypto, ready: false, configuration, resume: null }),
		minimalOwnerPage({
			crypto: fixedBytesCrypto,
			ready: true,
			configuration,
			resume: null,
			factorPage: 'enroll-app',
			createOrganization: true,
		}),
	];
	// Assert
	for (const response of pages) {
		expect(response.headers.get('content-security-policy')).toContain(`'nonce-${fixedNonce}'`);
		const page = new DOMParser().parseFromString(await response.text(), 'text/html');
		const scripts = [...page.querySelectorAll('script')];
		expect(scripts.length).toBeGreaterThan(0);
		for (const script of scripts) expect(script.getAttribute('nonce')).toBe(fixedNonce);
	}
});

it('each rendered owner page asks the host for random bytes exactly once', async () => {
	// Arrange: every draw returns different bytes, so a page shows which draw it used.
	const draws: Uint8Array<ArrayBuffer>[] = [];
	const countingCrypto: SignInCrypto = {
		getRandomValues: (bytes) => {
			bytes.fill(draws.length + 1);
			draws.push(Uint8Array.from(bytes));
			return bytes;
		},
		subtle: globalThis.crypto.subtle,
	};
	// Act
	const first = minimalOwnerPage({
		crypto: countingCrypto,
		ready: false,
		configuration,
		resume: null,
	});
	const afterFirst = draws.length;
	const second = minimalOwnerPage({
		crypto: countingCrypto,
		ready: true,
		configuration,
		resume: null,
		factorPage: 'confirmed',
	});
	// Assert
	expect(afterFirst).toBe(1);
	expect(draws.map((draw) => draw.byteLength)).toEqual([16, 16]);
	expect(first.headers.get('content-security-policy')).toContain(`'nonce-${'01'.repeat(16)}'`);
	expect(second.headers.get('content-security-policy')).toContain(`'nonce-${'02'.repeat(16)}'`);
});

it('emits strict self-hosted CSP with font-src self and nonce substitution', () => {
	const signIn = minimalOwnerPage({
		crypto: fixedBytesCrypto,
		ready: false,
		configuration,
		resume: null,
	});
	const signedIn = minimalOwnerPage({
		crypto: fixedBytesCrypto,
		ready: true,
		configuration,
		resume: null,
		factorPage: 'hidden',
	});
	expect(signIn.headers.get('content-security-policy')).toBe(
		`default-src 'none'; script-src 'nonce-${fixedNonce}' https://challenges.cloudflare.com; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
	);
	expect(signedIn.headers.get('content-security-policy')).toBe(
		`default-src 'none'; script-src 'nonce-${fixedNonce}'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
	);
});

const cliResumeUrl =
	'http://127.0.0.1:3000/api/auth/oauth2/authorize?client_id=owner-cli-local&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%2Fcallback&scope=tool-portal%3Amanagement&resource=https%3A%2F%2Fportal.invalid%2Fmanagement&code_challenge=abc&code_challenge_method=S256';

it('hides Continue to management CLI when resume is null and opens Approvals instead of a destination page', async () => {
	const response = minimalOwnerPage({
		crypto: fixedBytesCrypto,
		ready: true,
		configuration,
		resume: null,
		factorPage: 'confirmed',
		selectionRequired: false,
		showNavigationLink: true,
		showOrganizationAdmin: true,
		showPeopleLink: true,
		showMachinesLink: true,
	});
	await expectPanelDocument(response);
	expect(document.querySelector('#owner-sign-in')).toBeNull();
	expect(document.body.textContent).not.toContain('Continue to management CLI');
	// A ready browser person is sent on to /approvals (owner-ready-route.unit.test.ts observes the
	// location replace); the served page shows only that status, never an Approve Device link.
	expect(document.querySelector('[data-owner-ready-redirect="/approvals"]')).not.toBeNull();
	expect(document.querySelector('[data-sb-view="owner-ready"]')).toBeNull();
	const hrefs = [...document.querySelectorAll('a')].map((link) => link.getAttribute('href'));
	expect(hrefs).toEqual(['/approvals']);
});

it('renders CliContinuationView for the active organization when resume is present', async () => {
	const memberships = [
		{
			organizationId: firstOrganizationId,
			organizationName: 'First organization',
			role: 'owner' as const,
		},
		{
			organizationId: secondOrganizationId,
			organizationName: 'Second organization',
			role: 'member' as const,
		},
	];
	for (const activeOrganizationId of [firstOrganizationId, secondOrganizationId]) {
		const response = minimalOwnerPage({
			crypto: fixedBytesCrypto,
			ready: true,
			configuration,
			resume: cliResumeUrl,
			factorPage: 'hidden',
			memberships,
			activeOrganizationId,
			selectionRequired: false,
		});
		const rawPage = await expectPanelDocument(response);
		expect(document.querySelector('[data-sb-view="cli-continuation"]')).not.toBeNull();
		const expectedOrg =
			activeOrganizationId === firstOrganizationId ? 'First organization' : 'Second organization';
		expect(document.body.textContent).toContain(expectedOrg);
		expect(
			[...rawPage.querySelectorAll('script')].some((script) =>
				script.textContent?.includes('mountSignInIslands'),
			),
		).toBe(true);
	}
});

it('requires an organization choice before CLI continuation when selectionRequired is true', async () => {
	const membership = {
		organizationId: firstOrganizationId,
		organizationName: 'Only organization',
		role: 'member' as const,
	};
	for (const selectionRequired of [true, false]) {
		const response = minimalOwnerPage({
			crypto: fixedBytesCrypto,
			ready: true,
			configuration,
			resume: cliResumeUrl,
			factorPage: 'hidden',
			memberships: selectionRequired
				? [membership, { ...membership, organizationId: secondOrganizationId }]
				: [membership],
			activeOrganizationId: null,
			selectionRequired,
		});
		await expectPanelDocument(response);
		if (selectionRequired) {
			expect(document.querySelector('[data-sb-view="organization-chooser"]')).not.toBeNull();
			expect(document.querySelector('[data-sb-view="cli-continuation"]')).toBeNull();
		} else {
			expect(document.querySelector('[data-sb-view="cli-continuation"]')).not.toBeNull();
		}
	}
});

it.each(['enroll-app', 'confirm'] as const)(
	'shows factor ceremony rather than organization chooser while %s is pending',
	async (factorPage) => {
		const response = minimalOwnerPage({
			crypto: fixedBytesCrypto,
			ready: true,
			configuration,
			resume: cliResumeUrl,
			factorPage,
			selectionRequired: true,
			activeOrganizationId: null,
			memberships: [
				{
					organizationId: firstOrganizationId,
					organizationName: 'First organization',
					role: 'owner',
				},
				{
					organizationId: secondOrganizationId,
					organizationName: 'Second organization',
					role: 'member',
				},
			],
		});
		await expectPanelDocument(response);
		expect(document.querySelector('#choose-organization')).toBeNull();
		expect(document.querySelector('[data-sb-view="cli-continuation"]')).toBeNull();
		expect(document.body.textContent).not.toContain('then choose your organization');
	},
);
