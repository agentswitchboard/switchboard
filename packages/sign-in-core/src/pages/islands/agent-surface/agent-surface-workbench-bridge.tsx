/** @jsxImportSource react */
import type { WorkbenchDockOverrideMode } from '@agent-collaboration/switchboard-ui';
import {
	createContext,
	useContext,
	useSyncExternalStore,
	type ReactNode,
	type ReactElement,
} from 'react';

import { noSnapshot } from '../island-subscriptions';

/**
 * What a Workbench page passes to its `WorkbenchShell` so the one agent surface sits in the reader
 * column (pane) or replaces the inspector (docked, open or folded). Empty outside the host, and
 * while the surface is elsewhere; clearing the docked override restores the inspector as it was.
 */
export interface AgentSurfaceWorkbenchSlots {
	readonly paneSlot?: ReactNode;
	readonly dockOverrideSlot?: ReactNode;
	readonly dockOverrideMode?: WorkbenchDockOverrideMode;
}

/** Lets a Workbench page tell the host it is showing; returns the matching unregister. */
type RegisterWorkbenchPage = () => () => void;

const outsideWorkbench = () => () => {};
const AgentSurfaceWorkbenchRegistration = createContext<RegisterWorkbenchPage | null>(null);
const AgentSurfaceWorkbenchSlotsContext = createContext<AgentSurfaceWorkbenchSlots>({});

/**
 * Host side of the bridge: `registerWorkbenchPage` must keep one identity for the host's life, so
 * registering never re-renders the page in a loop.
 */
export function AgentSurfaceWorkbenchBridgeProvider(props: {
	readonly registerWorkbenchPage: RegisterWorkbenchPage;
	readonly slots: AgentSurfaceWorkbenchSlots;
	readonly children: ReactNode;
}): ReactElement {
	return (
		<AgentSurfaceWorkbenchRegistration.Provider value={props.registerWorkbenchPage}>
			<AgentSurfaceWorkbenchSlotsContext.Provider value={props.slots}>
				{props.children}
			</AgentSurfaceWorkbenchSlotsContext.Provider>
		</AgentSurfaceWorkbenchRegistration.Provider>
	);
}

/**
 * Page side of the bridge: a Workbench page calls it and spreads the result into `WorkbenchShell`.
 * While the page is mounted the host places the surface in its reader column or docked override
 * instead of the shell's own slots.
 */
export function useAgentSurfaceWorkbenchSlots(): AgentSurfaceWorkbenchSlots {
	const registerWorkbenchPage = useContext(AgentSurfaceWorkbenchRegistration);
	const slots = useContext(AgentSurfaceWorkbenchSlotsContext);
	useSyncExternalStore(registerWorkbenchPage ?? outsideWorkbench, noSnapshot, noSnapshot);
	return slots;
}
