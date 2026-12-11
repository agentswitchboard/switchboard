import type {
	AgentSurfaceLocation,
	SwitchboardDestination,
} from '@agent-collaboration/switchboard-ui';

import type { ViewportMode } from './prototype-state';

/** The Workspaces page's two views: the Boards & Inbox Workbench, or workspace management. */
export type WorkspacesTab = 'boards' | 'manage';

/**
 * The demo's starting point read from the URL, so a browser can open any frame directly (the
 * Chromium frame captures compare these against the prototype's):
 * `?clean=1&route=workspaces&tab=boards&loc=pane&open=1&viewport=desktop`.
 */
export interface PrototypeQuery {
	/** Hides the demo controls so the app fills the window (`clean=1`). */
	readonly clean: boolean;
	readonly route: SwitchboardDestination | null;
	readonly workspacesTab: WorkspacesTab | null;
	readonly agentLocation: AgentSurfaceLocation | null;
	/** Opens the agent surface on load (`open=1`). */
	readonly agentOpen: boolean;
	readonly viewport: ViewportMode | null;
}

const ROUTES: readonly SwitchboardDestination[] = [
	'approvals',
	'workspaces',
	'machines',
	'people',
	'security',
];
const WORKSPACES_TABS: readonly WorkspacesTab[] = ['boards', 'manage'];
const AGENT_LOCATIONS: readonly AgentSurfaceLocation[] = ['pane', 'floating', 'docked'];
const VIEWPORTS: readonly ViewportMode[] = ['desktop', 'phone'];

/** The parameter's value when it is one of `allowed`; anything else reads as absent. */
function pickAllowed<Value extends string>(
	params: URLSearchParams,
	name: string,
	allowed: readonly Value[],
): Value | null {
	const raw = params.get(name);
	return allowed.find((value) => value === raw) ?? null;
}

export function readPrototypeQuery(search: string): PrototypeQuery {
	const params = new URLSearchParams(search);
	return {
		clean: params.get('clean') === '1',
		route: pickAllowed(params, 'route', ROUTES),
		workspacesTab: pickAllowed(params, 'tab', WORKSPACES_TABS),
		agentLocation: pickAllowed(params, 'loc', AGENT_LOCATIONS),
		agentOpen: params.get('open') === '1',
		viewport: pickAllowed(params, 'viewport', VIEWPORTS),
	};
}

/** The current page's query; outside a browser, the demo's defaults. */
export function browserPrototypeQuery(): PrototypeQuery {
	return readPrototypeQuery(typeof window === 'undefined' ? '' : window.location.search);
}

/** Below 640px the demo starts as a phone unless the URL chose a viewport. */
export function initialViewport(query: PrototypeQuery): ViewportMode {
	if (query.viewport !== null) return query.viewport;
	return typeof window !== 'undefined' && window.innerWidth < 640 ? 'phone' : 'desktop';
}
