import {
	reduceProposalState,
	type ProposalState,
	type TrustedDestructiveTarget,
} from '@agent-collaboration/switchboard-genui';

import {
	buildEditableProposalFromSection,
	buildProposalView,
	extractProposalFromView,
	type AuthFastSearchHit,
} from './auth-fast-search';
import {
	validateSwitchboardComposedView,
	type ComposerDestination,
	type DetailDrawerSize,
	type EditableProposalSection,
	type KnownPasskeySummary,
	type SwitchboardComposedView,
	type SwitchboardDetailDrawerView,
	type SwitchboardProgressiveView,
	type SwitchboardProposalPayload,
	type SwitchboardReadOnlySection,
} from './switchboard-catalog';

export type ActiveDetailDrawerState =
	| { readonly kind: 'none' }
	| {
			readonly kind: 'local';
			readonly view: SwitchboardDetailDrawerView;
	  }
	| {
			readonly kind: 'stream-loading';
			readonly title: string;
			readonly subtitle: string | null;
			readonly size: DetailDrawerSize;
			readonly sections: readonly SwitchboardReadOnlySection[];
	  }
	| {
			readonly kind: 'stream-ready';
			readonly view: SwitchboardDetailDrawerView;
	  };

/**
 * Client-owned `Open … page` call to action for an inline destination preview. Paired with the
 * exact view object it was created for, so it only renders while that preview is displayed and
 * disappears on its own when any later transition replaces the inline view.
 */
export interface InlineDestinationCta {
	readonly destination: ComposerDestination;
	readonly view: SwitchboardComposedView;
}

export interface ScopedPanelState {
	readonly orgKey: string;
	readonly proposalState: ProposalState<SwitchboardProposalPayload>;
	readonly activeProposalView: SwitchboardComposedView | null;
	readonly activeDetailDrawer: ActiveDetailDrawerState;
	readonly draftBlockedNotice: string | null;
	readonly activeViewOverride: SwitchboardComposedView | null;
	readonly inlineDestinationCta: InlineDestinationCta | null;
	/**
	 * The open draft view the person returned to the page from (backdrop click or Escape). While
	 * that same draft is the only thing the bar shows, the page stays interactive and the draft
	 * stays preserved. Any new view, stream, error, notice or draft re-engages the bar on its own,
	 * because the displayed view no longer matches this one.
	 */
	readonly pageReturnedDraftView: SwitchboardComposedView | null;
}

export function createInitialPanelState(orgKey: string): ScopedPanelState {
	return {
		orgKey,
		proposalState: { kind: 'none' },
		activeProposalView: null,
		activeDetailDrawer: { kind: 'none' },
		draftBlockedNotice: null,
		activeViewOverride: null,
		inlineDestinationCta: null,
		pageReturnedDraftView: null,
	};
}

/**
 * Returns attention to the page: clears every non-draft surface (stream-owned drawer, inline view,
 * notice) and remembers the open draft, if any, so the page un-dims while the draft is preserved.
 */
export function applyReturnToPage(current: ScopedPanelState): ScopedPanelState {
	return {
		...clearStreamOwnedDrawer(current),
		activeViewOverride: current.activeProposalView,
		draftBlockedNotice: null,
		pageReturnedDraftView: current.activeProposalView,
	};
}

/** The destination CTA to render for `displayedView`, or null when it belongs to another view. */
export function resolveInlineDestinationCta(
	state: ScopedPanelState,
	displayedView: SwitchboardComposedView | null,
): ComposerDestination | null {
	const cta = state.inlineDestinationCta;
	return cta !== null && displayedView !== null && cta.view === displayedView
		? cta.destination
		: null;
}

export function proposalBadgeFor(
	proposal: { readonly destructive: boolean } | null,
): 'proposal' | 'destructive' | null {
	return proposal === null ? null : proposal.destructive ? 'destructive' : 'proposal';
}

export function classifySwitchboardViewPhase(view: SwitchboardComposedView): 'ready' | 'clarified' {
	return view.mode === 'clarify' ? 'clarified' : 'ready';
}

