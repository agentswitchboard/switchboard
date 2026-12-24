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
		'Workspace skills bundle',
		'Workspace Manager role with passkey step-up required to edit skills.',
		'Syncs workspace skills (including executable helper scripts) to your Macs. Workspace MCP servers remain managed under Workspace MCP attachments.',
		'Version 4',
		'Review',
		'Read the changes',
	])
		expect(screen.getByText(label)).toBeTruthy();
	fireEvent.click(screen.getByRole('link', { name: 'Manage on Machines' }));
	expect(onOpenMachines).toHaveBeenCalledTimes(1);
	const cards = screen.getByRole('list', { name: 'Skill copies' });
	const table = screen.getByRole('table', { name: 'Skill copies' });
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
it('explains unknown copy errors and keeps the code in closed details', (): void => {
	render(
		createElement(WorkspaceExtensionsPanel, {
			bundle: {
				...bundle,
				projections: [{ ...projection, state: 'failed', lastErrorCode: 'future_failure' }],
			},
			canManageBundle: false,
			ownedMachineIds: [],
		}),
	);
	for (const role of ['table', 'list']) {
		const region = within(screen.getByRole(role, { name: 'Skill copies' }));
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
	expect(screen.getByLabelText('SKILL.md').getAttribute('rows')).toBe('5');
	expect(screen.getByLabelText('File content').getAttribute('rows')).toBe('5');
	for (const label of ['File path', 'File content'])
		expect(screen.getByLabelText(label).closest('.font-mono')).not.toBeNull();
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
	['review', '', 'Enter the SKILL.md content'],
	['review', 'bad\0content', 'null character'],
	['review', 'bad\ud800content', 'valid text'],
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

it('shows a save refusal beside Save, keeps the draft and dismisses on edit or cancel', () => {
	const saveError = 'Check skill names, file paths, and bundle size (512 KiB max).';
	const onDismissSaveError = vi.fn();
	const props = {
		bundle,
		ownedMachineIds: [],
		canManageBundle: true,
		onSaveBundle: vi.fn(),
		onDismissSaveError,
		editableSkills: [{ name: 'review', relativeFiles: [{ path: 'SKILL.md', content: 'Before' }] }],
	};
	const { rerender } = render(createElement(WorkspaceExtensionsPanel, props));
	fireEvent.click(screen.getByText('Update skills bundle'));
	fireEvent.change(screen.getByLabelText('SKILL.md'), { target: { value: 'Draft' } });
	const save = screen.getByRole('button', { name: 'Save skills bundle' });
	fireEvent.click(save);
	expect(props.onSaveBundle).toHaveBeenCalledTimes(1);
	rerender(createElement(WorkspaceExtensionsPanel, { ...props, saveError }));

	const alert = screen.getByRole('alert');
	expect(alert.textContent).toBe(saveError);
	expect(save.closest('form')?.contains(alert)).toBe(true);
	expect(alert.nextElementSibling?.contains(save)).toBe(true);
	expect(screen.getByDisplayValue('Draft')).toBeTruthy();

	onDismissSaveError.mockClear();
	fireEvent.change(screen.getByLabelText('Skill name'), { target: { value: 'revision' } });
	expect(onDismissSaveError).toHaveBeenCalledTimes(1);
	rerender(createElement(WorkspaceExtensionsPanel, props));
	expect(screen.queryByRole('alert')).toBeNull();
	fireEvent.click(save);
	rerender(createElement(WorkspaceExtensionsPanel, { ...props, saveError }));
	fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	expect(onDismissSaveError).toHaveBeenCalledTimes(2);
	expect(screen.queryByRole('alert')).toBeNull();
	expect(screen.getByText('Update skills bundle')).toBeTruthy();
});

it('rejects duplicate skill names before saving', () => {
	const onSaveBundle = vi.fn();
	const draft = { name: 'review', relativeFiles: [{ path: 'SKILL.md', content: 'Review' }] };
	render(
		createElement(WorkspaceExtensionsPanel, {
			bundle,
			ownedMachineIds: [],
			canManageBundle: true,
			onSaveBundle,
			editableSkills: [draft],
		}),
	);
	fireEvent.click(screen.getByText('Update skills bundle'));
	fireEvent.click(screen.getByText('Add skill'));
	const newName = screen.getAllByLabelText('Skill name').at(-1);
	if (!newName) throw new Error('Missing new skill name');
	fireEvent.change(newName, { target: { value: 'review' } });
	fireEvent.click(screen.getByText('Save skills bundle'));
	expect(onSaveBundle).not.toHaveBeenCalled();
	expect(screen.getByRole('alert').textContent).toBe('Each skill needs a unique name.');
});
const invalidPath = 'Use a safe relative file path of up to 512 characters.';
it.each([
	{ paths: ['../run.sh'], message: invalidPath },

	{ paths: ['guide', 'GUIDE'], message: 'Each file needs a unique path, ignoring case.' },

	{ paths: ['bad.'], message: invalidPath },
])('blocks unsafe helper paths $paths', ({ paths, message }): void => {
	const onSaveBundle = vi.fn();
	render(
		createElement(WorkspaceExtensionsPanel, {
			bundle,
			ownedMachineIds: [],
			canManageBundle: true,
			onSaveBundle,
			editableSkills: [
				{
					name: 'review',
					relativeFiles: [
						{ path: 'SKILL.md', content: 'Doc' },
						...paths.map((path) => ({ path, content: '#!' })),
					],
				},
			],
		}),
	);
	fireEvent.click(screen.getByText('Update skills bundle'));
	fireEvent.click(screen.getByText('Save skills bundle'));
	expect(onSaveBundle).not.toHaveBeenCalled();
	expect(screen.getByRole('alert').textContent).toBe(message);
});
it('saves executable helpers and example URLs while protecting SKILL.md', () => {
	const onSaveBundle = vi.fn();
	const path = 'scripts/run.sh';
	const content = '#!/bin/sh\n# https://example.invalid/?code=x&key=y';
	const doc = {
		path: 'SKILL.md',
		content: 'Run the helper script.',
	};
	render(
		createElement(WorkspaceExtensionsPanel, {
			bundle,
			ownedMachineIds: [],
			canManageBundle: true,
			onSaveBundle,
			editableSkills: [{ name: 'review', relativeFiles: [doc] }],
		}),
	);
	fireEvent.click(screen.getByText('Update skills bundle'));
	expect(screen.queryByText('Remove file')).toBeNull();
	fireEvent.click(screen.getByText('Add file'));
	fireEvent.change(screen.getByLabelText('File path'), { target: { value: path } });
	fireEvent.change(screen.getByLabelText('File content'), { target: { value: content } });
	fireEvent.click(screen.getByText('Save skills bundle'));
	expect(onSaveBundle).toHaveBeenCalledExactlyOnceWith({
		workspaceId: 'lab',
		expectedRevision: 4,
		skills: [{ name: 'review', relativeFiles: [doc, { path, content }] }],
	});
});
