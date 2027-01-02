// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, createElement, lazy, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { useComposeNudge, prefetchFloatingComposer } from './live-compose-nudge';
import { LiveSwitchboardShell, signedInPersonLink } from './live-switchboard-shell';
import {
	scriptedCentral,
	organizationId,
	type ScriptedCentral,
} from './organization-admin-test-harness';
import { signedInAppStateSchema, type SignedInAppState } from './sign-in-island-state';
import { createSignedInApp } from './signed-in-app-factory';

const routeProbe = vi.hoisted(() => ({
	loaded: vi.fn(),
	boards: vi.fn(),
	organizationAdmin: vi.fn(),
	editor: vi.fn<(ready: Promise<void>) => void>(),
	render: vi.fn<(state: SignedInAppState) => ReactElement | null>(() => null),
}));
vi.mock(import('./workspace-boards-tab'), async (importOriginal) => {
	const boards = await importOriginal();
	routeProbe.boards();
	return boards;
});
vi.mock(import('@agent-collaboration/switchboard-ui/composer'), async (importOriginal) => {
	const composer = await importOriginal();
	return {
		...composer,
		prefetchMarkdownComposer: () => {
			const ready = composer.prefetchMarkdownComposer();
			routeProbe.editor(ready);
			return ready;
		},
	};
});
vi.mock('./approvals-island', () => {
	routeProbe.loaded();
	return { renderApprovalsIsland: routeProbe.render };
});
vi.mock(import('./organization-admin-island'), async (importOriginal) => {
	const island = await importOriginal();
	routeProbe.organizationAdmin();
	return {
		...island,
		renderOrganizationAdminIsland: (state, documentEntry) => {
			const fixture = state.kind === 'signed-in-app' ? routeProbe.render(state) : null;
			return fixture ?? island.renderOrganizationAdminIsland(state, documentEntry);
		},
	};
});
vi.mock('./me-island', () => ({ renderMeIsland: routeProbe.render }));
function ReplyButton(): ReactElement {
	const composer = useComposeNudge();
	return createElement(
		'button',
		{
			id: 'open-board-draft',
			onPointerEnter: prefetchFloatingComposer,
			onClick: () =>
				composer?.openComposer({
					target: {
						kind: 'boardThread',
						workspaceId: 'workspace',
						workspaceLabel: 'Research',
						threadId: 'thread',
						threadLabel: 'Release',
					},
					markdown: '**Warm**',
				}),
		},
		'Reply',
	);
}
vi.mock('./people-island', () => ({ renderPeopleIsland: () => createElement(ReplyButton) }));

const organization = {
	organizationId: '019f0000-0000-7000-8000-0000000000a1',
	organizationName: 'Research',
	role: 'owner',
} as const;
const initialState = signedInAppStateSchema.parse({
	kind: 'signed-in-app',
	centralWebSocketOrigin: null,
	navigation: {
		page: '/approvals',
		destinations: ['/approvals', '/people'],
		activeOrganization: organization,
		choices: [organization],
		showOrganizationAdmin: true,
		approvalStepUpRemainingMs: 120_000,
	},
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
});

it('does not eagerly load a core route for a contributed document', async () => {
	const app = createSignedInApp({
		initialState: {
			...initialState,
			initialRouteContext: { kind: 'contribution', id: 'synthetic' },
		},
		history: createMemoryHistory({ initialEntries: ['/synthetic'] }),
	});
	try {
		await vi.dynamicImportSettled();
		expect(routeProbe.loaded).not.toHaveBeenCalled();
	} finally {
		app.dispose();
	}
});

