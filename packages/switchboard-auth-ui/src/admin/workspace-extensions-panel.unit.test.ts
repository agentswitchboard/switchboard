// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, it, expect, vi } from 'vitest';

import { WorkspaceExtensionsPanel } from './workspace-extensions-panel';
import {
	workspaceExtensionBundleViewSchema,
	workspaceHarnessUsageSummarySchema,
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
	lastErrorCode: 'revisionChanged',
} as const;
const skill = { name: 'Review', description: 'Read the changes', sha512: 'skill-digest' };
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
			lastErrorCode: 'syncFailed',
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
	earliestResetAtMs: 90042,
	timeUntilEarliestResetMs: 90000,
	floorProtectedProfiles: 2,
	usableProfiles: 2,
	blockedProfiles: 2,
	creditsBlockedProfiles: 1,
	personalProfiles: 3,
	orgCommercialProfiles: 1,
	harnesses: [
		{ harness: 'codex', totalCount: 2, usableCount: 2, creditsBlockedCount: 0 },
		{ harness: 'claude', totalCount: 2, usableCount: 0, creditsBlockedCount: 1 },
	],
};
it('rejects executable and MCP fields at each skills boundary and negative usage', (): void => {
	expect(workspaceExtensionBundleViewSchema.parse(bundle)).toEqual(bundle);
	for (const change of [
		{ mcpServers: [] },
		{ skills: [{ ...skill, command: 'code' }] },
		{ projections: [{ ...projection, mcpServerId: 'unexpected' }] },
		{ revision: -1 },
	])
		expect(workspaceExtensionBundleViewSchema.safeParse({ ...bundle, ...change }).success).toBe(
			false,
		);
	expect(workspaceHarnessUsageSummarySchema.parse(summary)).toEqual(summary);
	expect(
		workspaceHarnessUsageSummarySchema.safeParse({ ...summary, blockedProfiles: -1 }).success,
	).toBe(false);
});
it('keeps machine-owner sync separate from manager edits inside the workspace panel', (): void => {
	const onSyncMachine = vi.fn(),
		onUpdateBundle = vi.fn();
	const onOpenMachines = vi.fn();
	const extensionsBundle = {
		bundle,
		canManageBundle: false,
		ownedMachineIds: ['first', 'busy'],
		onSyncMachine,
		onUpdateBundle,
	};
	render(
		createElement(WorkspacesPanel, {
			workspaces: [],
			audit: [],
			extensionsBundle,
			harnessUsageSummary: {
				machinesHref: '/machines',
				onOpenMachines,
				view: { kind: 'ready', summary },
			},
		}),
	);
	for (const label of [
		'Codex 2/2',
		'Claude Code 0/2 · credits blocked',
		'Usable 2',
		'Earliest reset · 2m',
		'Floor protected · 2',
		'Blocked 2',
		'Credits blocked 1',
		'Personal 3',
		'Org commercial 1',
		'Workspace skills bundle',
		'Workspace Manager role with passkey step-up required to edit skills.',
		'Non-executable skills only. Workspace MCP servers remain managed under Workspace MCP attachments.',
		'Rev 4',
		'Review',
		'Read the changes',
	])
		expect(screen.getByText(label)).toBeTruthy();
	fireEvent.click(screen.getByRole('link', { name: 'Manage on Machines' }));
	expect(onOpenMachines).toHaveBeenCalledTimes(1);
	for (const region of [
		screen.getByRole('list', { name: 'Skills projections' }),
		screen.getByRole('table', { name: 'Skills projections' }),
	]) {
		for (const text of ['Drifted', 'Failed', 'Syncing', 'syncFailed'])
			expect(within(region).getByText(text)).toBeTruthy();
		expect(
			within(region)
				.getAllByRole('button', { name: 'Sync to Mac' })
				.map((button) => button.matches(':disabled')),
		).toEqual([false, true, true]);
	}
	expect(screen.getByTitle('a'.repeat(128)).textContent?.length).toBeLessThan(128);
	expect(screen.queryByRole('button', { name: 'Update skills bundle' })).toBeNull();
	for (const name of ['Shared', 'Laptop', 'Studio']) {
		const row = screen.getByRole('row', { name: new RegExp(name, 'u') });
		const action = within(row).getByRole('button', { name: 'Sync to Mac' });
		expect(action.matches(':disabled')).toBe(name !== 'Studio');
		fireEvent.click(action);
	}
	expect(onSyncMachine).toHaveBeenCalledExactlyOnceWith('first', null);
	expect(onUpdateBundle).not.toHaveBeenCalled();
});
it('permits manager editing without machine ownership and requires callbacks', (): void => {
	const onUpdateBundle = vi.fn();
	const { rerender } = render(
		createElement(WorkspaceExtensionsPanel, {
			bundle: { ...bundle, skills: [] },
			canManageBundle: true,
			ownedMachineIds: [],
			onUpdateBundle,
		}),
	);
	expect(screen.getByText('No skills attached to this workspace bundle yet.')).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Update skills bundle' }));
	expect(onUpdateBundle).toHaveBeenCalledExactlyOnceWith('lab');
	rerender(
		createElement(WorkspaceExtensionsPanel, {
			bundle,
			canManageBundle: true,
			ownedMachineIds: ['first'],
		}),
	);
	expect(screen.queryByRole('button', { name: 'Update skills bundle' })).toBeNull();
	for (const button of screen.getAllByRole('button', { name: 'Sync to Mac' }))
		expect(button.matches(':disabled')).toBe(true);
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
					personalProfiles: 0,
					orgCommercialProfiles: 0,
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

it('targets one harness and preserves the other files when saving a skill', (): void => {
	const onSaveBundle = vi.fn(),
		onSyncMachine = vi.fn();
	const extra = { path: 'guide.txt', content: 'Keep' };
	render(
		createElement(WorkspaceExtensionsPanel, {
			bundle: {
				...bundle,
				projections: [
					{ ...projection, harness: 'codex' },
					{ ...projection, harness: 'grok' },
				],
			},
			editableSkills: [
				{ name: 'review', relativeFiles: [{ path: 'SKILL.md', content: 'Before' }, extra] },
			],
			onSaveBundle,
			onSyncMachine,
			ownedMachineIds: ['first'],
			canManageBundle: true,
		}),
	);
	fireEvent.click(
		within(screen.getByRole('row', { name: /Grok Build/u })).getByRole('button', {
			name: 'Sync to Mac',
		}),
	);
	expect(onSyncMachine).toHaveBeenCalledExactlyOnceWith('first', 'grok');
	fireEvent.click(screen.getByRole('button', { name: 'Update skills bundle' }));
	fireEvent.change(screen.getByLabelText('SKILL.md'), { target: { value: 'After' } });
	fireEvent.click(screen.getByText('Add skill'));
	fireEvent.click(screen.getAllByText('Remove skill')[1] ?? screen.getByText('missing'));
	fireEvent.click(screen.getByText('Save skills bundle'));
	expect(onSaveBundle).toHaveBeenCalledExactlyOnceWith({
		workspaceId: 'lab',
		expectedRevision: 4,
		skills: [{ name: 'review', relativeFiles: [{ path: 'SKILL.md', content: 'After' }, extra] }],
	});
});

it.each([
	['bad name', 'Guide', 'Skill names'],
	['bad..name', 'Guide', 'Skill names'],
	['bad.', 'Guide', 'Skill names'],
	['review', '  #!/bin/sh', 'shebang'],
	['review', 'bad\0content', 'null character'],
	['review', '[Guide](https://example.invalid/?access_token=sample)', 'credentials'],
	['review', 'https://example:sample@example.invalid/docs', 'credentials'],
] as const)('keeps invalid skill drafts off the link %#', (name, content, message): void => {
	const onSaveBundle = vi.fn();
	render(
		createElement(WorkspaceExtensionsPanel, {
			bundle: { ...bundle, skills: [] },
			canManageBundle: true,
			ownedMachineIds: [],
			onSaveBundle,
		}),
	);
	fireEvent.click(screen.getByText('Update skills bundle'));
	fireEvent.click(screen.getByText('Add skill'));
	fireEvent.change(screen.getByLabelText('Skill name'), { target: { value: name } });
	fireEvent.change(screen.getByLabelText('SKILL.md'), { target: { value: content } });
	fireEvent.click(screen.getByText('Save skills bundle'));
	expect(onSaveBundle).not.toHaveBeenCalled();
	expect(screen.getByRole('alert').textContent).toContain(message);
});
