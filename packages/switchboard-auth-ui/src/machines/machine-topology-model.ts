import { formatShortId } from '../admin/format-short-id';
import {
	compareIds,
	describeMachinePresence,
	selectWinningMachineWorkspaceAllowances,
	sortMachines,
	type MachineWorkspaceOption,
} from './machine-list-model';
import type { OrganizationMachineSummary } from './machine-list-schema';

export type MachineTopologyNodeKind = 'organization' | 'workspace' | 'machine';

export interface MachineTopologyNode {
	readonly id: string;
	readonly kind: MachineTopologyNodeKind;
	readonly x: number;
	readonly y: number;
	readonly kindLabel: string;
	readonly title: string;
	readonly subtitle: string;
	readonly statusLabel?: string;
	readonly statusTone?: 'positive' | 'warning' | 'destructive' | 'neutral';
	readonly statusDot?: boolean;
	readonly interactive: boolean;
	readonly selected: boolean;
	readonly enrollmentId?: string;
	readonly workspaceId?: string;
}

export interface MachineTopologyEdge {
	readonly id: string;
	readonly source: string;
	readonly target: string;
	readonly animated: boolean;
	readonly kind:
		| 'org-workspace'
		| 'workspace-machine'
		| 'org-machine-unassigned'
		| 'org-machine-revoked';
}

export interface MachineTopologyGraph {
	readonly nodes: readonly MachineTopologyNode[];
	readonly edges: readonly MachineTopologyEdge[];
}

export interface BuildMachineTopologyGraphInput {
	readonly organizationName: string;
	readonly machines: readonly OrganizationMachineSummary[];
	readonly knownWorkspaces?: readonly MachineWorkspaceOption[] | undefined;
	/**
	 * When true (default), every workspace in `knownWorkspaces` is shown even if zero
	 * rendered machines reference it. Pass `false` when the caller has narrowed machines
	 * via a filter/search so unrelated catalog workspaces do not clutter the filtered map.
	 */
	readonly includeUnmatchedCatalogWorkspaces?: boolean | undefined;
	readonly selectedEnrollmentId?: string | null | undefined;
}

const COL_ORG_X = 16;
const COL_WS_X = 290;
const COL_MACHINE_X = 564;
const ROW_STEP = 112;
const BASE_Y = 24;
const MACHINE_PREFIX = 'machine:';

export function parseTopologyMachineNodeId(nodeId: string): string | null {
	return nodeId.startsWith(MACHINE_PREFIX) && nodeId.length > MACHINE_PREFIX.length
		? nodeId.slice(MACHINE_PREFIX.length)
		: null;
}

interface WorkspaceConnections extends MachineWorkspaceOption {
	readonly machines: readonly OrganizationMachineSummary[];
}

function compareWorkspaces(left: MachineWorkspaceOption, right: MachineWorkspaceOption): number {
	return (
		left.workspaceName.toLowerCase().localeCompare(right.workspaceName.toLowerCase()) ||
		left.workspaceName.localeCompare(right.workspaceName) ||
		compareIds(left.workspaceId, right.workspaceId)
	);
}

function indexConnections(
	input: BuildMachineTopologyGraphInput,
	machines: readonly OrganizationMachineSummary[],
): {
	readonly workspaces: readonly WorkspaceConnections[];
	readonly workspaceCounts: ReadonlyMap<string, number>;
} {
	const catalogNames = new Map<string, string>();
	const allowanceNames = new Map<string, string>();
	const machinesByWorkspace = new Map<string, OrganizationMachineSummary[]>();
	const workspaceCounts = new Map<string, number>();
	for (const { workspaceId, workspaceName } of input.knownWorkspaces ?? []) {
		const name = workspaceName.trim();
		if (name && !catalogNames.has(workspaceId)) catalogNames.set(workspaceId, name);
		if (input.includeUnmatchedCatalogWorkspaces !== false) machinesByWorkspace.set(workspaceId, []);
	}
	for (const machine of machines) {
		if (machine.state === 'revoked') continue;
		const selection = selectWinningMachineWorkspaceAllowances(machine);
		let count = 0;
		for (const winner of selection.winners.values()) {
			if (winner.state !== 'active') continue;
			const { workspaceId } = winner;
			if (!allowanceNames.has(workspaceId)) {
				let name = winner.workspaceName?.trim();
				if (!name) name = selection.allowanceNames.get(workspaceId)?.trim();
				if (name) allowanceNames.set(workspaceId, name);
			}
			const members = machinesByWorkspace.get(workspaceId) ?? [];
			members.push(machine);
			machinesByWorkspace.set(workspaceId, members);
			count += 1;
		}
		workspaceCounts.set(machine.enrollmentId, count);
	}
	const workspaces = Array.from(
		machinesByWorkspace,
		([workspaceId, members]): WorkspaceConnections => ({
			workspaceId,
			workspaceName:
				catalogNames.get(workspaceId) ??
				allowanceNames.get(workspaceId) ??
				formatShortId(workspaceId),
			machines: members,
		}),
	).toSorted(compareWorkspaces);
	return { workspaces, workspaceCounts };
}