it('anchors cold documents at navigation start and SPA answers before their fetch', async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	vi.stubGlobal('performance', { timeOrigin: 1_000.9, now: () => 0 });
	let now = 20_000;
	vi.spyOn(Date, 'now').mockImplementation(() => now);
	const requested = Promise.withResolvers<void>();
	const response = Promise.withResolvers<Response>();
	vi.stubGlobal('fetch', async (input: string): Promise<Response> => {
		const href = new URL(input, location.origin).searchParams.get('route');
		if (href === '/approvals') {
			requested.resolve();
			return response.promise;
		}
		return Response.json({
			...initialState,
			navigation: { ...initialState.navigation, page: '/people' },
		});
	});
	const history = createMemoryHistory({ initialEntries: ['/approvals'] });
	const app = createSignedInApp({ initialState, history });
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		await act(async () => root.render(createElement(RouterProvider, { router: app.router })));
		await vi.waitFor(() => expect(routeProbe.render).toHaveBeenCalled());
		expect(routeProbe.render.mock.lastCall).toEqual([
			expect.objectContaining({ kind: 'signed-in-app' }),
			true,
			1_000,
		]);
		await act(async () => app.router.navigate({ to: '/people' }));
		now = 30_000;
		const navigation = app.router.navigate({ to: '/approvals' });
		await requested.promise;
		now = 45_000;
		await act(async () => {
			response.resolve(Response.json(initialState));
			await navigation;
		});
		await vi.waitFor(() =>
			expect(routeProbe.render.mock.lastCall).toEqual([
				expect.objectContaining({ kind: 'signed-in-app' }),
				false,
				30_000,
			]),
		);
	} finally {
		await act(async () => root.unmount());
		app.dispose();
		history.destroy();
	}
});

it('keeps the first request anchor when two SPA loaders share an in-flight approvals fetch', async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	let now = 30_000;
	vi.spyOn(Date, 'now').mockImplementation(() => now);
	const requested = Promise.withResolvers<void>();
	const response = Promise.withResolvers<Response>();
	const people = {
		...initialState,
		navigation: { ...initialState.navigation, page: '/people' },
	} as const;
	const fetchApprovals = vi.fn(() => {
		requested.resolve();
		return response.promise;
	});
	vi.stubGlobal('fetch', async (input: string): Promise<Response> => {
		const url = new URL(input, location.origin);
		if (url.pathname === '/api/auth/organization/people-list')
			return Response.json({ kind: 'unavailable' });
		if (url.pathname !== '/api/fleet/signed-in-route-context')
			throw new Error('Unexpected request');
		if (url.searchParams.get('route') === '/people') return Response.json(people);
		expect(url.searchParams.get('route')).toBe('/approvals');
		return fetchApprovals();
	});
	const history = createMemoryHistory({ initialEntries: ['/people'] });
	const app = createSignedInApp({
		initialState: people,
		history,
	});
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		await act(async () => root.render(createElement(RouterProvider, { router: app.router })));
		routeProbe.render.mockClear();
		await act(async () => {
			const first = app.router.navigate({ to: '/approvals' });
			await requested.promise;
			await app.router.navigate({ to: '/people' });
			now = 45_000;
			const queries = vi.spyOn(app.queryClient, 'fetchQuery');
			const second = app.router.navigate({ to: '/approvals' });
			// Page reads use the same client. Count only the second loader's admission request.
			await vi.waitFor(() =>
				expect(
					queries.mock.calls.filter(
						([options]) => options.queryKey[2] === '/api/fleet/signed-in-route-context',
					),
				).toHaveLength(1),
			);
			expect(fetchApprovals).toHaveBeenCalledTimes(1);
			response.resolve(Response.json(initialState));
			await Promise.all([first, second]);
		});
		expect(routeProbe.render.mock.lastCall).toEqual([
			expect.objectContaining({ kind: 'signed-in-app' }),
			false,
			30_000,
		]);
	} finally {
		await act(async () => root.unmount());
		app.dispose();
		history.destroy();
	}
});

const WARMUP_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'pointermove'] as const;

interface WarmupHarness {
	readonly app: ReturnType<typeof createSignedInApp>;
	readonly schedule: ReturnType<typeof vi.fn<(callback: IdleRequestCallback) => number>>;
	readonly cancel: ReturnType<typeof vi.fn<(id: number) => void>>;
	readonly admission: ReturnType<typeof vi.fn<(input: string) => Promise<Response>>>;
	readonly windowAdd: ReturnType<typeof vi.spyOn>;
	readonly windowRemove: ReturnType<typeof vi.spyOn>;
	readonly documentAdd: ReturnType<typeof vi.spyOn>;
	readonly documentRemove: ReturnType<typeof vi.spyOn>;
	readonly getIdleCallback: () => IdleRequestCallback | undefined;
	readonly expectWarmupListenersRemoved: () => void;
	readonly expectVisibilityListenerRemoved: () => void;
	readonly cleanup: () => Promise<void>;
}

