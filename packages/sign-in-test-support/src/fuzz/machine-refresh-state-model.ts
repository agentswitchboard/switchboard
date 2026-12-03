export interface RetiredMachineRefreshToken {
	readonly token: string;
	readonly rotatedAtSec: number;
	readonly successorToken: string;
}

export interface MachineRefreshStateModel {
	readonly enrollmentId: string;
	readonly machineId: string;
	readonly nowSec: number;
	readonly activeToken: string | null;
	readonly retiredTokens: readonly RetiredMachineRefreshToken[];
	readonly clientDisabled: boolean;
	readonly familyWiped: boolean;
}

export type CentralRevocation = 'enrollmentNotActive' | 'superseded' | 'idleExpired';
export type MachineRefreshFault =
	| { readonly kind: 'none' }
	| { readonly kind: 'unavailable' }
	| { readonly kind: 'classification' }
	| { readonly kind: 'commit' }
	| { readonly kind: 'signing' }
	| { readonly kind: 'revoked'; readonly reason: CentralRevocation };

export interface MachineRefreshAttempt {
	readonly skewSec: number;
	readonly lifetimeSec: number;
	readonly faultKind: MachineRefreshFault;
}

export type MachineRefreshOutcome =
	| { readonly kind: 'rotate'; readonly ttlSec: number }
	| { readonly kind: 'converge'; readonly ttlSec: number; readonly successorToken: string }
	| { readonly kind: 'retry' }
	| { readonly kind: 'reuse' }
	| { readonly kind: 'unknown-token' }
	| { readonly kind: 'disabled-client' }
	| { readonly kind: 'revoked'; readonly reason: CentralRevocation; readonly wipeFamily: boolean };

export function classifyActiveRefresh({
	skewSec,
	lifetimeSec,
	faultKind,
}: MachineRefreshAttempt): MachineRefreshOutcome {
	if (faultKind.kind === 'revoked')
		return { kind: 'revoked', reason: faultKind.reason, wipeFamily: false };
	const secondsUntilGrantExpiry = skewSec + lifetimeSec;
	if (
		faultKind.kind !== 'none' ||
		skewSec > 5 ||
		skewSec < -60 ||
		lifetimeSec <= 0 ||
		lifetimeSec > 3600 ||
		secondsUntilGrantExpiry <= 0
	)
		return { kind: 'retry' };
	return { kind: 'rotate', ttlSec: Math.min(3600, secondsUntilGrantExpiry) };
}

export function classifyRetiredReplay(
	attempt: MachineRefreshAttempt & {
		readonly tokenRecord: RetiredMachineRefreshToken;
		readonly activeToken: string;
		readonly nowSec: number;
	},
): MachineRefreshOutcome {
	const { tokenRecord, activeToken, nowSec } = attempt;
	if (nowSec - tokenRecord.rotatedAtSec > 300 || tokenRecord.successorToken !== activeToken)
		return { kind: 'reuse' };
	const outcome = classifyActiveRefresh(attempt);
	if (outcome.kind === 'rotate')
		return { kind: 'converge', ttlSec: outcome.ttlSec, successorToken: activeToken };
	if (outcome.kind === 'revoked') return { ...outcome, wipeFamily: true };
	return outcome;
}

export function classifyMachineRefresh(
	model: MachineRefreshStateModel,
	token: string,
	attempt: MachineRefreshAttempt,
): MachineRefreshOutcome {
	if (model.clientDisabled) return { kind: 'disabled-client' };
	if (model.activeToken === token) return classifyActiveRefresh(attempt);
	const tokenRecord = model.retiredTokens.find((retired) => retired.token === token);
	if (tokenRecord === undefined || model.activeToken === null) return { kind: 'unknown-token' };
	return classifyRetiredReplay({
		...attempt,
		tokenRecord,
		activeToken: model.activeToken,
		nowSec: model.nowSec,
	});
}

export function recordMachineRefreshRotation(
	model: MachineRefreshStateModel,
	predecessor: string,
	successor: string,
): MachineRefreshStateModel {
	return {
		...model,
		activeToken: successor,
		retiredTokens: [
			...model.retiredTokens,
			{ token: predecessor, rotatedAtSec: model.nowSec, successorToken: successor },
		],
	};
}

export function recordMachineRefreshRefusal(
	model: MachineRefreshStateModel,
	mode: 'wipe' | 'disable' | 'disable-and-wipe',
): MachineRefreshStateModel {
	const familyWiped = mode !== 'disable';
	return {
		...model,
		clientDisabled: mode !== 'wipe',
		familyWiped,
		activeToken: familyWiped ? null : model.activeToken,
	};
}
