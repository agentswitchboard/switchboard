import {
	boardMachineLabel,
	seatedAgentsOf,
	type BoardThreadView,
} from '@agent-collaboration/switchboard-auth-ui/boards';
import type { ComposerLiveAgentItem } from '@agent-collaboration/switchboard-auth-ui/registry';

export function liveAgentsOf(
	threads: readonly BoardThreadView[],
): readonly ComposerLiveAgentItem[] {
	const agents = new Map<string, ComposerLiveAgentItem>();
	for (const thread of threads) {
		for (const agent of seatedAgentsOf(thread)) {
			if (agents.has(agent.actorId)) continue;
			const { actorId, displayName, machineId, sessionId, liveness } = agent;
			agents.set(actorId, {
				actorId,
				displayName,
				machineId,
				sessionId,
				liveness,
				workspaceId: thread.workspaceId,
				workspaceName: thread.workspaceName,
				machineLabel: boardMachineLabel(machineId),
				sourceThreadId: thread.threadId,
				sourceThreadTitle: thread.title,
			});
		}
	}
	return [...agents.values()];
}