async function mountWarmupHarness(
	fetchImpl?: (input: string) => Promise<Response>,
): Promise<WarmupHarness> {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	let idleCallback: IdleRequestCallback | undefined;
	const schedule = vi.fn<(callback: IdleRequestCallback) => number>((callback) => {
		idleCallback = callback;
		return 37;
	});
	const cancel = vi.fn<(id: number) => void>();
	vi.stubGlobal('requestIdleCallback', schedule);
	vi.stubGlobal('cancelIdleCallback', cancel);
	vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
	const admission = vi.fn<(input: string) => Promise<Response>>(
		fetchImpl ?? (async () => Response.json(initialState)),
	);
	vi.stubGlobal('fetch', admission);
	const windowAdd = vi.spyOn(window, 'addEventListener');
	const windowRemove = vi.spyOn(window, 'removeEventListener');
	const documentAdd = vi.spyOn(document, 'addEventListener');
	const documentRemove = vi.spyOn(document, 'removeEventListener');
	const history = createMemoryHistory({ initialEntries: ['/approvals'] });
	const app = createSignedInApp({ initialState, history });
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	await act(async () => root.render(createElement(RouterProvider, { router: app.router })));
	await vi.waitFor(() => expect(routeProbe.render).toHaveBeenCalled());

	const interactionHandler = windowAdd.mock.calls.find(
		([eventName]) => eventName === 'pointerdown',
	)?.[1];
	const visibilityHandler = documentAdd.mock.calls.find(
		([eventName]) => eventName === 'visibilitychange',
	)?.[1];
	expect(interactionHandler).toBeTypeOf('function');
	expect(visibilityHandler).toBeTypeOf('function');
	for (const eventName of WARMUP_EVENTS) {
		expect(windowAdd).toHaveBeenCalledWith(eventName, interactionHandler, {
			capture: true,
			passive: true,
		});
	}

	return {
		app,
		schedule,
		cancel,
		admission,
		windowAdd,
		windowRemove,
		documentAdd,
		documentRemove,
		getIdleCallback: () => idleCallback,
		expectWarmupListenersRemoved: () => {
			for (const eventName of WARMUP_EVENTS) {
				expect(windowRemove).toHaveBeenCalledWith(eventName, interactionHandler, {
					capture: true,
				});
			}
		},
		expectVisibilityListenerRemoved: () => {
			expect(documentRemove).toHaveBeenCalledWith('visibilitychange', visibilityHandler);
		},
		cleanup: async () => {
			await act(async () => root.unmount());
			app.dispose();
			history.destroy();
		},
	};
}

it('does not schedule idle warm-up before user interaction even when navigator.userActivation.hasBeenActive is true and removes all listeners on dispose', async () => {
	const previousUserActivation = Object.getOwnPropertyDescriptor(navigator, 'userActivation');
	Object.defineProperty(navigator, 'userActivation', {
		configurable: true,
		value: { isActive: true, hasBeenActive: true },
	});
	const harness = await mountWarmupHarness();
	try {
		await vi.dynamicImportSettled();
		expect(harness.schedule).not.toHaveBeenCalled();
		expect(routeProbe.organizationAdmin).not.toHaveBeenCalled();
		expect(harness.admission).not.toHaveBeenCalled();
	} finally {
		await harness.cleanup();
		if (previousUserActivation) {
			Object.defineProperty(navigator, 'userActivation', previousUserActivation);
		} else {
			Reflect.deleteProperty(navigator, 'userActivation');
		}
	}
	harness.expectWarmupListenersRemoved();
	harness.expectVisibilityListenerRemoved();
});

