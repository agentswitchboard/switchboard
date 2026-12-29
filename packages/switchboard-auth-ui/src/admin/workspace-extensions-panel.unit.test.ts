// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, it, expect, vi } from 'vitest';

import { WorkspaceExtensionsPanel } from './workspace-extensions-panel';
import {
	type WorkspaceExtensionBundleView,
	type WorkspaceHarnessUsageSummary,
} from './workspace-harnesses-schema';
import { WorkspaceUsageCreditsSummary } from './workspace-usage-credits-summary';
import { WorkspacesPanel } from './workspaces-panel';

afterEach(cleanup);
const projection = {
	machineId: 'first',
	machineLabel: 'Studio',
	state: 'drifted',
	revision: 3,
	observedDigest: 'previous',
	lastErrorCode: 'dispatch_failed',
} as const;
const skill = { name: 'Review', description: 'Read the changes' };
const bundle: WorkspaceExtensionBundleView = {
	workspaceId: 'lab',
	workspaceName: 'Lab',
	revision: 4,
	sha512Digest: 'a'.repeat(128),
	skills: [skill],
	projections: [
		projection,
		{
			...projection,
			machineId: 'other',
			machineLabel: 'Shared',
			state: 'failed',
			lastErrorCode: 'profile_sync_failed',
		},
		{
			...projection,
			machineId: 'busy',
			machineLabel: 'Laptop',
			state: 'syncing',
			lastErrorCode: null,
		},
	],
};
const summary: WorkspaceHarnessUsageSummary = {
	workspaceId: 'lab',
	totalProfiles: 4,
	resetTimesMs: [90042],
	floorProtectedProfiles: 2,
	usableProfiles: 2,
	blockedProfiles: 2,
	creditsBlockedProfiles: 1,
	harnesses: [
		{ harness: 'codex', totalCount: 2, usableCount: 2, creditsBlockedCount: 0 },
		{ harness: 'claude', totalCount: 2, usableCount: 0, creditsBlockedCount: 1 },
	],
};
it('keeps machine-owner sync available without editing inside the workspace panel', (): void => {
	const onSyncMachine = vi.fn();
	const onOpenMachines = vi.fn();
	const extensionsBundle = {
		ownedMachineIds: ['first', 'busy'],
		bundle,
		onSyncMachine,
	};
	render(
		createElement(WorkspacesPanel, {
			workspaces: [],
			audit: [],
			extensionsBundle,
			harnessUsageSummary: {
				nowMs: 42,
				machinesHref: '/machines',
				onOpenMachines,
				view: { kind: 'ready', summary },
			},
		}),
	);
	for (const label of [
		'Codex 2/2',
		'Claude Code 0/2 · credits turned off',
		'Usable 2',
		'Earliest reset · 2m',
		'With a weekly reserve · 2',
		'Blocked 2',
		'Credits turned off 1',
		'Workspace extensions',
		'Read-only sync status for workspace extensions on your Macs.',
		'Version 4',
		'Review',
		'Read the changes',
	])
		expect(screen.getByText(label)).toBeTruthy();
	fireEvent.click(screen.getByRole('link', { name: 'Manage on Machines' }));
	expect(onOpenMachines).toHaveBeenCalledTimes(1);
	const cards = screen.getByRole('list', { name: 'Extension sync status' });
	const table = screen.getByRole('table', { name: 'Extension sync status' });
	expect(within(table).getByRole('columnheader', { name: 'Status' })).toBeTruthy();
	expect(within(table).getByRole('columnheader', { name: 'Version' })).toBeTruthy();
	expect(within(cards).getAllByText('Version 3')).toHaveLength(3);
	expect(cards.hasAttribute('data-extensions-projections-phone')).toBe(true);
	for (const card of within(cards).getAllByRole('listitem'))
		expect(within(card).getByText('Status')).toBeTruthy();
	for (const region of [cards, table]) {
		for (const text of [
			'Needs sync',
			'Copy failed',
			'Copying',
			'The skills could not be copied to this Mac. Try syncing again.',
			'Switchboard could not reach this Mac. Sync again when it is online.',
		])
			expect(within(region).getByText(text)).toBeTruthy();
		const details = within(region).getByText('profile_sync_failed').closest('details');
		expect(details?.open).toBe(false);
		expect(details?.querySelector('summary')?.textContent).toBe('Technical details');
		expect(
			within(region)
				.getAllByRole('button', { name: 'Sync to Mac' })
				.map((button) => button.matches(':disabled')),
		).toEqual([false, true, true]);
	}
	expect(screen.getByTitle('a'.repeat(128)).textContent?.length).toBeLessThan(128);
	expect(screen.queryByRole('button', { name: 'Update skills bundle' })).toBeNull();
	expect(document.querySelector('textarea')).toBeNull();
	expect(screen.queryByText('SKILL.md')).toBeNull();
	expect(screen.queryByRole('button', { name: 'Save skills bundle' })).toBeNull();
	for (const name of ['Shared', 'Laptop', 'Studio']) {
		const row = screen.getByRole('row', { name: new RegExp(name, 'u') });
		const action = within(row).getByRole('button', { name: 'Sync to Mac' });
		expect(action.matches(':disabled')).toBe(name !== 'Studio');
		fireEvent.click(action);
	}
	expect(onSyncMachine).toHaveBeenCalledExactlyOnceWith('first', null);
});
it('shows an empty list and disables sync without a callback', (): void => {
	const { rerender } = render(
		createElement(WorkspaceExtensionsPanel, {
			bundle: { ...bundle, skills: [] },
			ownedMachineIds: [],
		}),
	);
	expect(screen.getByText('No workspace extensions synced yet.')).toBeTruthy();
	rerender(
		createElement(WorkspaceExtensionsPanel, {
			bundle,
			ownedMachineIds: ['first'],
		}),
	);
	expect(screen.queryByRole('button', { name: 'Update skills bundle' })).toBeNull();
	for (const button of screen.getAllByRole('button', { name: 'Sync to Mac' }))
		expect(button.matches(':disabled')).toBe(true);
});
it('explains unknown copy errors and keeps the code in closed details', (): void => {
	render(
		createElement(WorkspaceExtensionsPanel, {
			bundle: {
				...bundle,
				projections: [{ ...projection, state: 'failed', lastErrorCode: 'future_failure' }],
			},
			ownedMachineIds: [],
		}),
	);
	for (const role of ['table', 'list']) {
		const region = within(screen.getByRole(role, { name: 'Extension sync status' }));
		expect(
			region.getByText('Something went wrong with this copy. Try syncing again.'),
		).toBeTruthy();
		expect(region.getByText('future_failure').closest('details')?.open).toBe(false);
	}
});

