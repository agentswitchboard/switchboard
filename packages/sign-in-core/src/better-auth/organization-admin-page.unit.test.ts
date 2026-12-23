// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { organizationAdminPage } from '#sign-in-core/better-auth/organization-admin-page';
import { uuid7Schema, type SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import { unmountPageIslands } from '#sign-in-core/pages/islands/mount-page-islands';
import { signInIslandStateSchema } from '#sign-in-core/pages/islands/sign-in-island-state';
import {
	defaultPasskeyName,
	mountSignInIslands,
} from '#sign-in-core/pages/islands/sign-in-pages-island';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

/** Known random bytes 00…0f, so the page's nonce is a fixed value. */
const fixedBytesCrypto: SignInCrypto = {
	getRandomValues: (bytes) => {
		bytes.set(Array.from({ length: bytes.byteLength }, (_, index) => index % 256));
		return bytes;
	},
	subtle: globalThis.crypto.subtle,
};
const fixedNonce = '000102030405060708090a0b0c0d0e0f';
const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const operationId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000a2');

async function servedPage(
	showPeopleLink: boolean,
	viewerPersonId?: string,
): Promise<{
	readonly response: Response;
	readonly page: Document;
}> {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ error: 'unavailable' }, { status: 503 })),
	);
	const response = organizationAdminPage({
		organizationId,
		organizationName: '<script>untrusted()</script>',
		operationId,
		showPeopleLink,
		...(viewerPersonId === undefined ? {} : { viewerPersonId }),
		crypto: fixedBytesCrypto,
		centralWebSocketOrigin: 'wss://central.example.invalid',
	});
	const html = await response.clone().text();
	const page = new DOMParser().parseFromString(html, 'text/html');
	document.open();
	document.write(html);
	document.close();
	mountSignInIslands(document);
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sb-view="workspaces"]')).not.toBeNull();
	});
	return { response, page };
}

afterEach(() => {
	// Unmount the island's React tree first, so React removes its own (and its portals') nodes
	// before the document is emptied under it.
	unmountPageIslands(document);
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

it.each([false, true])(
	'renders the owner-only People link only when permission is %s',
	async (showPeopleLink) => {
		// Act
		await servedPage(showPeopleLink);

		// Assert
		expect(document.body.textContent).toContain('<script>untrusted()</script>');
		const link = document.querySelector('a');
		expect(link?.textContent ?? null).toBe(showPeopleLink ? 'People' : null);
		if (showPeopleLink) expect(link?.getAttribute('href')).toBe('/people');
	},
);

it('wraps the page in SwitchboardShell with navigation links when navigation state is supplied', async () => {
	// Act
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ error: 'unavailable' }, { status: 503 })),
	);
	const response = organizationAdminPage({
		organizationId,
		organizationName: 'Research',
		operationId,
		showPeopleLink: true,
		navigation: {
			page: '/organization-admin',
			activeOrganization: { organizationId, organizationName: 'Research', role: 'owner' },
			choices: [{ organizationId, organizationName: 'Research', role: 'owner' }],
			destinations: ['/approvals', '/me', '/people'],
			showOrganizationAdmin: true,
			showMachines: true,
			accountEmail: 'owner@example.invalid',
		},
		crypto: fixedBytesCrypto,
		centralWebSocketOrigin: 'wss://central.example.invalid',
	});
	const html = await response.text();
	const served = new DOMParser().parseFromString(html, 'text/html');
	document.open();
	document.write(html);
	document.close();
	mountSignInIslands(document);
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).not.toBeNull();
		expect(document.querySelector('[data-sb-view="boards-inbox"]')).not.toBeNull();
	});
	const manageTab = [...document.querySelectorAll('[role="tab"]')].find(
		(tab) => tab.textContent?.trim() === 'Manage',
	);
	if (!(manageTab instanceof HTMLElement)) throw new Error('Missing the Manage tab');
	manageTab.click();
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sb-view="workspaces"]')).not.toBeNull();
	});

	// Assert
	const hrefs = [...document.querySelectorAll('a')].map((link) => link.getAttribute('href'));
	expect(hrefs).toContain('/approvals');
	expect(hrefs).toContain('/organization-admin');
	expect(hrefs).toContain('/people');
	expect(hrefs).toContain('/me');
	expect(hrefs).not.toContain(`/api/auth/organization/people?organizationId=${organizationId}`);
	// Inside SwitchboardShell, the duplicate inline People link inside the workspaces header is suppressed.
	expect(document.querySelector('[data-sb-view="workspaces"] a[href="/people"]')).toBeNull();
	// The signed-in account reaches the shell: the island state carries the email, the rail's
	// account avatar shows the initial of the name derived from it (`O` for `owner`, not the `A` of
	// the 'Account' fallback), and the account menu it opens names the account and its email.
	const islandState = signInIslandStateSchema.parse(
		JSON.parse(
			served.querySelector('[data-sign-in-island]')?.getAttribute('data-island-state') ?? '',
		),
	);
	expect(islandState).toMatchObject({ navigation: { accountEmail: 'owner@example.invalid' } });
	const accountBadge = document.querySelector(
		'[data-sb-frame="switchboard-shell"] [aria-label="Account menu"]',
	);
	if (!(accountBadge instanceof HTMLElement)) throw new Error('Missing the account menu trigger');
	expect(accountBadge.textContent?.trim()).toBe('O');

	accountBadge.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

	const accountMenu = await vi.waitFor(() => {
		const menu = document.querySelector('[role="menu"]');
		if (!(menu instanceof HTMLElement)) throw new Error('The account menu did not open');
		return menu;
	});
	const menuTexts = Array.from(accountMenu.querySelectorAll('div'), (part) => part.textContent);
	expect(menuTexts).toContain('owner');
	expect(menuTexts).toContain('owner@example.invalid');
	expect(accountMenu.textContent).not.toContain('Account');

	// Close the menu again, so its portal is torn down before afterEach empties the document.
	accountBadge.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
	await vi.waitFor(() => {
		expect(document.querySelector('[role="menu"]')).toBeNull();
	});
});