it('removes all interaction listeners on visibility loss before any interaction occurred', async () => {
	const harness = await mountWarmupHarness();
	try {
		expect(harness.schedule).not.toHaveBeenCalled();
		document.dispatchEvent(new Event('visibilitychange'));
		harness.expectWarmupListenersRemoved();
		harness.expectVisibilityListenerRemoved();
		window.dispatchEvent(new Event('pointerdown'));
		expect(harness.schedule).not.toHaveBeenCalled();
		expect(harness.cancel).not.toHaveBeenCalled();
		expect(routeProbe.organizationAdmin).not.toHaveBeenCalled();
		expect(harness.admission).not.toHaveBeenCalled();
	} finally {
		await harness.cleanup();
	}
});

it.each(WARMUP_EVENTS)(
	'arms one idle warm-up on %s, removes all interaction listeners, and cancels on visibility loss without route admission',
	async (eventName) => {
		const harness = await mountWarmupHarness();
		try {
			expect(harness.schedule).not.toHaveBeenCalled();
			window.dispatchEvent(new Event(eventName));
			expect(harness.schedule).toHaveBeenCalledOnce();
			harness.expectWarmupListenersRemoved();
			window.dispatchEvent(new Event('keydown'));
			expect(harness.schedule).toHaveBeenCalledOnce();
			document.dispatchEvent(new Event('visibilitychange'));
			expect(harness.cancel).toHaveBeenCalledExactlyOnceWith(37);
			harness.expectVisibilityListenerRemoved();
			expect(routeProbe.organizationAdmin).not.toHaveBeenCalled();
			expect(harness.admission).not.toHaveBeenCalled();
		} finally {
			await harness.cleanup();
		}
	},
);

it('cancels pending interaction listeners and a scheduled idle warm-up on navigation', async () => {
	const peopleResponse = (): Response =>
		Response.json({
			...initialState,
			navigation: { ...initialState.navigation, page: '/people' },
		});
	const beforeInteraction = await mountWarmupHarness(async (input) =>
		new URL(input, location.origin).pathname === '/api/auth/organization/people-list'
			? Response.json({ kind: 'unavailable' })
			: peopleResponse(),
	);
	try {
		await act(async () => beforeInteraction.app.router.navigate({ to: '/people' }));
		beforeInteraction.expectWarmupListenersRemoved();
		beforeInteraction.expectVisibilityListenerRemoved();
		window.dispatchEvent(new Event('pointerdown'));
		expect(beforeInteraction.schedule).not.toHaveBeenCalled();
		expect(routeProbe.organizationAdmin).not.toHaveBeenCalled();
	} finally {
		await beforeInteraction.cleanup();
	}

	const afterInteraction = await mountWarmupHarness(async (input) =>
		new URL(input, location.origin).pathname === '/api/auth/organization/people-list'
			? Response.json({ kind: 'unavailable' })
			: peopleResponse(),
	);
	try {
		window.dispatchEvent(new Event('pointerdown'));
		expect(afterInteraction.schedule).toHaveBeenCalledOnce();
		await act(async () => afterInteraction.app.router.navigate({ to: '/people' }));
		expect(afterInteraction.cancel).toHaveBeenCalledExactlyOnceWith(37);
		afterInteraction.expectVisibilityListenerRemoved();
		expect(routeProbe.organizationAdmin).not.toHaveBeenCalled();
	} finally {
		await afterInteraction.cleanup();
	}
});

it('skips organization-admin preload when idle deadline has no time remaining or queries are fetching', async () => {
	const zeroTime = await mountWarmupHarness();
	try {
		window.dispatchEvent(new Event('pointerdown'));
		zeroTime.getIdleCallback()?.({ didTimeout: false, timeRemaining: () => 0 });
		await vi.dynamicImportSettled();
		expect(zeroTime.cancel).toHaveBeenCalledExactlyOnceWith(37);
		expect(routeProbe.organizationAdmin).not.toHaveBeenCalled();
	} finally {
		await zeroTime.cleanup();
	}

	const fetching = await mountWarmupHarness();
	const pendingQuery = Promise.withResolvers<string>();
	try {
		void fetching.app.queryClient.fetchQuery({
			queryKey: ['pending-cold-read'],
			queryFn: () => pendingQuery.promise,
		});
		expect(fetching.app.queryClient.isFetching()).toBe(1);
		window.dispatchEvent(new Event('pointerdown'));
		fetching.getIdleCallback()?.({ didTimeout: false, timeRemaining: () => 50 });
		await vi.dynamicImportSettled();
		expect(fetching.cancel).toHaveBeenCalledExactlyOnceWith(37);
		expect(routeProbe.organizationAdmin).not.toHaveBeenCalled();
	} finally {
		pendingQuery.resolve('done');
		await fetching.cleanup();
	}
});

