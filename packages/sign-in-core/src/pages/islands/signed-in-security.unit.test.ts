// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import type { PasskeyManagementPorts } from './live-security-view';
import * as shell from './live-switchboard-shell';
import { SignedInSecurity } from './signed-in-security';

it('keeps the same shell passkey ports until the supplied ports change', async (): Promise<void> => {
	const navigation: SignedInNavigationState = {
		page: '/me',
		destinations: ['/me'],
		activeOrganization: {
			organizationId: organizationIdSchema.parse('019f0000-0000-7000-8000-000000000001'),
			organizationName: 'Example',
			role: 'owner',
		},
		choices: [],
		showOrganizationAdmin: false,
	};
	const ports: PasskeyManagementPorts = {
		list: async () => [],
		add: async () => false,
		rename: async () => false,
		remove: async () => false,
	};
	const frame = vi
		.spyOn(shell, 'LiveSwitchboardShell')
		.mockImplementation(() => createElement('div'));
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const root = createRoot(document.createElement('div'));
	async function renderSecurity(
		passkeyPorts: PasskeyManagementPorts,
	): Promise<Pick<PasskeyManagementPorts, 'list' | 'remove'>> {
		await act(async () => {
			root.render(
				createElement(SignedInSecurity, {
					navigation,
					passkeyPorts,
					linkedAccountsPorts: { fetch: async () => Response.json([]), assign: vi.fn() },
				}),
			);
		});
		const received = frame.mock.lastCall?.[0].passkeyPorts;
		if (received === undefined) throw new Error('Missing shell passkey ports');
		return received;
	}
	try {
		const first = await renderSecurity(ports);
		expect(await renderSecurity(ports)).toBe(first);
		const replacement = { ...ports, list: vi.fn<PasskeyManagementPorts['list']>() };
		const next = await renderSecurity(replacement);
		expect(next).not.toBe(first);
		expect(next.list).toBe(replacement.list);
	} finally {
		await act(async () => root.unmount());
		frame.mockRestore();
		vi.unstubAllGlobals();
	}
});