it('derives platform-specific default passkey names from navigator userAgent', () => {
	expect(
		defaultPasskeyName(
			'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
		),
	).toBe('iPhone Passkey');
	expect(
		defaultPasskeyName('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15'),
	).toBe('iPad Passkey');
	expect(
		defaultPasskeyName(
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0',
		),
	).toBe('Mac Passkey');
	expect(
		defaultPasskeyName(
			'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile',
		),
	).toBe('Android Passkey');
	expect(
		defaultPasskeyName(
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0',
		),
	).toBe('Windows Passkey');
	expect(
		defaultPasskeyName('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0'),
	).toBe('Linux Passkey');
	expect(defaultPasskeyName('')).toBe('Device Passkey');
});

it('hands the island the authenticated viewer and places pre-boot before the island module', async () => {
	// Arrange
	const viewerPersonId = '019a3dce-2000-7000-8000-000000000003';

	// Act
	const { response, page } = await servedPage(true, viewerPersonId);

	// Assert
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('referrer-policy')).toBe('no-referrer');
	expect(response.headers.get('content-security-policy')).toContain(
		`script-src 'nonce-${fixedNonce}'`,
	);
	const islandRoot = page.querySelector('[data-sign-in-island]');
	expect(
		signInIslandStateSchema.parse(JSON.parse(islandRoot?.getAttribute('data-island-state') ?? '')),
	).toEqual({
		kind: 'organization-admin',
		organizationId,
		organizationName: '<script>untrusted()</script>',
		operationId,
		showPeopleLink: true,
		viewerPersonId,
	});
	const scripts = [...page.querySelectorAll('script')];
	expect(scripts.map((script) => [script.type, script.getAttribute('nonce')])).toEqual([
		['', fixedNonce],
		['module', fixedNonce],
	]);
	expect(scripts[0]?.textContent).toContain('__switchboardPrebootPersonLink');
	expect(scripts[1]?.textContent).toContain('mountSignInIslands(document)');
	expect(page.querySelector('noscript')?.textContent).toBe('Enable JavaScript to use Switchboard.');
});

it('C3: lets the island connect to itself and central exactly, with no scheme or host wildcard', async () => {
	// Act
	const { response } = await servedPage(false);

	// Assert: the whole policy, written out; connect-src names only central's configured origin.
	expect(response.headers.get('content-security-policy')).toBe(
		`default-src 'none'; script-src 'nonce-${fixedNonce}'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self' wss://central.example.invalid; frame-src blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
	);
});
