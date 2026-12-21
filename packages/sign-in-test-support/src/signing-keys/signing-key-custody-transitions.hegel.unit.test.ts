import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import {
	transitionCustody,
	emptyCustodyState,
	advancePureWatermark,
	type PureCustodyState,
} from '#sign-in-test-support/signing-keys/signing-key-custody-transitions';

type Request = Parameters<typeof transitionCustody>[1];
type StripMetadata<TRequest> = TRequest extends Request
	? Omit<TRequest, 'identity' | 'opId' | 'expectedGen'>
	: never;
type Action = StripMetadata<Request>;
type Outcome = ReturnType<typeof transitionCustody>['outcome'];
it('tracks slot occupancy, retry results and monotone epochs through generated custody histories', () => {
	const reached = new Set<string>();
	hegel.test(
		(trial) => {
			let state = emptyCustodyState();
			let now = 1000;
			let identity = 'first';
			let seq = 0;
			const unique = (): string => String(++seq);
			function apply(action: Action, expected: Outcome = 'committed'): void {
				const request: Request = {
					...action,
					expectedGen: state.generation,
					identity,
					opId: unique(),
				};
				const previous = state;
				const result = transitionCustody(previous, request, now);
				expect(result.outcome).toBe(expected);
				state = result.state;
				if (expected === 'committed') {
					const bump = action.kind === 'rewrap' || action.kind === 'fenceOldDatabase' ? 0 : 1;
					expect(state.generation).toBe(previous.generation + bump);
					expect(state.epoch).toBe(
						action.kind === 'beginRecovery' ? action.attestedEpoch + 1 : previous.epoch,
					);
					expect(transitionCustody(state, request, now + 1)).toEqual({
						state,
						outcome: 'acknowledged-prior',
					});
					expect(transitionCustody(state, { ...request, identity: 'different' }, now)).toEqual({
						state,
						outcome: 'operation-id-reused',
					});
					reached.add('retry');
					reached.add('reuse');
				} else expect(state).toBe(previous);
				const occupied = [state.active, state.grace, state.staged].flatMap((key) =>
					key ? [key.kid] : [],
				);
				expect(new Set(occupied).size).toBe(occupied.length);
				reached.add(expected === 'committed' ? action.kind : expected);
			}
			function rotate(kid: string): void {
				const old = state.active ?? state.grace;
				apply({ kind: 'stage', kid, envelope: unique() });
				expect(state.staged?.kid).toBe(kid);
				apply({ kind: 'activate', kid });
				expect(state.active?.kid).toBe(kid);
				expect(state.staged).toBeNull();
				expect(state.grace).toEqual(old);
			}
			function emergency(grace: PureCustodyState['grace']): void {
				const kid = state.active?.kid;
				if (!kid) throw new Error('expected active key');
				apply({ kind: 'revoke', kid });
				expect(state.active).toBeNull();
				expect(state.grace).toEqual(grace);
				rotate(unique());
				reached.add(grace ? 'emergency-grace' : 'emergency-empty');
			}
			apply({ kind: 'genesis', kid: unique(), envelope: unique() });
			const steps = trial.draw(
				generators.arrays(
					generators.sampledFrom(['recover', 'emergency', 'rewrap', 'other', 'statement'] as const),
					{ minSize: 1, maxSize: 12 },
				),
			);
			for (const step of steps) {
				const key = state.active;
				if (!key) throw new Error('missing active');
				const kid = key.kid;
				if (step === 'recover') {
					apply({ kind: 'fenceOldDatabase' });
					expect(state.mode).toBe('fenced');
					apply({ kind: 'stage', kid: unique(), envelope: unique() }, 'guard-rejected');
					identity = unique();
					const attestedEpoch =
						state.epoch + trial.draw(generators.integers({ minValue: 0, maxValue: 10000 }));
					const replacement = unique();
					apply({ kind: 'beginRecovery', kid: replacement, envelope: unique(), attestedEpoch });
					expect(state.mode).toBe('recovering');
					expect(state.active).toBeNull();
					apply(
						{ kind: 'beginRecovery', kid: unique(), envelope: unique(), attestedEpoch },
						'already-staged',
					);
					apply({ kind: 'completeRecovery', kid: replacement });
					expect(state.mode).toBe('normal');
					expect(state.active?.kid).toBe(replacement);
				} else if (step === 'emergency') {
					emergency(null);
				} else if (step === 'rewrap') {
					const envelope = unique();
					apply({ kind: 'rewrap', kid, oldEnvelope: key.envelope, envelope });
					expect(state.active).toEqual({ ...key, envelope });
					apply({ kind: 'rewrap', kid, oldEnvelope: key.envelope, envelope }, 'guard-rejected');
				} else {
					const exp = now + trial.draw(generators.integers({ minValue: 1, maxValue: 10368000 }));
					const mark = { identity, kid, exp, track: step };
					state = advancePureWatermark(state, mark);
					state = advancePureWatermark(state, { ...mark, exp: now });
					expect(state.active?.[step]).toBe(exp);
					rotate(unique());
					apply({ kind: 'stage', kid: unique(), envelope: unique() }, 'RotationBusy');
					if (trial.draw(generators.sampledFrom([true, false]))) emergency(state.grace);
					now = exp + 29;
					apply({ kind: 'retire', kid }, step === 'other' ? 'other-live' : 'statement-live');
					now++;
					apply({ kind: 'retire', kid });
					expect(state.grace).toBeNull();
				}
			}
		},
		{ testCases: 200, derandomize: true, database: hegel.Database.disabled },
	);
	for (const arm of [
		'genesis',
		'stage',
		'activate',
		'retire',
		'revoke',
		'rewrap',
		'fenceOldDatabase',
		'beginRecovery',
		'completeRecovery',
		'retry',
		'reuse',
		'guard-rejected',
		'RotationBusy',
		'other-live',
		'statement-live',
		'already-staged',
		'emergency-grace',
		'emergency-empty',
	])
		expect(reached.has(arm), arm).toBe(true);
});
