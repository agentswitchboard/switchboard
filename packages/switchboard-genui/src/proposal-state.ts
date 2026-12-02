/**
 * Generic max-1 active editable proposal contract (E4).
 * Apps supply their own closed payload union; destructive targets are resolved strictly by ID
 * from trusted client state, never from `advisoryTitle`.
 */
export interface EditableProposal<TPayload> {
	readonly proposalId: string;
	readonly payload: TPayload;
	readonly advisoryTitle: string;
	readonly confirmLabel: string;
	readonly destructive: boolean;
}

export type ProposalState<TPayload> =
	| { readonly kind: 'none' }
	| { readonly kind: 'editing'; readonly proposal: EditableProposal<TPayload> }
	| { readonly kind: 'confirming'; readonly proposal: EditableProposal<TPayload> }
	| { readonly kind: 'submitting'; readonly proposal: EditableProposal<TPayload> }
	| {
			readonly kind: 'failed-retryable';
			readonly proposal: EditableProposal<TPayload>;
			readonly reason: string;
	  };

export type ProposalEvent<TPayload> =
	| { readonly kind: 'open'; readonly proposal: EditableProposal<TPayload> }
	| { readonly kind: 'update'; readonly payload: TPayload }
	| { readonly kind: 'submit' }
	| { readonly kind: 'confirm-destructive' }
	| { readonly kind: 'cancel-destructive' }
	| { readonly kind: 'settled' }
	| { readonly kind: 'failed'; readonly reason: string }
	| { readonly kind: 'discard' }
	| { readonly kind: 'org-switch' };

export interface ProposalTransitionResult<TPayload> {
	readonly state: ProposalState<TPayload>;
	readonly blockedByActiveProposal: boolean;
	readonly blockedReason?: string;
}

const activeProposalBlockedReason =
	'Finish or discard the active draft before opening another proposal.';

/**
 * Enforces the R9 max-1 active proposal invariant and returns whether an overlapping `open`
 * event was blocked while preserving the active draft untouched.
 */
export function reduceProposalState<TPayload>(
	state: ProposalState<TPayload>,
	event: ProposalEvent<TPayload>,
): ProposalTransitionResult<TPayload> {
	switch (event.kind) {
		case 'open':
			if (state.kind !== 'none') {
				return {
					state,
					blockedByActiveProposal: true,
					blockedReason: activeProposalBlockedReason,
				};
			}
			return {
				state: { kind: 'editing', proposal: event.proposal },
				blockedByActiveProposal: false,
			};
		case 'update':
			if (state.kind === 'editing' || state.kind === 'failed-retryable') {
				return {
					state: {
						kind: 'editing',
						proposal: { ...state.proposal, payload: event.payload },
					},
					blockedByActiveProposal: false,
				};
			}
			return { state, blockedByActiveProposal: false };
		case 'submit':
			if (state.kind !== 'editing' && state.kind !== 'failed-retryable') {
				return { state, blockedByActiveProposal: false };
			}
			return {
				state: state.proposal.destructive
					? { kind: 'confirming', proposal: state.proposal }
					: { kind: 'submitting', proposal: state.proposal },
				blockedByActiveProposal: false,
			};
		case 'confirm-destructive':
			if (state.kind !== 'confirming') {
				return { state, blockedByActiveProposal: false };
			}
			return {
				state: { kind: 'submitting', proposal: state.proposal },
				blockedByActiveProposal: false,
			};
		case 'cancel-destructive':
			if (state.kind !== 'confirming') {
				return { state, blockedByActiveProposal: false };
			}
			return {
				state: { kind: 'editing', proposal: state.proposal },
				blockedByActiveProposal: false,
			};
		case 'settled':
			return { state: { kind: 'none' }, blockedByActiveProposal: false };
		case 'failed':
			if (state.kind !== 'submitting') {
				return { state, blockedByActiveProposal: false };
			}
			return {
				state: {
					kind: 'failed-retryable',
					proposal: state.proposal,
					reason: event.reason,
				},
				blockedByActiveProposal: false,
			};
		case 'discard':
		case 'org-switch':
			return { state: { kind: 'none' }, blockedByActiveProposal: false };
		default: {
			const unhandled: never = event;
			throw new Error(`Unhandled proposal event: ${JSON.stringify(unhandled)}`);
		}
	}
}

export function transitionProposalState<TPayload>(
	state: ProposalState<TPayload>,
	event: ProposalEvent<TPayload>,
): ProposalState<TPayload> {
	return reduceProposalState(state, event).state;
}
