// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/signed-in-navigation';

const organization = {
	organizationId: '019f0000-0000-7000-8000-000000000001',
	organizationName: 'Acme Corp',
	role: 'owner',
};
const navigation = signedInNavigationStateSchema.parse({
	page: '/organization-admin',
	destinations: ['/approvals', '/me', '/people'],
	activeOrganization: organization,
	choices: [organization],
	showOrganizationAdmin: true,
	accountEmail: 'owner@example.invalid',
});

let root: Root;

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
	const container = document.createElement('div');
	document.body.append(container);
	root = createRoot(container);
});

afterEach(async () => {
	await React.act(async (): Promise<void> => {
		root.unmount();
	});
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

/** The shell around a page whose own content owns `#status`, as `WorkspacesPanel` does. */
async function renderShell(statusElementId: string | undefined): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(
			React.createElement(
				LiveSwitchboardShell,
				{ navigation, ...(statusElementId === undefined ? {} : { statusElementId }) },
				React.createElement('p', { id: 'status', 'data-page-status': '' }),
			),
		);
	});
}

it('keeps the shell banner at #status by default', async () => {
	// Act
	await renderShell(undefined);

	// Assert: the banner is the first #status, before the page's own.
	const statuses = document.querySelectorAll('#status');
	expect(statuses).toHaveLength(2);
	expect(statuses[0]?.hasAttribute('data-page-status')).toBe(false);
	expect(statuses[0]?.getAttribute('aria-live')).toBe('polite');
});

it("names the shell banner by statusElementId, leaving the page's #status the only one", async () => {
	// Act
	await renderShell('shell-status');

	// Assert
	expect(document.querySelectorAll('#status')).toHaveLength(1);
	expect(document.getElementById('status')?.hasAttribute('data-page-status')).toBe(true);
	const banner = document.getElementById('shell-status');
	expect(banner?.getAttribute('role')).toBe('status');
	expect(banner?.getAttribute('aria-live')).toBe('polite');
});
