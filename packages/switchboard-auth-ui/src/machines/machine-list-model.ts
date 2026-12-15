import { formatShortId } from '../admin/format-short-id';
import type {
	MachinePresence,
	MachineAllowanceState,
	MachineStateFilter,
	MachineWorkspaceAllowance,
	OrganizationMachineSummary,
} from './machine-list-schema';

export type MachinesAuthority =
	| { readonly kind: 'can_manage' }
	| { readonly kind: 'step_up_required'; readonly reason: string; readonly actionLabel?: string }
	| { readonly kind: 'read_only'; readonly reason: string };

export type MachinesOperationState =
	| { readonly kind: 'idle' }
	| { readonly kind: 'revoking'; readonly enrollmentId: string }
	| {
			readonly kind: 'updating_allowance';
			readonly enrollmentId: string;
			readonly workspaceId: string;
			readonly nextState: MachineAllowanceState;
	  }
	| { readonly kind: 'succeeded'; readonly summary: string }
	| {
			readonly kind: 'failed';
			readonly message: string;
			readonly retryAction?:
				| { readonly kind: 'revoke'; readonly enrollmentId: string }
				| {
						readonly kind: 'allowance';
						readonly enrollmentId: string;
						readonly workspaceId: string;
						readonly nextState: MachineAllowanceState;
				  };
	  };

export type MachinesViewState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'unavailable'; readonly message: string }
	| {
			readonly kind: 'ready';
			readonly machines: readonly OrganizationMachineSummary[];
			readonly hasMore?: boolean;
			readonly loadingMore?: boolean;
			/** Optional organization workspaces catalog for toggling workspace access on active machines. */
			readonly knownWorkspaces?: readonly MachineWorkspaceOption[];
	  };

export interface MachineWorkspaceOption {
	readonly workspaceId: string;
	readonly workspaceName: string;
}

export type MachineActionEligibility =
	| { readonly allowed: true }
	| { readonly allowed: false; readonly reason: string };

export interface MachineFilter {
	readonly state: MachineStateFilter;
	readonly query: string;
}
export interface ResolvedMachineWorkspace extends MachineWorkspaceOption {
	readonly state: MachineAllowanceState;
	readonly updatedAtMillis: number | null;
}

export const idleMachinesOperation: MachinesOperationState = { kind: 'idle' };

export function assertNever(_value: never): never {
	throw new Error('Unexpected machine state.');
}

export function isMachinesOperationBusy(operation: MachinesOperationState): boolean {
	switch (operation.kind) {
		case 'revoking':
		case 'updating_allowance':
			return true;
		case 'idle':
		case 'failed':
		case 'succeeded':
			return false;
		default:
			return assertNever(operation);
	}
}

const presenceRank = { connected: 0, offline: 1, unknown: 2 } satisfies Record<
	MachinePresence['kind'],
	number
>;

export function compareIds(left: string, right: string): number {
	if (left === right) return 0;
	return left < right ? -1 : 1;
}

export function sortMachines(
	machines: readonly OrganizationMachineSummary[],
): readonly OrganizationMachineSummary[] {
	return machines.toSorted(
		(left: OrganizationMachineSummary, right: OrganizationMachineSummary): number => {
			if (left.state !== right.state) return left.state === 'active' ? -1 : 1;
			return (
				presenceRank[left.presence.kind] - presenceRank[right.presence.kind] ||
				left.label.toLowerCase().localeCompare(right.label.toLowerCase()) ||
				left.label.localeCompare(right.label) ||
				compareIds(left.enrollmentId, right.enrollmentId)
			);
		},
	);
}

export function matchesMachineFilter(
	machine: OrganizationMachineSummary,
	filter: MachineFilter,
): boolean {
	if (filter.state !== 'all' && machine.state !== filter.state) return false;
	const query = filter.query.trim().toLowerCase();
	const matches = (value: string): boolean => value.toLowerCase().includes(query);
	return (
		!query ||
		matches(machine.label) ||
		matches(machine.machineId) ||
		matches(machine.enrollmentId) ||
		machine.allowedWorkspaces.some(
			({ workspaceId, workspaceName }) => matches(workspaceId) || matches(workspaceName ?? ''),
		)
	);
}

export function filterAndSortMachines(
	machines: readonly OrganizationMachineSummary[],
	filter: MachineFilter,
): readonly OrganizationMachineSummary[] {
	return sortMachines(machines.filter((machine) => matchesMachineFilter(machine, filter)));
}

