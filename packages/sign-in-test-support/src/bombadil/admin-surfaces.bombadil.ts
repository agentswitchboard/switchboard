/**
 * Bombadil specification for the admin surfaces (admin-surfaces-app.tsx): the signed-in shell's
 * Workspaces (with its machine enrollment-revoke control), People and Security destinations, the
 * ones the live shell links. The live shell has no Machines view. Properties come from the signed-in shell
 * (E5 navigation), M2b workspace membership and the organization-admin page contracts; see the
 * verify-auth reference `bombadil-ui-exploration.md`. Observations read only what a person sees.
 */
import { always, eventually } from '@antithesishq/bombadil';
import { branch, leaf, type Tree } from '@antithesishq/bombadil/actions';
import { actions, extract, type ActionTemplate } from '@antithesishq/bombadil/browser';

import {
	labelledTargets,
	noPageErrors,
	readPageHealth,
	readableText,
	weightedClickTree,
	type LabelledClickTarget,
} from '#sign-in-test-support/bombadil/bombadil-spec-dom';

const witnessBoundSeconds = 12;
const viewport = { width: 1280, height: 800 } as const;
const escapeKeyCode = 27;

/** The view each shell destination must show: its landmark selector and heading. */
const destinationViews: Readonly<Record<string, { readonly selector: string }>> = {
	Workspaces: { selector: '[data-sb-view="workspaces"]' },
	People: { selector: '[data-sb-view="people"]' },
	Security: { selector: '[data-sb-view="security"]' },
};

type ShellNavigation = {
	/** Mutable array type: Bombadil's extract result must be its `JSON` type, which has no readonly arrays. */
	readonly currentItems: string[];
	readonly headerLabel: string;
	readonly landmarkPresent: boolean;
};

const shellNavigation = extract((state): ShellNavigation => {
	const document = state.document;
	const currentItems = [
		...document.querySelectorAll('nav[aria-label="Signed-in navigation"] [aria-current="page"]'),
	].map((item) => readableText(item));
	const current = currentItems[0];
	const view = current === undefined ? undefined : destinationViews[current];
	return {
		currentItems,
		headerLabel: readableText(
			document.querySelector('[data-sb-frame="switchboard-shell"] header span.truncate'),
		),
		landmarkPresent: view !== undefined && document.querySelector(view.selector) !== null,
	};
});

type OverlayCounts = {
	readonly sheets: number;
	readonly sheetBackdrops: number;
	readonly alertDialogs: number;
	readonly alertDialogBackdrops: number;
};

const overlays = extract((state): OverlayCounts => ({
	sheets: state.document.querySelectorAll('[data-slot="sheet-content"]').length,
	sheetBackdrops: state.document.querySelectorAll('[data-slot="sheet-overlay"]').length,
	alertDialogs: state.document.querySelectorAll('[data-slot="alert-dialog-content"]').length,
	alertDialogBackdrops: state.document.querySelectorAll('[data-slot="alert-dialog-overlay"]')
		.length,
}));

type DeclaredCount = { readonly declared: number | null; readonly listed: number };

function declaredCount(header: Element | undefined): number | null {
	const match = /\((\d+)\)$/u.exec(readableText(header ?? null));
	return match?.[1] === undefined ? null : Number(match[1]);
}

const listCounts = extract((state) => {
	const document = state.document;
	const workspacesView = document.querySelector('[data-sb-view="workspaces"]');
	const peopleView = document.querySelector('[data-sb-view="people"]');
	const workspaces: DeclaredCount | null =
		workspacesView === null
			? null
			: {
					declared: declaredCount(
						[...workspacesView.querySelectorAll('div')].find((element) =>
							/^Active Workspaces \(\d+\)$/u.test(readableText(element)),
						),
					),
					listed: workspacesView.querySelectorAll('[data-workspace-row]').length,
				};
	const people: DeclaredCount | null =
		peopleView === null
			? null
			: {
					declared: declaredCount(
						[...peopleView.querySelectorAll('div')].find((element) =>
							/^Members \(\d+\)$/u.test(readableText(element)),
						),
					),
					listed: [...peopleView.querySelectorAll('table[aria-label="Members"] tbody tr')].filter(
						(row) => row.querySelectorAll('td').length > 1,
					).length,
				};
	return { workspaces, people };
});

const pageHealth = extract((state) => readPageHealth(state));