it('preloads organization-admin once after user interaction and idle deadline without route admission', async () => {
	const harness = await mountWarmupHarness();
	try {
		expect(harness.schedule).not.toHaveBeenCalled();
		expect(routeProbe.organizationAdmin).not.toHaveBeenCalled();
		window.dispatchEvent(new Event('pointerdown'));
		expect(harness.schedule).toHaveBeenCalledOnce();
		harness.expectWarmupListenersRemoved();
		const idleCallback = harness.getIdleCallback();
		expect(idleCallback).toBeDefined();
		idleCallback?.({ didTimeout: false, timeRemaining: () => 50 });
		await vi.dynamicImportSettled();
		await vi.waitFor(() => expect(routeProbe.organizationAdmin).toHaveBeenCalledOnce());
		expect(harness.cancel).toHaveBeenCalledExactlyOnceWith(37);
		harness.expectVisibilityListenerRemoved();
		expect(routeProbe.boards).not.toHaveBeenCalled();
		expect(routeProbe.editor).not.toHaveBeenCalled();
		expect(harness.admission).not.toHaveBeenCalled();
	} finally {
		await harness.cleanup();
	}
});

it('warms Boards on navigation intent and the editor only on reply intent without preauthorizing a refused visit', async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	const central = observeRouteCalls();
	const admission = vi.fn(async () => Response.json({ kind: 'refused' }, { status: 403 }));
	const peopleRead = vi.fn(async () => Response.json({ kind: 'unavailable' }));
	vi.stubGlobal('fetch', async (input: string) =>
		new URL(input, location.origin).pathname === '/api/auth/organization/people-list'
			? peopleRead()
			: admission(),
	);
	const history = createMemoryHistory({ initialEntries: ['/people'] });
	const app = createSignedInApp({
		initialState: routeState('/people', '/people'),
		history,
	});
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		await act(async () => root.render(createElement(RouterProvider, { router: app.router })));
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const badgeCalls = central.sent.slice();
		expect(badgeCalls.length).toBeGreaterThan(0);
		vi.mocked(signedInPersonLink.openPersonLink).mockClear();
		const link = document.querySelector<HTMLAnchorElement>('[data-sb-rail-item="workspaces"]');
		if (!link) throw new Error('Missing Workspaces navigation');
		const beforeHover = peopleRead.mock.calls.length;
		expect(routeProbe.boards).not.toHaveBeenCalled();
		expect(routeProbe.editor).not.toHaveBeenCalled();
		await act(async () => {
			link.dispatchEvent(new Event('pointerover', { bubbles: true }));
			await vi.dynamicImportSettled();
		});
		await vi.waitFor(
			() => {
				expect(routeProbe.boards).toHaveBeenCalledOnce();
				expect(routeProbe.editor).not.toHaveBeenCalled();
			},
			{ timeout: 5_000 },
		);

		expect(signedInPersonLink.openPersonLink).not.toHaveBeenCalled();
		expect(central.sent).toEqual(badgeCalls);
		const reply = document.querySelector<HTMLButtonElement>('#open-board-draft');
		if (!reply) throw new Error('Missing draft trigger');
		await act(async () => {
			reply.dispatchEvent(new Event('pointerover', { bubbles: true }));
			await vi.dynamicImportSettled();
		});
		await vi.dynamicImportSettled();
		await vi.waitFor(() => expect(routeProbe.editor).toHaveBeenCalledOnce());
		await routeProbe.editor.mock.calls[0]?.[0];
		await act(async () => {
			flushSync(() => reply.click());
			const editor = document.querySelector(
				'[data-slot="markdown-composer-editor"] [role="textbox"]',
			);
			expect(editor?.querySelector('strong')?.textContent).toBe('Warm');
			expect(document.activeElement).toBe(editor);
			expect(
				document.querySelector('[data-sb-compose-loading],[data-slot="markdown-composer-loading"]'),
			).toBeNull();
			document.querySelector<HTMLButtonElement>('[aria-label="Discard draft"]')?.click();
		});
		expect(history.location.pathname).toBe('/people');
		expect(peopleRead.mock.calls).toHaveLength(beforeHover);
		expect(admission).not.toHaveBeenCalled();
		await act(async () => app.router.navigate({ to: '/organization-admin' }));
		expect(admission).toHaveBeenCalledOnce();
		expect(app.router.state.matches.at(-1)?.loaderData).toEqual({ kind: 'refused' });
		expect(document.querySelector('[data-sb-view="boards-inbox"]')).toBeNull();
	} finally {
		await act(async () => root.unmount());
		app.dispose();
		history.destroy();
	}
});

