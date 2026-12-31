export interface RetiredMachineRefreshToken {
	readonly token: string;
	readonly rotatedAtSec: number;
	readonly successorToken: string;
}

/** A refresh token lives thirty days from its issue, or from the last replay that returned it. */
export const machineRefreshLifetimeSec = 30 * 24 * 60 * 60;

export interface MachineRefreshStateModel {
	readonly enrollmentId: string;
	readonly machineId: string;
	readonly nowSec: number;
	readonly activeToken: string | null;
	readonly activeExpiresAtSec: number;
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
	| { readonly kind: 'expired-token' }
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
		readonly activeExpired: boolean;
	},
): MachineRefreshOutcome {
	const { tokenRecord, activeToken, activeExpired } = attempt;
	// However long ago the rotation was: only a used or expired successor makes this a second holder.
	if (activeExpired || tokenRecord.successorToken !== activeToken) return { kind: 'reuse' };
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
	const activeExpired = model.nowSec >= model.activeExpiresAtSec;
	if (model.activeToken === token)
		return activeExpired && attempt.faultKind.kind !== 'classification'
			? { kind: 'expired-token' }
			: classifyActiveRefresh(attempt);
	const tokenRecord = model.retiredTokens.find((retired) => retired.token === token);
	if (tokenRecord === undefined || model.activeToken === null) return { kind: 'unknown-token' };
	return classifyRetiredReplay({
		...attempt,
		tokenRecord,
		activeToken: model.activeToken,
		activeExpired,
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
		activeExpiresAtSec: model.nowSec + machineRefreshLifetimeSec,
		retiredTokens: [
			...model.retiredTokens,
			{ token: predecessor, rotatedAtSec: model.nowSec, successorToken: successor },
		],
	};
}

/** A replay moves the unused successor's expiry forward, never back. */
export function recordMachineRefreshReplay(
	model: MachineRefreshStateModel,
): MachineRefreshStateModel {
	return {
		...model,
		activeExpiresAtSec: Math.max(
			model.activeExpiresAtSec,
			model.nowSec + machineRefreshLifetimeSec,
		),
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
