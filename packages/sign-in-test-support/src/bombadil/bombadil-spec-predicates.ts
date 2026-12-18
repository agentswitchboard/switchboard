/**
 * What the Bombadil specifications read from a sampled page, and the rules they judge it by, as
 * plain functions over a DOM. They import nothing from Bombadil, so the unit tests can run them on
 * a jsdom page; the specifications wrap them in `extract(...)` and `always(...)`.
 */

/** Text with runs of whitespace collapsed, as a person reads it. */
export function readableText(element: Element | null): string {
	return (element?.textContent ?? '').replace(/\s+/gu, ' ').trim();
}

/** The admin fixture's root: present once its React tree has rendered. */
const adminFixtureRootSelector = '[data-fixture-surface="admin"]';

/** The view each live shell destination must show (live-switchboard-shell.tsx `LIVE_ROUTE_HREFS`). */
const adminDestinationViewSelectors: Readonly<Record<string, string>> = {
	Workspaces: '[data-sb-view="workspaces"]',
	People: '[data-sb-view="people"]',
	Security: '[data-sb-view="security"]',
};

export type ShellNavigationView = {
	/** The admin fixture has rendered: from here on the shell must always name its destination. */
	readonly mounted: boolean;
	/** Mutable array type: Bombadil's extract result must be its `JSON` type, which has no readonly arrays. */
	readonly currentItems: string[];
	readonly headerLabel: string;
	readonly landmarkPresent: boolean;
};

type ShellViewport = Pick<Window, 'innerWidth'>;

function currentDestinationItems(document: Document, view?: ShellViewport): string[] {
	const navigation =
		(view?.innerWidth ?? 640) < 640
			? 'nav[aria-label="Tab navigation"]'
			: document.querySelector('aside[data-sb-rail] nav[aria-label="Signed-in navigation"]') ===
				  null
				? 'nav[aria-label="Signed-in navigation"]'
				: 'aside[data-sb-rail] nav[aria-label="Signed-in navigation"]';
	return [...document.querySelectorAll(`${navigation} [aria-current="page"]`)].map((item) =>
		readableText(item),
	);
}

export function readActiveDestinationLabel(document: Document, view?: ShellViewport): string {
	return currentDestinationItems(document, view)[0] ?? '';
}

export function readShellNavigation(document: Document, view?: ShellViewport): ShellNavigationView {
	const currentItems = currentDestinationItems(document, view);
	const bar = (view?.innerWidth ?? 640) < 640 ? 'phone' : 'desktop';
	const current = currentItems[0];
	const viewSelector = current === undefined ? undefined : adminDestinationViewSelectors[current];
	return {
		mounted: document.querySelector(adminFixtureRootSelector) !== null,
		currentItems,
		headerLabel: readableText(
			document.querySelector(`header[data-sb-top-bar="${bar}"] [data-sb-page-title]`) ??
				document.querySelector('header span.truncate'),
		),
		landmarkPresent: viewSelector !== undefined && document.querySelector(viewSelector) !== null,
	};
}

/**
 * Before the fixture renders there is nothing to judge (the specification bounds that wait).
 * Once it has rendered, exactly one destination is current, the header names it and its own view
 * is on the page; losing the current marker or the view is a violation.
 */
export function isShellNavigationConsistent(view: ShellNavigationView): boolean {
	if (!view.mounted) return true;
	return (
		view.currentItems.length === 1 &&
		view.headerLabel === view.currentItems[0] &&
		view.landmarkPresent
	);
}

type DeclaredCount = { readonly declared: number | null; readonly listed: number };

export type AdminListCounts = {
	/** The Workspaces view, when shown: "Active Workspaces (n)" and its rows. */
	readonly workspaces: DeclaredCount | null;
	/** The People view, when shown: "Members (n)" (optional in PeoplePanel) and its member rows. */
	readonly people: DeclaredCount | null;
};

function declaredCountIn(container: Element, headerPattern: RegExp): number | null {
	const header = [...container.querySelectorAll('div')].find((element) =>
		headerPattern.test(readableText(element)),
	);
	const match = /\((\d+)\)$/u.exec(readableText(header ?? null));
	return match?.[1] === undefined ? null : Number(match[1]);
}

export function readAdminListCounts(document: Document): AdminListCounts {
	const workspacesView = document.querySelector('[data-sb-view="workspaces"]');
	const peopleView = document.querySelector('[data-sb-view="people"]');
	return {
		workspaces:
			workspacesView === null
				? null
				: {
						declared: declaredCountIn(workspacesView, /^Active Workspaces \(\d+\)$/u),
						listed: workspacesView.querySelectorAll('[data-workspace-row]').length,
					},
		people:
			peopleView === null
				? null
				: {
						declared: declaredCountIn(peopleView, /^Members \(\d+\)$/u),
						listed: [...peopleView.querySelectorAll('table[aria-label="Members"] tbody tr')].filter(
							(row) => row.querySelectorAll('td').length > 1,
						).length,
					},
	};
}

/**
 * A shown Workspaces view always declares its count (WorkspacesPanel renders it unconditionally),
 * and it equals the rows listed. People declares a count only when it has a total; when it does,
 * it equals the member rows.
 */
