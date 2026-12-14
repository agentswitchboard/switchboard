// @vitest-environment jsdom
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, expect, it, vi } from 'vitest';

import { signedInPersonLink } from './live-switchboard-shell';
import { renderOrganizationAdminIsland } from './organization-admin-island';
import {
	scriptedCentral,
	workspaceEntry,
	organizationId,
	firstOperationId,
	overviewDefaultReply,
	type ScriptedCentral,
} from './organization-admin-test-harness';
import { signedInAppStateSchema } from './sign-in-island-state';

// The lazy Manage module captures the ports once. Keep their identities across
// mounts and replace only the scripted responses for each scenario.
const openLink = vi.spyOn(signedInPersonLink, 'openPersonLink');
const nextId = vi.spyOn(signedInPersonLink, 'nextId');
afterAll(() => {
	vi.restoreAllMocks();
});
let mounted: Root | undefined;
afterEach(() => {
	mounted?.unmount();
	mounted = undefined;
	document.body.replaceChildren();
	window.history.replaceState(null, '', '/');
	openLink.mockReset();
	nextId.mockReset();
	vi.unstubAllGlobals();
});

function openWorkspaces(central: ScriptedCentral, search = ''): void {
	window.history.replaceState(null, '', '/organization-admin' + search);
	openLink.mockImplementation(central.ports.openPersonLink);
	nextId.mockImplementation(central.ports.nextId);
	vi.stubGlobal('fetch', vi.fn());
	const activeOrganization = { organizationId, organizationName: 'Example', role: 'member' };
	const state = signedInAppStateSchema.parse({
		kind: 'signed-in-app',
		centralWebSocketOrigin: null,
		navigation: {
			page: '/organization-admin',
			activeOrganization,
			choices: [activeOrganization],
			destinations: ['/me', '/approvals'],
			showOrganizationAdmin: false,
		},
		initialRouteContext: {
			kind: 'organization-admin',
			viewerPersonId: 'viewer',
			operationId: firstOperationId,
		},
	});
	mounted = createRoot(document.body.appendChild(document.createElement('div')));
	mounted.render(renderOrganizationAdminIsland(state));
}

function chooseTab(name: string): void {
	const tab = [...document.querySelectorAll('[role="tab"]')].find(
		(node) => node.textContent === name,
	);
	if (!(tab instanceof HTMLElement)) throw new Error('Missing tab ' + name);
	tab.click();
}

it('keeps a single status for a refused Boards read and hands it to Manage on first open', async () => {
	const central = scriptedCentral({
		reply: () => ({ kind: 'refuse', reason: { kind: 'unknownCall' } }),
	});
	openWorkspaces(central);
	await vi.waitFor(() => {
		expect(document.querySelector('[data-sb-view="boards-inbox"]')).not.toBeNull();
		expect(document.querySelector('#status')?.textContent).toBe('Central refused: unknownCall');
	});
	expect(document.querySelectorAll('#status')).toHaveLength(1);
	expect(document.querySelector('[data-sb-view="workspaces"]')).toBeNull();
	expect(central.sent.map((call) => call.call)).toEqual(['listOrganizationWorkspaces']);
	expect(central.linksOpened()).toBe(1);
	expect(fetch).not.toHaveBeenCalled();
	chooseTab('Manage');
	const panel = await vi.waitFor(() => {
		const node = document.querySelector('[data-sb-view="workspaces"]');
		expect(node?.querySelector('#status')?.textContent).toBe('Central refused: unknownCall');
		return node;
	});
	expect(document.querySelectorAll('#status')).toHaveLength(1);
	chooseTab('Boards & Inbox');
	await vi.waitFor(() =>
		expect(document.querySelector('[data-workspaces-tabs="boards"]')).not.toBeNull(),
	);
	expect(document.querySelector('[data-sb-view="workspaces"]')).toBe(panel);
	expect(document.querySelectorAll('#status')).toHaveLength(1);
});

it('lists every page before Boards reads on the same connection and omits nonmember workspaces', async () => {
	const lastId = '019a3dce-2000-7000-8000-0000000000a3';
	const central = scriptedCentral({
		reply: (sent) => {
			switch (sent.call) {
				case 'listOrganizationWorkspaces':
					return {
						kind: 'answer',
						body:
							sent.body['after'] === null
								? {
										workspaces: [workspaceEntry(firstOperationId, 'Hidden', 'notMember')],
										next: firstOperationId,
									}
								: { workspaces: [workspaceEntry(lastId, 'Visible', 'activeMember')], next: null },
					};
				case 'listWorkspaceThreads':
					return { kind: 'answer', body: { threads: [], next: null } };
				case 'fetchPersonInbox':
					return { kind: 'answer', body: { items: [], next: null } };
				default:
					throw new Error('Unexpected call ' + sent.call);
			}
		},
	});
	openWorkspaces(central);
	await vi.waitFor(() =>
		expect(central.sent.map((call) => call.call)).toEqual([
			'listOrganizationWorkspaces',
			'listOrganizationWorkspaces',
			'listWorkspaceThreads',
			'fetchPersonInbox',
		]),
	);
	expect(central.sent[1]?.body['after']).toBe(firstOperationId);
	expect(central.sent[2]?.body['workspaceId']).toBe(lastId);
	expect(central.linksOpened()).toBe(1);
	expect(central.linksClosed).toEqual([]);
	mounted?.unmount();
	mounted = undefined;
	expect(central.linksClosed).toEqual([1]);
});

it.each(['?tab=manage', '?createWorkspace=Example'])(
	'loads Manage directly for %s without a second directory reader',
	async (search) => {
		const central = scriptedCentral({ reply: overviewDefaultReply });
		openWorkspaces(central, search);
		await vi.waitFor(() => {
			expect(document.querySelector('[data-sb-view="workspaces"]')).not.toBeNull();
			expect(central.sent[0]?.call).toBe('readOrganizationChangeRecords');
			expect(
				central.sent.filter((sent) => sent.call === 'listOrganizationWorkspaces'),
			).toHaveLength(1);
		});
		expect(document.querySelectorAll('#status')).toHaveLength(1);
	},
);