export function countMachinesByState(
	machines: readonly OrganizationMachineSummary[],
): Readonly<Record<MachineStateFilter, number>> {
	const active = machines.filter((machine) => machine.state === 'active').length;
	return { active, revoked: machines.length - active, all: machines.length };
}

export function selectWinningMachineWorkspaceAllowances(machine: OrganizationMachineSummary): {
	readonly winners: ReadonlyMap<string, MachineWorkspaceAllowance>;
	readonly allowanceNames: ReadonlyMap<string, string>;
} {
	const winners = new Map<string, MachineWorkspaceAllowance>();
	const allowanceNames = new Map<string, string>();
	for (const candidate of machine.allowedWorkspaces) {
		const { workspaceId, workspaceName, updatedAtMillis, state } = candidate;
		if (workspaceName?.trim() && !allowanceNames.has(workspaceId))
			allowanceNames.set(workspaceId, workspaceName);
		const current = winners.get(workspaceId);
		if (
			!current ||
			updatedAtMillis > current.updatedAtMillis ||
			(updatedAtMillis === current.updatedAtMillis &&
				state === 'withdrawn' &&
				current.state === 'active')
		) {
			winners.set(workspaceId, candidate);
		}
	}
	return { winners, allowanceNames };
}

export function resolveMachineWorkspaceAllowances(
	machine: OrganizationMachineSummary,
	knownWorkspaces: readonly MachineWorkspaceOption[] = [],
): readonly ResolvedMachineWorkspace[] {
	const { winners, allowanceNames } = selectWinningMachineWorkspaceAllowances(machine);
	const catalog = new Map<string, string>();
	for (const { workspaceId, workspaceName } of knownWorkspaces) {
		if (!catalog.has(workspaceId)) catalog.set(workspaceId, workspaceName);
	}
	const ids = new Set([...winners.keys(), ...catalog.keys()]);
	const rows = Array.from(ids, (workspaceId: string): ResolvedMachineWorkspace => {
		const winner = winners.get(workspaceId);
		return {
			workspaceId,
			workspaceName:
				[winner?.workspaceName, allowanceNames.get(workspaceId), catalog.get(workspaceId)].find(
					(name) => Boolean(name?.trim()),
				) ?? formatShortId(workspaceId),
			state: winner?.state ?? 'withdrawn',
			updatedAtMillis: winner?.updatedAtMillis ?? null,
		};
	});
	return rows.toSorted(
		(left: ResolvedMachineWorkspace, right: ResolvedMachineWorkspace): number => {
			if (left.state !== right.state) return left.state === 'active' ? -1 : 1;
			return (
				left.workspaceName.toLowerCase().localeCompare(right.workspaceName.toLowerCase()) ||
				compareIds(left.workspaceId, right.workspaceId)
			);
		},
	);
}

function evaluateMachineAction({
	machine,
	authority,
	operation,
	revokedReason,
}: {
	readonly machine: OrganizationMachineSummary;
	readonly authority: MachinesAuthority;
	readonly operation: MachinesOperationState;
	readonly revokedReason: string;
}): MachineActionEligibility {
	if (authority.kind !== 'can_manage') return { allowed: false, reason: authority.reason };
	if (isMachinesOperationBusy(operation))
		return { allowed: false, reason: 'Wait for the current machine action to finish.' };
	if (machine.state === 'revoked') return { allowed: false, reason: revokedReason };
	return { allowed: true };
}

export function evaluateMachineRevokeEligibility(
	machine: OrganizationMachineSummary,
	authority: MachinesAuthority,
	operation: MachinesOperationState,
): MachineActionEligibility {
	return evaluateMachineAction({
		machine,
		authority,
		operation,
		revokedReason: 'This machine is already revoked.',
	});
}

export function evaluateWorkspaceAllowanceEligibility(
	machine: OrganizationMachineSummary,
	authority: MachinesAuthority,
	operation: MachinesOperationState,
): MachineActionEligibility {
	return evaluateMachineAction({
		machine,
		authority,
		operation,
		revokedReason: 'Revoked machines cannot change workspace access.',
	});
}

export function describeMachinePresence(presence: MachinePresence): {
	readonly label: string;
	readonly variant: 'positive' | 'neutral';
	readonly dot: boolean;
} {
	switch (presence.kind) {
		case 'connected':
			return { label: 'Connected', variant: 'positive', dot: true };
		case 'offline':
			return { label: 'Offline', variant: 'neutral', dot: true };
		case 'unknown':
			return { label: 'Status unknown', variant: 'neutral', dot: false };
		default:
			return assertNever(presence);
	}
}
