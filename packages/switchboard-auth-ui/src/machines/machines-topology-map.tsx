import {
	SwitchboardGraphCanvas,
	type SwitchboardGraphEdge,
	type SwitchboardGraphNode,
} from '@agent-collaboration/switchboard-ui/topology';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { useMemo, type ReactElement } from 'react';

import type { MachineWorkspaceOption } from './machine-list-model';
import type { OrganizationMachineSummary } from './machine-list-schema';
import { buildMachineTopologyGraph, parseTopologyMachineNodeId } from './machine-topology-model';

export interface MachinesTopologyMapProps {
	readonly organizationName: string;
	readonly machines: readonly OrganizationMachineSummary[];
	readonly knownWorkspaces?: readonly MachineWorkspaceOption[] | undefined;
	readonly includeUnmatchedCatalogWorkspaces?: boolean | undefined;
	readonly selectedEnrollmentId?: string | null | undefined;
	readonly onSelectMachine?: ((enrollmentId: string) => void) | undefined;
	readonly className?: string | undefined;
}

export function MachinesTopologyMap({
	organizationName,
	machines,
	knownWorkspaces,
	includeUnmatchedCatalogWorkspaces,
	selectedEnrollmentId,
	onSelectMachine,
	className,
}: MachinesTopologyMapProps): ReactElement {
	const { nodes, edges } = useMemo(() => {
		const graph = buildMachineTopologyGraph({
			organizationName,
			machines,
			knownWorkspaces,
			includeUnmatchedCatalogWorkspaces,
			selectedEnrollmentId,
		});
		return {
			nodes: graph.nodes.map(({ id, x, y, ...data }): SwitchboardGraphNode => ({
				id,
				type: 'switchboardCard',
				position: { x, y },
				data,
			})),
			edges: graph.edges.map(({ id, source, target, animated }): SwitchboardGraphEdge => ({
				id,
				source,
				target,
				animated,
			})),
		};
	}, [
		organizationName,
		machines,
		knownWorkspaces,
		includeUnmatchedCatalogWorkspaces,
		selectedEnrollmentId,
	]);
	const handleSelectNode = (nodeId: string): void => {
		const enrollmentId = parseTopologyMachineNodeId(nodeId);
		if (enrollmentId !== null) onSelectMachine?.(enrollmentId);
	};
	if (machines.length === 0) return <Card padding="md">No machines to map.</Card>;
	return (
		<SwitchboardGraphCanvas
			nodes={nodes}
			edges={edges}
			onSelectNode={handleSelectNode}
			{...(className === undefined ? {} : { className })}
		/>
	);
}

export default MachinesTopologyMap;
