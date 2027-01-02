// @vitest-environment jsdom
import { QueryObserver } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, StrictMode, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { switchboardSignOutPath } from '#sign-in-core/contracts/sign-in-navigation';
import { admissionApproval } from '#sign-in-core/person-link/session-approvals-test-fixtures';
import { createWorkspaceMembershipClient } from '#sign-in-core/person-link/workspace-membership-client';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import { personApprovalsListQuery } from './approval-list-queries';
import { openBrowserPersonLink } from './browser-person-link';
import {
	chooseFilter,
	renderLiveApprovals,
	standInCentral,
	useLiveApprovalsRoot,
	waitingAllowDecline,
} from './live-approvals-test-harness';
import { signedInPersonLink } from './live-switchboard-shell';
import {
	organizationId,
	scriptedCentral,
	secondFactorRequired,
	noRecords,
	firstOperationId,
	workspace,
	workspaceEntry,
	type ScriptedCentral,
} from './organization-admin-test-harness';
import { centralQueryKey } from './person-link-query-factories';
import { createPersonLinkStore } from './person-link-store';
import { createPersonLinkWorkspacePorts } from './person-link-workspace-ports';
import { signedInAppStateSchema } from './sign-in-island-state';
import { createSignedInApp } from './signed-in-app-factory';

const audit = { call: 'readOrganizationChangeRecords', body: { after: null, limit: 100 } } as const;
const create = {
	call: 'createOrganizationWorkspace',
	body: { operationId: firstOperationId, name: 'Lab', description: '' },
} as const;
const challenge = { kind: 'answer', body: secondFactorRequired } as const;
const remove = {
	operation: 'removeMember',
	workspaceId: firstOperationId,
	targetPersonId: '019a3dce-2000-7000-8000-0000000000c3',
	operationId: '019a3dce-2000-7000-8000-0000000000c4',
} as const;
const activeOrganization = { organizationId, organizationName: 'Test', role: 'owner' };
const initialState = signedInAppStateSchema.parse({
	kind: 'signed-in-app',
	centralWebSocketOrigin: null,
	navigation: {
		page: '/me',
		personId: 'owner',
		activeOrganization,
		choices: [activeOrganization],
		showOrganizationAdmin: true,
		destinations: ['/me', '/approvals'],
	},
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	window.localStorage.clear();
});

function recordCorrelations(central: ScriptedCentral, ids: string[]): void {
	const open = central.ports.openPersonLink;
	vi.spyOn(central.ports, 'openPersonLink').mockImplementation(async (id) => {
		const link = await open(id);
		if (link.kind === 'open') {
			const send = link.socket.send;
			vi.spyOn(link.socket, 'send').mockImplementation((frame) => {
				ids.push(z.object({ correlationId: z.uuidv7() }).parse(JSON.parse(frame)).correlationId);
				send(frame);
			});
		}
		return link;
	});
}

