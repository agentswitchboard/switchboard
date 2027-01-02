// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';

import { signedInPersonLink } from './live-switchboard-shell';
import {
	mergeBoardWorkspaces,
	mergeKnownWorkspaces,
	mergePartialKnownWorkspaces,
} from './live-sync/boards-directory-helpers';
import { renderOrganizationAdminIsland } from './organization-admin-island';
import {
	firstOperationId,
	organizationId,
	scriptedCentral,
} from './organization-admin-test-harness';
import { signInIslandStateSchema, signedInAppStateSchema } from './sign-in-island-state';
import { createSignedInApp } from './signed-in-app-factory';

const first: OrganizationWorkspace = {
	workspaceId: '019a3dce-2000-7000-8000-0000000000a1',
	name: 'Research',
	description: '',
	state: 'active',
};
const second = { ...first, workspaceId: '019a3dce-2000-7000-8000-0000000000a2', name: 'Release' };

it('reuses both workspace arrays when Manage publishes the same directory', (): void => {
	const known = mergeKnownWorkspaces([], [first, second]);
	const boards = mergeBoardWorkspaces(null, [first, second]);
	const repeated = [{ ...first, description: 'Updated' }, { ...second }];

	expect(mergeKnownWorkspaces(known, repeated)).toBe(known);
	expect(mergeBoardWorkspaces(boards, repeated)).toBe(boards);
	expect(mergeBoardWorkspaces(null, [])).toEqual([]);
});

it.each([
	{ change: 'addition', items: [first, second] },
	{ change: 'rename', items: [{ ...first, name: 'Renamed' }] },
	{ change: 'replacement', items: [{ ...first, workspaceId: second.workspaceId }] },
])('publishes new summaries for a workspace $change', ({ items }): void => {
	const known = mergeKnownWorkspaces([], [first]);
	const boards = mergeBoardWorkspaces(null, [first]);
	const nextKnown = mergeKnownWorkspaces(known, items);
	const nextBoards = mergeBoardWorkspaces(boards, items);

	expect(nextKnown).not.toBe(known);
	expect(nextBoards).not.toBe(boards);
	expect(nextKnown).toEqual(items.map(({ workspaceId, name }) => ({ id: workspaceId, name })));
	expect(nextBoards).toEqual(items.map(({ workspaceId, name }) => ({ workspaceId, name })));
});

it('removes an archived workspace from Boards while preserving the known directory', (): void => {
	const known = mergeKnownWorkspaces([], [first, second]);
	const boards = mergeBoardWorkspaces(null, [first, second]);
	const items: readonly OrganizationWorkspace[] = [{ ...first, state: 'archived' }, second];

	expect(mergeKnownWorkspaces(known, items)).toBe(known);
	const active = mergeBoardWorkspaces(boards, items);
	expect(active).not.toBe(boards);
	expect(active).toEqual([{ workspaceId: second.workspaceId, name: 'Release' }]);
});

it('G7: a 200-row partial publish keeps a complete 201-row directory, allowing only renames and hidden removals', () => {
	const items = Array.from({ length: 201 }, (_, index) => ({
		...first,
		workspaceId: `019a3dce-2000-7000-8000-${index.toString(16).padStart(12, '0')}`,
		name: `Workspace ${String(index)}`,
	}));
	const complete = mergeKnownWorkspaces([], items);
	const partial = items.slice(0, 200);
	expect(mergePartialKnownWorkspaces(complete, partial, new Set())).toBe(complete);
	const renamed = partial.map((workspace, index) =>
		index === 0 ? { ...workspace, name: 'Renamed' } : workspace,
	);
	const next = mergePartialKnownWorkspaces(complete, renamed, new Set());
	expect(next).toHaveLength(201);
	expect(next[0]?.name).toBe('Renamed');
	expect(next.at(-1)).toBe(complete.at(-1));
	const removedId = items[0]?.workspaceId;
	if (!removedId) throw new Error('Missing first workspace');
	expect(mergePartialKnownWorkspaces(complete, partial, new Set([removedId]))).toHaveLength(200);
});

it.each(['standalone', 'hosted', 'router'])(
	'redirects the legacy signing tab from %s without loading Workspaces',
	async (mode) => {
		const url = '/organization-admin?tab=signing-keys';
		const authOrigin = 'https://auth.example.invalid';
		const organization = { organizationId, organizationName: 'Research', role: 'owner' } as const;
		const navigation = {
			activeOrganization: organization,
			choices: [organization],
			destinations: ['/me'],
			showOrganizationAdmin: true,
		};
		const context = { kind: 'organization-admin', operationId: firstOperationId } as const;
		const initialState = signedInAppStateSchema.parse({
			kind: 'signed-in-app',
			centralWebSocketOrigin: null,
			navigation: { ...navigation, page: '/organization-admin' },
			initialRouteContext: context,
			...(mode === 'hosted' ? { authOrigin } : {}),
		});
		const central = scriptedCentral({
			reply: () => ({
				kind: 'answer',
				body: { result: 'listed', keys: [], nowMs: 1000, stageIntervalMs: 600000, retireSkewMs: 0 },
			}),
		});
		vi.spyOn(signedInPersonLink, 'openPersonLink').mockImplementation(central.ports.openPersonLink);
		const assign = vi.fn();
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		vi.stubGlobal('scrollTo', vi.fn());
		window.history.replaceState(null, '', url);
		if (mode !== 'router') vi.stubGlobal('location', { search: '?tab=signing-keys', assign });
		const requests: string[] = [];
		vi.stubGlobal('fetch', async (input: string) => {
			requests.push(input);
			return Response.json({
				kind: 'signed-in-app',
				centralWebSocketOrigin: null,
				navigation: { ...navigation, page: '/me' },
			});
		});
		const history = createMemoryHistory({ initialEntries: [url] });
		const app = mode === 'router' ? createSignedInApp({ initialState, history }) : null;
		const root = createRoot(document.body.appendChild(document.createElement('div')));
		try {
			await act(async () =>
				root.render(
					app
						? createElement(RouterProvider, { router: app.router })
						: renderOrganizationAdminIsland(
								mode === 'standalone'
									? signInIslandStateSchema.parse({
											...context,
											organizationId,
											organizationName: 'Research',
											showPeopleLink: false,
										})
									: initialState,
							),
				),
			);
			if (app) {
				await vi.waitFor(() => expect(history.location.href).toBe('/me?tab=signing-keys'));
				expect(requests.filter((input) => input.includes('signed-in-route-context'))).toHaveLength(
					1,
				);
				// The redirect commits before the lazy signing-key panel can send its first read.
				await act(async () => {
					await vi.dynamicImportSettled();
				});
				await vi.waitFor(() =>
					expect(central.sent.map((entry) => entry.call)).toEqual([
						'organizationTicketSigningKeys',
					]),
				);
			} else {
				expect(assign).toHaveBeenCalledExactlyOnceWith(
					(mode === 'hosted' ? authOrigin : '') + '/me?tab=signing-keys',
				);
				expect(central.sent).toEqual([]);
			}
		} finally {
			await act(async () => root.unmount());
			app?.dispose();
			history.destroy();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
			window.history.replaceState(null, '', '/');
			document.body.replaceChildren();
		}
	},
);
