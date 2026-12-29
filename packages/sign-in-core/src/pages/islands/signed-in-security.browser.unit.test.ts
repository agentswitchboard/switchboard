import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { signedInPersonLink } from './live-switchboard-shell';
import { scriptedCentral, organizationId } from './organization-admin-test-harness';
import { PersonLinkStoreProvider, createPersonLinkStore } from './person-link-store';
import { signedInAppStateSchema } from './sign-in-island-state';
import { createSignedInApp } from './signed-in-app-factory';
import { SignedInSecurity } from './signed-in-security';

const organization = { organizationId, organizationName: 'Research', role: 'owner' } as const;
const navigation = {
	page: '/me',
	destinations: ['/me'],
	activeOrganization: organization,
	choices: [organization],
	showOrganizationAdmin: true,
	hasEnrolledPasskey: false,
} as const;
function signingCentral(): ReturnType<typeof scriptedCentral> {
	return scriptedCentral({
		reply: () => ({
			kind: 'answer',
			body: { result: 'listed', nowMs: 1000, stageIntervalMs: 600000, retireSkewMs: 0, keys: [] },
		}),
	});
}
const securityResponse = (input: string): Response =>
	Response.json(input.includes('get-session') ? { user: { twoFactorEnabled: true } } : []);
afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
	await page.viewport(1280, 800);
});

it('keeps Remove and Rename in place when arming passkey removal at 360px', async () => {
	await page.viewport(360, 800);
	const store = createPersonLinkStore({ organizationId, ports: signingCentral().ports });
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	const removePasskey = vi.fn(async () => false);
	try {
		root.render(
			createElement(
				PersonLinkStoreProvider,
				{ value: store },
				createElement(SignedInSecurity, {
					navigation: {
						...navigation,
						destinations: ['/me'],
						choices: [organization],
						hasEnrolledPasskey: true,
					},
					passkeyPorts: {
						list: async () => [
							{ id: 'synthetic-key', name: 'Laptop', created: 'Added Dec 20, 2026', lastUsed: '' },
						],
						add: async () => false,
						rename: async () => false,
						remove: removePasskey,
					},
					linkedAccountsPorts: {
						fetch: async (input) => securityResponse(input),
						assign: vi.fn(),
					},
				}),
			),
		);
		const row = page.getByRole('region', { name: 'Passkey list' }).getByRole('listitem');
		const remove = row.getByRole('button', { name: 'Remove', exact: true });
		const rename = row.getByRole('button', { name: 'Rename', exact: true });
		await expect.element(remove).toBeVisible();
		await expect.element(rename).toBeVisible();
		await document.fonts.ready;
		const restingWidth = remove.element().getBoundingClientRect().width;
		const restingRenameLeft = rename.element().getBoundingClientRect().left;

		await userEvent.click(remove);
		const armed = row.getByRole('button', { name: 'Confirm remove', exact: true });
		await expect.element(armed).toHaveAttribute('data-sb-confirm-phase', 'armed');
		const armedWidth = armed.element().getBoundingClientRect().width;
		const armedRenameLeft = rename.element().getBoundingClientRect().left;
		expect(Math.abs(armedWidth - restingWidth)).toBeLessThanOrEqual(1);
		expect(Math.abs(armedRenameLeft - restingRenameLeft)).toBeLessThanOrEqual(1);
		expect(armed.element().querySelector('svg.lucide-triangle-alert')).not.toBeNull();
		await expect.element(armed).toHaveAttribute('title', 'Confirm remove');
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		await userEvent.click(armed);
		await expect.element(page.getByRole('alertdialog')).toBeVisible();
		expect(removePasskey).not.toHaveBeenCalled();
	} finally {
		root.unmount();
		store.close();
	}
});