it('evicts a cached session approval before the step-up prompt is answered', async () => {
	const request = {
		call: 'personSessionApproval',
		body: { operation: 'readSessionApproval', approvalId: admissionApproval.approvalId },
	} as const;
	const answer = { result: 'approval', approval: admissionApproval } as const;
	const central = scriptedCentral({
		reply: () => (central.sent.length === 1 ? { kind: 'answer', body: answer } : challenge),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const { sessionGeneration } = store.getSnapshot();
	const queryKey = centralQueryKey(sessionGeneration, organizationId, request.call, request.body);
	const opened = Promise.withResolvers<(confirmed: boolean) => void>();
	try {
		await store.sendOnce(request);
		await store.queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
		expect(store.queryClient.getQueryData(queryKey)).toEqual({ kind: 'answered', answer });

		const reread = store.call(
			request,
			() =>
				new Promise<boolean>((resolve) => {
					opened.resolve(resolve);
				}),
		);
		const finish = await opened.promise;
		expect(store.getSnapshot().status).toBe('step-up-pending');
		expect(store.queryClient.getQueryData(queryKey)).toBeUndefined();

		finish(false);
		expect(await reread).toEqual({ kind: 'not-confirmed' });
		expect(store.queryClient.getQueryData(queryKey)).toBeUndefined();
		expect(central.sent).toHaveLength(2);
	} finally {
		store.close();
	}
});

it('shares one confirmation across a create and a membership send, draining reads during the prompt', async () => {
	const central = scriptedCentral({
		reply: ({ call, link }) => {
			if (call === 'readOrganizationChangeRecords') return { kind: 'answer', body: noRecords };
			if (link === 1) return challenge;
			return {
				kind: 'answer',
				body:
					call === 'workspaceMembership'
						? { result: 'removed', workspaceId: firstOperationId, personId: remove.targetPersonId }
						: { result: 'created', workspace: workspace(firstOperationId, 'Lab') },
			};
		},
	});
	const ids: string[] = [];
	recordCorrelations(central, ids);
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const opened = Promise.withResolvers<(confirmed: boolean) => void>();
	const confirm = vi.fn(
		(_label?: string): Promise<boolean> =>
			new Promise<boolean>((resolve) => {
				opened.resolve(resolve);
			}),
	);
	const ports = createPersonLinkWorkspacePorts({
		link: store.link,
		store,
		confirmSecondFactor: confirm,
	});
	const client = createWorkspaceMembershipClient(ports.membershipPort);
	const write = store.call(create, confirm);
	const finish = await opened.promise;
	const joined = Promise.withResolvers<void>();
	const member = client.removeMember(remove, async () => {
		const result = ports.confirmSecondFactor();
		joined.resolve();
		return result;
	});
	await joined.promise;
	expect((await store.sendOnce(audit)).kind).toBe('answered');
	expect(store.getSnapshot().status).toBe('step-up-pending');
	expect(confirm).toHaveBeenCalledExactlyOnceWith('createOrganizationWorkspace');
	expect(central.sent.map((item) => item.link)).toEqual([1, 1, 1]);
	finish(true);
	expect(await write).toMatchObject({ kind: 'answered', answer: { result: 'created' } });
	expect(await member).toMatchObject({ kind: 'answered', reply: { result: 'removed' } });
	await store.link.renewLinkForGeneration(1);
	expect(central.linksClosed).toEqual([1]);
	expect(store.getSnapshot()).toMatchObject({ status: 'open', connectionGeneration: 2 });
	for (const request of [create.body, remove]) {
		expect(
			central.sent.filter((item) => item.body['operationId'] === request.operationId),
		).toMatchObject([
			{ link: 1, body: request },
			{ link: 2, body: request },
		]);
	}
	expect(new Set(ids).size).toBe(5);
	store.close();
});

it.each([false, true])(
	'never loops after cancellation or a repeated challenge (confirmed %s)',
	async (confirmed) => {
		const central = scriptedCentral({ reply: () => challenge });
		const store = createPersonLinkStore({ organizationId, ports: central.ports });
		const confirm = vi.fn(async () => confirmed);
		const result = await store.call(create, confirm);
		expect(confirm).toHaveBeenCalledTimes(1);
		expect(result).toEqual(
			confirmed ? { kind: 'answered', answer: secondFactorRequired } : { kind: 'not-confirmed' },
		);
		expect(central.sent.map((item) => item.link)).toEqual(confirmed ? [1, 2] : [1]);
		store.close();
	},
);

it('drops an unauthorized retry and cancels a pending prompt on teardown', async () => {
	const central = scriptedCentral({ reply: () => challenge });
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	let wanted = true;
	expect(
		await store.call(
			create,
			async () => {
				wanted = false;
				return true;
			},
			() => wanted,
		),
	).toEqual({ kind: 'not-confirmed' });
	const ready = Promise.withResolvers<void>();
	const result = store.call(create, () => {
		ready.resolve();
		return new Promise<boolean>(() => {});
	});
	await ready.promise;
	store.close();
	expect(await result).toEqual({ kind: 'signed-out' });
	expect(central.sent).toHaveLength(2);
	expect(store.getSnapshot().status).toBe('closed');
});

it('retains uncertain creates after 4104 without replay and rotates the ID for an edit', async () => {
	vi.useFakeTimers();
	const central = scriptedCentral({ reply: () => ({ kind: 'close', code: 4104 }) });
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const key = create.call;
	async function submit(name: string): Promise<void> {
		const operationId = store.retainOperationId(key, JSON.stringify([name, '']));
		const result = await store.call(
			{ call: key, body: { operationId, name, description: '' } },
			async () => false,
		);
		expect(result.kind).toBe('unavailable');
	}
	const unsubscribe = store.subscribe(vi.fn());
	await submit('Lab');
	unsubscribe();
	expect(store.getSnapshot().status).toBe('reconnecting');
	await vi.advanceTimersByTimeAsync(60_000);
	expect(central.sent).toHaveLength(1);
	const leave = store.subscribe(vi.fn());
	await submit('Lab');
	await submit('Edited');
	expect(central.sent[1]?.body).toEqual(central.sent[0]?.body);
	expect(central.sent[2]?.body['operationId']).not.toBe(central.sent[0]?.body['operationId']);
	expect(central.sent.map((item) => item.link)).toEqual([1, 2, 3]);
	leave();
	store.close();
});

it.each([401, 303, 'opaque'] as const)(
	'classifies mint %s once, purges cached reads and fences queued calls',
	async (status) => {
		const response = new Response(null, { status: status === 'opaque' ? 200 : status });
		if (status === 'opaque') Object.defineProperty(response, 'type', { value: 'opaqueredirect' });
		const mint = vi.fn(async () => response);
		const signedOut = vi.fn();
		const store = createPersonLinkStore({
			organizationId,
			onSignedOut: signedOut,
			ports: {
				nextId: () => firstOperationId,
				openPersonLink: () =>
					openBrowserPersonLink({ organizationId, ports: { WebSocket, fetch: mint } }),
			},
		});
		store.queryClient.setQueryData(['private'], 'cached');
		const initial = store.getSnapshot();
		expect(Object.isFrozen(initial)).toBe(true);
		const results = await Promise.all([
			store.sendOnce(audit),
			store.sendOnce({ call: 'listPersonApprovals', body: { filter: 'waiting' } }),
		]);
		expect(results).toEqual([{ kind: 'signed-out' }, { kind: 'signed-out' }]);
		expect(signedOut).toHaveBeenCalledOnce();
		expect(mint).toHaveBeenCalledOnce();
		expect(store.getSnapshot().status).toBe('signed-out');
		expect(store.getSnapshot().sessionGeneration).toBeGreaterThan(initial.sessionGeneration);
		expect(store.queryClient.getQueryCache().getAll()).toEqual([]);
	},
);

it('keeps the app alive through StrictMode replay and disposes it on final shell removal', async () => {
	const history = createMemoryHistory({ initialEntries: ['/me'] });
	const reload = vi.fn();
	vi.stubGlobal('scrollTo', vi.fn());
	vi.stubGlobal('fetch', async () => Response.json([]));
	const app = createSignedInApp({ initialState, history, reload });
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	try {
		root.render(
			createElement(StrictMode, null, createElement(RouterProvider, { router: app.router })),
		);
		await vi.waitFor(() =>
			expect(container.querySelector('[data-sb-view="security"]')).not.toBeNull(),
		);
		expect(app.session?.store.isActive()).toBe(true);
		app.queryClient.setQueryData(['private'], 'cached');
		root.unmount();
		await Promise.resolve();
		expect(app.session?.store.getSnapshot().status).toBe('closed');
		expect(app.queryClient.getQueryCache().getAll()).toEqual([]);
		window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
		expect(reload).not.toHaveBeenCalled();
		app.dispose();
	} finally {
		if (container.hasChildNodes()) root.unmount();
		app.dispose();
		history.destroy();
		container.remove();
	}
});

it('reloads persisted pages at app creation and removes the guard on dispose', () => {
	const reload = vi.fn();
	const app = createSignedInApp({
		initialState,
		history: createMemoryHistory({ initialEntries: ['/me'] }),
		reload,
	});
	window.dispatchEvent(new PageTransitionEvent('pageshow'));
	expect(reload).not.toHaveBeenCalled();
	window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
	expect(app.session?.store.getSnapshot().status).toBe('closed');
	expect(reload).toHaveBeenCalledOnce();
	app.dispose();
	window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
	expect(reload).toHaveBeenCalledOnce();
});

function seedOwnerComposeKeys(): readonly string[] {
	const keys = [
		`switchboard:compose-draft:v1:owner:${organizationId}`,
		`switchboard:compose-recipient:v1:owner:${organizationId}`,
	];
	for (const key of keys) window.localStorage.setItem(key, 'private');
	return keys;
}

it('clears the previous organization before assigning Approvals and preserves the Back entry', async () => {
	const history = createMemoryHistory({ initialEntries: ['/people'] });
	const key = 'switchboard:agent-surface:v1:owner:' + organizationId;
	window.localStorage.setItem(key, 'placement');
	const composeKeys = seedOwnerComposeKeys();
	const replaceDocument = vi.fn();
	const placementsAtNavigation: (string | null)[] = [];
	const assignDocument = vi.fn((href: string): void => {
		placementsAtNavigation.push(window.localStorage.getItem(key));
		history.push(href);
	});
	const app = createSignedInApp({ initialState, history, assignDocument, replaceDocument });
	try {
		const session = app.session;
		if (!session) throw new Error('Missing session');
		app.queryClient.setQueryData(['private'], 'previous organization');
		session.switchOrganization();
		expect(session.store.getSnapshot().status).toBe('closed');
		expect(app.queryClient.getQueryCache().getAll()).toEqual([]);
		await vi.dynamicImportSettled();
		expect(assignDocument).toHaveBeenCalledExactlyOnceWith('/approvals');
		expect(placementsAtNavigation).toEqual([null]);
		for (const storedKey of composeKeys)
			expect(window.localStorage.getItem(storedKey)).toBe('private');
		expect(replaceDocument).not.toHaveBeenCalled();
		expect(history.location.pathname).toBe('/approvals');
		history.back();
		expect(history.location.pathname).toBe('/people');
	} finally {
		app.dispose();
		history.destroy();
	}
});

it('shares one verified sign-out, clears tasks and cache, and discards a late answer', async () => {
	const sent = Promise.withResolvers<void>();
	const held = Promise.withResolvers<void>();
	const central = scriptedCentral({
		reply: () => {
			sent.resolve();
			return { kind: 'answer', body: noRecords };
		},
		repliesHeld: held.promise,
	});
	vi.spyOn(signedInPersonLink, 'openPersonLink').mockImplementation(central.ports.openPersonLink);
	const response = new Response(null);
	Object.defineProperty(response, 'type', { value: 'opaqueredirect' });
	const post = vi.fn(async () => response);
	vi.stubGlobal('fetch', post);
	const key = 'switchboard:agent-surface:v1:owner:' + organizationId;
	window.localStorage.setItem(key, 'placement');
	const composeKeys = seedOwnerComposeKeys();
	const assignDocument = vi.fn();
	const replaceDocument = vi.fn();
	const app = createSignedInApp({
		initialState,
		assignDocument,
		replaceDocument,
		history: createMemoryHistory({ initialEntries: ['/me'] }),
	});
	try {
		const session = app.session;
		if (!session) throw new Error('Missing session');
		const late = session.store.sendOnce(audit);
		await sent.promise;
		await Promise.all([session.signOut(), session.signOut()]);
		expect(post).toHaveBeenCalledExactlyOnceWith(switchboardSignOutPath, {
			method: 'POST',
			redirect: 'manual',
		});
		expect(central.linksClosed).toEqual([1]);
		expect(window.localStorage.getItem(key)).toBeNull();
		for (const storedKey of composeKeys) expect(window.localStorage.getItem(storedKey)).toBeNull();
		expect(replaceDocument).toHaveBeenCalledExactlyOnceWith('/sign-in');
		expect(assignDocument).not.toHaveBeenCalled();
		held.resolve();
		expect(await late).toEqual({ kind: 'signed-out' });
		expect(app.queryClient.getQueryCache().getAll()).toEqual([]);
	} finally {
		held.resolve();
		app.dispose();
	}
});

it('keeps the SPA transport through Approvals, Boards and Manage and closes it from Security', async () => {
	const threadId = '019a3dce-2000-7000-8000-0000000000b2';
	const central = scriptedCentral({
		reply: ({ call }) => {
			switch (call) {
				case 'listOrganizationMachines':
					return { kind: 'answer', body: { machines: [], next: null } };
				case 'listPersonApprovals':
					return { kind: 'answer', body: { kind: 'page', items: [], next: null } };
				case 'personSessionApproval':
					return { kind: 'answer', body: { result: 'page', approvals: [], next: null } };
				case 'mcpPerson':
					return { kind: 'answer', body: { result: 'approvals', approvals: [], next: null } };
				case 'listOrganizationWorkspaces':
					return {
						kind: 'answer',
						body: { workspaces: [workspaceEntry(firstOperationId, 'Lab')], next: null },
					};
				case 'listWorkspaceThreads':
					return {
						kind: 'answer',
						body: {
							threads: [
								{
									workspaceId: firstOperationId,
									threadId,
									title: 'Lab notes',
									state: 'active',
									postCount: 0,
									lastActivityAtMs: 42,
									lastPostAtMs: null,
									lastPostPreview: null,
									seatedActors: [],
								},
							],
							next: null,
						},
					};
				case 'fetchPersonInbox':
					return { kind: 'answer', body: { items: [], next: null } };
				case 'readOrganizationChangeRecords':
					return { kind: 'answer', body: noRecords };
				default:
					throw new Error('Unexpected ' + call);
			}
		},
	});
	vi.spyOn(signedInPersonLink, 'openPersonLink').mockImplementation(central.ports.openPersonLink);
	vi.stubGlobal('scrollTo', vi.fn());
	const replacement = vi.fn();
	const post = vi.fn();
	vi.stubGlobal('fetch', async (path: string, init?: RequestInit): Promise<Response> => {
		if (path === switchboardSignOutPath) {
			post(init);
			const response = new Response(null);
			Object.defineProperty(response, 'type', { value: 'opaqueredirect' });
			return response;
		}
		if (!path.startsWith('/api/fleet/signed-in-route-context')) return Response.json([]);
		const page = new URL(path, location.origin).searchParams.get('route')?.split('?')[0];
		return Response.json({
			...initialState,
			navigation: { ...initialState.navigation, page },
			...(page === '/organization-admin'
				? {
						initialRouteContext: {
							kind: 'organization-admin',
							operationId: firstOperationId,
							viewerPersonId: 'owner',
						},
					}
				: {}),
		});
	});
	const history = createMemoryHistory({ initialEntries: ['/me'] });
	const app = createSignedInApp({ initialState, history, replaceDocument: replacement });
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		root.render(createElement(RouterProvider, { router: app.router }));
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-view="security"]')).not.toBeNull(),
		);
		expect(central.linksOpened()).toBe(0);
		await app.router.navigate({ to: '/approvals' });
		await vi.waitFor(() =>
			expect(
				central.sent
					.filter((item) => item.call === 'listPersonApprovals')
					.map((item) => item.body['filter']),
			).toEqual(['waiting']),
		);
		await app.router.navigate({ to: '/organization-admin' });
		await vi.dynamicImportSettled();
		await vi.waitFor(() =>
			expect(central.sent.map((item) => item.call)).toContain('fetchPersonInbox'),
		);
		await vi.waitFor(() =>
			expect(document.querySelector(`[data-board-thread="${threadId}"]`)?.textContent).toContain(
				'Lab notes',
			),
		);
		const manage = [...document.querySelectorAll('[role="tab"]')].find(
			(item) => item.textContent === 'Manage',
		);
		if (!(manage instanceof HTMLElement)) throw new Error('Missing Manage tab');
		manage.click();
		await vi.dynamicImportSettled();
		await vi.waitFor(() =>
			expect(document.querySelector('#workspaces')?.textContent).toContain('Lab'),
		);
		await app.router.navigate({ to: '/me' });
		const button = await vi.waitFor(() => {
			const signOut = [...document.querySelectorAll('[data-sb-view="security"] button')].find(
				(item) => item.textContent === 'Sign out',
			);
			if (!(signOut instanceof HTMLButtonElement)) throw new Error('Missing Security sign out');
			return signOut;
		});
		expect(central.linksOpened()).toBe(1);
		expect(central.linksClosed).toEqual([]);
		expect(app.queryClient.getQueryCache().getAll().length).toBeGreaterThan(1);
		button.click();
		await vi.waitFor(() => expect(replacement).toHaveBeenCalledExactlyOnceWith('/sign-in'));
		expect(post).toHaveBeenCalledExactlyOnceWith({ method: 'POST', redirect: 'manual' });
		expect(central.linksClosed).toEqual([1]);
		expect(app.queryClient.getQueryCache().getAll()).toEqual([]);
	} finally {
		root.unmount();
		history.destroy();
		window.history.replaceState(null, '', '/');
	}
});

