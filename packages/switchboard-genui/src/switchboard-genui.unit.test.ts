import { createSpecStreamCompiler, type Spec } from '@json-render/core';
import { describe, expect, it } from 'vitest';

import {
	buildLocalComposedSpec,
	matchPromptToLocalIntent,
	type LocalComposerIntent,
} from './composer/local-fast-search';
import { transitionProposalState } from './proposal-state';

describe('packages/switchboard-genui', () => {
	it('compiles streamed RFC 6902 JSONL patches into a valid Spec', () => {
		const compiler = createSpecStreamCompiler<Spec>();
		compiler.push('{"op":"add","path":"/root","value":"stack"}\n');
		compiler.push(
			'{"op":"add","path":"/elements/stack","value":{"type":"SectionStack","props":{"badgeLabel":"Proposal","badgeTone":"composer","title":"Create workspace"},"children":[]}}\n',
		);
		const spec = compiler.getResult();
		expect(spec.root).toBe('stack');
		expect(Object.keys(spec.elements)).toEqual(['stack']);
	});

	it('resolves Tier-0 local fast-search intents without a network call', () => {
		expect(matchPromptToLocalIntent('Create staging workspace')).toBe('propose-workspace');
		expect(matchPromptToLocalIntent('Connect my Mac Studio')).toBe('clarify-machines');
		expect(matchPromptToLocalIntent('What needs approval?')).toBe('show-approvals');

		const intents: readonly LocalComposerIntent[] = [
			'show-approvals',
			'propose-workspace',
			'clarify-machines',
		];
		for (const intent of intents) {
			const spec = buildLocalComposedSpec(intent, {
				organizationName: 'staging',
				pendingApprovalCount: 2,
			});
			expect(spec.root).toBe('stack');
		}
	});

	it('enforces the generic max-1 EditableProposal state transitions', () => {
		const initial = { kind: 'none' } as const;
		const editing = transitionProposalState<{ readonly name: string }>(initial, {
			kind: 'open',
			proposal: {
				proposalId: 'prop-1',
				payload: { name: 'staging' },
				advisoryTitle: 'Create workspace',
				confirmLabel: 'Create',
				destructive: true,
			},
		});
		expect(editing.kind).toBe('editing');

		const confirming = transitionProposalState(editing, { kind: 'submit' });
		expect(confirming.kind).toBe('confirming');

		const submitting = transitionProposalState(confirming, { kind: 'confirm-destructive' });
		expect(submitting.kind).toBe('submitting');

		const retryable = transitionProposalState(submitting, {
			kind: 'failed',
			reason: 'Timeout',
		});
		expect(retryable.kind).toBe('failed-retryable');

		const cleared = transitionProposalState(retryable, { kind: 'org-switch' });
		expect(cleared.kind).toBe('none');
	});
});
