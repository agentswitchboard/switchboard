// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { OwnerReadyRouteView } from '#sign-in-core/pages/islands/owner-ready-route';
import {
	signInIslandStateSchema,
	type SignInIslandState,
} from '#sign-in-core/pages/islands/sign-in-island-state';

type OwnerReadyState = Extract<SignInIslandState, { readonly kind: 'owner-ready' }>;

const organizationId = '019f0000-0000-7000-8000-000000000001';

/** A signed-in browser person with an active organization and nothing left to set up. */
function ownerReadyState(overrides: Record<string, unknown> = {}): OwnerReadyState {
	const parsed = signInIslandStateSchema.parse({
		kind: 'owner-ready',
		callback: 'http://127.0.0.1:3000/owner-ready',
		continueLocation: '/owner-ready',
		resume: null,
		factorPage: 'confirmed',
		createOrganization: false,
		selectionRequired: false,
		noOrganization: false,
		memberships: [{ organizationId, organizationName: 'Research', role: 'owner' }],
		activeOrganizationId: organizationId,
		showNavigationLink: true,
		showOrganizationAdmin: true,
		showPeopleLink: true,
		showMachinesLink: true,
		...overrides,
	});
	if (parsed.kind !== 'owner-ready') throw new Error('Expected an owner-ready state');
	return parsed;
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('matchMedia', (query: string): MediaQueryList => ({
		matches: false,
		media: query,
		onchange: null,
		addListener: (): void => {},
		removeListener: (): void => {},
		addEventListener: (): void => {},
		removeEventListener: (): void => {},
		dispatchEvent: (): boolean => true,
	}));
	host = document.createElement('div');
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	await React.act(async () => {
		root?.unmount();
	});
	root = null;
	host?.remove();
	host = null;
	vi.unstubAllGlobals();
});

async function renderOwnerReady(
	state: OwnerReadyState,
	webAuthnAvailable = true,
	passkeyResult = true,
): Promise<string[]> {
	const replaced: string[] = [];
	await React.act(async () => {
		root?.render(
			React.createElement(OwnerReadyRouteView, {
				state,
				onAddPasskey: async (): Promise<boolean> => true,
				onConfirmPasskey: async (): Promise<boolean> => passkeyResult,
				onVerifyAppCode: async (): Promise<boolean> => true,
				onVerifyRecoveryCode: async (): Promise<boolean> => true,
				replaceLocation: (path: string): void => {
					replaced.push(path);
				},
				webAuthnAvailable,
			}),
		);
	});
	return replaced;
}

function linkHrefs(): string[] {
	return [...document.querySelectorAll('a')].map((link) => link.getAttribute('href') ?? '');
}

it.each([
	{ name: 'with no fleet setup recorded', overrides: {} },
	{
		name: 'once fleet setup is ready',
		overrides: { organizationSetup: { organizationId, state: 'ready' } },
	},
	{ name: 'after the factor step was hidden', overrides: { factorPage: 'hidden' } },
])('sends a ready browser person straight to /approvals $name', async ({ overrides }) => {
	// Act
	const replaced = await renderOwnerReady(ownerReadyState(overrides));

	// Assert
	expect(replaced).toEqual(['/approvals']);
	expect(document.querySelector('[data-owner-ready-redirect="/approvals"]')).not.toBeNull();
	expect(document.querySelector('[data-sb-view="owner-ready"]')).toBeNull();
	expect(linkHrefs()).toEqual(['/approvals']);
});

it.each([
	{ name: 'a bare /device return', overrides: { deviceReturnTo: '/device' } },
	{ name: 'a machine login code', overrides: { deviceUserCode: 'ABCDEFGH' } },
])('never opens Approvals over $name', async ({ overrides }) => {
	// Act
	const replaced = await renderOwnerReady(ownerReadyState(overrides));

	// Assert
	expect(replaced).toEqual([]);
	expect(document.querySelector('[data-owner-ready-redirect="/approvals"]')).toBeNull();
});

it('keeps a pending fleet setup on /owner-ready with its retry and no Approve Device link', async () => {
	// Act
	const replaced = await renderOwnerReady(
		ownerReadyState({ organizationSetup: { organizationId, state: 'settingUp' } }),
	);

	// Assert
	expect(replaced).toEqual([]);
	expect(document.querySelector('[data-sb-view="owner-ready"]')).not.toBeNull();
	expect(document.querySelector('[data-sb-view="fleet-setup-retry"]')).not.toBeNull();
	expect(linkHrefs()).toEqual(
		expect.arrayContaining(['/approvals', '/organization-admin', '/people', '/me']),
	);
	expect(linkHrefs()).not.toContain('/device');
	expect(document.body.textContent).not.toContain('Approve Device');
});

