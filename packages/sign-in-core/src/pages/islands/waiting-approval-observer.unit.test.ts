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
import {
	admissionApproval,
	createSessionApproval,
} from '#sign-in-core/person-link/session-approvals-test-fixtures';
import type { SessionActionApprovalRecord } from '#sign-in-core/person-link/session-approvals-wire';

import { allowDeclineApprovalView, allowDeclineId } from './live-approvals-test-harness';
import { signedInPersonLink } from './live-switchboard-shell';
import {
	organizationId,
	scriptedCentral,
	type ScriptedCentral,
	type ScriptedReply,
} from './organization-admin-test-harness';
import { createPersonLinkStore } from './person-link-store';
import { signedInAppStateSchema } from './sign-in-island-state';
import { createSignedInApp } from './signed-in-app-factory';
import type { WaitingApprovalCount } from './waiting-approval-count';
import {
	combineWaitingApprovalCount,
	observeWaitingApprovals,
	type WaitingListRead,
} from './waiting-approval-observer';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

const activeOrganization = { organizationId, organizationName: 'Research', role: 'owner' };
function stateFor(
	page: string,
	pendingDevices?: readonly object[],
	showMachines = true,
	role: 'owner' | 'member' = 'owner',
): unknown {
	const organization =
		role === 'owner' ? activeOrganization : { ...activeOrganization, role: 'member' };
	return {
		kind: 'signed-in-app',
		centralWebSocketOrigin: 'wss://central.example.invalid',
		navigation: {
			page,
			activeOrganization: organization,
			choices: [organization],
			destinations: showMachines
				? ['/approvals', '/machines', '/people', '/me']
				: ['/approvals', '/me'],
			showOrganizationAdmin: showMachines,
			showMachines,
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
	readonly initialPendingDevices?: readonly object[];
	readonly showMachines?: boolean;
	readonly role?: 'owner' | 'member';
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

const expiresAt = Date.parse(admissionApproval.expiresAt);

function watchDeadlines(
	nowMs: number,
	approvals: readonly SessionActionApprovalRecord[],
): {
	readonly central: ScriptedCentral;
	readonly count: () => WaitingApprovalCount;
	readonly delays: () => readonly number[];
	readonly fire: (delay: number) => void;
	readonly close: () => void;
} {
	const central = scriptedCentral({
		reply: ({ call }) => {
			if (call === 'listPersonApprovals') return noPersonApprovals();
			if (call === 'mcpPerson') return noPortalApprovals();
			if (call === 'personSessionApproval')
				return { kind: 'answer', body: { result: 'page', approvals, next: null } };
			throw new Error('Unexpected badge read');
		},
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const timers = new Map<() => void, number>();
	let clock = nowMs;
	let latest: WaitingApprovalCount = { kind: 'unknown' };
	const stop = observeWaitingApprovals({
		store,
		now: () => clock,
		schedule: (delay, run) => {
			expect(timers.size).toBe(0);
			timers.set(run, delay);
			return (): void => {
				timers.delete(run);
			};
		},
		onCount: (count): void => {
			latest = count;
		},
	});
	return {
		central,
		count: () => latest,
		delays: () => [...timers.values()],
		fire: (delay): void => {
			const [run] = timers.keys();
			if (!run) throw new Error('Missing deadline timer');
			expect(timers.get(run)).toBe(delay);
			timers.delete(run);
			clock += delay;
			run();
		},
		close: (): void => {
			stop();
			store.close();
		},
	};
}

it.each([0, 1])('excludes a pending session at the deadline plus %i ms', async (offset) => {
	const badge = watchDeadlines(expiresAt + offset, [admissionApproval]);
	try {
		await vi.waitFor(() =>
			expect(badge.count()).toEqual({ kind: 'counted', count: 0, incomplete: false }),
		);
		expect(badge.delays()).toEqual([]);
	} finally {
		badge.close();
	}
});

it('rolls the badge over at the earliest session deadline without another Central read', async () => {
	const later = { ...createSessionApproval, expiresAt: '2026-11-23T12:09:00Z' };
	const badge = watchDeadlines(expiresAt - 1, [later, admissionApproval]);
	try {
		await vi.waitFor(() =>
			expect(badge.count()).toEqual({ kind: 'counted', count: 2, incomplete: false }),
		);
		expect(badge.central.sent).toHaveLength(3);
		badge.fire(1);
		expect(badge.count()).toEqual({ kind: 'counted', count: 1, incomplete: false });
		badge.fire(60_000);
		expect(badge.count()).toEqual({ kind: 'counted', count: 0, incomplete: false });
		expect(badge.delays()).toEqual([]);
		await vi.dynamicImportSettled();
		expect(badge.central.sent).toHaveLength(3);
	} finally {
		badge.close();
	}
});

it('rechecks a distant session deadline at the timer limit and cancels on disposal', async () => {
	const badge = watchDeadlines(expiresAt - 2_147_483_657, [admissionApproval]);
	try {
		await vi.waitFor(() =>
			expect(badge.count()).toEqual({ kind: 'counted', count: 1, incomplete: false }),
		);
		badge.fire(2_147_483_647);
		expect(badge.delays()).toEqual([10]);
		expect(badge.central.sent).toHaveLength(3);
	} finally {
		badge.close();
	}
	expect(badge.delays()).toEqual([]);
});

async function openPage(
	path: '/approvals' | '/machines' | '/people' | '/me',
	script: Script,
): Promise<{
	readonly central: ScriptedCentral;
	readonly app: ReturnType<typeof createSignedInApp>;
	readonly fetchApprovalsCount: () => number;
	readonly close: () => void;
}> {
	vi.spyOn(Date, 'now').mockReturnValue(Date.parse(admissionApproval.createdAt));
	const showMachines = script.showMachines ?? true;
	const role = script.role ?? 'owner';
	let approvalsContextFetches = 0;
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
		if (page === '/approvals') {
			approvalsContextFetches += 1;
			if (script.pendingLogins !== undefined) return script.pendingLogins();
		}
		return Response.json(
			stateFor(
				page,
				page === '/approvals' ? (script.pendingDevices ?? []) : undefined,
				showMachines,
				role,
			),
		);
	});
	const app = createSignedInApp({
		initialState: signedInAppStateSchema.parse(
			stateFor(
				path,
				path === '/approvals'
					? (script.initialPendingDevices ?? script.pendingDevices ?? [])
					: undefined,
				showMachines,
				role,
			),
		),
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	function close(): void {
		root.unmount();
		app.dispose();
	}
	try {
		root.render(createElement(RouterProvider, { router: app.router }));
		await vi.dynamicImportSettled();
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-phone-tab-bar]')).not.toBeNull(),
		);
		return {
			central,
			app,
			fetchApprovalsCount: () => approvalsContextFetches,
			close,
		};
	} catch (error) {
		close();
		throw error;
	}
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

it('starts on /approvals with seeded pendingDevices using zero extra fetches, updates badge live, and preserves lower bound on background failure', async () => {
	let currentDevices: readonly object[] = [
		{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' },
		{ userCode: 'KLMN-PQRS', machineLabel: 'studio-mac' },
	];
	let failNext = false;
	const page = await openPage('/approvals', {
		personApprovals: noPersonApprovals,
		sessionApprovals: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
		initialPendingDevices: [{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' }],
		pendingLogins: async () =>
			failNext
				? new Response(null, { status: 503 })
				: Response.json(stateFor('/approvals', currentDevices)),
	});
	try {
		await vi.waitFor(() => expect(badge()).toBe('1'));
		// Cold /approvals load seeds the cache and makes 0 extra route-context fetches.
		expect(page.fetchApprovalsCount()).toBe(0);

		const generation = page.app.session?.store.getSnapshot().sessionGeneration;
		if (generation === undefined) throw new Error('Missing session');
		// Invalidating pending-machine-logins (e.g. via machines notice / wake pong) updates the badge live.
		await page.app.queryClient.invalidateQueries({
			queryKey: ['sign-in', generation, 'pending-machine-logins'],
		});
		await vi.waitFor(() => expect(badge()).toBe('2'));
		expect(page.fetchApprovalsCount()).toBe(1);

		// A background refresh failure keeps the cached count as a lower bound (2+).
		failNext = true;
		await page.app.queryClient.invalidateQueries({
			queryKey: ['sign-in', generation, 'pending-machine-logins'],
		});
		await vi.waitFor(() => expect(badge()).toBe('2+'));

		// Clearing all pending logins removes the badge cleanly.
		failNext = false;
		currentDevices = [];
		await page.app.queryClient.invalidateQueries({
			queryKey: ['sign-in', generation, 'pending-machine-logins'],
		});
		await vi.waitFor(() => expect(badge()).toBeUndefined());
	} finally {
		page.close();
	}
});

it('never fetches pending machine logins for a member without machine approval permission', async () => {
	const page = await openPage('/machines', {
		personApprovals: noPersonApprovals,
		sessionApprovals: oneSessionApproval,
		showMachines: false,
		role: 'member',
	});
	try {
		await vi.waitFor(() => expect(badge()).toBe('1'));
		expect(page.fetchApprovalsCount()).toBe(0);
	} finally {
		page.close();
	}
});

it('replaces fresh cached pending machine logins with newer SPA /approvals route-context facts without an extra query fetch, and clears when empty', async () => {
	const deviceA = { userCode: 'AAAA-1111', machineLabel: 'Alpha Mac' };
	const deviceB = { userCode: 'BBBB-2222', machineLabel: 'Beta Studio' };
	let currentDevices: readonly object[] = [deviceA];
	const page = await openPage('/machines', {
		personApprovals: noPersonApprovals,
		sessionApprovals: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
		pendingLogins: async () => Response.json(stateFor('/approvals', currentDevices)),
	});
	try {
		// On /machines, the shell badge fetches and caches fresh device A (15s staleTime).
		await vi.waitFor(() => expect(badge()).toBe('1'));
		expect(page.fetchApprovalsCount()).toBe(1);

		// Within the 15s staleTime, SPA-navigate to /approvals where the loader answers device B.
		currentDevices = [deviceB];
		await page.app.router.navigate({ to: '/approvals' });
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-approval-card="BBBB-2222"]')).not.toBeNull(),
		);
		expect(document.querySelector('[data-sb-approval-card="BBBB-2222"]')?.textContent).toContain(
			'Beta Studio',
		);
		expect(document.querySelector('[data-sb-approval-card="AAAA-1111"]')).toBeNull();
		expect(badge()).toBe('1');
		// Only 1 more /approvals route-context load (for SPA nav) — 0 extra pending-machine-logins fetches.
		expect(page.fetchApprovalsCount()).toBe(2);

		// SPA-navigate /machines -> /approvals where the loader answers [] -> clears B in both view and badge.
		await page.app.router.navigate({ to: '/machines' });
		await vi.waitFor(() => expect(page.app.router.state.location.pathname).toBe('/machines'));
		currentDevices = [];
		await page.app.router.navigate({ to: '/approvals' });
		await vi.waitFor(() => {
			expect(page.app.router.state.location.pathname).toBe('/approvals');
			expect(document.querySelector('[data-sb-approval-card="BBBB-2222"]')).toBeNull();
			expect(badge()).toBeUndefined();
		});
		expect(page.fetchApprovalsCount()).toBe(3);
	} finally {
		page.close();
	}
});

it('never fetches pending machine logins for a member mounted on /approvals even on explicit Refresh or visibility return', async () => {
	const page = await openPage('/approvals', {
		personApprovals: noPersonApprovals,
		sessionApprovals: oneSessionApproval,
		showMachines: false,
		role: 'member',
	});
	try {
		await vi.waitFor(() => expect(badge()).toBe('1'));
		const refreshButton = await vi.waitFor(() => {
			const button = Array.from(document.querySelectorAll('button')).find(
				(candidate) => candidate.textContent?.trim() === 'Refresh' && !candidate.disabled,
			);
			expect(button).toBeDefined();
			return button;
		});
		expect(page.fetchApprovalsCount()).toBe(0);

		const centralReadsBeforeRefresh = page.central.sent.length;
		refreshButton?.click();
		await vi.waitFor(() =>
			expect(page.central.sent.length).toBeGreaterThan(centralReadsBeforeRefresh),
		);

		const generation = page.app.session?.store.getSnapshot().sessionGeneration;
		if (generation === undefined) throw new Error('Missing session');
		await page.app.queryClient.invalidateQueries({
			queryKey: ['sign-in', generation, 'pending-machine-logins'],
		});
		let visibility: DocumentVisibilityState = 'hidden';
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => visibility,
		});
		document.dispatchEvent(new Event('visibilitychange'));
		visibility = 'visible';
		document.dispatchEvent(new Event('visibilitychange'));
		await vi.dynamicImportSettled();

		expect(page.fetchApprovalsCount()).toBe(0);
	} finally {
		page.close();
	}
});

it('updates both the rendered /approvals pending device cards and the shell badge simultaneously from one fetch', async () => {
	const deviceA = { userCode: 'WDJB-MJHT', machineLabel: 'build-mac' };
	const deviceB = { userCode: 'KLMN-PQRS', machineLabel: 'studio-mac' };
	const page = await openPage('/approvals', {
		personApprovals: noPersonApprovals,
		sessionApprovals: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
		initialPendingDevices: [deviceA],
		pendingLogins: async () => Response.json(stateFor('/approvals', [deviceA, deviceB])),
	});
	try {
		await vi.waitFor(() => {
			expect(document.querySelector('[data-sb-approval-card="WDJB-MJHT"]')).not.toBeNull();
			expect(badge()).toBe('1');
		});
		expect(page.fetchApprovalsCount()).toBe(0);

		const generation = page.app.session?.store.getSnapshot().sessionGeneration;
		if (generation === undefined) throw new Error('Missing session');
		await page.app.queryClient.invalidateQueries({
			queryKey: ['sign-in', generation, 'pending-machine-logins'],
		});
		await vi.waitFor(() => {
			expect(document.querySelector('[data-sb-approval-card="KLMN-PQRS"]')).not.toBeNull();
			expect(badge()).toBe('2');
		});
		expect(document.querySelector('[data-sb-approval-card="KLMN-PQRS"]')?.textContent).toContain(
			'studio-mac',
		);
		expect(page.fetchApprovalsCount()).toBe(1);
	} finally {
		page.close();
	}
});
