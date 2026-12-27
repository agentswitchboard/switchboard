// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { admissionApproval } from '#sign-in-core/person-link/session-approvals-test-fixtures';

import { allowDeclineApprovalView, allowDeclineId } from './live-approvals-test-harness';
import { signedInPersonLink } from './live-switchboard-shell';
import {
	organizationId,
	scriptedCentral,
	type ScriptedCentral,
	type ScriptedReply,
} from './organization-admin-test-harness';
import { signedInAppStateSchema } from './sign-in-island-state';
import { createSignedInApp } from './signed-in-app-factory';
import { combineWaitingApprovalCount, type WaitingListRead } from './waiting-approval-observer';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

const activeOrganization = { organizationId, organizationName: 'Research', role: 'owner' };
function stateFor(page: string, pendingDevices?: readonly object[]): unknown {
	return {
		kind: 'signed-in-app',
		centralWebSocketOrigin: 'wss://central.example.invalid',
		navigation: {
			page,
			activeOrganization,
			choices: [activeOrganization],
			destinations: ['/approvals', '/machines', '/people', '/me'],
			showOrganizationAdmin: true,
			showMachines: true,
			accountEmail: 'owner@example.invalid',
			...(pendingDevices === undefined ? {} : { pendingDevices }),
		},
	};
}

interface Script {
	readonly personApprovals: () => ScriptedReply;
	readonly sessionApprovals: () => ScriptedReply;
	readonly pendingDevices?: readonly object[];
	readonly holdReply?: Parameters<typeof scriptedCentral>[0]['holdReply'];
}

const noPersonApprovals = (): ScriptedReply => ({
	kind: 'answer',
	body: { kind: 'page', items: [], next: null },
});
const oneWaitingPersonApproval = (): ScriptedReply => ({
	kind: 'answer',
	body: {
		kind: 'page',
		items: [allowDeclineApprovalView(allowDeclineId, { kind: 'waiting', status: 'pending' })],
		next: null,
	},
});
const oneSessionApproval = (): ScriptedReply => ({
	kind: 'answer',
	body: { result: 'page', approvals: [admissionApproval], next: null },
});

async function openPage(
	path: '/machines' | '/people' | '/me',
	script: Script,
): Promise<{
	readonly central: ScriptedCentral;
	readonly app: ReturnType<typeof createSignedInApp>;
	readonly close: () => void;
}> {
	const central = scriptedCentral({
		reply: ({ call }) => {
			switch (call) {
				case 'listPersonApprovals':
					return script.personApprovals();
				case 'personSessionApproval':
					return script.sessionApprovals();
				case 'listOrganizationMachines':
					return { kind: 'answer', body: { machines: [], next: null } };
				case 'listOrganizationWorkspaces':
					return { kind: 'answer', body: { workspaces: [], next: null } };
				default:
					throw new Error(`Unexpected ${call}`);
			}
		},
		...(script.holdReply === undefined ? {} : { holdReply: script.holdReply }),
	});
	vi.spyOn(signedInPersonLink, 'openPersonLink').mockImplementation(central.ports.openPersonLink);
	vi.stubGlobal('scrollTo', vi.fn());
	vi.stubGlobal('fetch', async (input: string): Promise<Response> => {
		if (!input.startsWith('/api/fleet/signed-in-route-context')) return Response.json([]);
		const page = new URL(input, location.origin).searchParams.get('route') ?? '';
		return Response.json(
			stateFor(page, page === '/approvals' ? (script.pendingDevices ?? []) : undefined),
		);
	});
	const app = createSignedInApp({
		initialState: signedInAppStateSchema.parse(stateFor(path)),
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	root.render(createElement(RouterProvider, { router: app.router }));
	await vi.waitFor(() => expect(document.querySelector('[data-sb-phone-tab-bar]')).not.toBeNull());
	return {
		central,
		app,
		close: (): void => {
			root.unmount();
			app.dispose();
		},
	};
}

const badge = (): string | undefined =>
	document.querySelector('[data-sb-tab-badge]')?.textContent ?? undefined;

it.each(['/machines', '/people', '/me'] as const)(
	'counts a lone session approval on %s, and keeps the count across pages',
	async (path) => {
		const page = await openPage(path, {
			personApprovals: noPersonApprovals,
			sessionApprovals: oneSessionApproval,
		});
		try {
			await vi.waitFor(() => expect(badge()).toBe('1'));
			expect(document.querySelector('[data-sb-top-bar="phone"] [data-sb-topbar-chip]')).toBeNull();
			for (const next of ['/people', '/machines', '/me']) {
				await page.app.router.navigate({ to: next });
				await vi.waitFor(() => expect(page.app.router.state.location.pathname).toBe(next));
				expect(badge()).toBe('1');
			}
			expect(page.central.linksOpened()).toBe(1);
		} finally {
			page.close();
		}
	},
);

it('adds approvals, session approvals and machine logins, reading its own page first', async () => {
	const page = await openPage('/machines', {
		personApprovals: oneWaitingPersonApproval,
		sessionApprovals: oneSessionApproval,
		pendingDevices: [{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' }],
	});
	try {
		await vi.waitFor(() => expect(badge()).toBe('3'));
		expect(page.central.sent[0]?.call).toBe('listOrganizationMachines');
	} finally {
		page.close();
	}
});

it('shows no number while nothing is known, then a lower bound while one list is out', async () => {
	const person = Promise.withResolvers<void>();
	const sessions = Promise.withResolvers<void>();
	const page = await openPage('/machines', {
		personApprovals: oneWaitingPersonApproval,
		sessionApprovals: oneSessionApproval,
		holdReply: ({ call }) =>
			call === 'listPersonApprovals'
				? person.promise
				: call === 'personSessionApproval'
					? sessions.promise
					: undefined,
	});
	try {
		await vi.waitFor(() =>
			expect(page.central.sent.some(({ call }) => call === 'listPersonApprovals')).toBe(true),
		);
		expect(badge()).toBeUndefined();
		person.resolve();
		await vi.waitFor(() => expect(badge()).toBe('1+'));
		sessions.resolve();
		await vi.waitFor(() => expect(badge()).toBe('2'));
	} finally {
		page.close();
	}
});

it('marks the count as a lower bound when Central cannot answer one list', async () => {
	const page = await openPage('/machines', {
		personApprovals: () => ({ kind: 'refuse', reason: { kind: 'centralFault' } }),
		sessionApprovals: oneSessionApproval,
	});
	try {
		await vi.waitFor(() => expect(badge()).toBe('1+'));
	} finally {
		page.close();
	}
});

const unknown: WaitingListRead = { kind: 'unknown' };
const read = (waiting: number, hasMore = false): WaitingListRead => ({
	kind: 'read',
	waiting,
	hasMore,
});
it.each([
	{ person: unknown, session: unknown, logins: undefined, expected: { kind: 'unknown' } },
	{ person: unknown, session: read(2), logins: undefined, expected: [2, true] },
	{ person: read(3, true), session: read(1), logins: 1, expected: [5, true] },
	{ person: read(3), session: read(1), logins: 1, expected: [5, false] },
	{ person: read(0), session: read(0), logins: undefined, expected: [0, false] },
])('combines $person, $session and $logins logins', (row) => {
	const combined = combineWaitingApprovalCount({
		personApprovals: row.person,
		sessionApprovals: row.session,
		pendingLogins: row.logins,
	});
	expect(combined).toEqual(
		Array.isArray(row.expected)
			? { kind: 'counted', count: row.expected[0], incomplete: row.expected[1] }
			: row.expected,
	);
});