const approvalId = '019f0000-0000-7000-8000-0000000000a2';
function observeRouteCalls(): ScriptedCentral {
	const central = scriptedCentral({
		reply: ({ call }) => {
			switch (call) {
				case 'listPersonApprovals':
					return { kind: 'answer', body: { kind: 'page', items: [], next: null } };
				case 'personSessionApproval':
					return { kind: 'answer', body: { result: 'page', approvals: [], next: null } };
				case 'mcpPerson':
					return { kind: 'answer', body: { result: 'approvals', approvals: [], next: null } };
				case 'readPersonApproval':
					return { kind: 'answer', body: { kind: 'notVisible' } };
				case 'listOrganizationWorkspaces':
					return { kind: 'answer', body: { workspaces: [], next: null } };
				case 'listOrganizationMachines':
					return { kind: 'answer', body: { machines: [], next: null } };
				default:
					throw new Error('Unexpected call ' + call);
			}
		},
	});
	vi.spyOn(signedInPersonLink, 'openPersonLink').mockImplementation(central.ports.openPersonLink);
	return central;
}
function routeState(href: string, page: SignedInAppState['navigation']['page']): SignedInAppState {
	const activeOrganization = { ...organization, organizationId };
	return signedInAppStateSchema.parse({
		...initialState,
		centralWebSocketOrigin: 'wss://central.example.invalid',
		navigation: {
			...initialState.navigation,
			page,
			activeOrganization,
			choices: [activeOrganization],
			...(href.startsWith('/approvals/') ? { focusedApprovalId: approvalId } : {}),
		},
		...(page === '/organization-admin'
			? { initialRouteContext: { kind: 'organization-admin', operationId: organizationId } }
			: {}),
	});
}