it.each([
	{
		name: 'a CLI continuation',
		overrides: { resume: '/api/auth/oauth2/authorize?client_id=cli' },
		view: 'cli-continuation',
		text: 'Continue to management CLI',
	},
	{
		name: 'organization creation',
		overrides: { createOrganization: true, memberships: [], activeOrganizationId: null },
		view: 'create-organization',
		text: '',
	},
	{
		name: 'the factor enrollment step',
		overrides: { factorPage: 'enroll-app' },
		view: 'factor-setup',
		text: '',
	},
	{
		name: 'the factor confirmation step',
		overrides: { factorPage: 'confirm' },
		view: 'step-up-confirmation',
		text: 'App code',
	},
	{
		name: 'a person with no organization',
		overrides: { noOrganization: true, memberships: [], activeOrganizationId: null },
		view: 'owner-ready',
		text: '',
	},
	{
		name: 'a person without signed-in navigation',
		overrides: { showNavigationLink: false },
		view: 'owner-ready',
		text: '',
	},
])('stays on /owner-ready for $name', async ({ overrides, view, text }) => {
	// Act
	const replaced = await renderOwnerReady(ownerReadyState(overrides));

	// Assert
	expect(replaced).toEqual([]);
	expect(document.querySelector('[data-owner-ready-redirect]')).toBeNull();
	expect(document.querySelector(`[data-sb-view="${view}"]`)).not.toBeNull();
	expect(document.body.textContent).toContain(text);
});

it.each([
	{
		name: 'no passkey enrolled',
		overrides: { hasEnrolledPasskey: false },
		webAuthnAvailable: true,
	},
	{ name: 'no passkey fact recorded', overrides: {}, webAuthnAvailable: true },
	{
		name: 'a passkey but no WebAuthn in this browser',
		overrides: { hasEnrolledPasskey: true },
		webAuthnAvailable: false,
	},
])(
	'confirms on the 6-digit app code, with no passkey button, for $name',
	async ({ overrides, webAuthnAvailable }) => {
		// Act
		await renderOwnerReady(
			ownerReadyState({ factorPage: 'confirm', ...overrides }),
			webAuthnAvailable,
		);

		// Assert
		expect(document.getElementById('step-up')?.getAttribute('data-sb-step-up-method')).toBe('app');
		expect(document.querySelectorAll('[data-slot="otp-slot"]')).toHaveLength(6);
		expect(document.getElementById('step-up-passkey')).toBeNull();
		expect(document.querySelector('[data-sb-step-up-switch="passkey"]')).toBeNull();
	},
);

it('confirms with the passkey first, a 6-digit code one switch away, for a person with one enrolled in a WebAuthn browser', async () => {
	// Act
	await renderOwnerReady(
		ownerReadyState({ factorPage: 'confirm', hasEnrolledPasskey: true }),
		true,
	);

	// Assert
	expect(document.getElementById('step-up')?.getAttribute('data-sb-step-up-method')).toBe(
		'passkey',
	);
	expect(document.getElementById('step-up-passkey')?.textContent).toBe('Confirm with passkey');
	expect(document.querySelector('[data-sb-step-up-switch="app"]')?.textContent).toBe(
		'Use 6-digit code',
	);
	expect(document.querySelectorAll('[data-slot="otp-slot"]')).toHaveLength(0);
});

it('stays on /owner-ready while the person must choose an organization', async () => {
	// Act
	const replaced = await renderOwnerReady(
		ownerReadyState({ selectionRequired: true, activeOrganizationId: null }),
	);

	// Assert
	expect(replaced).toEqual([]);
	expect(document.querySelector('[data-owner-ready-redirect]')).toBeNull();
	expect(document.querySelector('[data-sb-view="owner-ready"]')).toBeNull();
	expect(document.body.textContent).toContain('Research');
});

it.each([
	[false, true, 'Enroll a passkey'],
	[true, false, 'This browser cannot use passkeys'],
] as const)(
	'keeps passkey-only confirmation closed without a usable passkey (%s, %s)',
	async (hasEnrolledPasskey, available, reason) => {
		await renderOwnerReady(
			ownerReadyState({ factorPage: 'confirm', passkeyOnlyStepUp: true, hasEnrolledPasskey }),
			available,
		);
		expect(document.body.textContent).toContain(reason);
		expect(document.querySelector('a[href="/me"]')?.textContent).toBe('Open Security');
		expect(document.querySelector('input, [data-sb-step-up-switch], #step-up-passkey')).toBeNull();
	},
);
it('offers only passkey confirmation and keeps failure copy specific to the passkey', async () => {
	await renderOwnerReady(
		ownerReadyState({ factorPage: 'confirm', passkeyOnlyStepUp: true, hasEnrolledPasskey: true }),
		true,
		false,
	);
	expect(document.body.textContent).toContain('Confirm with your passkey');
	expect(document.body.textContent).toContain('Authenticator and recovery codes cannot be used.');
	expect(document.querySelector('input, [data-sb-step-up-switch]')).toBeNull();
	await React.act(async () => {
		document.getElementById('step-up-passkey')?.click();
	});
	expect(document.querySelector('#step-up-error')?.textContent).toContain(
		'Passkey verification did not complete. Try again.',
	);
	expect(document.body.textContent).not.toContain('Invalid code');
	expect(document.querySelector('input, [data-sb-step-up-switch]')).toBeNull();
});
