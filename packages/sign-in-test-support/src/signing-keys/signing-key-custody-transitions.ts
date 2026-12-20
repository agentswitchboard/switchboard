import type { WatermarkInput } from '@agent-collaboration/sign-in-core';

interface ModelKey {
	kid: string;
	envelope: string;
	other: number;
	statement: number;
}
export interface PureCustodyState {
	readonly mode: 'uninitialized' | 'normal' | 'recovering' | 'fenced';
	readonly identity: string | null;
	readonly generation: number;
	readonly epoch: number;
	readonly active: ModelKey | null;
	readonly staged: ModelKey | null;
	readonly grace: ModelKey | null;
	readonly operations: ReadonlyMap<string, string>;
	readonly usedKids: ReadonlySet<string>;
}
export function emptyCustodyState(): PureCustodyState {
	return {
		mode: 'uninitialized',
		identity: null,
		generation: 0,
		epoch: 0,
		active: null,
		staged: null,
		grace: null,
		operations: new Map(),
		usedKids: new Set(),
	};
}
type ModelCommand = { opId: string; identity: string; expectedGen: number } & (
	| { kind: 'genesis'; kid: string; envelope: string }
	| { kind: 'stage'; kid: string; envelope: string }
	| { kind: 'activate'; kid: string }
	| { kind: 'revoke'; kid: string }
	| { kind: 'retire'; kid: string }
	| { kind: 'completeRecovery'; kid: string }
	| { kind: 'rewrap'; kid: string; oldEnvelope: string; envelope: string }
	| { kind: 'beginRecovery'; kid: string; envelope: string; attestedEpoch: number }
	| { kind: 'fenceOldDatabase' }
);
type Transition = {
	state: PureCustodyState;
	outcome:
		| 'committed'
		| 'acknowledged-prior'
		| 'operation-id-reused'
		| 'already-staged'
		| 'guard-rejected'
		| 'RotationBusy'
		| 'other-live'
		| 'statement-live';
};
export function transitionCustody(
	state: PureCustodyState,
	command: ModelCommand,
	nowSec: number,
): Transition {
	// Model commands contain only scalar fields. Compare them independently of the store digest.
	const fingerprint = JSON.stringify(command, Object.keys(command).toSorted());
	const prior = state.operations.get(command.opId);
	if (prior !== undefined)
		return { state, outcome: prior === fingerprint ? 'acknowledged-prior' : 'operation-id-reused' };
	const rejected = { state, outcome: 'guard-rejected' } as const;
	const { active, staged, grace } = state;
	function commit(change: Partial<PureCustodyState>, bump = true): Transition {
		const operations = new Map(state.operations).set(command.opId, fingerprint);
		return {
			outcome: 'committed',
			state: { ...state, ...change, generation: state.generation + Number(bump), operations },
		};
	}
	if (
		command.kind === 'beginRecovery' &&
		state.identity === command.identity &&
		state.mode === 'recovering' &&
		staged
	)
		return { state, outcome: 'already-staged' };
	if (command.expectedGen !== state.generation) return rejected;
	if (command.kind === 'genesis' || command.kind === 'stage' || command.kind === 'beginRecovery') {
		const fresh = { kid: command.kid, envelope: command.envelope, other: 0, statement: 0 };
		if (state.usedKids.has(fresh.kid)) return rejected;
		const usedKids = new Set(state.usedKids).add(fresh.kid);
		if (command.kind === 'genesis')
			return state.mode === 'uninitialized'
				? commit({ mode: 'normal', identity: command.identity, active: fresh, usedKids })
				: rejected;
		if (command.kind === 'beginRecovery') {
			const restored =
				state.identity !== command.identity && (state.mode === 'normal' || state.mode === 'fenced');
			const interrupted =
				state.mode === 'recovering' && state.identity === command.identity && staged === null;
			if (!(restored || interrupted) || state.epoch > command.attestedEpoch) return rejected;
			return commit({
				mode: 'recovering',
				identity: command.identity,
				epoch: command.attestedEpoch + 1,
				active: null,
				grace: null,
				staged: fresh,
				usedKids,
			});
		}
		if (state.mode !== 'normal' || state.identity !== command.identity) return rejected;
		if (staged || (active && grace)) return { state, outcome: 'RotationBusy' };
		return commit({ staged: fresh, usedKids });
	}
	if (command.identity !== state.identity) return rejected;
	if (command.kind === 'completeRecovery')
		return state.mode === 'recovering' && !active && staged?.kid === command.kid
			? commit({ active: staged, staged: null, mode: 'normal' })
			: rejected;
	if (state.mode !== 'normal') return rejected;
	switch (command.kind) {
		case 'fenceOldDatabase':
			return commit({ mode: 'fenced' }, false);
		case 'activate':
			if (!staged || staged.kid !== command.kid || (active && grace)) return rejected;
			return commit({ grace: active ?? grace, active: staged, staged: null });
		case 'retire':
			if (!grace || grace.kid !== command.kid) return rejected;
			if (nowSec < grace.other + 30) return { state, outcome: 'other-live' };
			if (nowSec < grace.statement + 30) return { state, outcome: 'statement-live' };
			return commit({ grace: null });
		case 'revoke':
		case 'rewrap': {
			for (const slot of ['active', 'staged', 'grace'] as const) {
				const target = state[slot];
				if (target?.kid !== command.kid) continue;
				if (command.kind === 'revoke') return commit({ [slot]: null });
				return target.envelope === command.oldEnvelope
					? commit({ [slot]: { ...target, envelope: command.envelope } }, false)
					: rejected;
			}
			return rejected;
		}
		default:
			return command satisfies never;
	}
}
export function advancePureWatermark(
	state: PureCustodyState,
	input: WatermarkInput & { identity: string },
): PureCustodyState {
	const key = state.active;
	if (!key || key.kid !== input.kid || state.identity !== input.identity || state.mode !== 'normal')
		return state;
	return { ...state, active: { ...key, [input.track]: Math.max(key[input.track], input.exp) } };
}
