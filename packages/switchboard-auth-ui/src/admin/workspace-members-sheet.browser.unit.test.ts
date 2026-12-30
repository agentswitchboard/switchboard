import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import { WorkspaceMembersSheet, type WorkspaceMembersSheetProps } from './workspace-members-sheet';

let root: Root | undefined;

function mountMembersSheet(): void {
	const container = document.createElement('div');
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
	const props: WorkspaceMembersSheetProps = {
		open: true,
		onOpenChange: vi.fn(),
		workspaceId: 'workspace-research',
		workspaceName: 'Research',
		canManageMembers: true,
		viewerIsLastWorkspaceManager: true,
		members: [
			{
				membershipId: 'mem-01',
				personId: 'person-ada',
				displayName: 'Ada Manager',
				email: 'ada.manager@example.test',
				role: 'workspace_manager',
				isSelf: true,
				isLastWorkspaceManager: true,
			},
			{
				membershipId: 'mem-02',
				personId: 'person-linus',
				displayName: 'Linus Operator',
				email: 'linus.operator@example.test',
				role: 'workspace_operator',
				isSelf: false,
				isLastWorkspaceManager: false,
			},
		],
		hasMore: false,
		onLoadMore: vi.fn(),
		onChangeMemberRole: vi.fn(),
		onRemoveMember: vi.fn(),
	};
	flushSync(() => mounted.render(createElement(WorkspaceMembersSheet, props)));
}

afterEach(async (): Promise<void> => {
	root?.unmount();
	document.body.replaceChildren();
	await page.viewport(1280, 800);
});

it.each([
	[1440, 900],
	[390, 844],
])(
	'fits the manager role control in the members sheet at %i × %i',
	async (width: number, height: number): Promise<void> => {
		await page.viewport(width, height);
		mountMembersSheet();
		const sheet = page.getByRole('dialog', { name: 'Members of Research' });
		await expect.element(sheet).toBeVisible();
		await expect
			.poll(() => sheet.element().getBoundingClientRect().right)
			.toBeLessThanOrEqual(window.innerWidth);
		await document.fonts.ready;

		const loadedInterFaces = [...document.fonts].filter(
			(face) => face.family.replace(/^['"]|['"]$/gu, '') === 'Inter' && face.status === 'loaded',
		);
		expect(loadedInterFaces.length).toBeGreaterThanOrEqual(1);

		for (const displayName of ['Ada Manager', 'Linus Operator']) {
			const nameElement = sheet.element().querySelector(`span.truncate[title="${displayName}"]`);
			if (!(nameElement instanceof HTMLElement)) {
				throw new Error(`Expected member name element for ${displayName}`);
			}
			expect(nameElement.scrollWidth).toBeLessThanOrEqual(nameElement.clientWidth);
		}

		const role = sheet.getByRole('combobox', { name: 'Role for Ada Manager' });
		await expect.element(role).toBeVisible();
		await expect.element(role).toHaveValue('workspace_manager');
		const select = role.element();
		if (!(select instanceof HTMLSelectElement)) throw new Error('Expected a native role select');
		expect(select.scrollWidth).toBeLessThanOrEqual(select.clientWidth);
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);

		expect(select.getBoundingClientRect().width).toBeGreaterThanOrEqual(155);
		// Native selects can report no scroll overflow even when the arrow covers the label.
		const label = select.selectedOptions[0]?.text ?? '';
		expect(label).toBe('Workspace Manager');
		const style = getComputedStyle(select);
		const context = document.createElement('canvas').getContext('2d');
		if (!context) throw new Error('Expected a 2D canvas context');
		context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
		const labelWidth = context.measureText(label).width;
		const paddingX = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
		expect(select.clientWidth - paddingX - labelWidth).toBeGreaterThanOrEqual(24);

		const remove = sheet.getByRole('button', { name: 'Remove', exact: true });
		await expect.element(remove).toBeVisible();
		const button = remove.element();
		expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
		expect(button.scrollHeight).toBeLessThanOrEqual(button.clientHeight);
		const bounds = button.getBoundingClientRect();
		const sheetBounds = sheet.element().getBoundingClientRect();
		expect(bounds.left).toBeGreaterThanOrEqual(sheetBounds.left);
		expect(bounds.right).toBeLessThanOrEqual(sheetBounds.right);
		expect(bounds.top).toBeGreaterThanOrEqual(sheetBounds.top);
		expect(bounds.bottom).toBeLessThanOrEqual(sheetBounds.bottom);
	},
);
