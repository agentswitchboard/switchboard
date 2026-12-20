import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import type { KeyLifecycleAuthority } from './key-lifecycle-model';
import {
	signingKeySummarySchema,
	signingKeyLifecycleSummarySchema,
	sortSigningKeys,
	evaluateSigningKeyActivateEligibility,
	evaluateSigningKeyRetireEligibility,
	evaluateSigningKeyRevokeEligibility,
	evaluateSigningKeyStageEligibility,
	type SigningKeyOperationState,
	type SigningKeySummary,
	type SigningKeyStatus,
} from './signing-key-model';
const staged: SigningKeySummary = {
	kid: 'a',
	shortKid: 'a',
	algorithm: 'Ed25519',
	status: 'staged',
	lifecycleGeneration: 0,
	stagedAtLabel: 'Monday',
	stageReady: false,
	stageReadyAtLabel: null,
	stageRemainingLabel: null,
	activatedAtLabel: null,
	gracedAtLabel: null,
	graceEndsAtLabel: null,
	graceRemainingLabel: null,
	retireReady: false,
	retiredAtLabel: null,
	revokedAtLabel: null,
};
const summary = {
	scope: { label: 'Research', identifier: null },
	activeKid: null,
	custodySummary: 'Managed',
	lastUpdatedLabel: 'Now',
	keys: [staged],
};
const statuses: SigningKeyStatus[] = ['active', 'staged', 'grace', 'retired', 'revoked'];
it('preserves generation zero and orders by status, newest generation, then identifier', () => {
	expect(signingKeyLifecycleSummarySchema.parse(summary)).toEqual(summary);
	for (const patch of [{ kid: '' }, { lifecycleGeneration: -1 }, { other: true }])
		expect(signingKeySummarySchema.safeParse({ ...staged, ...patch }).success).toBe(false);
	const ordered = [
		...statuses.map((status) => ({ ...staged, status })),
		{ ...staged, lifecycleGeneration: 1 },
		{ ...staged, kid: 'b' },
	];
	const sorted = sortSigningKeys(ordered.toReversed());
	expect(sorted.map((item) => item.status)).toEqual([
		'active',
		'staged',
		'staged',
		'staged',
		'grace',
		'retired',
		'revoked',
	]);
	expect(sorted.slice(1, 4).map((item) => [item.lifecycleGeneration, item.kid])).toEqual([
		[1, 'a'],
		[0, 'a'],
		[0, 'b'],
	]);
});
it('gates both staged and grace retirement independently of activation readiness', () => {
	for (const status of ['staged', 'grace'] as const)
		for (const retireReady of [false, true]) {
			expect(
				evaluateSigningKeyRetireEligibility(
					{ ...staged, status, retireReady, stageReady: !retireReady },
					{ kind: 'can_manage' },
					{ kind: 'idle' },
				).allowed,
			).toBe(retireReady);
		}
});
it('preserves the owner transition table across timing, status, access and busy combinations', () => {
	const authorities: KeyLifecycleAuthority[] = [
		{ kind: 'can_manage' },
		{ kind: 'step_up_required', reason: 'Verify' },
		{ kind: 'read_only', reason: 'Observer' },
	];
	const operations: SigningKeyOperationState[] = [
		{ kind: 'idle' },
		{ kind: 'succeeded', summary: 'Done' },
		{ kind: 'failed', message: 'Retry' },
		{ kind: 'staging' },
		{ kind: 'activating', kid: 'a' },
		{ kind: 'retiring', kid: 'a' },
		{ kind: 'revoking', kid: 'a' },
	];
	const reached = new Set<string>();
	let count = 0;
	hegel.test(
		(tc: hegel.TestCase): void => {
			const authority = tc.draw(generators.sampledFrom(authorities));
			const op = tc.draw(generators.sampledFrom(operations));
			const allowed =
				authority.kind === 'can_manage' && ['idle', 'failed', 'succeeded'].includes(op.kind);
			const stageReady = tc.draw(generators.booleans());
			const retireReady = tc.draw(generators.booleans());
			for (const status of statuses) {
				const item = { ...staged, status, stageReady, retireReady };
				expect(
					evaluateSigningKeyStageEligibility({ ...summary, keys: [item] }, authority, op).allowed,
				).toBe(allowed && status !== 'staged');
				expect(evaluateSigningKeyActivateEligibility(item, authority, op).allowed).toBe(
					allowed && status === 'staged' && stageReady,
				);
				expect(evaluateSigningKeyRetireEligibility(item, authority, op).allowed).toBe(
					allowed && ['grace', 'staged'].includes(status) && retireReady,
				);
				expect(evaluateSigningKeyRevokeEligibility(item, authority, op).allowed).toBe(
					allowed && (status === 'active' || status === 'grace'),
				);
			}
			reached.add(authority.kind);
			reached.add(op.kind);
			count++;
		},
		{ derandomize: true, testCases: 100, database: hegel.Database.disabled },
	);
	expect(count).toBeGreaterThanOrEqual(100);
	expect(reached).toEqual(new Set([...operations, ...authorities].map((item) => item.kind)));
});
