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

function mountLongApprovalsPage(): Element {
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
	expect(document.querySelector('[data-sb-view="request-bar"]')).toBeNull();
	expect(document.querySelector('[data-agent-surface]')).toBeNull();
	const rows = document.querySelector('main ol');
	if (!rows) throw new Error('Expected the approvals list');
	return rows;
}

async function expectOpenSurface(initialRows: Element): Promise<void> {
	const input = page.getByRole('combobox', { name: 'Ask Switchboard' });
	await expect.element(input).toHaveFocus();
	await expect
		.poll(() => {
			const rect = input.element().getBoundingClientRect();
			return rect.top >= 0 && rect.bottom <= window.innerHeight;
		})
		.toBe(true);
	expect(document.querySelector('[data-sb-page-backdrop]')).toBeNull();
	const rows = document.querySelector('main ol');
	expect(rows).toBe(initialRows);
	expect(rows?.closest('[inert], [data-sb-page-stage], [data-sb-view="request-bar"]')).toBeNull();
	expect(document.querySelector('[data-sb-view="request-bar"]')).toBeNull();
}

describe('LiveSwitchboardShell top-bar command trigger in real Chromium', () => {
	it.each([
		{ label: 'desktop ⌘K', viewport: DESKTOP_VIEWPORT, trigger: /Ask Switchboard…/u },
		{ label: 'phone ⌘', viewport: PHONE_VIEWPORT, trigger: 'Open command bar' },
	])(
		'opens the agent and focuses its input with the $label button',
		async ({ viewport, trigger }) => {
			await page.viewport(viewport.width, viewport.height);
			const rows = mountLongApprovalsPage();

			await userEvent.click(page.getByRole('button', { name: trigger }));

			await expectOpenSurface(rows);
		},
	);

	it('opens the agent with Ctrl+K at the bottom of the page', async () => {
		// On desktop the main view, not the window, scrolls under the fixed top bar.
		const rows = mountLongApprovalsPage();
		const main = document.querySelector('main');
		if (!(main instanceof HTMLElement)) throw new Error('Expected the main view');
		main.scrollTo({ top: main.scrollHeight });
		await expect.poll(() => main.scrollTop).toBeGreaterThan(400);
		expect(window.scrollY).toBe(0);

		await userEvent.keyboard('{Control>}k{/Control}');

		await expectOpenSurface(rows);
		expect(document.querySelector('main')).toBe(main);
	});
});