// Keep the shell and page unmounted so only the committed route can start a read.
for (const entry of ['cold', 'loader'] as const) {
	it.each([
		[
			'/approvals',
			'/approvals',
			[
				'listPersonApprovals',
				'personSessionApproval',
				'mcpPerson',
				'listOrganizationMachines',
				'listOrganizationWorkspaces',
			],
		],
		['/approvals/' + approvalId, '/approvals', ['readPersonApproval']],
		['/machines', '/machines', ['listOrganizationMachines', 'listOrganizationWorkspaces']],
		['/organization-admin', '/organization-admin', ['listOrganizationWorkspaces']],
		['/organization-admin?tab=manage', '/organization-admin', []],
		['/organization-admin?tab=signing-keys', '/organization-admin', []],
		['/organization-admin?createWorkspace=1', '/organization-admin', []],
		['/people', '/people', []],
	] as const)(
		entry + ' prefetches only the admitted reads for %s',
		async (href, page, expected) => {
			const state = routeState(href, page);
			const central = observeRouteCalls();
			vi.stubGlobal('fetch', async (input: string) =>
				new URL(input, location.origin).pathname === '/api/auth/organization/people-list'
					? Response.json({ kind: 'unavailable' })
					: Response.json(state),
			);
			const history = createMemoryHistory({ initialEntries: [href] });
			const app = createSignedInApp({
				history,
				...(entry === 'cold' ? { initialState: state } : {}),
			});
			try {
				if (entry === 'loader') {
					await app.router.load();
					expect(app.router.state.matches.at(-1)?.loaderData).toMatchObject({
						kind: 'signed-in-app',
						navigation: { page },
					});
				}
				await vi.dynamicImportSettled();
				await vi.waitFor(() => expect(app.queryClient.isFetching()).toBe(0));
				expect(central.sent).toHaveLength(expected.length);
				expect(central.sent.map(({ call }) => call)).toEqual(expect.arrayContaining([...expected]));
				if (href.startsWith('/approvals/'))
					expect(central.sent[0]?.body).toMatchObject({ requestId: approvalId });
				const people = app.queryClient
					.getQueryCache()
					.findAll()
					.filter(
						({ queryKey }) =>
							queryKey[0] === 'sign-in' && queryKey[2] === '/api/auth/organization/people-list',
					);
				expect(people.map(({ queryKey }) => queryKey[3])).toEqual(
					page === '/people' ? [{ organizationId, offset: 0 }] : [],
				);
			} finally {
				app.dispose();
				history.destroy();
			}
		},
	);
}

function MountedPage(props: {
	readonly navigation: SignedInAppState['navigation'];
	readonly initialFullBleed: boolean;
}): ReactElement {
	const [fullBleed, setFullBleed] = useState(props.initialFullBleed);
	return createElement(
		LiveSwitchboardShell,
		{ navigation: props.navigation, fullBleed },
		createElement('button', { id: 'mounted-page', onClick: () => setFullBleed(false) }, 'Manage'),
	);
}

it.each([
	['/approvals', '/approvals', true],
	[`/approvals/${approvalId}`, '/approvals', true],
	['/organization-admin', '/organization-admin', true],
	['/organization-admin?tab=boards', '/organization-admin', true],
	['/organization-admin?tab=manage', '/organization-admin', false],
	['/me', '/me', false],
] as const)('keeps the same column width while %s loads and mounts', async (href, page, wide) => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	const state = signedInAppStateSchema.parse({
		...initialState,
		navigation: {
			...initialState.navigation,
			page,
			...(href.startsWith('/approvals/') ? { focusedApprovalId: approvalId } : {}),
		},
		...(page === '/organization-admin'
			? {
					initialRouteContext: {
						kind: 'organization-admin',
						operationId: organization.organizationId,
					},
				}
			: {}),
	});
	// Keep the real route fallback visible even if a previous test warmed the module.
	const ready = Promise.withResolvers<void>();
	const Island = lazy(async () => {
		await ready.promise;
		return { default: MountedPage };
	});
	routeProbe.render.mockImplementation(({ navigation }) =>
		createElement(Island, { navigation, initialFullBleed: wide }),
	);
	const history = createMemoryHistory({ initialEntries: [href] });
	const app = createSignedInApp({ initialState: state, history });
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		await act(async () => root.render(createElement(RouterProvider, { router: app.router })));
		const column = document.querySelector('[data-sb-main-column]');
		if (!column) throw new Error('Missing shell column');
		expect(column.textContent).toContain('Loading page…');
		expect(column.querySelector('#mounted-page')).toBeNull();
		expect(column.classList.contains('max-w-none')).toBe(wide);
		await act(async () => {
			ready.resolve();
			await vi.dynamicImportSettled();
		});
		const mounted = column.querySelector<HTMLButtonElement>('#mounted-page');
		if (!mounted) throw new Error('Missing mounted route');
		expect(column.textContent).not.toContain('Loading page…');
		expect(column.classList.contains('max-w-none')).toBe(wide);
		if (href === '/organization-admin') {
			await act(async () => mounted.click());
			expect(column.classList.contains('max-w-none')).toBe(false);
		}
	} finally {
		ready.resolve();
		await act(async () => root.unmount());
		routeProbe.render.mockReset();
		app.dispose();
		history.destroy();
	}
});