it('preserves a focused approval when mint admission is lost and purges the previous session', async () => {
	const path = '/approvals/' + firstOperationId;
	const history = createMemoryHistory({ initialEntries: [path] });
	const replaceDocument = vi.fn();
	const key = 'switchboard:agent-surface:v1:owner:' + organizationId;
	window.localStorage.setItem(key, 'placement');
	const composeKeys = seedOwnerComposeKeys();
	const mint = vi.fn(async () => new Response(null, { status: 401 }));
	vi.stubGlobal('fetch', mint);
	const app = createSignedInApp({ initialState, history, replaceDocument });
	try {
		const session = app.session;
		if (!session) throw new Error('Missing session');
		app.queryClient.setQueryData(['private'], 'organization');
		await session.store.sendOnce(audit);
		await vi.dynamicImportSettled();
		expect(mint).toHaveBeenCalledOnce();
		expect(replaceDocument).toHaveBeenCalledExactlyOnceWith(
			'/sign-in?approval=' + firstOperationId,
		);
		expect(window.localStorage.getItem(key)).toBeNull();
		for (const storedKey of composeKeys) expect(window.localStorage.getItem(storedKey)).toBeNull();
		expect(app.queryClient.getQueryCache().getAll()).toEqual([]);
	} finally {
		app.dispose();
		history.destroy();
	}
});