export function areAdminListCountsConsistent(counts: AdminListCounts): boolean {
	const workspacesHold =
		counts.workspaces === null ||
		(counts.workspaces.declared !== null &&
			counts.workspaces.declared === counts.workspaces.listed);
	const peopleHold =
		counts.people === null ||
		counts.people.declared === null ||
		counts.people.declared === counts.people.listed;
	return workspacesHold && peopleHold;
}

export type ApprovalTabCounts = {
	readonly waiting: number;
	readonly decided: number;
	readonly all: number;
};

/** The approvals fixture's starting tab counts (approvals-surface-seed.ts: 5 waiting, 2 expired). */
export const approvalsInitialTabCounts: ApprovalTabCounts = { waiting: 5, decided: 2, all: 7 };

/**
 * The status tab bar's three counts ("Waiting (W)", "Decided (D)", "All (A)"), or `null` when the
 * bar is not rendered or any of its counts cannot be read.
 */
export function readApprovalTabCounts(document: Document): ApprovalTabCounts | null {
	const labels = [...document.querySelectorAll('[aria-label="Filter by status"] [role="tab"]')].map(
		(tab) => readableText(tab),
	);
	const countFor = (label: string): number | null => {
		const tab = labels.find((candidate) => candidate.startsWith(`${label} (`));
		const match = /\((\d+)\)$/u.exec(tab ?? '');
		return match?.[1] === undefined ? null : Number(match[1]);
	};
	const waiting = countFor('Waiting');
	const decided = countFor('Decided');
	const all = countFor('All');
	return waiting === null || decided === null || all === null ? null : { waiting, decided, all };
}

/**
 * A decision was taken and its effect is visible: the rendered tab bar shows fewer waiting or more
 * decided requests than the fixture started with. The counts span every workspace, so a workspace
 * filter cannot move them; a missing or unreadable tab bar is never a decision. Zero waiting is a
 * legal count. (The inbox keeps a just-decided card under Waiting for a grace period while the
 * Waiting tab is shown, so the effect appears once that grace ends or another tab is chosen.)
 */
export function isApprovalDecisionVisible(counts: ApprovalTabCounts | null): boolean {
	return (
		counts !== null &&
		(counts.waiting < approvalsInitialTabCounts.waiting ||
			counts.decided > approvalsInitialTabCounts.decided)
	);
}

export type LayoutHealthView = {
	readonly horizontalOverflowPx: number;
	readonly appViewportZoomLocked: boolean;
	readonly undersizedPhoneInputs: { tag: string; fontSize: number }[];
	readonly fixedInsideMainCount: number;
};

/** Self-contained so Playwright can evaluate the same readings inside a page. */
export function readLayoutHealth(
	document: Document = window.document,
	view: Pick<Window, 'innerWidth' | 'getComputedStyle'> = window,
): LayoutHealthView {
	// Mobile browsers can expand innerWidth to the width of overflowing content.
	const layoutWidth =
		document.documentElement.clientWidth > 0
			? Math.min(document.documentElement.clientWidth, view.innerWidth)
			: view.innerWidth;
	const horizontalOverflowPx = Math.max(
		0,
		Math.round(document.documentElement.scrollWidth - layoutWidth),
	);
	const undersizedPhoneInputs: LayoutHealthView['undersizedPhoneInputs'] = [];
	let fixedInsideMainCount = 0;
	let appViewportZoomLocked = true;
	if (view.innerWidth < 640) {
		const tokens = document
			.querySelector('meta[name="viewport"]')
			?.getAttribute('content')
			?.split(',')
			.map((token) => token.trim().toLowerCase());
		appViewportZoomLocked =
			tokens?.includes('maximum-scale=1') === true && tokens.includes('user-scalable=no');
		const controls = 'input, textarea, select, [contenteditable="true"]';
		const excluded = new Set([
			'hidden',
			'checkbox',
			'radio',
			'button',
			'submit',
			'reset',
			'file',
			'range',
			'color',
		]);
		for (const element of document.querySelectorAll(`${controls}, main[data-sb-main] *`)) {
			const editable =
				element.matches(controls) &&
				!(
					element.tagName === 'INPUT' &&
					excluded.has(element.getAttribute('type')?.toLowerCase() ?? 'text')
				);
			const style = view.getComputedStyle(element);
			const fixed = style.position === 'fixed' && element.matches('main[data-sb-main] *');
			if (!editable && !fixed) continue;
			if (
				element.closest('[hidden], [aria-hidden="true"]') ||
				!element.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })
			)
				continue;
			const rect = element.getBoundingClientRect();
			if (!rect.width || !rect.height) continue;
			if (fixed) fixedInsideMainCount += 1;
			const fontSize = Number.parseFloat(style.fontSize);
			if (editable && fontSize < 12)
				undersizedPhoneInputs.push({ tag: element.localName, fontSize });
		}
	}
	return {
		horizontalOverflowPx,
		appViewportZoomLocked,
		undersizedPhoneInputs,
		fixedInsideMainCount,
	};
}
export function hasNoHorizontalOverflow(layout: LayoutHealthView): boolean {
	return layout.horizontalOverflowPx <= 1;
}
export function isAppViewportZoomLocked(layout: LayoutHealthView): boolean {
	return layout.appViewportZoomLocked;
}
export function arePhoneInputsReadable(layout: LayoutHealthView): boolean {
	return layout.undersizedPhoneInputs.length === 0;
}
export function hasNoFixedInsideMain(layout: LayoutHealthView): boolean {
	return layout.fixedInsideMainCount === 0;
}