it.each([false, true])(
	'enables key creation after Personal passkey setup without a document reload (step up %s)',
	async (stepUp) => {
		await page.viewport(390, 844);
		const central = signingCentral();
		const store = createPersonLinkStore({ organizationId, ports: central.ports });
		const container = document.body.appendChild(document.createElement('div'));
		const root = createRoot(container);
		let attempts = 0;
		let enrolled = false;
		const verifySecondFactor = vi.fn(async () => true);
		// The phone top bar holds the only switch, with the short label.
		const keys = page.getByRole('tab', { name: 'Keys', exact: true });
		const create = page.getByRole('button', { name: 'Create first key' });
		try {
			root.render(
				createElement(
					PersonLinkStoreProvider,
					{ value: store },
					createElement(SignedInSecurity, {
						navigation: { ...navigation, destinations: ['/me'], choices: [organization] },
						passkeyPorts: {
							list: async () =>
								enrolled
									? [{ id: 'synthetic-key', name: 'Test passkey', created: 'Today', lastUsed: '' }]
									: [],
							add: async () => {
								attempts++;
								if (stepUp && attempts === 1) return 'step-up-required';
								enrolled = true;
								return true;
							},
							rename: async () => false,
							remove: async () => false,
						},
						linkedAccountsPorts: {
							fetch: async (input) => securityResponse(input),
							assign: vi.fn(),
							verifySecondFactor,
						},
					}),
				),
			);
			await userEvent.click(keys);
			await expect.element(create).toBeDisabled();
			await expect
				.element(page.getByText('Add a passkey in Personal to manage organization signing keys.'))
				.toBeVisible();
			await userEvent.click(page.getByRole('button', { name: 'Open Personal tab' }));
			const add = page.getByRole('button', { name: 'Add passkey', exact: true });
			await expect.element(add).toBeVisible();
			expect(
				add.element().closest('[data-slot="card"]')?.querySelector('h2')?.textContent,
			).toContain('Passkeys');
			expect(document.querySelector('h1.sr-only')?.textContent).toBe('Security');
			await expect
				.element(page.getByRole('button', { name: 'Refresh', exact: true }))
				.toBeEnabled();
			expect(keys.element().querySelector('svg.lucide-key-round')).not.toBeNull();
			await userEvent.click(add);
			if (stepUp) {
				await expect.poll(() => document.getElementById('step-up-app-code')).not.toBeNull();
				const code = document.getElementById('step-up-app-code');
				if (!(code instanceof HTMLInputElement)) throw new Error('Missing verification code input');
				code.focus();
				await userEvent.keyboard('111222');
			}
			await expect.element(page.getByText('Test passkey', { exact: true })).toBeVisible();
			await userEvent.click(keys);
			await expect.element(create).toBeEnabled();
			expect(attempts).toBe(stepUp ? 2 : 1);
			expect(verifySecondFactor).toHaveBeenCalledTimes(stepUp ? 1 : 0);
			expect(container.isConnected).toBe(true);
		} finally {
			root.unmount();
			store.close();
		}
	},
);

it.each([false, true])(
	'switches Security from Cmd+K in the current document without reloading route context (hosted %s)',
	async (hosted) => {
		await page.viewport(1280, 800);
		const central = signingCentral();
		const open = vi
			.spyOn(signedInPersonLink, 'openPersonLink')
			.mockImplementation(central.ports.openPersonLink);
		const requests: string[] = [];
		vi.stubGlobal('fetch', async (input: string) => {
			requests.push(input);
			return securityResponse(input);
		});
		const initialState = signedInAppStateSchema.parse({
			kind: 'signed-in-app',
			centralWebSocketOrigin: null,
			navigation,
			...(hosted ? { appOrigin: 'https://app.example.invalid' } : {}),
		});
		const history = createMemoryHistory({ initialEntries: ['/me'] });
		const app = createSignedInApp({ initialState, history });
		const root = createRoot(document.body.appendChild(document.createElement('div')));
		const frames: string[] = [];
		const observer = new MutationObserver((records) => {
			for (const record of records) {
				for (const node of record.addedNodes) {
					if (!(node instanceof HTMLElement)) continue;
					if (node.textContent.includes('This page is unavailable')) frames.push('refusal');
					if (
						node.matches('[data-sb-main-column] > [data-slot="skeleton"]') ||
						node.querySelector('[data-sb-main-column] > [data-slot="skeleton"]')
					)
						frames.push('route loading');
				}
				for (const node of record.removedNodes) {
					if (node instanceof HTMLElement && node.querySelector('[aria-label="Security view"]'))
						frames.push('Security unmounted');
				}
			}
		});
		try {
			root.render(createElement(RouterProvider, { router: app.router }));
			const personal = page.getByRole('tab', { name: 'Personal' });
			await expect.element(personal).toHaveAttribute('aria-selected', 'true');
			expect(open).not.toHaveBeenCalled();
			observer.observe(document.body, { childList: true, subtree: true });
			const shell = document.querySelector('[data-sb-frame="switchboard-shell"]');
			const keys = page.getByRole('tab', { name: 'Organization keys' });
			await userEvent.click(keys);
			await expect.element(page.getByRole('button', { name: 'Open Personal tab' })).toBeVisible();
			await userEvent.click(personal);
			await expect.element(personal).toHaveAttribute('aria-selected', 'true');
			expect(history.location.href).toBe('/me');
			expect(requests.filter((url) => url.includes('signed-in-route-context'))).toEqual([]);

			await userEvent.keyboard('{Control>}k{/Control}');
			await userEvent.fill(page.getByRole('combobox', { name: 'Ask Switchboard' }), 'signing keys');
			await userEvent.click(page.getByRole('option', { name: 'Organization signing keys' }));
			await expect
				.element(page.getByRole('heading', { name: 'Organization signing keys' }))
				.toBeVisible();
			expect(history.location.href).toBe('/me?tab=signing-keys');
			await userEvent.click(personal);
			await expect.element(personal).toHaveAttribute('aria-selected', 'true');
			expect(document.querySelector('[data-sb-frame="switchboard-shell"]')).toBe(shell);
			expect(requests.filter((url) => url.includes('signed-in-route-context'))).toEqual([]);
			expect(frames).toEqual([]);
			expect(history.location.href).toBe('/me');
		} finally {
			observer.disconnect();
			root.unmount();
			app.dispose();
			history.destroy();
		}
	},
);
