// @vitest-environment jsdom
import {
	createComposeDraft,
	createComposeDraftStore,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';
import { sharedPortalApproval } from '#sign-in-core/person-link/mcp-tool-approval-test-fixtures';

import { createStaleBundleRecovery } from './bundle-recovery/stale-bundle-recovery';
import { standInCentral, organizationId, personId, card } from './live-approvals-test-harness';
import { LiveApprovalsView } from './live-approvals-view';
import { LiveSwitchboardShell } from './live-switchboard-shell';
import { createSignedInQueryClient } from './person-link-query-factories';
import { createSignedInSession, SessionContext } from './signed-in-session';

const choice = { organizationId, organizationName: 'Research', role: 'owner' };
const navigation = signedInNavigationStateSchema.parse({
	page: '/approvals',
	personId,
	activeOrganization: choice,
	choices: [choice],
	destinations: ['/approvals', '/me'],
	showOrganizationAdmin: true,
});
let root: Root;
beforeEach(() => {
	root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
	root.unmount();
	document.body.replaceChildren();
	localStorage.clear();
	vi.doUnmock('./agent-surface/agent-surface-sign-out');
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function recoverySession(central: ReturnType<typeof standInCentral>): {
	session: ReturnType<typeof createSignedInSession>;
	report: ReturnType<typeof vi.spyOn>;
} {
	const bundleRecovery = createStaleBundleRecovery({
		currentVersion: 'old',
		fetchVersion: async () => 'new',
		reload: vi.fn(),
	});
	const report = vi.spyOn(bundleRecovery, 'reportChunkLoadFailure');
	const session = createSignedInSession({
		navigation,
		bundleRecovery,
		ports: central.ports,
		queryClient: createSignedInQueryClient(),
		replaceDocument: vi.fn(),
		pathname: () => '/approvals',
	});
	return { session, report };
}

it('clears only the departing account before standalone sign-out navigation', async () => {
	const keys = ['compose-draft', 'compose-recipient', 'agent-surface'].map(
		(kind) => 'switchboard:' + kind + ':v1:' + personId + ':' + organizationId,
	);
	const other = keys.map((key) => key.replace(personId, 'other'));
	for (const key of [...keys, ...other]) localStorage.setItem(key, 'private');
	const request = vi.fn(async () => ({ type: 'opaqueredirect' }));
	vi.stubGlobal('fetch', request);
	vi.doMock('./agent-surface/agent-surface-sign-out', () => {
		throw new Error('late cleanup import');
	});
	const replace = vi.fn(() => keys.map((key) => localStorage.getItem(key)));
	root.render(createElement(LiveSwitchboardShell, { navigation }));
	const menu = await vi.waitFor(() => {
		const node = document.querySelector<HTMLButtonElement>('[aria-label="Account menu"]');
		if (!node) throw new Error('no menu');
		return node;
	});
	menu.click();
	const signOut = await vi.waitFor(() => {
		const node = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
			(item) => item.textContent === 'Sign out',
		);
		if (!node) throw new Error('no sign out');
		return node;
	});
	vi.stubGlobal('location', { replace });
	signOut.click();
	await vi.waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith('/sign-in'));
	expect(request).toHaveBeenCalledExactlyOnceWith(
		'/api/auth/switchboard/sign-out',
		expect.objectContaining({ method: 'POST' }),
	);
	expect(replace).toHaveReturnedWith([null, null, null]);
	for (const key of keys) expect(localStorage.getItem(key)).toBeNull();
	for (const key of other) expect(localStorage.getItem(key)).toBe('private');
});

it('reports a missing compose sender and retains the unsent draft', async () => {
	vi.doMock('#sign-in-core/pages/islands/person-link-compose-sender', () => {
		throw new Error('missing sender');
	});
	const central = standInCentral({ views: [] });
	const { session, report } = recoverySession(central);
	const drafts = createComposeDraftStore({ personId, organizationId, storage: localStorage });
	drafts.save({
		...createComposeDraft({
			kind: 'directNudge',
			workspaceId: '019f0000-0000-7000-8000-0000000000c2',
			workspaceLabel: 'test',
			machineId: '019f0000-0000-7000-8000-0000000000c3',
			machineLabel: 'test',
			sessionId: 'test-session',
			recipientLabel: 'example',
			sourceThreadId: null,
			sourceThreadLabel: null,
		}),
		markdown: 'keep this message',
	});
	try {
		root.render(
			createElement(
				SessionContext.Provider,
				{ value: session },
				createElement(LiveSwitchboardShell, { navigation, personLink: central.ports }),
			),
		);
		const send = await vi.waitFor(() => {
			const node = Array.from(document.querySelectorAll('button')).find((button) =>
				button.textContent?.includes('Send nudge'),
			);
			if (!node || node.disabled) throw new Error('no send');
			return node;
		});
		send.click();
		await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
		expect(drafts.load()?.markdown).toBe('keep this message');
	} finally {
		session.store.close();
		vi.doUnmock('#sign-in-core/pages/islands/person-link-compose-sender');
	}
});

it('reports a missing Portal reader and keeps approval blocked', async () => {
	vi.doMock('./mcp-tool-arguments-reader', () => {
		throw new Error('missing reader');
	});
	const central = standInCentral({
		views: [],
		portal: (body) =>
			body['operation'] === 'listMcpToolApprovals'
				? {
						kind: 'answer',
						body: { result: 'approvals', approvals: [sharedPortalApproval], next: null },
					}
				: undefined,
	});
	const { session, report } = recoverySession(central);
	try {
		root.render(
			createElement(
				SessionContext.Provider,
				{ value: session },
				createElement(LiveApprovalsView, {
					organizationId,
					organizationName: 'Research',
					personLink: central.ports,
					pendingLogins: [],
					now: () => Date.parse('2026-11-23T12:00:00Z'),
				}),
			),
		);
		await vi.waitFor(() =>
			expect(card(sharedPortalApproval.approvalId)?.textContent).toContain(
				'Full arguments could not be loaded',
			),
		);
		expect(report).toHaveBeenCalledOnce();
	} finally {
		session.store.close();
		vi.doUnmock('./mcp-tool-arguments-reader');
	}
});
