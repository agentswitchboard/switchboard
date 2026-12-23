// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import type { PasskeyManagementPorts } from './live-security-view';
import * as shell from './live-switchboard-shell';
import { scriptedCentral, organizationId } from './organization-admin-test-harness';
import { signedInAppStateSchema } from './sign-in-island-state';
import { createSignedInApp } from './signed-in-app-factory';
import { SignedInNavigation } from './signed-in-navigation';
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

const organization = { organizationId, organizationName: 'Research', role: 'owner' } as const;
const securityNavigation: SignedInNavigationState = {
	page: '/me',
	destinations: ['/me'],
	activeOrganization: organization,
	choices: [organization],
	showOrganizationAdmin: true,
	hasEnrolledPasskey: true,
};
function findControl(label: string): HTMLButtonElement | undefined {
	return Array.from(document.querySelectorAll('button')).find((item) => item.textContent === label);
}

it('shows Personal only through standalone SignedInNavigation without an organization store', async () => {
	const open = vi.spyOn(shell.signedInPersonLink, 'openPersonLink');
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	history.replaceState(null, '', '/me?tab=signing-keys');
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		await act(async () =>
			root.render(
				createElement(SignedInNavigation, {
					navigation: securityNavigation,
					people: null,
					personLink: shell.signedInPersonLink,
					passkeyPorts: {
						list: async () => [],
						add: async () => true,
						rename: async () => true,
						remove: async () => true,
					},
					linkedAccountsPorts: { fetch: async () => Response.json([]), assign: vi.fn() },
				}),
			),
		);
		expect(findControl('Add passkey')).toBeDefined();
		expect(findControl('Organization keys')).toBeUndefined();
		expect(document.body.textContent).not.toContain('Signing keys are temporarily unavailable');
		expect(location.search).toBe('');
		expect(open).not.toHaveBeenCalled();
	} finally {
		await act(async () => root.unmount());
		open.mockRestore();
		vi.unstubAllGlobals();
		history.replaceState(null, '', '/');
		document.body.replaceChildren();
	}
});

it.each([false, true])(
	'opens a local signing key match on Personal without re-admission (hosted %s)',
	async (hosted) => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		vi.stubGlobal('scrollTo', vi.fn());
		const central = scriptedCentral({
			reply: () => ({
				kind: 'answer',
				body: { result: 'listed', nowMs: 1000, stageIntervalMs: 600000, retireSkewMs: 0, keys: [] },
			}),
		});
		const open = vi
			.spyOn(shell.signedInPersonLink, 'openPersonLink')
			.mockImplementation(central.ports.openPersonLink);
		const frame = vi.spyOn(shell, 'SignedInAppShell');
		const routes: string[] = [];
		vi.stubGlobal('fetch', async (input: string) => {
			if (input.includes('signed-in-route-context')) routes.push(input);
			return Response.json(
				input.includes('get-session') ? { user: { twoFactorEnabled: true } } : [],
			);
		});
		const initialState = signedInAppStateSchema.parse({
			kind: 'signed-in-app',
			centralWebSocketOrigin: null,
			navigation: securityNavigation,
			...(hosted ? { appOrigin: 'https://app.example.invalid' } : {}),
		});
		const history = createMemoryHistory({ initialEntries: ['/me'] });
		const app = createSignedInApp({ initialState, history });
		const root = createRoot(document.body.appendChild(document.createElement('div')));
		try {
			await act(async () => root.render(createElement(RouterProvider, { router: app.router })));
			await vi.waitFor(() => expect(findControl('Add passkey')).toBeDefined());
			expect(open).not.toHaveBeenCalled();
			const navigate = frame.mock.lastCall?.[0].onNavigate;
			if (!navigate) throw new Error('Missing shell navigation');
			await act(async () => navigate('/me?tab=signing-keys'));
			await vi.waitFor(() => expect(findControl('Open Personal tab')).toBeDefined());
			expect(history.location.href).toBe('/me?tab=signing-keys');
			// The tab switch is available before the signing key codec and its listing settle.
			await vi.waitFor(() => expect(findControl('Create first key')?.disabled).toBe(true));
			expect(open).toHaveBeenCalledOnce();
			await act(async () => findControl('Open Personal tab')?.click());
			await vi.waitFor(() => expect(findControl('Add passkey')).toBeDefined());
			expect(history.location.href).toBe('/me');
			expect(routes).toEqual([]);
			expect(document.body.textContent).not.toContain('This page is unavailable');
		} finally {
			await act(async () => root.unmount());
			app.dispose();
			history.destroy();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			document.body.replaceChildren();
		}
	},
);

it('strips the non-owner deep link without a Central connection or a second admission', async () => {
	const member = { ...organization, role: 'member' } as const;
	const navigation = {
		...securityNavigation,
		activeOrganization: member,
		choices: [member],
		showOrganizationAdmin: false,
	};
	const history = createMemoryHistory({ initialEntries: ['/me?tab=signing-keys'] });
	const open = vi.spyOn(shell.signedInPersonLink, 'openPersonLink');
	const requests: string[] = [];
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	vi.stubGlobal('fetch', async (input: string) => {
		requests.push(input);
		return Response.json(input.includes('get-session') ? { user: { twoFactorEnabled: true } } : []);
	});
	const app = createSignedInApp({
		initialState: { kind: 'signed-in-app', centralWebSocketOrigin: null, navigation },
		history,
	});
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		await act(async () => root.render(createElement(RouterProvider, { router: app.router })));
		await vi.waitFor(() => expect(findControl('Add passkey')).toBeDefined());
		expect(history.location.href).toBe('/me');
		expect(findControl('Organization keys')).toBeUndefined();
		expect(open).not.toHaveBeenCalled();
		expect(
			requests.filter(
				(input) => input.includes('signed-in-route-context') || input.includes('web-token'),
			),
		).toEqual([]);
	} finally {
		await act(async () => root.unmount());
		app.dispose();
		history.destroy();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		document.body.replaceChildren();
	}
});
