import { describe, expect, it } from 'vitest';

import {
	readWorkspacesSubTab,
	urlWithWorkspacesSubTab,
} from '#sign-in-core/pages/islands/organization-workspaces-tabs';

describe('Workspaces sub-tab URL', () => {
	it.each([
		{ search: '?tab=boards', expected: 'boards' },
		{ search: '?createWorkspace=staging&tab=boards', expected: 'boards' },
		{ search: '', expected: 'manage' },
		{ search: '?tab=manage', expected: 'manage' },
		{ search: '?tab=Boards', expected: 'manage' },
		{ search: '?tab=', expected: 'manage' },
	] as const)('reads $search as $expected', ({ search, expected }) => {
		expect(readWorkspacesSubTab(search)).toBe(expected);
	});

	it('names Boards & Inbox while keeping the other parameters and the hash', () => {
		const url = urlWithWorkspacesSubTab(
			{
				pathname: '/organization-admin',
				search: '?createWorkspace=staging&createWorkspaceDescription=QA',
				hash: '#members',
			},
			'boards',
		);

		expect(url).toBe(
			'/organization-admin?createWorkspace=staging&createWorkspaceDescription=QA&tab=boards#members',
		);
	});

	it('drops only the tab for Manage, with no empty query left behind', () => {
		expect(
			urlWithWorkspacesSubTab(
				{
					pathname: '/organization-admin',
					search: '?tab=boards&createWorkspace=staging',
					hash: '',
				},
				'manage',
			),
		).toBe('/organization-admin?createWorkspace=staging');
		expect(
			urlWithWorkspacesSubTab(
				{ pathname: '/organization-admin', search: '?tab=boards', hash: '#top' },
				'manage',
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