/**
 * Prepares panel state when a new Tier-1 stream starts:
 * - Clears any stale non-draft inline `activeViewOverride` so progressive read-only `show`
 *   results paint immediately (P2-1).
 * - Clears any prior stream-owned drawer while preserving any active trusted proposal draft.
 */
export function preparePanelForNewStream(current: ScopedPanelState): ScopedPanelState {
	const keepsDraftOverride =
		current.activeProposalView !== null &&
		current.activeViewOverride === current.activeProposalView;
	const clearsDrawer =
		current.activeDetailDrawer.kind === 'stream-loading' ||
		current.activeDetailDrawer.kind === 'stream-ready';
	return {
		...current,
		activeViewOverride: keepsDraftOverride ? current.activeProposalView : null,
		activeDetailDrawer: clearsDrawer ? { kind: 'none' } : current.activeDetailDrawer,
	};
}

export function applyProgressiveStreamView(
	current: ScopedPanelState,
	partial: SwitchboardProgressiveView,
): ScopedPanelState {
	if (partial.mode === 'detail-drawer') {
		return {
			...current,
			activeDetailDrawer: {
				kind: 'stream-loading',
				title: partial.title,
				subtitle: partial.subtitle,
				size: partial.size,
				sections: partial.sections,
			},
		};
	}
	return current;
}

export function applyCompletedStreamView(
	current: ScopedPanelState,
	completedView: SwitchboardComposedView,
): ScopedPanelState {
	if (completedView.mode === 'detail-drawer') {
		return {
			...current,
			activeDetailDrawer: { kind: 'stream-ready', view: completedView },
		};
	}
	const incomingProposal = extractProposalFromView(completedView);
	if (incomingProposal === null) {
		return { ...current, activeViewOverride: completedView };
	}
	const reduced = reduceProposalState(current.proposalState, {
		kind: 'open',
		proposal: incomingProposal,
	});
	if (reduced.blockedByActiveProposal) {
		return {
			...current,
			activeViewOverride: current.activeProposalView,
			draftBlockedNotice:
				reduced.blockedReason ??
				'Finish or discard the active draft before opening another proposal.',
		};
	}
	return {
		...current,
		proposalState: reduced.state,
		activeProposalView: completedView,
		draftBlockedNotice: null,
		activeViewOverride: completedView,
	};
}

/**
 * Clears any stream-owned drawer when a stream fails, times out, or is dismissed (P1-2),
 * while explicitly preserving an active trusted proposal draft.
 */
export function clearStreamOwnedDrawer(current: ScopedPanelState): ScopedPanelState {
	if (
		current.activeDetailDrawer.kind === 'stream-loading' ||
		current.activeDetailDrawer.kind === 'stream-ready'
	) {
		return { ...current, activeDetailDrawer: { kind: 'none' } };
	}
	return current;
}

/**
 * Settles a committed workspace/passkey proposal and clears any stream-owned drawer in one
 * atomic transition (R2 P1-1).
 */
export function applyCommittedProposalSettlement(current: ScopedPanelState): ScopedPanelState {
	return {
		...clearStreamOwnedDrawer(current),
		proposalState: reduceProposalState(current.proposalState, { kind: 'settled' }).state,
		activeProposalView: null,
		activeViewOverride: null,
		draftBlockedNotice: null,
	};
}

/**
 * Handles inline Close based on the actual displayed surface (R2 P1-1): closing a progressive
 * or read-only inline view clears only the stream surface and preserves any active draft.
 */
export function applyInlineClear(
	current: ScopedPanelState,
	closingNonDraftSurface: boolean,
): ScopedPanelState {
	if (closingNonDraftSurface) {
		return {
			...clearStreamOwnedDrawer(current),
			activeViewOverride: current.activeProposalView,
			draftBlockedNotice: null,
		};
	}
	return {
		...clearStreamOwnedDrawer(current),
		proposalState: reduceProposalState(current.proposalState, { kind: 'discard' }).state,
		activeProposalView: null,
		activeViewOverride: null,
		draftBlockedNotice: null,
	};
}