it('omits an unknown reset unless an account is blocked and shows a known countdown', (): void => {
	const unknown = { ...summary, resetTimesMs: [] };
	const { rerender } = render(
		createElement(WorkspaceUsageCreditsSummary, {
			view: {
				kind: 'ready',
				summary: { ...unknown, blockedProfiles: 0, creditsBlockedProfiles: 0, usableProfiles: 4 },
			},
		}),
	);
	expect(screen.queryByText(/reset/iu)).toBeNull();
	rerender(
		createElement(WorkspaceUsageCreditsSummary, { view: { kind: 'ready', summary: unknown } }),
	);
	expect(screen.getByText('Reset time unavailable')).toBeTruthy();
	expect(screen.queryByText(/Earliest reset/u)).toBeNull();
	rerender(
		createElement(WorkspaceUsageCreditsSummary, { nowMs: 42, view: { kind: 'ready', summary } }),
	);
	expect(screen.getByText('Earliest reset · 2m')).toBeTruthy();
});

it('advances to the next future Mac reset without receiving another summary', (): void => {
	const view = {
		kind: 'ready',
		summary: { ...summary, resetTimesMs: [30, 270042, 90042] },
	} as const;
	const { rerender } = render(createElement(WorkspaceUsageCreditsSummary, { view }));
	expect(screen.queryByText(/reset/iu)).toBeNull();
	rerender(createElement(WorkspaceUsageCreditsSummary, { view, nowMs: 42 }));
	expect(screen.getByText('Earliest reset · 2m')).toBeTruthy();
	rerender(createElement(WorkspaceUsageCreditsSummary, { view, nowMs: 90042 }));
	expect(screen.getByText('Earliest reset · 3m')).toBeTruthy();
	rerender(createElement(WorkspaceUsageCreditsSummary, { view, nowMs: 270043 }));
	expect(screen.queryByText(/reset/iu)).toBeNull();
});

it('distinguishes loading, unavailable and known zero profiles', (): void => {
	const { rerender } = render(
		createElement(WorkspaceUsageCreditsSummary, { view: { kind: 'loading' } }),
	);
	expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');
	rerender(
		createElement(WorkspaceUsageCreditsSummary, {
			view: { kind: 'unavailable', message: 'Read failed' },
		}),
	);
	expect(screen.getByRole('alert').textContent).toBe('Read failed');
	expect(screen.queryByText(/No harness accounts/u)).toBeNull();
	rerender(
		createElement(WorkspaceUsageCreditsSummary, {
			view: {
				kind: 'ready',
				summary: {
					...summary,
					totalProfiles: 0,
					usableProfiles: 0,
					blockedProfiles: 0,
					creditsBlockedProfiles: 0,
					harnesses: [],
				},
			},
		}),
	);
	expect(screen.getByText('No harness accounts linked to this workspace yet.')).toBeTruthy();
});

it('clears local copy feedback on blur and keeps the full workspace ID in the callback', (): void => {
	const onCopyWorkspaceId = vi.fn();
	render(
		createElement(WorkspacesPanel, {
			workspaces: [{ id: 'workspace-example', name: 'Lab', description: '', status: 'Active' }],
			audit: [],
			onCopyWorkspaceId,
		}),
	);
	const button = screen.getByRole('button', { name: 'Copy workspace ID workspace-example' });
	fireEvent.click(button);
	expect(onCopyWorkspaceId).toHaveBeenCalledExactlyOnceWith('workspace-example');
	expect(button.querySelector('.lucide-check')).not.toBeNull();
	fireEvent.blur(button);
	expect(button.querySelector('.lucide-copy')).not.toBeNull();
});

it('targets one harness for sync', (): void => {
	const onSyncMachine = vi.fn();
	render(
		createElement(WorkspaceExtensionsPanel, {
			bundle: {
				...bundle,
				projections: [
					{ ...projection, harness: 'codex' },
					{ ...projection, harness: 'grok' },
				],
			},
			onSyncMachine,
			ownedMachineIds: ['first'],
		}),
	);
	fireEvent.click(
		within(screen.getByRole('row', { name: /Grok Build/u })).getByRole('button', {
			name: 'Sync to Mac',
		}),
	);
	expect(onSyncMachine).toHaveBeenCalledExactlyOnceWith('first', 'grok');
});
