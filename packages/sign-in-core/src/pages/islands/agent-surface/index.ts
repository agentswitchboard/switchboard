export {
	buildAgentAskRequest,
	createLiveComposeAskTransport,
	type AgentAskRequest,
	type AgentAskStreamEvent,
	type AgentAskTransport,
} from '#sign-in-core/pages/islands/agent-surface/agent-ask-transport';
export {
	matchAgentLocalHits,
	type AgentLocalMatchContext,
} from '#sign-in-core/pages/islands/agent-surface/agent-local-matches';
export type { AgentLocalMatch } from './agent-local-search';
export {
	AgentSurfaceHost,
	type AgentSurfaceHostProps,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-host';
export {
	browserAgentSurfaceStorage,
	clearAgentSurfaceForPerson,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-lifecycle';
export type { AgentSurfaceShellSlots } from '#sign-in-core/pages/islands/agent-surface/agent-surface-slots';
export {
	useAgentSurfaceWorkbenchSlots,
	type AgentSurfaceWorkbenchSlots,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';

export { AgentLocationProvider, useAgentLocation, AgentPageLocation } from './use-agent-location';
