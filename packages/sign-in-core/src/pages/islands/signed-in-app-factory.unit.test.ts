// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { useComposeNudge } from './live-compose-nudge';
import { signedInAppStateSchema } from './sign-in-island-state';
import { createSignedInApp } from './signed-in-app-factory';

const routeProbe = vi.hoisted(() => ({
	loaded: vi.fn(),
	boards: vi.fn(),
	editor: vi.fn<(ready: Promise<void>) => void>(),
	render: vi.fn(() => null),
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
function ReplyButton(): ReactElement {
	const composer = useComposeNudge();
	return createElement(
		'button',
		{
			id: 'open-board-draft',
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
	vi.stubGlobal('fetch', async (input: string): Promise<Response> =>
		new URL(input, location.origin).searchParams.get('route') === '/people'
			? Response.json(people)
			: fetchApprovals(),
	);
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
			await vi.waitFor(() => expect(queries).toHaveBeenCalledTimes(1));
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

it('warms Boards and the editor on navigation intent without preauthorizing a refused visit', async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	const admission = vi.fn(async () => Response.json({ kind: 'refused' }, { status: 403 }));
	vi.stubGlobal('fetch', admission);
	const history = createMemoryHistory({ initialEntries: ['/people'] });
	const app = createSignedInApp({
		initialState: { ...initialState, navigation: { ...initialState.navigation, page: '/people' } },
		history,
	});
	const root = createRoot(document.body.appendChild(document.createElement('div')));
	try {
		await act(async () => root.render(createElement(RouterProvider, { router: app.router })));
		await vi.dynamicImportSettled();
		const link = document.querySelector<HTMLAnchorElement>('[data-sb-rail-item="workspaces"]');
		if (!link) throw new Error('Missing Workspaces navigation');
		expect(routeProbe.boards).not.toHaveBeenCalled();
		expect(routeProbe.editor).not.toHaveBeenCalled();
		await act(async () => {
			link.dispatchEvent(new Event('pointerover', { bubbles: true }));
			await vi.dynamicImportSettled();
		});
		expect(routeProbe.boards).toHaveBeenCalledOnce();
		expect(routeProbe.editor).toHaveBeenCalledOnce();
		await routeProbe.editor.mock.calls[0]?.[0];
		const reply = document.querySelector<HTMLButtonElement>('#open-board-draft');
		if (!reply) throw new Error('Missing draft trigger');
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
