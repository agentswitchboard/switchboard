// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { pageNonceSchema } from '#sign-in-core/contracts/page-nonce';
import { signInRouteBundleKeys } from '#sign-in-core/contracts/sign-in-route-bundles';
import { renderDeviceApprovalSignIn } from '#sign-in-core/pages/device-approval-page';
import { unmountPageIslands } from '#sign-in-core/pages/islands/mount-page-islands';
import { signInIslandAttribute } from '#sign-in-core/pages/islands/sign-in-island-state';
import { mountSignInIslands } from '#sign-in-core/pages/islands/sign-in-pages-island';

/** A served Zero-SSR recovery-codes page: one island root carrying JSON state. */
function recoveryCodesPage(codes: readonly string[]): string {
	const state = JSON.stringify({
		kind: 'recovery-codes',
		codes,
		ownerReadyLocation: '/owner-ready',
	});
	return `<!doctype html><html><head></head><body><main><div ${signInIslandAttribute}="" data-island-state='${state}'></div></main></body></html>`;
}

/**
 * A served Zero-SSR confirm-step page: one owner-ready island in confirm factorPage state, for a
 * person with a passkey enrolled.
 */
function confirmStepPage(): string {
	const state = JSON.stringify({
		kind: 'owner-ready',
		callback: 'http://127.0.0.1:3000/owner-ready',
		continueLocation: '/owner-ready',
		resume: null,
		resumeProfile: 'management',
		factorPage: 'confirm',
		hasEnrolledPasskey: true,
		createOrganization: false,
		memberships: [],
		activeOrganizationId: null,
		selectionRequired: false,
		noOrganization: false,
		showNavigationLink: false,
		showOrganizationAdmin: false,
		showPeopleLink: false,
		showMachinesLink: false,
	});
	return `<!doctype html><html><head></head><body><main><div ${signInIslandAttribute}="" data-island-state='${state}'></div></main></body></html>`;
}

const savedCodesButtons = (): HTMLButtonElement[] =>
	[...document.querySelectorAll('button')].filter((button) =>
		/saved my recovery codes/iu.test(button.textContent ?? ''),
	);

const confirmWithPasskeyButtons = (): HTMLButtonElement[] =>
	[...document.querySelectorAll('button')].filter(
		(button) => button.textContent?.trim() === 'Confirm with passkey',
	);

beforeEach(() => {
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
});

afterEach(() => {
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

it('mounts the islands of a page a factor form writes into the same window, once per root', async () => {
	// A first page mounts as it loads.
	document.open();
	document.write(recoveryCodesPage(['first-one', 'first-two']));
	document.close();
	mountSignInIslands(document);
	await vi.waitFor(() => expect(savedCodesButtons()).toHaveLength(1));
	expect(document.body.textContent).toContain('first-one');

	// Its bootstrap may run again; a mounted root is left as it is, not mounted twice.
	const [mountedFinish] = savedCodesButtons();
	mountSignInIslands(document);
	await new Promise<void>((resolve) => queueMicrotask(resolve));
	expect(savedCodesButtons()).toEqual([mountedFinish]);
	expect(mountedFinish?.isConnected).toBe(true);

	// A factor form replaces the page in the same window (the module stays
	// evaluated), and the written page's bootstrap mounts its new root.
	document.open();
	document.write(recoveryCodesPage(['second-one', 'second-two']));
	document.close();
	mountSignInIslands(document);
	await vi.waitFor(() => expect(savedCodesButtons()).toHaveLength(1));
	expect(document.body.textContent).toContain('second-one');
	expect(document.body.textContent).not.toContain('first-one');
	// The page's one tree, and so its Switchboard ToastRegion, lives in the written document.
	expect(document.querySelectorAll('[data-slot="toast-region"]')).toHaveLength(1);

	// Explicit teardown releases both the React tree and the root's mount marker.
	unmountPageIslands(document);
	expect(savedCodesButtons()).toHaveLength(0);
	expect(document.querySelector('[data-sign-in-island-mounted]')).toBeNull();
	mountSignInIslands(document);
	await vi.waitFor(() => expect(savedCodesButtons()).toHaveLength(1));
});

it('offers exactly one passkey confirmation on the confirm page after the Zero-SSR island mounts', async () => {
	// Arrange: the served Zero-SSR confirm shell, in a browser with WebAuthn (jsdom has none).
	vi.stubGlobal('PublicKeyCredential', vi.fn());
	Object.defineProperty(navigator, 'credentials', { value: {}, configurable: true });
	try {
		document.open();
		document.write(confirmStepPage());
		document.close();

		// Act
		mountSignInIslands(document);
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sign-in-island-mounted]')).not.toBeNull(),
		);
		await vi.waitFor(() => expect(confirmWithPasskeyButtons()).toHaveLength(1));

		// Assert
		expect(document.querySelector('[data-sb-frame="ceremony-frame"]')).not.toBeNull();
		expect(document.querySelector('[data-sb-view="step-up-confirmation"]')).not.toBeNull();
		expect(confirmWithPasskeyButtons()).toHaveLength(1);
	} finally {
		Reflect.deleteProperty(navigator, 'credentials');
	}
});

it.each(['sign-in-pages-island', ...signInRouteBundleKeys.map((key) => `${key}-island`)])(
	'switches zod JIT off before %s constructs any schema',
	async (entryName) => {
		// zod probes Function('') when it constructs an object schema, a script-src
		// violation on every island page. ESM evaluates imports in order, so the
		// switch must be the entry's first import; setting it later is too late.
		// Vitest runs from the repository root; jsdom's import.meta.url is not a file URL.
		const entry = await readFile(
			path.resolve(`packages/sign-in-core/src/pages/islands/${entryName}.tsx`),
			'utf8',
		);
		const firstImport = /^import\s[^;]*;/mu.exec(entry)?.[0];
		expect(firstImport).toBe("import '#sign-in-core/pages/islands/zod-without-jit';");
		expect(z.config().jitless).toBe(true);
	},
);