function workspaceCountLabel(count: number): string {
	return `${count} ${count === 1 ? 'workspace' : 'workspaces'}`;
}

function machineNode(
	machine: OrganizationMachineSummary,
	workspaceCount: number,
	position: { readonly x: number; readonly y: number; readonly selected: boolean },
): MachineTopologyNode {
	const revoked = machine.state === 'revoked';
	const presence = describeMachinePresence(machine.presence);
	const summary = revoked
		? 'Revoked'
		: workspaceCount === 0
			? 'No workspaces'
			: workspaceCountLabel(workspaceCount);
	return {
		id: MACHINE_PREFIX + machine.enrollmentId,
		kind: 'machine',
		kindLabel: 'Machine',
		title: machine.label,
		subtitle: `${summary} · gen ${machine.enrollmentGeneration}`,
		statusLabel: revoked ? 'Revoked' : presence.label,
		statusTone: revoked ? 'destructive' : presence.variant,
		statusDot: !revoked && presence.dot,
		interactive: true,
		enrollmentId: machine.enrollmentId,
		...position,
	};
}

export function buildMachineTopologyGraph(
	input: BuildMachineTopologyGraphInput,
): MachineTopologyGraph {
	const seen = new Set<string>();
	const machines = sortMachines(input.machines).filter(({ enrollmentId }): boolean => {
		if (seen.has(enrollmentId)) return false;
		seen.add(enrollmentId);
		return true;
	});
	const { workspaces, workspaceCounts } = indexConnections(input, machines);
	const totalHeight = (Math.max(1, workspaces.length, machines.length) - 1) * ROW_STEP;
	const startY = (count: number): number =>
		BASE_Y + Math.round((totalHeight - (Math.max(1, count) - 1) * ROW_STEP) / 2);
	const nodes: MachineTopologyNode[] = [
		{
			id: 'org',
			kind: 'organization',
			x: COL_ORG_X,
			y: startY(1),
			kindLabel: 'Organization',
			title: input.organizationName.trim() || 'Organization',
			subtitle: `${workspaceCounts.size} active · ${workspaceCountLabel(workspaces.length)}`,
			interactive: false,
			selected: false,
		},
	];
	const edges: MachineTopologyEdge[] = [];
	const workspaceY = startY(workspaces.length);
	for (const [index, workspace] of workspaces.entries()) {
		const { workspaceId, workspaceName } = workspace;
		const id = 'workspace:' + workspaceId;
		const count = workspace.machines.length;
		nodes.push({
			id,
			kind: 'workspace',
			workspaceId,
			x: COL_WS_X,
			y: workspaceY + index * ROW_STEP,
			kindLabel: 'Workspace',
			title: workspaceName,
			subtitle:
				count === 0 ? 'No active machines' : count === 1 ? '1 machine' : `${count} machines`,
			interactive: false,
			selected: false,
		});
		const encodedWorkspace = encodeURIComponent(workspaceId);
		edges.push({
			id: 'edge:org-ws:' + encodedWorkspace,
			source: 'org',
			target: id,
			kind: 'org-workspace',
			animated: false,
		});
		for (const machine of workspace.machines) {
			edges.push({
				id: `edge:ws-machine:${encodedWorkspace}:${encodeURIComponent(machine.enrollmentId)}`,
				source: id,
				target: MACHINE_PREFIX + machine.enrollmentId,
				kind: 'workspace-machine',
				animated: machine.presence.kind === 'connected',
			});
		}
	}
	const machineY = startY(machines.length);
	for (const [index, machine] of machines.entries()) {
		const { enrollmentId } = machine;
		const count = workspaceCounts.get(enrollmentId) ?? 0;
		const node = machineNode(machine, count, {
			x: workspaces.length === 0 ? COL_WS_X : COL_MACHINE_X,
			y: machineY + index * ROW_STEP,
			selected: input.selectedEnrollmentId === enrollmentId,
		});
		nodes.push(node);
		if (count === 0) {
			const revoked = machine.state === 'revoked';
			edges.push({
				id:
					(revoked ? 'edge:org-revoked:' : 'edge:org-machine:') + encodeURIComponent(enrollmentId),
				source: 'org',
				target: node.id,
				kind: revoked ? 'org-machine-revoked' : 'org-machine-unassigned',
				animated: false,
			});
		}
	}
	return { nodes, edges };
}