const witnessProgress = extract((state) => {
	const current = readableText(
		state.document.querySelector('nav[aria-label="Signed-in navigation"] [aria-current="page"]'),
	);
	const alertTitles = [...state.document.querySelectorAll('[data-slot="alert-dialog-title"]')].map(
		(title) => readableText(title),
	);
	return {
		visitedPeople: current === 'People',
		visitedSecurity: current === 'Security',
		machineRevokeConfirmOpened: alertTitles.includes('Revoke machine enrollment?'),
		dialogOrSheetOpened:
			state.document.querySelector(
				'[data-slot="sheet-content"], [data-slot="alert-dialog-content"]',
			) !== null,
	};
});

const clickTargets = extract((state): LabelledClickTarget[] => {
	const document = state.document;
	const view = state.window;
	const openOverlay = document.querySelector(
		'[data-slot="alert-dialog-content"], [data-slot="sheet-content"]',
	);
	// With a modal open only its own controls can be reached; elementFromPoint enforces that too.
	const inScope = (selector: string): NodeListOf<Element> =>
		openOverlay === null
			? document.querySelectorAll(selector)
			: openOverlay.querySelectorAll(selector);
	return [
		...labelledTargets(
			'navigation',
			document.querySelectorAll('nav[aria-label="Signed-in navigation"] button'),
			view,
		),
		...labelledTargets('openMembers', inScope('button[aria-label^="Members of "]'), view),
		...labelledTargets('joinWorkspace', inScope('button[aria-label^="Join "]'), view),
		...labelledTargets(
			'newWorkspace',
			[...inScope('[data-sb-view="workspaces"] button')].filter((button) =>
				readableText(button).includes('New workspace'),
			),
			view,
		),
		...labelledTargets('revokeMachine', inScope('#revoke-machine button[type="submit"]'), view),
		...labelledTargets('joinRequestDecision', inScope('[data-sb-join-request] button'), view),
		...labelledTargets(
			'dialogControl',
			inScope(
				'[data-slot="alert-dialog-cancel"], [data-slot="alert-dialog-action"], [data-slot="sheet-close"], [data-slot="sheet-footer"] button',
			),
			view,
		),
		...labelledTargets('peopleRemoval', [...inScope('[data-sb-view="people"] table button')], view),
		...labelledTargets('securityControl', inScope('[data-sb-view="security"] button'), view),
	];
});

export const adminActions = actions((): Tree<ActionTemplate> =>
	branch([
		[
			9,
			weightedClickTree({
				targets: clickTargets.current,
				weights: {
					navigation: 5,
					openMembers: 3,
					joinWorkspace: 1,
					newWorkspace: 2,
					revokeMachine: 3,
					joinRequestDecision: 3,
					dialogControl: 4,
					peopleRemoval: 2,
					securityControl: 1,
				},
				view: viewport,
			}),
		],
		[1, leaf<ActionTemplate>({ PressKey: { code: escapeKeyCode } })],
	]),
);

/** Exactly one shell destination is current, the header names it, and its own view is rendered. */
export const navigationConsistency = always(() => {
	const navigation = shellNavigation.current;
	if (navigation.currentItems.length === 0) return true;
	return (
		navigation.currentItems.length === 1 &&
		navigation.headerLabel === navigation.currentItems[0] &&
		navigation.landmarkPresent
	);
});

/** At most one sheet and one alert dialog, and never a backdrop without its popup. */
export const dialogBackdropConsistency = always(() => {
	const counts = overlays.current;
	return (
		counts.sheets <= 1 &&
		counts.alertDialogs <= 1 &&
		counts.sheetBackdrops <= counts.sheets &&
		counts.alertDialogBackdrops <= counts.alertDialogs
	);
});

/** A list's declared header count equals the rows it lists (workspaces and people). */
export const countConsistency = always(() => {
	const { workspaces, people } = listCounts.current;
	return [workspaces, people].every(
		(list) => list === null || list.declared === null || list.declared === list.listed,
	);
});

/** No uncaught exception or console error, and the page is never blank for long. */
export const noErrors = noPageErrors(() => pageHealth.current);

/** The walk reached People and Security, opened the machine revoke confirmation and a sheet or dialog. */
export const adminNavigationWitnessed = eventually(() => witnessProgress.current.visitedPeople)
	.within(witnessBoundSeconds, 'seconds')
	.and(
		eventually(() => witnessProgress.current.machineRevokeConfirmOpened).within(
			witnessBoundSeconds,
			'seconds',
		),
	)
	.and(
		eventually(() => witnessProgress.current.visitedSecurity).within(
			witnessBoundSeconds,
			'seconds',
		),
	)
	.and(
		eventually(() => witnessProgress.current.dialogOrSheetOpened).within(
			witnessBoundSeconds,
			'seconds',
		),
	);