it('rejects an unverified sign-out response without destroying the active session', async () => {
	const history = createMemoryHistory({ initialEntries: ['/me'] });
	const replaceDocument = vi.fn();
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(null, { status: 200 })),
	);
	const app = createSignedInApp({ initialState, history, replaceDocument });
	try {
		const session = app.session;
		if (!session) throw new Error('Missing session');
		await expect(session.signOut()).rejects.toThrow();
		expect(session.store.isActive()).toBe(true);
		expect(replaceDocument).not.toHaveBeenCalled();
	} finally {
		app.dispose();
		history.destroy();
	}
});

it('holds the original immutable payload while its step-up is open', async () => {
	const central = scriptedCentral({
		reply: ({ link }) =>
			link === 1
				? challenge
				: {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'Lab') },
					},
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const body = { ...create.body, name: 'Lab' };
	await store.call({ call: create.call, body }, async () => {
		body.name = 'Edited';
		return true;
	});
	expect(central.sent.map((frame) => frame.body)).toEqual([create.body, create.body]);
	store.close();
});

it('does not let a changed membership draft alter the retry owned by the workspace client', async () => {
	const central = scriptedCentral({
		reply: ({ link }) =>
			link === 1
				? challenge
				: {
						kind: 'answer',
						body: {
							result: 'removed',
							workspaceId: firstOperationId,
							personId: remove.targetPersonId,
						},
					},
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const draft: Omit<typeof remove, 'targetPersonId'> & { targetPersonId: string } = { ...remove };
	const ports = createPersonLinkWorkspacePorts({
		link: store.link,
		store,
		confirmSecondFactor: async () => {
			draft.targetPersonId = organizationId;
			return true;
		},
	});
	const client = createWorkspaceMembershipClient(ports.membershipPort);
	await client.removeMember(draft, ports.confirmSecondFactor);
	expect(central.sent.map((frame) => frame.body)).toEqual([remove, remove]);
	store.close();
});

it.each([false, true])(
	'signals only session-approval step-up refusals (split origin %s)',
	async (splitOrigin) => {
		const central = scriptedCentral({ reply: () => challenge });
		const store = createPersonLinkStore({
			organizationId,
			ports: central.ports,
			...(splitOrigin
				? {
						stepUpHandoff: {
							storage: null,
							returnTo: () => '/approvals',
							now: () => 1000,
							navigate: vi.fn(),
							digest: async (value: string) => value,
						},
					}
				: {}),
		});
		const snapshots: number[] = [];
		const stop = store.subscribe(() => snapshots.push(store.getSnapshot().stepUpLapsedGeneration));
		try {
			await store.call(create, async () => false);
			expect(store.getSnapshot().stepUpLapsedGeneration).toBe(0);
			await store.call(
				{
					call: 'personSessionApproval',
					body: {
						operation: 'decideSessionApproval',
						approvalId: firstOperationId,
						operationId: firstOperationId,
						decision: 'approve',
					},
				},
				async () => false,
			);
			expect(store.getSnapshot().stepUpLapsedGeneration).toBe(1);
			expect(snapshots).toContain(1);
			await store.sendOnce({
				call: 'personSessionApproval',
				body: {
					operation: 'decideSessionApproval',
					approvalId: firstOperationId,
					operationId: firstOperationId,
					decision: 'approve',
				},
			});
			expect(store.getSnapshot().stepUpLapsedGeneration).toBe(2);
			expect(central.sent.map((frame) => frame.call)).toEqual([
				'createOrganizationWorkspace',
				'personSessionApproval',
				'personSessionApproval',
			]);
		} finally {
			stop();
			store.close();
		}
	},
);

it('preconnects the shared transport without an RPC and reuses it for the first read', async () => {
	const central = scriptedCentral({ reply: () => ({ kind: 'answer', body: noRecords }) });
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	store.preconnect();
	store.preconnect();
	await vi.waitFor(() => expect(store.getSnapshot().status).toBe('open'));
	expect(central.sent).toEqual([]);
	expect(central.linksOpened()).toBe(1);
	expect(await store.sendOnce(audit)).toMatchObject({ kind: 'answered' });
	expect(central.linksOpened()).toBe(1);
	store.close();
	store.preconnect();
	await Promise.resolve();
	expect(central.linksOpened()).toBe(1);
});

it('does not lapse approval freshness on an already-renewed generation shortcut', async () => {
	const central = scriptedCentral({
		reply: ({ link }) =>
			link === 1
				? challenge
				: {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'Lab') },
					},
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	try {
		await store.call(create, async () => true);
		const confirm = vi.fn(async () => true);
		expect(
			await store.requestStepUp({
				generation: 1,
				actionLabel: 'personSessionApproval',
				confirm,
				request: {
					call: 'personSessionApproval',
					body: {
						operation: 'decideSessionApproval',
						approvalId: firstOperationId,
						operationId: firstOperationId,
						decision: 'approve',
					},
				},
			}),
		).toBe(true);
		expect(confirm).not.toHaveBeenCalled();
		expect(store.getSnapshot().stepUpLapsedGeneration).toBe(0);
	} finally {
		store.close();
	}
});

interface KeeperSocket {
	readonly sent: readonly string[];
	readonly readyState: number;
	receive(text: string): void;
	dispatchEvent(event: Event): boolean;
}
function keeperHarness(
	randomSample: number = 0.5,
	beforeMint?: () => Promise<Response | undefined>,
): {
	readonly store: ReturnType<typeof createPersonLinkStore>;
	readonly stop: () => void;
	readonly sockets: readonly KeeperSocket[];
	readonly acknowledge: (index: number) => Promise<KeeperSocket>;
	readonly wake: () => void;
	readonly setVisible: (visible: boolean) => void;
	readonly tick: (ms?: number) => Promise<void>;
} {
	vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
	let visible = true;
	let wake = (): void => {};
	const stop = vi.fn();
	const after = signedInPersonLink.lifecycle?.after;
	if (!after) throw new Error('Missing browser lifecycle');
	class Socket extends EventTarget {
		readonly sent: string[] = [];
		readyState = 1;
		send(text: string): void {
			this.sent.push(text);
		}
		close(): void {
			this.readyState = 3;
		}
		receive(text: string): void {
			this.dispatchEvent(new MessageEvent('message', { data: text }));
		}
	}
	const sockets: Socket[] = [];
	const store = createPersonLinkStore({
		organizationId,
		ports: {
			lifecycle: {
				isVisible: () => visible,
				random: () => randomSample,
				after,
				listen: (handler) => {
					wake = handler;
					return stop;
				},
			},
			nextId: () => firstOperationId,
			openPersonLink: (_, canDial) =>
				openBrowserPersonLink({
					organizationId,
					ports: {
						isVisible: canDial ?? (() => visible),
						fetch: async () =>
							(await beforeMint?.()) ??
							Response.json({
								token: 'local',
								url: 'ws://127.0.0.1:9/v1/organizations/' + organizationId + '/ws/web',
							}),
						WebSocket: class extends Socket {
							constructor() {
								super();
								sockets.push(this);
								queueMicrotask(() => this.dispatchEvent(new Event('open')));
							}
						},
					},
				}),
		},
	});
	const tick = async (ms = 0): Promise<void> => {
		await vi.advanceTimersByTimeAsync(ms);
	};
	async function acknowledge(index: number): Promise<Socket> {
		await tick();
		const socket = sockets[index];
		if (!socket) throw new Error('Missing dial');
		expect(socket.sent).toEqual([
			JSON.stringify({
				kind: 'subscribeChanges',
				topics: ['approvals', 'machines', 'boards', 'inbox', 'workspaces'],
			}),
		]);
		socket.receive(
			JSON.stringify({
				kind: 'changesSubscribed',
				topics: ['approvals', 'machines', 'boards', 'inbox', 'workspaces'],
			}),
		);
		await tick();
		return socket;
	}

	return {
		store,
		stop,
		sockets,
		acknowledge,
		wake: () => wake(),
		tick,
		setVisible: (next) => {
			visible = next;
			wake();
		},
	};
}

it.each(
	[
		{ sample: 0.005, first: 10, second: 2010, third: 4020, fourth: 8040, capped: 15075 },
		{ sample: 0.99999, first: 1999, second: 3999, third: 7999, fourth: 15999, capped: 29999 },
	].flatMap((timing) => [false, true].map((notice) => ({ ...timing, notice }))),
)(
	'backs off across repeated history catch-up drops and resets after keepalive or wake (random $sample, notice $notice)',
	async ({ sample, first, second, third, fourth, capped, notice }) => {
		const { store, sockets, acknowledge, tick, wake } = keeperHarness(sample);
		store.preconnect();
		let socket = await acknowledge(0);
		const history = new QueryObserver(store.queryClient, personApprovalsListQuery(store, 'all'));
		const stop = history.subscribe(() => {});

		async function dropOnHistoryAndReconnect(waitMs: number): Promise<void> {
			await vi.dynamicImportSettled();
			expect(socket.sent).toHaveLength(2);
			expect(JSON.parse(socket.sent[1] ?? '')).toMatchObject({
				kind: 'callCentral',
				request: { call: 'listPersonApprovals', envelope: { body: { filter: 'all' } } },
			});
			if (notice) {
				// A notice joins the in-flight history read. Its follow-up must wait for the keeper.
				socket.receive(JSON.stringify({ kind: 'centralChanged', topics: ['approvals'] }));
				await tick();
			}
			const count = sockets.length;
			socket.dispatchEvent(new CloseEvent('close', { code: 1006 }));
			await tick(waitMs - 1);
			expect(sockets).toHaveLength(count);
			await tick(1);
			expect(sockets).toHaveLength(count + 1);
			socket = await acknowledge(count);
		}

		try {
			await dropOnHistoryAndReconnect(first);
			await dropOnHistoryAndReconnect(second);
			await dropOnHistoryAndReconnect(third);
			await dropOnHistoryAndReconnect(fourth);
			await dropOnHistoryAndReconnect(capped);
			await dropOnHistoryAndReconnect(capped);

			// The next connection answers history and stays up through its first keepalive.
			await vi.dynamicImportSettled();
			socket.receive(
				JSON.stringify({
					kind: 'centralCallReply',
					correlationId: firstOperationId,
					result: {
						kind: 'answered',
						reply: {
							call: 'listPersonApprovals',
							envelope: { target: organizationId, body: { kind: 'page', items: [], next: null } },
						},
					},
				}),
			);
			await tick(45_000);
			expect(history.getCurrentResult().isSuccess).toBe(true);
			expect(socket.sent.at(-1)).toBe('ping');
			socket.receive('pong');
			await tick();
			socket.dispatchEvent(new CloseEvent('close', { code: 1006 }));
			await tick(first - 1);
			expect(sockets).toHaveLength(7);
			await tick(1);
			socket = await acknowledge(7);
			await dropOnHistoryAndReconnect(second);
			// An online event interrupts a pending retry and restarts the sequence.
			socket.dispatchEvent(new CloseEvent('close', { code: 1006 }));
			await tick(1);
			expect(store.getSnapshot().status).toBe('reconnecting');
			wake();
			socket = await acknowledge(9);
			await dropOnHistoryAndReconnect(first);
		} finally {
			stop();
			store.close();
		}
	},
);

it('subscribes once per opening, checks visibility and catches up after missed pong and hidden close', async () => {
	const { store, sockets, acknowledge, stop, wake, setVisible, tick } = keeperHarness();
	const { sessionGeneration } = store.getSnapshot();
	const counts = [0, 0];
	const stops = (['listPersonApprovals', 'listOrganizationMachines'] as const).map((call, i) => {
		const observer = new QueryObserver(store.queryClient, {
			queryKey: centralQueryKey(sessionGeneration, organizationId, call, {}),
			queryFn: async () => {
				counts[i] = (counts[i] ?? 0) + 1;
				return counts[i];
			},
		});
		return observer.subscribe(() => {});
	});
	try {
		store.preconnect();
		const first = await acknowledge(0);
		expect(counts).toEqual([1, 1]);
		await tick(44999);
		expect(first.sent).toHaveLength(1);
		await tick(1);
		expect(first.sent.at(-1)).toBe('ping');
		first.receive('pong');
		await tick(5000);
		expect(first.readyState).toBe(1);
		setVisible(false);
		first.receive(JSON.stringify({ kind: 'centralChanged', topics: ['approvals'] }));
		await tick(90000);
		expect(first.sent).toHaveLength(2);
		expect(counts).toEqual([1, 1]);
		setVisible(true);
		await tick();
		expect(first.sent).toHaveLength(3);
		expect(counts).toEqual([1, 1]);
		await tick(4999);
		expect(first.readyState).toBe(1);
		await tick(1);
		expect(first.readyState).toBe(3);
		expect(counts).toEqual([1, 1]);
		await tick(999);
		expect(sockets).toHaveLength(1);
		await tick(1);
		const second = await acknowledge(1);
		expect(counts).toEqual([2, 2]);
		setVisible(false);
		second.dispatchEvent(new CloseEvent('close', { code: 4104 }));
		await tick(60000);
		expect(sockets).toHaveLength(2);
		setVisible(true);
		const third = await acknowledge(2);
		expect(counts).toEqual([3, 3]);
		wake();
		expect(third.sent.at(-1)).toBe('ping');
	} finally {
		for (const unsubscribe of stops) unsubscribe();
		store.close();
	}
	expect(stop).toHaveBeenCalledTimes(1);
	await tick(60000);
	expect(sockets).toHaveLength(3);
});

it('flushes hidden notices only after wake pong and ignores ordinary keepalive pongs', async () => {
	const { store, setVisible, acknowledge, tick } = keeperHarness();
	const read = vi.fn(async () => 'fresh');
	const key = centralQueryKey(
		store.getSnapshot().sessionGeneration,
		organizationId,
		'listOrganizationMachines',
		{},
	);
	const observer = new QueryObserver(store.queryClient, {
		queryKey: key,
		initialData: 'cached',
		staleTime: 15000,
		queryFn: read,
	});
	const stop = observer.subscribe(() => {});
	try {
		store.preconnect();
		const socket = await acknowledge(0);
		setVisible(false);
		socket.receive(JSON.stringify({ kind: 'centralChanged', topics: ['machines'] }));
		await tick();
		setVisible(true);
		await tick();
		expect(socket.sent.at(-1)).toBe('ping');
		expect(read).not.toHaveBeenCalled();
		socket.receive('pong');
		await tick();
		expect(read).toHaveBeenCalledTimes(1);
		expect(observer.getCurrentResult().data).toBe('fresh');
		await tick(45000);
		expect(socket.sent).toHaveLength(3);
		socket.receive('pong');
		await tick();
		expect(read).toHaveBeenCalledTimes(1);
	} finally {
		stop();
		store.close();
	}
});
it('a notice confirms a wake ping, catches up other lists once and preserves the notice read', async () => {
	const { store, setVisible, acknowledge, tick, sockets } = keeperHarness();
	const key = centralQueryKey(
		store.getSnapshot().sessionGeneration,
		organizationId,
		'listPersonApprovals',
		{},
	);
	const reply = Promise.withResolvers<string>();
	const aborted = vi.fn();
	const read = vi.fn(({ signal }: { signal: AbortSignal }) => {
		signal.addEventListener('abort', aborted);
		return reply.promise;
	});
	const observer = new QueryObserver(store.queryClient, {
		queryKey: key,
		initialData: 'old',
		staleTime: 15000,
		queryFn: read,
	});
	const stop = observer.subscribe(() => {});
	// Keep this list stale after success so a second catch-up would be observable.
	const machines = vi.fn(async () => 'updated machines');
	const inventory = new QueryObserver(store.queryClient, {
		queryKey: centralQueryKey(
			store.getSnapshot().sessionGeneration,
			organizationId,
			'listOrganizationMachines',
			{},
		),
		initialData: 'old machines',
		refetchOnMount: false,
		staleTime: 0,
		queryFn: machines,
	});
	const stopInventory = inventory.subscribe(() => {});
	try {
		store.preconnect();
		const socket = await acknowledge(0);
		setVisible(false);
		await tick(16000);
		setVisible(true);
		expect(socket.sent.at(-1)).toBe('ping');
		expect(read).not.toHaveBeenCalled();
		expect(machines).not.toHaveBeenCalled();
		socket.receive(JSON.stringify({ kind: 'centralChanged', topics: ['approvals'] }));
		await tick(5001);
		expect(socket.readyState).toBe(1);
		expect(sockets).toHaveLength(1);
		expect(machines).toHaveBeenCalledTimes(1);
		expect(inventory.getCurrentResult().data).toBe('updated machines');
		expect(read).toHaveBeenCalledTimes(1);
		socket.receive('pong');
		await tick();
		expect(machines).toHaveBeenCalledTimes(1);
		expect(aborted).not.toHaveBeenCalled();
		reply.resolve('updated');
		await tick();
		expect(store.queryClient.getQueryData(key)).toBe('updated');
		expect(read).toHaveBeenCalledTimes(1);
	} finally {
		stopInventory();
		stop();
		store.close();
	}
});

it('only catches up active stale or failed reads in this session and organization after wake pong', async () => {
	const { store, setVisible, acknowledge, tick, wake } = keeperHarness();
	const { sessionGeneration } = store.getSnapshot();
	const stale = vi.fn(async () => 'current');
	const failed = vi.fn(async () => 'recovered').mockRejectedValueOnce(new Error('unavailable'));
	const other = vi.fn(async () => 'other');
	const key = centralQueryKey(sessionGeneration, organizationId, 'listOrganizationMachines', {});
	const failedKey = centralQueryKey(sessionGeneration, organizationId, 'listPersonApprovals', {});
	const observers = [
		new QueryObserver(store.queryClient, {
			queryKey: key,
			initialData: 'old',
			staleTime: 15000,
			queryFn: stale,
		}),
		new QueryObserver(store.queryClient, {
			queryKey: failedKey,
			staleTime: 15000,
			queryFn: failed,
		}),
		...[
			centralQueryKey(sessionGeneration + 1, organizationId, 'listOrganizationMachines', {}),
			centralQueryKey(
				sessionGeneration,
				organizationIdSchema.parse(firstOperationId),
				'listOrganizationMachines',
				{},
			),
			['sign-in', sessionGeneration, 'logins'],
		].map(
			(queryKey) =>
				new QueryObserver(store.queryClient, {
					queryKey,
					initialData: 'other',
					staleTime: 15000,
					queryFn: other,
				}),
		),
	];
	store.preconnect();
	const socket = await acknowledge(0);
	const stops = observers.map((o) => o.subscribe(() => {}));
	try {
		await tick();
		expect(store.queryClient.getQueryState(failedKey)?.status).toBe('error');
		setVisible(false);
		await tick(16000);
		setVisible(true);
		await tick();
		expect(socket.sent.at(-1)).toBe('ping');
		expect(stale).not.toHaveBeenCalled();
		expect(failed).toHaveBeenCalledTimes(1);
		socket.receive('pong');
		await tick();
		expect(stale).toHaveBeenCalledTimes(1);
		expect(failed).toHaveBeenCalledTimes(2);
		expect(store.queryClient.getQueryData(failedKey)).toBe('recovered');
		wake();
		socket.receive('pong');
		await tick();
		expect(stale).toHaveBeenCalledTimes(1);
		expect(failed).toHaveBeenCalledTimes(2);
		expect(other).not.toHaveBeenCalled();
	} finally {
		for (const stop of stops) stop();
		store.close();
	}
});

it('refetches active pending machine logins on visibility pong even when fresh, and on visible reconnect recovery, never while hidden', async () => {
	const { store, setVisible, acknowledge, tick } = keeperHarness();
	const { sessionGeneration } = store.getSnapshot();
	const readLogins = vi.fn(async () => [{ userCode: 'NEW1-CODE', machineLabel: 'studio-mac' }]);
	const otherGenerationRead = vi.fn(async () => []);
	const loginsObserver = new QueryObserver(store.queryClient, {
		queryKey: ['sign-in', sessionGeneration, 'pending-machine-logins', {}],
		initialData: [],
		staleTime: 15_000,
		queryFn: readLogins,
	});
	const otherObserver = new QueryObserver(store.queryClient, {
		queryKey: ['sign-in', sessionGeneration + 1, 'pending-machine-logins', {}],
		initialData: [],
		staleTime: 15_000,
		queryFn: otherGenerationRead,
	});
	const stopLogins = loginsObserver.subscribe(() => {});
	const stopOther = otherObserver.subscribe(() => {});
	try {
		store.preconnect();
		const first = await acknowledge(0);
		expect(readLogins).not.toHaveBeenCalled();

		// Tab hides and returns within 15s (still fresh): wake pong must refetch pending logins unconditionally.
		setVisible(false);
		await tick(2_000);
		expect(readLogins).not.toHaveBeenCalled();
		setVisible(true);
		await tick();
		expect(first.sent.at(-1)).toBe('ping');
		expect(readLogins).not.toHaveBeenCalled();
		first.receive('pong');
		await tick();
		expect(readLogins).toHaveBeenCalledTimes(1);
		expect(loginsObserver.getCurrentResult().data).toEqual([
			{ userCode: 'NEW1-CODE', machineLabel: 'studio-mac' },
		]);

		// Disconnect while hidden: nothing fires until visible reconnect recovers.
		setVisible(false);
		first.dispatchEvent(new CloseEvent('close', { code: 1006 }));
		await tick(10_000);
		expect(readLogins).toHaveBeenCalledTimes(1);

		setVisible(true);
		await acknowledge(1);
		expect(readLogins).toHaveBeenCalledTimes(2);
		expect(otherGenerationRead).not.toHaveBeenCalled();
	} finally {
		stopLogins();
		stopOther();
		store.close();
	}
});

it('invalidates a five-second-old inactive list on resubscription and reads it only on remount', async () => {
	const { store, setVisible, acknowledge, tick } = keeperHarness();
	const key = centralQueryKey(
		store.getSnapshot().sessionGeneration,
		organizationId,
		'listOrganizationMachines',
		{},
	);
	const read = vi.fn(async () => 'fresh');
	const observer = new QueryObserver(store.queryClient, {
		queryKey: key,
		staleTime: 15000,
		queryFn: read,
		initialData: 'cached',
	});
	const stop = observer.subscribe(() => {});
	try {
		store.preconnect();
		const first = await acknowledge(0);
		setVisible(false);
		stop();
		first.dispatchEvent(new CloseEvent('close', { code: 4104 }));
		await tick(5000);
		expect(store.queryClient.getQueryState(key)?.isInvalidated).toBe(false);
		setVisible(true);
		await acknowledge(1);
		expect(store.queryClient.getQueryState(key)?.isInvalidated).toBe(true);
		expect(read).not.toHaveBeenCalled();
		const unmount = observer.subscribe(() => {});
		await tick();
		expect(read).toHaveBeenCalledTimes(1);
		expect(observer.getCurrentResult().data).toBe('fresh');
		unmount();
	} finally {
		store.close();
	}
});

function answerKeeperCall(socket: KeeperSocket, call: string, body: object): void {
	socket.receive(
		JSON.stringify({
			kind: 'centralCallReply',
			correlationId: firstOperationId,
			result: { kind: 'answered', reply: { call, envelope: { target: organizationId, body } } },
		}),
	);
}

it.each(['failed mint', 'hidden during mint', 'hidden on entry'])(
	'recovers the first active list after %s',
	async (scenario) => {
		const first = Promise.withResolvers<Response | undefined>();
		const mint = vi
			.fn(async (): Promise<Response | undefined> => undefined)
			.mockReturnValueOnce(first.promise);
		if (scenario === 'hidden on entry')
			mint.mockResolvedValueOnce(new Response(null, { status: 503 }));
		const { store, tick, acknowledge, setVisible } = keeperHarness(0.5, mint);
		if (scenario === 'hidden on entry') setVisible(false);
		const observer = new QueryObserver(store.queryClient, personApprovalsListQuery(store, 'all'));
		const stop = observer.subscribe(() => {});
		try {
			await tick();
			if (scenario === 'hidden on entry') {
				expect(mint).not.toHaveBeenCalled();
				setVisible(true);
				await tick();
			}
			expect(mint).toHaveBeenCalledTimes(1);
			if (scenario === 'hidden during mint') setVisible(false);
			first.resolve(
				scenario === 'hidden during mint' ? undefined : new Response(null, { status: 503 }),
			);
			await tick();
			expect(observer.getCurrentResult().status).toBe('error');
			if (scenario === 'hidden on entry') {
				const refresh = observer.refetch();
				await tick();
				expect(mint).toHaveBeenCalledTimes(2);
				expect((await refresh).isError).toBe(true);
			}
			if (scenario === 'hidden during mint') setVisible(true);
			else await tick(scenario === 'hidden on entry' ? 3000 : 1000);
			const socket = await acknowledge(0);
			await vi.dynamicImportSettled();
			expect(store.getSnapshot().connectionGeneration).toBe(1);
			expect(socket.sent).toHaveLength(2);
			answerKeeperCall(socket, 'listPersonApprovals', { kind: 'page', items: [], next: null });
			await tick();
			expect(observer.getCurrentResult().isSuccess).toBe(true);
			expect(socket.sent).toHaveLength(2);
		} finally {
			stop();
			store.close();
		}
	},
);

it.each(['subscribed', 'minting', 'awaiting acknowledgement', 'hidden with a waiting read'])(
	'retries a confirmed write on a fresh token when the keeper is %s during confirmation',
	async (phase) => {
		const minting = Promise.withResolvers<Response | undefined>();
		const mint = vi
			.fn(async (): Promise<Response | undefined> => undefined)
			.mockResolvedValueOnce(undefined);
		if (phase === 'minting') mint.mockReturnValueOnce(minting.promise);
		const { store, tick, sockets, acknowledge, setVisible } = keeperHarness(0.5, mint);
		const confirmation = Promise.withResolvers<boolean>();
		const confirm = vi.fn(() => confirmation.promise);
		try {
			const result = store.call(create, confirm);
			const original = await acknowledge(0);
			await vi.dynamicImportSettled();
			answerKeeperCall(original, create.call, secondFactorRequired);
			await tick();
			expect(confirm).toHaveBeenCalledTimes(1);
			original.dispatchEvent(new CloseEvent('close', { code: 1006 }));
			await tick(1000);
			if (phase === 'subscribed' || phase === 'hidden with a waiting read') await acknowledge(1);
			if (phase === 'hidden with a waiting read') {
				setVisible(false);
				void store.sendOnce(audit);
				await tick();
			}
			expect(mint).toHaveBeenCalledTimes(2);
			confirmation.resolve(true);
			await tick();
			minting.resolve(undefined);
			await tick();
			expect(mint).toHaveBeenCalledTimes(3);
			expect(sockets[1]?.readyState).toBe(3);
			expect(sockets[1]?.sent.length).toBeLessThanOrEqual(1);
			const fresh = await acknowledge(2);
			await vi.dynamicImportSettled();
			expect(JSON.parse(fresh.sent[1] ?? '')).toMatchObject({
				request: { call: create.call, envelope: { body: create.body } },
			});
			answerKeeperCall(fresh, create.call, {
				result: 'created',
				workspace: workspace(firstOperationId, 'Lab'),
			});
			expect(await result).toMatchObject({ kind: 'answered', answer: { result: 'created' } });
			expect(fresh.sent).toHaveLength(2);
		} finally {
			store.close();
		}
	},
);

it('finishes a write joining a reconnect even if the tab hides during mint', async () => {
	const minting = Promise.withResolvers<Response | undefined>();
	const { store, tick, acknowledge, setVisible } = keeperHarness(
		0.5,
		vi.fn(() => minting.promise).mockResolvedValueOnce(undefined),
	);
	try {
		store.preconnect();
		const original = await acknowledge(0);
		original.dispatchEvent(new CloseEvent('close', { code: 1006 }));
		await tick(1000);
		const write = store.sendOnce(create);
		setVisible(false);
		await tick();
		minting.resolve(undefined);
		const socket = await acknowledge(1);
		await vi.dynamicImportSettled();
		expect(socket.sent).toHaveLength(2);
		answerKeeperCall(socket, create.call, {
			result: 'created',
			workspace: workspace(firstOperationId, 'Lab'),
		});
		expect(await write).toMatchObject({ kind: 'answered', answer: { result: 'created' } });
	} finally {
		store.close();
	}
});

it('recovers an active Central error outside the live topics on a first opening', async () => {
	const { store, tick, acknowledge } = keeperHarness();
	const key = centralQueryKey(
		store.getSnapshot().sessionGeneration,
		organizationId,
		'organizationTicketSigningKeys',
		{ operation: 'list' },
	);
	const read = vi.fn(async () => 'recovered').mockRejectedValueOnce(new Error('Unavailable'));
	const observer = new QueryObserver(store.queryClient, { queryKey: key, queryFn: read });
	const stop = observer.subscribe(() => {});
	try {
		await tick();
		expect(observer.getCurrentResult().isError).toBe(true);
		store.preconnect();
		await acknowledge(0);
		expect(read).toHaveBeenCalledTimes(2);
		expect(observer.getCurrentResult().data).toBe('recovered');
	} finally {
		stop();
		store.close();
	}
});

it('leaves a failed history read with its in-flight topic while other Central errors recover', async () => {
	const { store, tick, acknowledge } = keeperHarness();
	const { sessionGeneration } = store.getSnapshot();
	const held = Promise.withResolvers<string>();
	const history = vi
		.fn(async () => 'history')
		.mockRejectedValueOnce(new Error('History unavailable'));
	const keysRead = vi
		.fn(async () => 'keys')
		.mockRejectedValueOnce(new Error('Signing keys unavailable'));
	const observers = [
		new QueryObserver(store.queryClient, {
			queryKey: centralQueryKey(sessionGeneration, organizationId, 'listPersonApprovals', {
				filter: 'waiting',
			}),
			initialData: 'waiting',
			staleTime: Infinity,
			queryFn: () => held.promise,
		}),
		new QueryObserver(store.queryClient, {
			queryKey: centralQueryKey(sessionGeneration, organizationId, 'listPersonApprovals', {
				filter: 'all',
			}),
			initialData: 'old',
			staleTime: Infinity,
			queryFn: history,
		}),
		new QueryObserver(store.queryClient, {
			queryKey: centralQueryKey(
				sessionGeneration,
				organizationId,
				'organizationTicketSigningKeys',
				{ operation: 'list' },
			),
			initialData: 'old',
			staleTime: Infinity,
			queryFn: keysRead,
		}),
	];
	const stops = observers.map((observer) => observer.subscribe(() => {}));
	try {
		store.preconnect();
		const first = await acknowledge(0);
		first.receive(JSON.stringify({ kind: 'centralChanged', topics: ['approvals'] }));
		await observers[2]?.refetch();
		await tick();
		expect(history).toHaveBeenCalledTimes(1);
		first.dispatchEvent(new CloseEvent('close', { code: 1006 }));
		await tick(1000);
		await acknowledge(1);
		expect(keysRead).toHaveBeenCalledTimes(2);
		expect(history).toHaveBeenCalledTimes(1);
		held.resolve('current');
		await tick();
		expect(history).toHaveBeenCalledTimes(2);
		expect(observers[1]?.getCurrentResult().data).toBe('history');
	} finally {
		for (const stop of stops) stop();
		store.close();
	}
});

describe('Approvals recovery', () => {
	useLiveApprovalsRoot();
	it('sends waiting queues before history on each reconnect and respects backoff', async () => {
		const calls: string[] = [];
		const central = standInCentral({
			views: [waitingAllowDecline],
			list: (body) => {
				calls.push('person-' + String(body['filter']));
				return body['filter'] === 'all' ? { kind: 'close' } : undefined;
			},
			sessionApproval: () => {
				calls.push('sessions');
				return { kind: 'answer', body: { result: 'page', approvals: [], next: null } };
			},
			portal: (body) => {
				calls.push('tool-' + String(body['filter']));
				return undefined;
			},
		});
		const lifecycle = signedInPersonLink.lifecycle;
		if (!lifecycle) throw new Error('Missing browser lifecycle');
		const openPersonLink = vi.fn(central.ports.openPersonLink);
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		await renderLiveApprovals({
			pendingLogins: [],
			ports: {
				...central.ports,
				openPersonLink,
				lifecycle: { ...lifecycle, isVisible: () => true, random: () => 0.5 },
			},
		});
		expect(calls).toEqual(['person-waiting', 'sessions', 'tool-waiting']);
		await chooseFilter('Status', 'All');
		expect(calls).toContain('person-all');
		async function reconnect(delay: number, prior: number): Promise<void> {
			calls.length = 0;
			await act(async () => {
				await vi.advanceTimersByTimeAsync(delay - 1);
			});
			expect(openPersonLink).toHaveBeenCalledTimes(prior);
			expect(calls).toEqual([]);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(1);
			});
			expect(openPersonLink).toHaveBeenCalledTimes(prior + 1);
			expect(calls).toEqual([
				'person-waiting',
				'sessions',
				'tool-waiting',
				'tool-all',
				'person-all',
			]);
		}
		await reconnect(1000, 1);
		await reconnect(3000, 2);
		await reconnect(6000, 3);
	});
});
