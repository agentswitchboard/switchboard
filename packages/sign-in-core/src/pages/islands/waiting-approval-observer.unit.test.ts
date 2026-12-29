// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import {
	endedPortalApproval,
	personalPortalApproval,
	sharedPortalApproval,
} from '#sign-in-core/person-link/mcp-tool-approval-test-fixtures';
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
	readonly portalApprovals?: () => ScriptedReply;
	/** What sign-in answers instead of the pending machine logins. */
	readonly pendingLogins?: () => Promise<Response>;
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
const noPortalApprovals = (): ScriptedReply => ({
	kind: 'answer',
	body: { result: 'approvals', approvals: [], next: null },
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
				case 'mcpPerson':
					return (script.portalApprovals ?? noPortalApprovals)();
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
		if (page === '/approvals' && script.pendingLogins !== undefined) return script.pendingLogins();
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

it('adds approvals, session approvals and machine logins, with independent page and badge reads', async () => {
	const page = await openPage('/machines', {
		personApprovals: oneWaitingPersonApproval,
		sessionApprovals: oneSessionApproval,
		pendingDevices: [{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' }],
	});
	try {
		await vi.waitFor(() => expect(badge()).toBe('3'));
		for (const name of [
			'listOrganizationMachines',
			'listPersonApprovals',
			'personSessionApproval',
			'mcpPerson',
		])
			expect(page.central.sent.filter(({ call }) => call === name)).toHaveLength(1);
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

it.each(['/machines', '/people', '/me'] as const)(
	'counts waiting Portal approvals on %s and asks Central for waiting ones alone',
	async (path) => {
		const page = await openPage(path, {
			personApprovals: noPersonApprovals,
			sessionApprovals: oneSessionApproval,
			portalApprovals: () => ({
				kind: 'answer',
				body: {
					result: 'approvals',
					approvals: [
						sharedPortalApproval,
						endedPortalApproval(personalPortalApproval, 'declined'),
					],
					next: null,
				},
			}),
		});
		try {
			await vi.waitFor(() => expect(badge()).toBe('2'));
			expect(
				page.central.sent.filter(({ call }) => call === 'mcpPerson').map(({ body }) => body),
			).toEqual([
				{
					operation: 'listMcpToolApprovals',
					workspaceId: null,
					filter: 'waiting',
					cursor: null,
					limit: 100,
				},
			]);
		} finally {
			page.close();
		}
	},
);

it.each([
	['have not answered', (): Promise<Response> => new Promise(() => undefined)],
	['fail', async (): Promise<Response> => new Response(null, { status: 503 })],
])('shows a lower bound while the machine logins %s', async (_state, pendingLogins) => {
	const page = await openPage('/machines', {
		personApprovals: oneWaitingPersonApproval,
		sessionApprovals: oneSessionApproval,
		pendingLogins,
	});
	try {
		await vi.waitFor(() => expect(badge()).toBe('2+'));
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
	{
		title: 'nothing has answered',
		lists: [unknown, unknown, unknown],
		logins: unknown,
		expected: { kind: 'unknown' },
	},
	{
		title: 'nothing has answered and no login is ever counted',
		lists: [unknown, unknown, unknown],
		logins: null,
		expected: { kind: 'unknown' },
	},
	{
		title: 'one list has answered',
		lists: [unknown, read(2), unknown],
		logins: null,
		expected: { kind: 'counted', count: 2, incomplete: true },
	},
	{
		title: 'a list has more',
		lists: [read(3, true), read(1), read(4)],
		logins: read(1),
		expected: { kind: 'counted', count: 9, incomplete: true },
	},
	{
		title: 'everything has answered',
		lists: [read(3), read(1), read(4)],
		logins: read(1),
		expected: { kind: 'counted', count: 9, incomplete: false },
	},
	{
		title: 'the machine logins alone are out',
		lists: [read(3), read(1), read(4)],
		logins: unknown,
		expected: { kind: 'counted', count: 8, incomplete: true },
	},
	{
		title: 'this person cannot approve machines',
		lists: [read(0), read(0), read(0)],
		logins: null,
		expected: { kind: 'counted', count: 0, incomplete: false },
	},
])('counts what waits when $title', ({ lists, logins, expected }) => {
	const [personApprovals = unknown, sessionApprovals = unknown, portalApprovals = unknown] = lists;
	expect(
		combineWaitingApprovalCount({
			personApprovals,
			sessionApprovals,
			portalApprovals,
			pendingLogins: logins,
		}),
	).toEqual(expected);
});
