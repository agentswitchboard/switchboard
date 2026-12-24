import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import { WorkspaceExtensionsPanel } from './workspace-extensions-panel';
import type { WorkspaceExtensionProjection } from './workspace-harnesses-schema';
import { WorkspaceUsageCreditsSummary } from './workspace-usage-credits-summary';

function expectInsidePhone(element: Element): void {
	const box = element.getBoundingClientRect();
	expect(box.width).toBeGreaterThan(0);
	expect(box.height).toBeGreaterThan(0);
	expect(box.left).toBeGreaterThanOrEqual(0);
	expect(box.right).toBeLessThanOrEqual(390);
	expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
	expect(element.scrollHeight).toBeLessThanOrEqual(element.clientHeight);
}

it('shows complete projection errors, revisions and sync actions without sideways scrolling at 390px', async (): Promise<void> => {
	await page.viewport(390, 844);
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	const onSyncMachine = vi.fn();
	const failed: WorkspaceExtensionProjection = {
		machineId: 'studio',
		machineLabel: 'Build Mac',
		state: 'failed',
		harness: 'grok',
		revision: 7,
		lastErrorCode: 'profile_sync_failed',
		observedDigest: null,
	};
	try {
		root.render(
			createElement(WorkspaceExtensionsPanel, {
				bundle: {
					workspaceId: 'research',
					workspaceName: 'Research',
					revision: 8,
					sha512Digest: null,
					skills: [],
					projections: [
						failed,
						{ ...failed, harness: 'claude', revision: 8, state: 'projected', lastErrorCode: null },
					],
				},
				ownedMachineIds: ['studio'],
				canManageBundle: false,
				onSyncMachine,
			}),
		);
		const list = page.getByRole('list', { name: 'Skill copies' });
		await expect.element(list).toBeVisible();
		await document.fonts.ready;
		expect(window.innerWidth).toBe(390);
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
		expectInsidePhone(list.element());
		await expect
			.element(list.getByText('The skills could not be copied to this Mac. Try syncing again.'))
			.toBeVisible();
		await list.getByText('Technical details').click();
		const error = list.getByText('profile_sync_failed', { exact: true });
		await expect.element(error).toBeVisible();
		expectInsidePhone(error.element());
		const text = document.createRange();
		text.selectNodeContents(error.element());
		const lines = Array.from(text.getClientRects());
		expect(lines.length).toBeGreaterThan(0);
		const bounds = error.element().getBoundingClientRect();
		for (const line of lines) {
			expect(line.left).toBeGreaterThanOrEqual(bounds.left - 0.5);
			expect(line.right).toBeLessThanOrEqual(bounds.right + 0.5);
		}
		await Promise.all(
			['Version 7', 'Version 8', 'Grok Build', 'Claude Code'].map(
				async (label: string): Promise<void> => {
					const badge = list.getByText(label, { exact: true });
					await expect.element(badge).toBeVisible();
					expectInsidePhone(badge.element());
				},
			),
		);
		const buttons = page.getByRole('button', { name: 'Sync to Mac', exact: true }).elements();
		expect(buttons).toHaveLength(2);
		await Promise.all(
			buttons.map(async (button: HTMLElement | SVGElement): Promise<void> => {
				await expect.element(button).toBeVisible();
				expectInsidePhone(button);
			}),
		);
		await list.getByRole('button', { name: 'Sync to Mac' }).first().click();
		expect(onSyncMachine).toHaveBeenCalledExactlyOnceWith('studio', 'grok');
	} finally {
		root.unmount();
		container.remove();
		await page.viewport(1280, 800);
	}
});

it('shows a visible border on the link to Machines', async (): Promise<void> => {
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	try {
		root.render(
			createElement(WorkspaceUsageCreditsSummary, {
				machinesHref: '/machines',
				view: { kind: 'loading' },
			}),
		);
		const link = page.getByRole('link', { name: 'Manage on Machines' });
		await expect.element(link).toBeVisible();
		expect(getComputedStyle(link.element()).borderTopColor).not.toBe('rgba(0, 0, 0, 0)');
	} finally {
		root.unmount();
		container.remove();
	}
});

const button = (name: string): ReturnType<typeof page.getByRole> =>
	page.getByRole('button', { name, exact: true });
it('adds, edits and removes helper files while keeping the required document', async (): Promise<void> => {
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	const onSaveBundle = vi.fn();
	try {
		root.render(
			createElement(WorkspaceExtensionsPanel, {
				bundle: {
					workspaceId: 'lab',
					workspaceName: 'Lab',
					revision: 0,
					sha512Digest: null,
					skills: [],
					projections: [],
				},
				ownedMachineIds: [],
				canManageBundle: true,
				onSaveBundle,
			}),
		);

		await button('Update skills bundle').click();
		await button('Add skill').click();
		await page.getByLabelText('Skill name').fill('tools');
		await page.getByLabelText('SKILL.md').fill('Instructions');
		await button('Add file').click();
		await page.getByLabelText('File path').fill('discard');
		await button('Remove file').click();
		await expect.element(button('Remove file')).not.toBeInTheDocument();
		await button('Add file').click();
		const content = '#!/bin/sh\nexit 0';
		await page.getByLabelText('File path').fill('scripts/run.sh');
		await page.getByLabelText('File content').fill(content);
		await button('Save skills bundle').click();
		expect(onSaveBundle).toHaveBeenCalledExactlyOnceWith({
			workspaceId: 'lab',
			expectedRevision: null,
			skills: [
				{
					name: 'tools',
					relativeFiles: [
						{ path: 'SKILL.md', content: 'Instructions' },
						{ path: 'scripts/run.sh', content },
					],
				},
			],
		});
	} finally {
		root.unmount();
		container.remove();
	}
});
