import { z } from 'zod';

z.config({ jitless: true });

/**
 * Generic max-1 active editable proposal contract (E4).
 * Apps supply their own closed payload union; live streaming proxy connects in DEL-UI-3.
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

export function transitionProposalState<TPayload>(
	state: ProposalState<TPayload>,
	event: ProposalEvent<TPayload>,
): ProposalState<TPayload> {
	switch (event.kind) {
		case 'open':
			return { kind: 'editing', proposal: event.proposal };
		case 'update':
			if (state.kind === 'editing' || state.kind === 'failed-retryable') {
				return {
					kind: 'editing',
					proposal: { ...state.proposal, payload: event.payload },
				};
			}
			return state;
		case 'submit':
			if (state.kind !== 'editing' && state.kind !== 'failed-retryable') return state;
			return state.proposal.destructive
				? { kind: 'confirming', proposal: state.proposal }
				: { kind: 'submitting', proposal: state.proposal };
		case 'confirm-destructive':
			if (state.kind !== 'confirming') return state;
			return { kind: 'submitting', proposal: state.proposal };
		case 'cancel-destructive':
			if (state.kind !== 'confirming') return state;
			return { kind: 'editing', proposal: state.proposal };
		case 'settled':
			return { kind: 'none' };
		case 'failed':
			if (state.kind !== 'submitting') return state;
			return { kind: 'failed-retryable', proposal: state.proposal, reason: event.reason };
		case 'discard':
		case 'org-switch':
			return { kind: 'none' };
		default: {
			const unhandled: never = event;
			throw new Error(`Unhandled proposal event: ${JSON.stringify(unhandled)}`);
		}
	}
}
