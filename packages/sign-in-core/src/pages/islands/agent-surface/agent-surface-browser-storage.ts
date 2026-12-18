import type { AgentSurfaceEnumerableStorage } from '@agent-collaboration/switchboard-genui/agent-surface-placement';

import { usableLocalStorage } from '../browser-storage';

/** Placement falls back to memory when browser storage is unavailable. */
export function browserAgentSurfaceStorage(): AgentSurfaceEnumerableStorage | null {
	return usableLocalStorage();
}
