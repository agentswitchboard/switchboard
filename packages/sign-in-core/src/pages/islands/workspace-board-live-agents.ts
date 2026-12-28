import {
	boardMachineLabel,
	effectiveSeatedAgentLiveness,
	seatedAgentsOf,
	type BoardThreadView,
} from '@agent-collaboration/switchboard-auth-ui/boards';
import type { ComposerLiveAgentItem } from '@agent-collaboration/switchboard-auth-ui/registry';

export function liveAgentsOf(
	threads: readonly BoardThreadView[],
	machineLabels?: ReadonlyMap<string, string>,
	connectedMachineIds?: ReadonlySet<string>,
): readonly ComposerLiveAgentItem[] {
	const agents = new Map<string, ComposerLiveAgentItem>();
	for (const thread of threads) {
		for (const agent of seatedAgentsOf(thread)) {
			if (agents.has(agent.actorId)) continue;
			const { actorId, displayName, machineId, sessionId } = agent;
			agents.set(actorId, {
				actorId,
				displayName,
				machineId,
				sessionId,
				liveness: effectiveSeatedAgentLiveness(agent, connectedMachineIds),
				workspaceId: thread.workspaceId,
				workspaceName: thread.workspaceName,
				machineLabel: machineLabels?.get(machineId) ?? boardMachineLabel(machineId),
				sourceThreadId: thread.threadId,
				sourceThreadTitle: thread.title,
			});
		}
	}
	return [...agents.values()];
}
