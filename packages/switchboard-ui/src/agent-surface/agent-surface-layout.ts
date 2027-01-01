import type { WorkbenchTier } from '../shell/workbench-tier';

/** Where the agent surface sits: the main view's top or docked right. */
export type AgentSurfaceLocation = 'pane' | 'docked';
export type AgentSurfaceOpenness = 'open' | 'folded';

/**
 * A phone opens every saved location as one bottom sheet and folds it away completely; the
 * floating `⌘K` button reopens it. Wider windows restore the saved location: the dock uses a
 * column at 1100px and a drawer below it, and folds away like the pane.
 */
export type AgentSurfacePresentation =
	| 'pane'
	| 'dock-column'
	| 'dock-drawer'
	| 'sheet'
	| 'pane-line';

export function resolveAgentSurfacePresentation(
	location: AgentSurfaceLocation,
	openness: AgentSurfaceOpenness,
	tier: WorkbenchTier,
): AgentSurfacePresentation {
	if (tier === 'phone') return openness === 'folded' ? 'pane-line' : 'sheet';
	if (openness === 'folded') return 'pane-line';
	switch (location) {
		case 'pane':
			return 'pane';
		case 'docked':
			return tier === 'full' ? 'dock-column' : 'dock-drawer';
		default:
			return location satisfies never;
	}
}
