// @vitest-environment jsdom
import * as adminUi from '@agent-collaboration/switchboard-auth-ui/admin';
import { expect, it, vi } from 'vitest';

import {
	render,
	scriptedCentral,
	useAdminRoot,
	until,
	workspaceEntry,
	firstOperationId,
	noRecords,
} from './organization-admin-test-harness';

useAdminRoot();

it('G8: preserves workspace arrays, audit rows, paging props and event callbacks on an unrelated page update', async () => {
	const panelSpy = vi.spyOn(adminUi, 'WorkspacesPanel');
	const central = scriptedCentral({
		reply: ({ call }) => ({
			kind: 'answer',
			body:
				call === 'listOrganizationWorkspaces'
					? { workspaces: [workspaceEntry(firstOperationId, 'Research')], next: firstOperationId }
					: noRecords,
		}),
	});
	try {
		await render(central);
		await until(
			'workspace memberships ready',
			() =>
				document.querySelector('[data-workspace-role]')?.textContent?.includes('Manager') === true,
		);
		const before = panelSpy.mock.calls.at(-1)?.[0];
		if (!before) throw new Error('Panel not rendered');
		const callsBefore = central.sent.length;
		await render(central, true);
		const after = panelSpy.mock.calls.at(-1)?.[0];
		if (!after) throw new Error('Panel not rendered');
		for (const name of [
			'workspaces',
			'audit',
			'workspacesPagination',
			'onCreateWorkspace',
			'onCopyWorkspaceId',
			'onCreateSheetOpenChange',
		] as const)
			expect(after[name], name).toBe(before[name]);
		expect(central.sent).toHaveLength(callsBefore);
	} finally {
		panelSpy.mockRestore();
	}
});
