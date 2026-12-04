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
import type {
	EditableProposalSection,
	KnownPasskeySummary,
	SwitchboardComposedView,
	SwitchboardDetailDrawerView,
	SwitchboardProposalPayload,
} from './switchboard-catalog';

export interface ScopedPanelState {
	readonly orgKey: string;
	readonly proposalState: ProposalState<SwitchboardProposalPayload>;
	readonly activeProposalView: SwitchboardComposedView | null;
	readonly activeDetailDrawer: SwitchboardDetailDrawerView | null;
	readonly draftBlockedNotice: string | null;
	readonly activeViewOverride: SwitchboardComposedView | null;
}

export function createInitialPanelState(orgKey: string): ScopedPanelState {
	return {
		orgKey,
		proposalState: { kind: 'none' },
		activeProposalView: null,
		activeDetailDrawer: null,
		draftBlockedNotice: null,
		activeViewOverride: null,
	};
}

export function proposalBadgeFor(
	proposal: { readonly destructive: boolean } | null,
): 'proposal' | 'destructive' | null {
	return proposal === null ? null : proposal.destructive ? 'destructive' : 'proposal';
}

export function classifySwitchboardViewPhase(view: SwitchboardComposedView): 'ready' | 'clarified' {
	return view.mode === 'clarify' ? 'clarified' : 'ready';
}

export function applyCompletedStreamView(
	current: ScopedPanelState,
	completedView: SwitchboardComposedView,
): ScopedPanelState {
	if (completedView.mode === 'detail-drawer') {
		return { ...current, activeDetailDrawer: completedView };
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
				activeDetailDrawer: null,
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
			activeDetailDrawer: null,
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
		return {
			nextState: { ...current, activeDetailDrawer: hit.view },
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
		nextState: { ...current, activeViewOverride: hit.view },
		localView: hit.view,
		dismissStream: false,
	};
}
