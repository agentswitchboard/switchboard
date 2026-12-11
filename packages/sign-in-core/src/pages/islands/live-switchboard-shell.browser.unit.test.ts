import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/live-switchboard-shell';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

const organization = {
	organizationId: '019f0000-0000-7000-8000-000000000001',
	organizationName: 'Acme Corp',
	role: 'owner',
};
const navigation = signedInNavigationStateSchema.parse({
	page: '/approvals',
	destinations: ['/approvals', '/me', '/people'],
	activeOrganization: organization,
	choices: [organization],
	showOrganizationAdmin: true,
	accountEmail: 'owner@example.invalid',
});

const mountedRoots: Root[] = [];

/** Mounts outside React's act() environment so real browser events drive every update. */
function mountInBrowser(element: ReactElement): void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
}

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	window.scrollTo({ top: 0 });
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

/** The live shell around a page long enough that the inline Request Bar scrolls out of view. */
function mountLongApprovalsPage(): HTMLInputElement {
	mountInBrowser(
		createElement(
			LiveSwitchboardShell,
			{ navigation },
			createElement(
				'ol',
				null,
				Array.from({ length: 150 }, (_unused, index) =>
					createElement('li', { key: index }, `Approval row ${String(index + 1)}`),
				),
			),
		),
	);
	const input = page.getByRole('textbox', { name: 'Request Bar' }).element();
	if (!(input instanceof HTMLInputElement)) throw new Error('Expected the Request Bar input');
	input.blur();
	return input;
}

function isInViewport(element: HTMLElement): boolean {
	const box = element.getBoundingClientRect();
	return box.top >= 0 && box.bottom <= window.innerHeight;
}

describe('LiveSwitchboardShell top-bar command trigger in real Chromium', () => {
	it.each([
		{ label: 'desktop ⌘K', viewport: DESKTOP_VIEWPORT, trigger: /Ask Switchboard…/u },
		{ label: 'phone ⌘', viewport: PHONE_VIEWPORT, trigger: 'Open command bar' },
	])(
		'moves focus into the inline Request Bar with the $label button',
		async ({ viewport, trigger }) => {
			await page.viewport(viewport.width, viewport.height);
			const input = mountLongApprovalsPage();
			expect(document.activeElement).not.toBe(input);

			await userEvent.click(page.getByRole('button', { name: trigger }));

			await expect.element(page.getByRole('textbox', { name: 'Request Bar' })).toHaveFocus();
			expect(isInViewport(input)).toBe(true);
			expect(document.querySelectorAll('[data-sb-view="request-bar"]')).toHaveLength(1);
		},
	);

	it('scrolls the inline Request Bar back into view when ⌘K is pressed at the bottom of the page', async () => {
		// On desktop the main view, not the window, scrolls under the fixed top bar.
		const input = mountLongApprovalsPage();
		const main = document.querySelector('main');
		if (!(main instanceof HTMLElement)) throw new Error('Expected the main view');
		main.scrollTo({ top: main.scrollHeight });
		await expect.poll(() => main.scrollTop).toBeGreaterThan(400);
		expect(window.scrollY).toBe(0);
		expect(isInViewport(input)).toBe(false);

		await userEvent.keyboard('{Control>}k{/Control}');

		await expect.element(page.getByRole('textbox', { name: 'Request Bar' })).toHaveFocus();
		await expect.poll(() => isInViewport(input)).toBe(true);
		expect(main.scrollTop).toBeLessThan(400);
	});
});
