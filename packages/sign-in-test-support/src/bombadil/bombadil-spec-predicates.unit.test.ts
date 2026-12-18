// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
	approvalsFixtureInitialPendingCount,
	approvalsFixtureProviderRequests,
	approvalsFixtureSessionActions,
} from '#sign-in-test-support/bombadil/approvals-surface-seed';
import {
	arePhoneInputsReadable,
	isAppViewportZoomLocked,
	hasNoFixedInsideMain,
	hasNoHorizontalOverflow,
	readLayoutHealth,
	readActiveDestinationLabel,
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

describe('responsive shell', () => {
	it('detects overflow when a mobile browser expands innerWidth to fit the content', () => {
		const mobile = document.implementation.createHTMLDocument();
		Object.defineProperties(mobile.documentElement, {
			clientWidth: { value: 390 },
			scrollWidth: { value: 635 },
		});

		const layout = readLayoutHealth(mobile, {
			innerWidth: 635,
			getComputedStyle: window.getComputedStyle.bind(window),
		});

		expect(layout.horizontalOverflowPx).toBe(245);
		expect(hasNoHorizontalOverflow(layout)).toBe(false);
	});

	it('reads only the active viewport even with a second navigation in the drawer', () => {
		document.body.innerHTML = `<div data-fixture-surface="admin"><div data-sb-frame="switchboard-shell">
<header data-sb-top-bar="phone"><span data-sb-page-title>People</span></header>
<header data-sb-top-bar="desktop"><span data-sb-page-title>Security</span></header>
<aside data-sb-rail><nav aria-label="Signed-in navigation"><button aria-current="page">Security</button></nav></aside>
<nav aria-label="Tab navigation"><button aria-current="page">People</button></nav>
<nav aria-label="Signed-in navigation"><button aria-current="page">Workspaces</button></nav>
<main><div data-sb-view="people"></div><div data-sb-view="security"></div></main></div></div>`;
		const phone = { innerWidth: 390, innerHeight: 844 };
		const desktop = { innerWidth: 1280 };
		expect(readActiveDestinationLabel(document, phone)).toBe('People');
		expect(readActiveDestinationLabel(document, desktop)).toBe('Security');
		expect(isShellNavigationConsistent(readShellNavigation(document, phone))).toBe(true);
		expect(isShellNavigationConsistent(readShellNavigation(document, desktop))).toBe(true);
		document
			.querySelector('nav[aria-label="Tab navigation"] button')
			?.removeAttribute('aria-current');
		expect(isShellNavigationConsistent(readShellNavigation(document, phone))).toBe(false);
	});
	it('requires both exact viewport directives only below the desktop breakpoint', () => {
		const mobile = document.implementation.createHTMLDocument();
		const meta = mobile.createElement('meta');
		meta.name = 'viewport';
		const locked = (innerWidth: number): boolean =>
			isAppViewportZoomLocked(
				readLayoutHealth(mobile, {
					innerWidth,
					getComputedStyle: window.getComputedStyle.bind(window),
				}),
			);
		expect(locked(640)).toBe(true);
		expect(locked(639)).toBe(false);
		mobile.head.appendChild(meta);
		for (const content of [
			'maximum-scale=1',
			'user-scalable=no',
			'maximum-scale=10,user-scalable=no',
			'maximum-scale=1,user-scalable=none',
		]) {
			meta.content = content;
			expect(locked(390), content).toBe(false);
		}
		meta.content = 'user-scalable=no, maximum-scale=1, viewport-fit=cover';
		expect(locked(390)).toBe(true);
	});
	it('rejects overflow above one pixel and only measures visible phone controls and fixed children', () => {
		document.body.innerHTML = `<main data-sb-main><input style="font-size:11px"><input style="font-size:12px"><input type="checkbox" style="font-size:10px"><div aria-hidden="true"><textarea style="font-size:10px"></textarea></div><span style="position:fixed">fixed</span></main>`;
		for (const element of document.querySelectorAll('main *')) {
			Object.defineProperty(element, 'checkVisibility', { value: () => true });
			Object.defineProperty(element, 'getBoundingClientRect', {
				value: () => new DOMRect(0, 0, 40, 20),
			});
		}
		Object.defineProperty(document.documentElement, 'scrollWidth', {
			configurable: true,
			value: 392,
		});
		try {
			const phone = readLayoutHealth(document, {
				innerWidth: 390,
				getComputedStyle: window.getComputedStyle.bind(window),
			});
			expect(hasNoHorizontalOverflow(phone)).toBe(false);
			expect(hasNoHorizontalOverflow({ ...phone, horizontalOverflowPx: 1 })).toBe(true);
			expect(phone.undersizedPhoneInputs).toEqual([{ tag: 'input', fontSize: 11 }]);
			expect(arePhoneInputsReadable(phone)).toBe(false);
			expect(hasNoFixedInsideMain(phone)).toBe(false);
			const desktop = readLayoutHealth(document, window);
			expect(hasNoHorizontalOverflow(desktop)).toBe(true);
			expect(arePhoneInputsReadable(desktop)).toBe(true);
			expect(hasNoFixedInsideMain(desktop)).toBe(true);
		} finally {
			Reflect.deleteProperty(document.documentElement, 'scrollWidth');
		}
	});
});
