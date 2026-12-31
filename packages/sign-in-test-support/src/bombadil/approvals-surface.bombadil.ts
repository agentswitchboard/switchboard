/**
 * Bombadil specification for the approvals surface (approvals-surface-app.tsx). Properties come
 * from the M2 approvals inbox contract (PR #76–#78) and D119; see the verify-auth reference
 * `bombadil-ui-exploration.md` for each source. Observations read only what a person sees.
 */
import { always, eventually } from '@antithesishq/bombadil';
import { actions, extract } from '@antithesishq/bombadil/browser';

import {
	labelledTargets,
	noPageErrors,
	readPageHealth,
	readViewportSize,
	weightedClickTree,
	type LabelledClickTarget,
} from '#sign-in-test-support/bombadil/bombadil-spec-dom';
import {
	isApprovalDecisionVisible,
	readApprovalTabCounts,
	arePhoneInputsReadable,
	isAppViewportZoomLocked,
	hasNoFixedInsideMain,
	hasNoHorizontalOverflow,
	readLayoutHealth,
	readableText,
} from '#sign-in-test-support/bombadil/bombadil-spec-predicates';

/** Workspace labels the seed uses; a card's workspace is the one it shows as a whole label. */
const seededWorkspaces = ['staging', 'production-ops'] as const;
const witnessBoundSeconds = 12;
const viewport = extract((state) => readViewportSize(state));
const layout = extract((state) => readLayoutHealth(state.document, state.window));
export const noHorizontalOverflow = always(() => hasNoHorizontalOverflow(layout.current));
export const appViewportZoomLocked = always(() => isAppViewportZoomLocked(layout.current));
export const phoneInputsReadable = always(() => arePhoneInputsReadable(layout.current));
export const noFixedInsideMain = always(() => hasNoFixedInsideMain(layout.current));

type StatusTabs = {
	readonly waiting: number | null;
	readonly decided: number | null;
	readonly all: number | null;
	readonly selected: string | null;
};

type ApprovalCardView = {
	readonly requestId: string;
	readonly status: string;
	readonly workspace: string | null;
	/** Enabled controls other than the details toggle, read-only ID copy buttons, and the workspace filter badge. */
	readonly enabledDecisionControls: number;
};

function countIn(label: string): number | null {
	const match = /\((\d+)\)\s*$/u.exec(label);
	return match?.[1] === undefined ? null : Number(match[1]);
}

const statusTabs = extract((state): StatusTabs => {
	const tabs = [
		...state.document.querySelectorAll('[aria-label="Filter by status"] [role="tab"]'),
	].map((tab) => ({
		label: readableText(tab),
		selected: tab.getAttribute('aria-selected') === 'true',
	}));
	const countFor = (prefix: string): number | null => {
		const tab = tabs.find((candidate) => candidate.label.startsWith(`${prefix} (`));
		return tab === undefined ? null : countIn(tab.label);
	};
	const selected = tabs.find((tab) => tab.selected)?.label.split(' (')[0] ?? null;
	return {
		waiting: countFor('Waiting'),
		decided: countFor('Decided'),
		all: countFor('All'),
		selected,
	};
});

const workspaceChip = extract((state): string | null => {
	const chip = state.document.querySelector(
		'[data-slot="filter-bar-chips"] [data-slot="filter-chip"]',
	);
	return chip?.querySelector('[title]')?.getAttribute('title') ?? null;
});

const approvalCards = extract((state): ApprovalCardView[] =>
	[...state.document.querySelectorAll('[data-sb-approval-card]')].map((card) => {
		const labels = new Set([...card.querySelectorAll('*')].map((element) => readableText(element)));
		const workspaces = seededWorkspaces.filter((workspace) => labels.has(workspace));
		const enabledDecisionControls = [
			...card.querySelectorAll('button, input, textarea, [role="radio"], [role="checkbox"]'),
		].filter(
			(control) =>
				control.getAttribute('aria-expanded') === null &&
				control.getAttribute('data-slot') !== 'copyable-id-button' &&
				!(control.getAttribute('aria-label') ?? '').startsWith('Filter by workspace:') &&
				control.getAttribute('aria-disabled') !== 'true' &&
				!(
					(control instanceof HTMLButtonElement ||
						control instanceof HTMLInputElement ||
						control instanceof HTMLTextAreaElement) &&
					control.disabled
				),
		).length;
		return {
			requestId: card.getAttribute('data-sb-approval-card') ?? '',
			status: card.getAttribute('data-sb-approval-status') ?? '',
			workspace: workspaces.length === 1 ? (workspaces[0] ?? null) : null,
			enabledDecisionControls,
		};
	}),
);

