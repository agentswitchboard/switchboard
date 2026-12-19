/**
 * Bombadil specification for the admin surfaces (admin-surfaces-app.tsx): the signed-in shell's
 * Workspaces (with its machine enrollment-revoke control), People and Security destinations, the
 * ones the live shell links. Properties come from the signed-in shell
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
	readViewportSize,
	weightedClickTree,
	type LabelledClickTarget,
} from '#sign-in-test-support/bombadil/bombadil-spec-dom';
import {
	areAdminListCountsConsistent,
	isShellNavigationConsistent,
	readAdminListCounts,
	readShellNavigation,
	arePhoneInputsReadable,
	isAppViewportZoomLocked,
	hasNoFixedInsideMain,
	hasNoHorizontalOverflow,
	readLayoutHealth,
	readActiveDestinationLabel,
	readableText,
} from '#sign-in-test-support/bombadil/bombadil-spec-predicates';

const witnessBoundSeconds = 12;
/** Seconds a freshly loaded page may take to render the fixture before navigation is judged. */
const mountBoundSeconds = 5;
const viewport = extract((state) => readViewportSize(state));
const layout = extract((state) => readLayoutHealth(state.document, state.window));
export const noHorizontalOverflow = always(() => hasNoHorizontalOverflow(layout.current));
export const appViewportZoomLocked = always(() => isAppViewportZoomLocked(layout.current));
export const phoneInputsReadable = always(() => arePhoneInputsReadable(layout.current));
export const noFixedInsideMain = always(() => hasNoFixedInsideMain(layout.current));
const escapeKeyCode = 27;

const shellNavigation = extract((state) => readShellNavigation(state.document, state.window));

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

const listCounts = extract((state) => readAdminListCounts(state.document));

const pageHealth = extract((state) => readPageHealth(state));

const witnessProgress = extract((state) => {
	const current = readActiveDestinationLabel(state.document, state.window);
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
			document.querySelectorAll(
				'aside[data-sb-rail] nav[aria-label="Signed-in navigation"] button, nav[aria-label="Tab navigation"] button',
			),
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
		...labelledTargets(
			'revokeMachine',
			inScope(
				'#revoke-machine button[type="submit"], #revoke-machine button[data-sb-confirm-phase="idle"]',
			),
			view,
		),
		...labelledTargets(
			'confirmRevoke',
			inScope('#revoke-machine button[data-sb-confirm-phase="armed"]'),
			view,
		),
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
					confirmRevoke: 12,
					joinRequestDecision: 3,
					dialogControl: 4,
					peopleRemoval: 2,
					securityControl: 1,
				},
				view: viewport.current,
			}),
		],
		[1, leaf<ActionTemplate>({ PressKey: { code: escapeKeyCode } })],
	]),
);

/**
 * The fixture renders within a few seconds of loading, and from then on exactly one shell
 * destination is current, the header names it, and its own view is rendered. Losing the current
 * marker or the view after that is a violation, not a pass (an empty page is `noErrors`'s).
 */
export const navigationConsistency = eventually(() => shellNavigation.current.mounted)
	.within(mountBoundSeconds, 'seconds')
	.and(always(() => isShellNavigationConsistent(shellNavigation.current)));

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

/**
 * A shown Workspaces view declares "Active Workspaces (n)" equal to its rows; People's optional
 * "Members (n)", when shown, equals its member rows.
 */
export const countConsistency = always(() => areAdminListCountsConsistent(listCounts.current));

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
