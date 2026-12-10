import { describe, expect, it } from 'vitest';

import {
	readWorkspacesSubTab,
	urlWithWorkspacesSubTab,
} from '#sign-in-core/pages/islands/organization-workspaces-tabs';

describe('Workspaces sub-tab URL', () => {
	it.each([
		{ search: '', expected: 'boards' },
		{ search: '?tab=boards', expected: 'boards' },
		{ search: '?tab=Manage', expected: 'boards' },
		{ search: '?tab=', expected: 'boards' },
		{ search: '?tab=manage', expected: 'manage' },
		{ search: '?createWorkspace=staging&tab=manage', expected: 'manage' },
	] as const)('reads $search as $expected', ({ search, expected }) => {
		expect(readWorkspacesSubTab(search)).toBe(expected);
	});

	it('names Manage while keeping the other parameters and the hash', () => {
		const url = urlWithWorkspacesSubTab(
			{
				pathname: '/organization-admin',
				search: '?createWorkspace=staging&createWorkspaceDescription=QA',
				hash: '#members',
			},
			'manage',
		);

		expect(url).toBe(
			'/organization-admin?createWorkspace=staging&createWorkspaceDescription=QA&tab=manage#members',
		);
	});

	it('drops only the tab for the default Boards & Inbox, with no empty query left behind', () => {
		expect(
			urlWithWorkspacesSubTab(
				{
					pathname: '/organization-admin',
					search: '?tab=manage&createWorkspace=staging',
					hash: '',
				},
				'boards',
			),
		).toBe('/organization-admin?createWorkspace=staging');
		expect(
			urlWithWorkspacesSubTab(
				{ pathname: '/organization-admin', search: '?tab=manage', hash: '#top' },
				'boards',
			),
		).toBe('/organization-admin#top');
	});

	it('round-trips: the URL it writes reopens the same view', () => {
		for (const tab of ['boards', 'manage'] as const) {
			const written = new URL(
				urlWithWorkspacesSubTab({ pathname: '/organization-admin', search: '?x=1', hash: '' }, tab),
				'https://sign-in.example.invalid',
			);
			expect(readWorkspacesSubTab(written.search)).toBe(tab);
		}
	});
});