const pageHealth = extract((state) => readPageHealth(state));

const witnessProgress = extract((state) => {
	const tabs = [...state.document.querySelectorAll('[aria-label="Filter by status"] [role="tab"]')];
	const selected = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true');
	const chip = state.document.querySelector(
		'[data-slot="filter-bar-chips"] [data-slot="filter-chip"]',
	);
	return {
		statusTabSwitched: selected !== undefined && !readableText(selected).startsWith('Waiting'),
		workspaceFilterApplied: chip !== null,
		// The rendered tab counts moved off the fixture's start: a decision and its visible effect.
		decisionRecorded: isApprovalDecisionVisible(readApprovalTabCounts(state.document)),
	};
});

const clickTargets = extract((state): LabelledClickTarget[] => {
	const document = state.document;
	const view = state.window;
	const waitingCards = [...document.querySelectorAll('[data-sb-approval-card]')].filter(
		(card) => card.getAttribute('data-sb-approval-status') === 'waiting',
	);
	const decisionButtons = waitingCards.flatMap((card) =>
		[...card.querySelectorAll('button')].filter(
			(button) =>
				button.getAttribute('aria-expanded') === null &&
				button.getAttribute('data-slot') !== 'copyable-id-button' &&
				!(button.getAttribute('aria-label') ?? '').startsWith('Filter by workspace:'),
		),
	);
	return [
		...labelledTargets(
			'statusTab',
			document.querySelectorAll('[aria-label="Filter by status"] [role="tab"]'),
			view,
		),
		...labelledTargets(
			'workspacePicker',
			document.querySelectorAll('button[aria-label="Filter by workspace"]'),
			view,
		),
		...labelledTargets(
			'workspaceOption',
			document.querySelectorAll('.filter-picker-popup button[aria-pressed]'),
			view,
		),
		...labelledTargets(
			'clearWorkspaceChip',
			document.querySelectorAll('button[aria-label="Clear Workspace filter"]'),
			view,
		),
		...labelledTargets(
			'workspaceBadge',
			document.querySelectorAll(
				'[data-sb-approval-card] button[aria-label^="Filter by workspace:"]',
			),
			view,
		),
		...labelledTargets('decision', decisionButtons, view),
		...labelledTargets(
			'detailsToggle',
			document.querySelectorAll('[data-sb-approval-card] button[aria-expanded]'),
			view,
		),
	];
});

export const approvalsActions = actions(() =>
	weightedClickTree({
		targets: clickTargets.current,
		weights: {
			statusTab: 4,
			workspacePicker: 3,
			workspaceOption: 6,
			clearWorkspaceChip: 3,
			workspaceBadge: 1,
			decision: 4,
			detailsToggle: 1,
		},
		view: viewport.current,
	}),
);

/** Inbox contract: Waiting and Decided partition All, so their counts add up to All's. */
export const tabCountConservation = always(() => {
	const { waiting, decided, all } = statusTabs.current;
	return waiting === null || decided === null || all === null || waiting + decided === all;
});

/** Terminal cards are receipts: only the details toggle, read-only ID copy buttons, and workspace filter stay live (m2 approvals, D119). */
export const terminalCardsLocked = always(() =>
	approvalCards.current
		.filter((card) => card.status !== 'waiting')
		.every((card) => card.enabledDecisionControls === 0),
);

/**
 * With a workspace chip, every listed card is in that workspace; without one, the list holds
 * exactly as many cards as the selected status tab counts.
 */
export const filterChipMatchesCards = always(() => {
	const chip = workspaceChip.current;
	const cards = approvalCards.current;
	if (chip !== null) return cards.every((card) => card.workspace === chip);
	const tabs = statusTabs.current;
	const expected =
		tabs.selected === 'Waiting'
			? tabs.waiting
			: tabs.selected === 'Decided'
				? tabs.decided
				: tabs.selected === 'All'
					? tabs.all
					: null;
	return expected === null || cards.length === expected;
});

/** No uncaught exception or console error, and the page is never blank for long. */
export const noErrors = noPageErrors(() => pageHealth.current);

/** The walk switched status tabs, applied a workspace filter and recorded a decision. */
export const tabFilterDecisionWitnessed = eventually(
	() => witnessProgress.current.statusTabSwitched,
)
	.within(witnessBoundSeconds, 'seconds')
	.and(
		eventually(() => witnessProgress.current.workspaceFilterApplied).within(
			witnessBoundSeconds,
			'seconds',
		),
	)
	.and(
		eventually(() => witnessProgress.current.decisionRecorded).within(
			witnessBoundSeconds,
			'seconds',
		),
	);
