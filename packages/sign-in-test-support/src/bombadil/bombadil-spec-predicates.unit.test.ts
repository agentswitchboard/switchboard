// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
	approvalsFixtureInitialPendingCount,
	approvalsFixtureProviderRequests,
	approvalsFixtureSessionActions,
} from '#sign-in-test-support/bombadil/approvals-surface-seed';
import {
	approvalsInitialTabCounts,
	areAdminListCountsConsistent,
	isApprovalDecisionVisible,
	isShellNavigationConsistent,
	readAdminListCounts,
	readApprovalTabCounts,
	readShellNavigation,
} from '#sign-in-test-support/bombadil/bombadil-spec-predicates';

/** The admin fixture as the shell renders it, with People current (markup of switchboard-shell.tsx). */
function renderAdminShell(props: {
	readonly current: string | null;
	readonly header: string;
	readonly view: string | null;
}): void {
	const navItems = ['Workspaces', 'People', 'Security']
		.map(
			(label) =>
				`<button type="button"${label === props.current ? ' aria-current="page"' : ''}>${label}</button>`,
		)
		.join('');
	const view =
		props.view === null ? '' : `<div data-sb-view="${props.view}"><h1>${props.view}</h1></div>`;
	document.body.innerHTML = `<div id="switchboard-root"><div data-fixture-surface="admin"><div data-sb-frame="switchboard-shell"><header><span class="truncate">${props.header}</span></header><nav aria-label="Signed-in navigation">${navItems}</nav><main>${view}</main></div></div></div>`;
}

function renderApprovalTabs(labels: readonly string[]): void {
	const tabs = labels.map((label) => `<button role="tab">${label}</button>`).join('');
	document.body.innerHTML = `<div data-fixture-surface="approvals"><div role="tablist" aria-label="Filter by status">${tabs}</div></div>`;
}

beforeEach(() => {
	document.body.innerHTML = '';
});

describe('navigation consistency', () => {
	it('has nothing to judge before the admin fixture renders', () => {
		document.body.innerHTML = '<div id="switchboard-root"></div>';

		const view = readShellNavigation(document);

		expect(view.mounted).toBe(false);
		expect(isShellNavigationConsistent(view)).toBe(true);
	});

	it('holds when one destination is current, named in the header, with its view rendered', () => {
		renderAdminShell({ current: 'People', header: 'People', view: 'people' });

		expect(isShellNavigationConsistent(readShellNavigation(document))).toBe(true);
	});

	it('fails once rendered when the current marker is lost, even with the view still on the page', () => {
		renderAdminShell({ current: null, header: '', view: 'people' });

		const view = readShellNavigation(document);

		expect(view).toEqual({
			mounted: true,
			currentItems: [],
			headerLabel: '',
			landmarkPresent: false,
		});
		expect(isShellNavigationConsistent(view)).toBe(false);
	});

	it.each([
		[
			'the header names another destination',
			{ current: 'People', header: 'Workspaces', view: 'people' },
		],
		['the current destination has no view', { current: 'People', header: 'People', view: null }],
		[
			'another destination view is shown',
			{ current: 'People', header: 'People', view: 'security' },
		],
	])('fails when %s', (_case, shell) => {
		renderAdminShell(shell);

		expect(isShellNavigationConsistent(readShellNavigation(document))).toBe(false);
	});
});

describe('admin list counts', () => {
	function renderWorkspaces(header: string, rows: number): void {
		const rowMarkup = Array.from(
			{ length: rows },
			(_, index) => `<tr data-workspace-row="ws-${String(index)}"><td>ws</td></tr>`,
		).join('');
		document.body.innerHTML = `<div data-sb-view="workspaces"><div>${header}</div><table><tbody>${rowMarkup}</tbody></table></div>`;
	}

	function renderPeople(header: string, rows: number): void {
		const rowMarkup = Array.from(
			{ length: rows },
			() => '<tr><td>Name</td><td>Role</td></tr>',
		).join('');
		document.body.innerHTML = `<div data-sb-view="people"><div>${header}</div><table aria-label="Members"><tbody>${rowMarkup}</tbody></table></div>`;
	}

	it('holds when Active Workspaces declares the rows it lists', () => {
		renderWorkspaces('Active Workspaces (3)', 3);

		expect(areAdminListCountsConsistent(readAdminListCounts(document))).toBe(true);
	});

	it('fails when Active Workspaces declares more rows than it lists', () => {
		renderWorkspaces('Active Workspaces (4)', 3);

		expect(areAdminListCountsConsistent(readAdminListCounts(document))).toBe(false);
	});

	it('fails when the Workspaces view shows no numeric count', () => {
		renderWorkspaces('Active Workspaces', 3);

		const counts = readAdminListCounts(document);

		expect(counts.workspaces).toEqual({ declared: null, listed: 3 });
		expect(areAdminListCountsConsistent(counts)).toBe(false);
	});

	it('holds when People shows no total, which PeoplePanel allows', () => {
		renderPeople('Members', 3);

		expect(areAdminListCountsConsistent(readAdminListCounts(document))).toBe(true);
	});

	it('fails when People declares a total other than its member rows', () => {
		renderPeople('Members (3)', 2);

		expect(areAdminListCountsConsistent(readAdminListCounts(document))).toBe(false);
	});
});

describe('approval decision witness', () => {
	it('starts from the seed: its waiting, terminal and total counts', () => {
		const total = approvalsFixtureProviderRequests.length + approvalsFixtureSessionActions.length;

		expect(approvalsInitialTabCounts).toEqual({
			waiting: approvalsFixtureInitialPendingCount,
			decided: total - approvalsFixtureInitialPendingCount,
			all: total,
		});
	});

	it('is not a decision when the tab bar is missing', () => {
		document.body.innerHTML = '<div data-fixture-surface="approvals"></div>';

		const counts = readApprovalTabCounts(document);

		expect(counts).toBeNull();
		expect(isApprovalDecisionVisible(counts)).toBe(false);
	});

	it('is not a decision when a tab count cannot be read', () => {
		renderApprovalTabs(['Waiting', 'Decided (2)', 'All (7)']);

		expect(isApprovalDecisionVisible(readApprovalTabCounts(document))).toBe(false);
	});

	it('is not a decision while all five requests still wait, whatever tab or filter is shown', () => {
		renderApprovalTabs(['Waiting (5)', 'Decided (2)', 'All (7)']);

		expect(readApprovalTabCounts(document)).toEqual({ waiting: 5, decided: 2, all: 7 });
		expect(isApprovalDecisionVisible(readApprovalTabCounts(document))).toBe(false);
	});

	it.each([
		['one decision', ['Waiting (4)', 'Decided (3)', 'All (7)']],
		['the final decision, leaving zero waiting', ['Waiting (0)', 'Decided (7)', 'All (7)']],
	])('is a decision after %s', (_case, labels) => {
		renderApprovalTabs(labels);

		expect(isApprovalDecisionVisible(readApprovalTabCounts(document))).toBe(true);
	});
});