it('mounts the signed-in /device approval island inside CeremonyFrame rather than SwitchboardShell', async () => {
	const state = JSON.stringify({
		kind: 'device-approval',
		navigation: {
			page: '/device',
			destinations: ['/approvals', '/me', '/people'],
			activeOrganization: {
				organizationId: '019f0000-0000-7000-8000-000000000001',
				organizationName: 'Acme Corp',
				role: 'owner',
			},
			choices: [
				{
					organizationId: '019f0000-0000-7000-8000-000000000001',
					organizationName: 'Acme Corp',
					role: 'owner',
				},
			],
			showOrganizationAdmin: true,
			accountEmail: 'owner@example.invalid',
		},
		device: {
			kind: 'refused',
			refusal: 'expired',
			userCode: 'ABCD1234',
		},
	});
	document.open();
	document.write(
		`<!doctype html><html><head></head><body><main><div ${signInIslandAttribute}="" data-island-state='${state}'></div></main></body></html>`,
	);
	document.close();

	mountSignInIslands(document);
	await vi.waitFor(() =>
		expect(document.querySelector('[data-sign-in-island-mounted]')).not.toBeNull(),
	);
	await vi.waitFor(() =>
		expect(document.querySelector('[data-sb-frame="ceremony-frame"]')).not.toBeNull(),
	);

	expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBeNull();
	expect(document.querySelector('[data-sb-view="device-approval"]')).not.toBeNull();
});

it.each([
	{
		purpose: 'enter-code',
		userCode: null,
		title: 'Approve a sign-in',
		description:
			'Sign in to Switchboard, and you’ll return right here to enter the code from your terminal.',
		label: 'Sign in',
		href: '/sign-in?returnTo=%2Fdevice',
	},
	{
		purpose: 'machine-login',
		userCode: 'ABCD1234',
		title: 'Approve a machine login',
		description: 'Sign in to Switchboard before reviewing or approving this machine.',
		label: 'Sign in to approve this machine',
		href: '/sign-in?device=ABCD1234',
	},
])(
	'renders the signed-out device ceremony for $purpose',
	async ({ userCode, title, description, label, href }) => {
		const response = renderDeviceApprovalSignIn({
			userCode,
			nonce: pageNonceSchema.parse('a'.repeat(32)),
		});
		document.open();
		document.write(await response.text());
		document.close();
		mountSignInIslands(document);
		const selector = '[data-sb-frame="ceremony-frame"] [data-sb-view="device-sign-in"]';
		await vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull());
		const view = document.querySelector(selector);
		expect(view?.textContent).toContain(title);
		expect(view?.textContent).toContain(description);
		expect(view?.querySelector('a')?.textContent).toBe(label);
		expect(view?.querySelector('a')?.getAttribute('href')).toBe(href);
		expect(view?.querySelector('a')?.classList.contains('sb-phone-hitbox')).toBe(true);
	},
);

it.each<{
	readonly name: string;
	readonly state: Record<string, unknown>;
	readonly expectedView: string;
	readonly extraViews?: readonly string[];
}>([
	{
		name: 'owner-ready',
		state: {
			kind: 'owner-ready',
			callback: 'http://127.0.0.1:3000/owner-ready',
			continueLocation: '/owner-ready',
			resume: null,
			resumeProfile: 'management',
			factorPage: 'confirmed',
			createOrganization: false,
			selectionRequired: false,
			noOrganization: false,
			memberships: [],
			activeOrganizationId: '019f0000-0000-7000-8000-000000000001',
			showNavigationLink: true,
			showOrganizationAdmin: true,
			showPeopleLink: true,
			showMachinesLink: true,
			organizationSetup: {
				organizationId: '019f0000-0000-7000-8000-000000000001',
				state: 'settingUp',
			},
		},
		expectedView: 'owner-ready',
		extraViews: ['fleet-setup-retry'],
	},
	{
		name: 'factor-refusal',
		state: {
			kind: 'factor-refusal',
			reason: 'refused',
			ownerReadyLocation: '/owner-ready',
		},
		expectedView: 'factor-refusal',
	},
	{
		name: 'organization-people',
		state: {
			kind: 'organization-people',
			organizationId: '019f0000-0000-7000-8000-000000000001',
			organizationName: 'Acme Corp',
		},
		expectedView: 'people',
	},
])(
	'renders $name inside ceremony-frame with explicit data-sb-view="$expectedView" (F8, F10)',
	async ({ name, state, expectedView, extraViews }) => {
		document.open();
		document.write(
			`<!doctype html><html><head></head><body><main><div ${signInIslandAttribute}="" data-island-state='${JSON.stringify(state)}'></div></main></body></html>`,
		);
		document.close();
		mountSignInIslands(document);
		await vi.waitFor(() =>
			expect(
				document.querySelector('[data-sb-frame="ceremony-frame"]'),
				`${name} must render inside ceremony-frame`,
			).not.toBeNull(),
		);
		expect(
			document.querySelector(`[data-sb-view="${expectedView}"]`),
			`${name} must render data-sb-view="${expectedView}"`,
		).not.toBeNull();
		for (const extraView of extraViews ?? []) {
			expect(
				document.querySelector(`[data-sb-view="${extraView}"]`),
				`${name} must render data-sb-view="${extraView}"`,
			).not.toBeNull();
		}
	},
);
