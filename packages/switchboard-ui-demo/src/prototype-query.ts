import type { M2ApprovalsStatusFilter } from '@agent-collaboration/switchboard-auth-ui/approvals';
import type {
	AgentSurfaceLocation,
	SwitchboardDestination,
} from '@agent-collaboration/switchboard-ui';

import type { QueueFilters } from './approval-queue';
import type { ViewportMode } from './prototype-state';

/** The Workspaces page's two views: the Boards & Inbox Workbench, or workspace management. */
export type WorkspacesTab = 'boards' | 'manage';
export type ApprovalsViewMode = 'all' | 'single';
type ApprovalsTab = 'waiting' | 'decided' | 'all';

export interface ApprovalsDeepLinkRequest {
	readonly version: number;
	readonly machine?: string;
	readonly selectedId?: string;
}

interface ApprovalsUrlState {
	readonly viewMode: ApprovalsViewMode;
	readonly status: M2ApprovalsStatusFilter;
	readonly filters: QueueFilters;
	readonly selectedId: string | null;
}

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
	readonly approvalsView: ApprovalsViewMode;
	readonly approvalsTab: ApprovalsTab | null;
	readonly approvalsQuery: string;
	readonly approvalsKind: string;
	readonly approvalsMachine: string;
	readonly approvalsWorkspace: string;
	readonly approvalsSelected: string | null;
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
const APPROVALS_TABS: readonly ApprovalsTab[] = ['waiting', 'decided', 'all'];
export const APPROVALS_QUERY_KEYS = [
	'q',
	'kind',
	'machine',
	'workspace',
	'selected',
	'view',
] as const;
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
	const route = pickAllowed(params, 'route', ROUTES);
	const selected = params.get('selected')?.trim() ?? '';
	return {
		clean: params.get('clean') === '1',
		route,
		workspacesTab: pickAllowed(params, 'tab', WORKSPACES_TABS),
		approvalsTab:
			route === 'approvals' || route === null ? pickAllowed(params, 'tab', APPROVALS_TABS) : null,
		approvalsView: params.get('view') === 'single' ? 'single' : 'all',
		approvalsQuery: params.get('q') ?? '',
		approvalsKind: params.get('kind') ?? '',
		approvalsMachine: params.get('machine') ?? '',
		approvalsWorkspace: params.get('workspace') ?? '',
		approvalsSelected: selected.length > 0 ? selected : null,
		agentLocation: pickAllowed(params, 'loc', AGENT_LOCATIONS),
		agentOpen: params.get('open') === '1',
		viewport: pickAllowed(params, 'viewport', VIEWPORTS),
	};
}

export function buildApprovalsUrlSearch(currentSearch: string, state: ApprovalsUrlState): string {
	const params = new URLSearchParams(currentSearch);
	const { status, filters, selectedId } = state;
	const fields = [
		['tab', status === 'terminal' ? 'decided' : status === 'all' ? 'all' : ''],
		['view', state.viewMode === 'single' ? 'single' : ''],
		['q', filters.query],
		['kind', filters.kind],
		['machine', filters.machine],
		['workspace', filters.workspace],
		['selected', selectedId?.trim() ?? ''],
	] as const;
	for (const [key, value] of fields) {
		if (value.length === 0) params.delete(key);
		else params.set(key, value);
	}
	return params.size === 0 ? '' : `?${params.toString()}`;
}

export function buildNonApprovalsUrlSearch(
	currentSearch: string,
	route: SwitchboardDestination,
): string {
	const params = new URLSearchParams(currentSearch);
	for (const key of APPROVALS_QUERY_KEYS) params.delete(key);
	const tab = params.get('tab');
	if (tab === 'decided' || tab === 'all') params.delete('tab');
	if (params.has('route') || route !== 'approvals') params.set('route', route);
	return params.size === 0 ? '' : `?${params.toString()}`;
}

export function approvalsStateFromQuery(query: PrototypeQuery): ApprovalsUrlState {
	return {
		viewMode: query.approvalsView,
		status: query.approvalsTab === 'decided' ? 'terminal' : (query.approvalsTab ?? 'waiting'),
		filters: {
			query: query.approvalsQuery,
			kind: query.approvalsKind,
			machine: query.approvalsMachine,
			workspace: query.approvalsWorkspace,
		},
		selectedId: query.approvalsSelected,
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
