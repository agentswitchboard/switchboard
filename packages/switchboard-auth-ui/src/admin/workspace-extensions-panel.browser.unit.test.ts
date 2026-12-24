import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import { WorkspaceExtensionsPanel } from './workspace-extensions-panel';
import type { WorkspaceExtensionProjection } from './workspace-harnesses-schema';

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
		lastErrorCode: 'projectionWriteFailed',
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
		const list = page.getByRole('list', { name: 'Skills projections' });
		await expect.element(list).toBeVisible();
		await document.fonts.ready;
		expect(window.innerWidth).toBe(390);
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
		expectInsidePhone(list.element());
		const error = list.getByText('projectionWriteFailed', { exact: true });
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
			['Rev 7', 'Rev 8', 'Grok Build', 'Claude Code'].map(async (label: string): Promise<void> => {
				const badge = list.getByText(label, { exact: true });
				await expect.element(badge).toBeVisible();
				expectInsidePhone(badge.element());
			}),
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