export function applyProposalDiscard(current: ScopedPanelState): ScopedPanelState {
	const showingProposalOnly =
		current.activeProposalView === null ||
		current.activeViewOverride === current.activeProposalView;
	const base = showingProposalOnly ? clearStreamOwnedDrawer(current) : current;
	return {
		...base,
		proposalState: reduceProposalState(current.proposalState, { kind: 'discard' }).state,
		activeProposalView: null,
		draftBlockedNotice: null,
		activeViewOverride: showingProposalOnly ? null : current.activeViewOverride,
	};
}

export function applyDrawerEscalation(
	current: ScopedPanelState,
	section: EditableProposalSection,
): { readonly nextState: ScopedPanelState; readonly openedView: SwitchboardComposedView | null } {
	const escalatedProposal = buildEditableProposalFromSection(section, 'drawer-escalate');
	const proposalView = buildProposalView(
		escalatedProposal,
		escalatedProposal.destructive
			? 'Confirm removal carefully; this cannot be undone.'
			: 'Review and edit before submitting.',
	);
	const reduced = reduceProposalState(current.proposalState, {
		kind: 'open',
		proposal: escalatedProposal,
	});
	if (reduced.blockedByActiveProposal) {
		return {
			nextState: {
				...current,
				activeDetailDrawer: { kind: 'none' },
				draftBlockedNotice:
					reduced.blockedReason ??
					'Finish or discard the active draft before opening another proposal.',
			},
			openedView: null,
		};
	}
	return {
		nextState: {
			...current,
			activeDetailDrawer: { kind: 'none' },
			proposalState: reduced.state,
			activeProposalView: proposalView,
			draftBlockedNotice: null,
			activeViewOverride: proposalView,
		},
		openedView: proposalView,
	};
}

export function buildTrustedPasskeyTargets(
	knownPasskeys: readonly KnownPasskeySummary[],
): readonly TrustedDestructiveTarget[] {
	return knownPasskeys.map((pk) => ({
		id: pk.id,
		displayName: pk.label,
		consequence: 'Removing this passkey immediately revokes it for sign-in and cannot be undone.',
	}));
}

export function applyFastSearchHit(
	current: ScopedPanelState,
	hit: AuthFastSearchHit,
): {
	readonly nextState: ScopedPanelState;
	readonly localView: SwitchboardComposedView | null;
	readonly dismissStream: boolean;
} {
	if (hit.kind === 'detail-drawer') {
		const validated = validateSwitchboardComposedView(hit.view);
		if (validated.kind !== 'valid' || validated.view.mode !== 'detail-drawer') {
			return {
				nextState: { ...current, activeDetailDrawer: { kind: 'none' } },
				localView: null,
				dismissStream: true,
			};
		}
		return {
			nextState: {
				...current,
				activeDetailDrawer: { kind: 'local', view: validated.view },
			},
			localView: null,
			dismissStream: true,
		};
	}
	if (hit.kind === 'proposal') {
		const reduced = reduceProposalState(current.proposalState, {
			kind: 'open',
			proposal: hit.proposal,
		});
		if (reduced.blockedByActiveProposal) {
			return {
				nextState: {
					...current,
					draftBlockedNotice:
						reduced.blockedReason ??
						'Finish or discard the active draft before opening another proposal.',
				},
				localView: null,
				dismissStream: false,
			};
		}
		return {
			nextState: {
				...current,
				proposalState: reduced.state,
				activeProposalView: hit.view,
				draftBlockedNotice: null,
				activeViewOverride: hit.view,
			},
			localView: hit.view,
			dismissStream: false,
		};
	}
	return {
		nextState: {
			...current,
			activeViewOverride: hit.view,
			inlineDestinationCta:
				hit.kind === 'destination' ? { destination: hit.destination, view: hit.view } : null,
		},
		localView: hit.view,
		dismissStream: false,
	};
}
