import { createAgentTaskMemory } from '@agent-collaboration/switchboard-genui';
import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
	signedInNavigationStateSchema,
	switchboardSignOutPath,
} from '#sign-in-core/contracts/sign-in-navigation';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/live-switchboard-shell';

// Observe the real memory allocated by the lazy host and handed to the shell.
vi.mock(import('@agent-collaboration/switchboard-genui'), async (importOriginal) => {
	const actual = await importOriginal();
	return { ...actual, createAgentTaskMemory: vi.fn(actual.createAgentTaskMemory) };
});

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

describe('LiveSwitchboardShell in real Chromium', () => {
	it('clears only the signed-out person’s tasks and placements across organizations (R7)', async () => {
		const personId = 'person-signing-out';
		const prefix = `switchboard:agent-surface:v1:${personId}:`;
		const first = prefix + organization.organizationId;
		const second = prefix + '019f0000-0000-7000-8000-000000000002';
		const other = `switchboard:agent-surface:v1:${personId}-other:${organization.organizationId}`;
		const placement = JSON.stringify({
			location: 'pane',
			openness: 'folded',
			floatingOrigin: null,
		});
		const redirects: string[] = [];
		function stayOnTestPage(event: NavigateEvent): void {
			event.preventDefault();
			redirects.push(new URL(event.destination.url).pathname);
		}
		window.navigation.addEventListener('navigate', stayOnTestPage);
		try {
			await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
			mountInBrowser(
				createElement(LiveSwitchboardShell, { navigation: { ...navigation, personId } }),
			);
			await userEvent.keyboard('{Control>}k{/Control}');
			const input = page.getByRole('combobox', { name: 'Ask Switchboard' });
			await expect.element(input).toHaveFocus();
			const allocation = vi.mocked(createAgentTaskMemory).mock.results.at(-1);
			if (allocation?.type !== 'return') throw new Error('Agent host did not allocate task memory');
			const memory = allocation.value;
			await userEvent.fill(input, 'Show outstanding items');
			await userEvent.keyboard('{Enter}');
			await expect
				.poll(() => memory.read(personId, organization.organizationId)?.kind)
				.toBe('active');
			await userEvent.keyboard('{Escape}');
			for (const key of [first, second, other]) localStorage.setItem(key, placement);
			localStorage.setItem('unrelated-key', 'keep');
			const response = new Response();
			Object.defineProperty(response, 'type', { value: 'opaqueredirect' });
			const signOut = vi.spyOn(window, 'fetch').mockResolvedValueOnce(response);
			await userEvent.click(page.getByRole('button', { name: 'Account menu' }));
			await userEvent.click(page.getByRole('menuitem', { name: 'Sign out' }));
			await expect.poll(() => redirects).toEqual(['/sign-in']);
			expect(signOut).toHaveBeenCalledWith(switchboardSignOutPath, {
				method: 'POST',
				redirect: 'manual',
			});
			expect.soft(Object.keys(localStorage).filter((key) => key.startsWith(prefix))).toEqual([]);
			expect.soft(memory.read(personId, organization.organizationId)).toBeNull();
			expect(localStorage.getItem(other)).toBe(placement);
			expect(localStorage.getItem('unrelated-key')).toBe('keep');
		} finally {
			window.navigation.removeEventListener('navigate', stayOnTestPage);
			vi.restoreAllMocks();
			for (const key of [first, second, other, 'unrelated-key']) localStorage.removeItem(key);
		}
	});
	it.each([
		{ label: 'desktop ⌘K', viewport: DESKTOP_VIEWPORT, trigger: /Ask Switchboard…/u },
		{ label: 'phone ⌘', viewport: PHONE_VIEWPORT, trigger: 'Ask Switchboard' },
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

it('anchors the open phone agent to the shell with an empty live banner', async () => {
	await page.viewport(390, 844);
	const rows = mountLongApprovalsPage();
	await userEvent.click(page.getByRole('button', { name: 'Ask Switchboard' }));
	await expectOpenSurface(rows);
	const surface = document.querySelector('[data-agent-presentation="pane"]');
	if (!surface) throw new Error('Missing phone pane');
	expect(document.querySelector('[data-sb-shell-banner] > #status:empty')).not.toBeNull();
	expect(getComputedStyle(surface, '::before').display).not.toBe('none');
	expect(getComputedStyle(surface, '::before').width).toBe('10px');
});
