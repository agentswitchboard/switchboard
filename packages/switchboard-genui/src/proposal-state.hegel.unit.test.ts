import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';

import {
	reduceProposalState,
	transitionProposalState,
	type EditableProposal,
	type ProposalEvent,
	type ProposalState,
	type ProposalTransitionResult,
} from './proposal-state';

interface SamplePayload {
	readonly name: string;
	readonly revision: number;
}

const hegelSettings = {
	testCases: 200,
	seed: 20261202,
	derandomize: true,
	database: hegel.Database.disabled,
};

const samplePayloadGenerator = generators.record({
	name: generators.sampledFrom(['staging', 'production', 'analytics', 'qa-runners', 'mobile-ci']),
	revision: generators.integers({ minValue: 0, maxValue: 50 }),
});

const proposalGenerator: generators.Generator<EditableProposal<SamplePayload>> = generators
	.record({
		idSuffix: generators.sampledFrom(['a1', 'b2', 'c3', 'd4', 'e5', 'f6']),
		payload: samplePayloadGenerator,
		destructive: generators.booleans(),
	})
	.map(({ idSuffix, payload, destructive }) => ({
		proposalId: `prop-${idSuffix}`,
		payload,
		advisoryTitle: `Advisory ${payload.name}`,
		confirmLabel: destructive ? 'Confirm remove' : 'Create',
		destructive,
	}));

const proposalEventGenerator: generators.Generator<ProposalEvent<SamplePayload>> = generators.oneOf(
	proposalGenerator.map((proposal): ProposalEvent<SamplePayload> => ({ kind: 'open', proposal })),
	samplePayloadGenerator.map((payload): ProposalEvent<SamplePayload> => ({
		kind: 'update',
		payload,
	})),
	generators
		.sampledFrom([
			'Central unavailable',
			'Timed out waiting for response',
			'Transient rate limit',
		] as const)
		.map((reason): ProposalEvent<SamplePayload> => ({ kind: 'failed', reason })),
	generators.sampledFrom([
		{ kind: 'submit' },
		{ kind: 'confirm-destructive' },
		{ kind: 'cancel-destructive' },
		{ kind: 'settled' },
		{ kind: 'discard' },
		{ kind: 'org-switch' },
	] as const),
);

const eventSequenceGenerator = generators.arrays(proposalEventGenerator, {
	minSize: 1,
	maxSize: 30,
});

describe('Tier 2 Hegel PBT: EditableProposal max-1 state machine (R9)', () => {
	it('holds max-1 draft guard, destructive confirm gate, org-switch reset, and failure edit preservation across arbitrary event sequences', () => {
		hegel.test((tc) => {
			const events = tc.draw(eventSequenceGenerator);
			let state: ProposalState<SamplePayload> = { kind: 'none' };

			for (const event of events) {
				const reduced: ProposalTransitionResult<SamplePayload> = reduceProposalState(state, event);
				const next: ProposalState<SamplePayload> = reduced.state;
				expect(transitionProposalState(state, event)).toEqual(next);

				// (a) Max-1 active proposal: a second open NEVER overwrites an active draft.
				if (event.kind === 'open' && state.kind !== 'none') {
					expect(reduced.blockedByActiveProposal).toBe(true);
					expect(reduced.blockedReason).toBeDefined();
					expect(next).toBe(state);
					expect(next.kind).toBe(state.kind);
					if (next.kind !== 'none') {
						expect(next.proposal).toEqual(state.proposal);
					}
				} else {
					expect(reduced.blockedByActiveProposal).toBe(false);
				}

				// (b) Destructive proposals NEVER reach submitting without passing through confirming.
				if (next.kind === 'submitting' && next.proposal.destructive) {
					const stayedSubmitting = state.kind === 'submitting';
					const confirmedFromDialog =
						state.kind === 'confirming' && event.kind === 'confirm-destructive';
					expect(stayedSubmitting || confirmedFromDialog).toBe(true);
				}

				if (
					event.kind === 'submit' &&
					(state.kind === 'editing' || state.kind === 'failed-retryable')
				) {
					if (state.proposal.destructive) {
						expect(next.kind).toBe('confirming');
					} else {
						expect(next.kind).toBe('submitting');
					}
				}

				// (c) org-switch, discard, and settled ALWAYS reset to none.
				if (event.kind === 'org-switch' || event.kind === 'discard' || event.kind === 'settled') {
					expect(next).toEqual({ kind: 'none' });
				}

				// (d) failed from submitting ALWAYS preserves the exact edited payload in failed-retryable.
				if (event.kind === 'failed' && state.kind === 'submitting') {
					expect(next).toEqual({
						kind: 'failed-retryable',
						proposal: state.proposal,
						reason: event.reason,
					});
				}

				state = next;
			}
		}, hegelSettings);
	});
});
