// @vitest-environment jsdom
import { QueryObserver } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { StrictMode, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { switchboardSignOutPath } from '#sign-in-core/contracts/sign-in-navigation';
import { admissionApproval } from '#sign-in-core/person-link/session-approvals-test-fixtures';
import { createWorkspaceMembershipClient } from '#sign-in-core/person-link/workspace-membership-client';

import { openBrowserPersonLink } from './browser-person-link';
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

it('subscribes once per opening, checks visibility and catches up after missed pong and hidden close', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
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
				random: () => 0.5,
				after,
				listen: (handler) => {
					wake = handler;
					return stop;
				},
			},
			nextId: () => firstOperationId,
			openPersonLink: () =>
				openBrowserPersonLink({
					organizationId,
					ports: {
						fetch: async () =>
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
	const tick = async (ms = 0): Promise<void> => {
		await vi.advanceTimersByTimeAsync(ms);
	};
	async function acknowledge(index: number): Promise<Socket> {
		await tick();
		const socket = sockets[index];
		if (!socket) throw new Error('Missing dial');
		expect(socket.sent).toEqual([
			JSON.stringify({ kind: 'subscribeChanges', topics: ['approvals', 'machines'] }),
		]);
		socket.receive(
			JSON.stringify({ kind: 'changesSubscribed', topics: ['approvals', 'machines'] }),
		);
		await tick();
		return socket;
	}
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
		visible = false;
		wake();
		first.receive(JSON.stringify({ kind: 'centralChanged', topics: ['approvals'] }));
		await tick(90000);
		expect(first.sent).toHaveLength(2);
		expect(counts).toEqual([1, 1]);
		visible = true;
		wake();
		await tick();
		expect(first.sent).toHaveLength(3);
		expect(counts).toEqual([2, 1]);
		await tick(4999);
		expect(first.readyState).toBe(1);
		await tick(1);
		expect(first.readyState).toBe(3);
		await tick(999);
		expect(sockets).toHaveLength(1);
		await tick(1);
		const second = await acknowledge(1);
		expect(counts).toEqual([3, 2]);
		visible = false;
		wake();
		second.dispatchEvent(new CloseEvent('close', { code: 4104 }));
		await tick(60000);
		expect(sockets).toHaveLength(2);
		visible = true;
		wake();
		const third = await acknowledge(2);
		expect(counts).toEqual([4, 3]);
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
