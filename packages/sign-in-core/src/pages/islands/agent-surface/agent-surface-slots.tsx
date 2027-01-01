/** @jsxImportSource react */
import type { AgentSurfaceLocation, WorkbenchTier } from '@agent-collaboration/switchboard-ui';
import type { ReactNode, RefObject } from 'react';

import type { AgentSurfaceWorkbenchSlots } from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';
import { mintBrowserUuidV7 } from '#sign-in-core/pages/islands/browser-person-link';

/** What the host hands `SwitchboardShell`: the surface's slot, the lit trigger and its handler. */
export interface AgentSurfaceShellSlots {
	readonly agentPaneSlot?: ReactNode;
	readonly agentDockSlot?: ReactNode;
	readonly agentDockFolded?: boolean;
	readonly agentFloatingSlot?: ReactNode;
	readonly agentOpen: boolean;
	readonly onOpenCommandBar: () => void;
	readonly onPrepareCommandBar?: () => void;
	readonly commandTriggerRef: RefObject<HTMLButtonElement | null>;
	/** The page published a selected item, so the phone `⌘K` button shows its dot. */
	readonly agentHasSelection?: boolean;
	/** The waiting draft's card title; the shell shows a `Draft · <title>` chip while folded (D34). */
	readonly agentDraftLabel?: string;
	/** Reopens the surface on its draft from that chip. */
	readonly onReopenAgentDraft?: () => void;
}

export type AgentSurfaceShellPlacementSlots = Omit<
	AgentSurfaceShellSlots,
	| 'agentOpen'
	| 'onOpenCommandBar'
	| 'onPrepareCommandBar'
	| 'commandTriggerRef'
	| 'agentHasSelection'
	| 'agentDraftLabel'
	| 'onReopenAgentDraft'
>;

/**
 * Where the one surface anchor goes (M1). Pane: the top of the main view, or a Workbench page's
 * reader column. Docked from 1100px: the shell's right column, or a Workbench page's docked override
 * in place of its inspector (folded, nothing shows: the shell's dock slot takes no room, and on a
 * Workbench the hidden surface waits in the reader's pane slot). Docked below 1100px: the shell's
 * overlay layer (`agentFloatingSlot`), where the surface places itself as a right-side dock drawer.
 * Phones always use `agentFloatingSlot`: every saved location opens there as the one bottom sheet.
 */
export function resolveAgentSurfaceSlots(props: {
	readonly anchor: ReactNode;
	readonly location: AgentSurfaceLocation;
	readonly folded: boolean;
	readonly tier: WorkbenchTier;
	readonly workbenchPageShowing: boolean;
}): {
	readonly shell: AgentSurfaceShellPlacementSlots;
	readonly workbench: AgentSurfaceWorkbenchSlots;
} {
	const { anchor, location, folded, tier } = props;
	if (tier === 'phone') return { shell: { agentFloatingSlot: anchor }, workbench: {} };
	const onWorkbench = props.workbenchPageShowing;
	const dockedColumn = location === 'docked' && tier === 'full';
	if (location === 'pane') {
		return onWorkbench
			? { shell: {}, workbench: { paneSlot: anchor } }
			: { shell: { agentPaneSlot: anchor }, workbench: {} };
	}
	if (dockedColumn) {
		if (!onWorkbench) {
			return { shell: { agentDockSlot: anchor, agentDockFolded: folded }, workbench: {} };
		}
		// R5: folded, a docked surface leaves nothing on the page, so the inspector comes back and
		// the hidden surface waits in the reader's pane slot until it reopens into the dock.
		return folded
			? { shell: {}, workbench: { paneSlot: anchor } }
			: { shell: {}, workbench: { dockOverrideSlot: anchor, dockOverrideMode: 'open' } };
	}
	return { shell: { agentFloatingSlot: anchor }, workbench: {} };
}

/** Task and turn ids are UUIDv7, minted the way the rest of sign-in's browser code mints them. */
export function defaultCreateAgentId(): string {
	return mintBrowserUuidV7();
}

export function defaultAgentNavigate(href: string): void {
	location.assign(href);
}

export function isInsideAgentSurface(
	element: Element | null,
	portalNode: HTMLElement | null,
): boolean {
	return element !== null && portalNode !== null && portalNode.contains(element);
}

/** A confirm dialog (or any dialog) is open and takes Escape for itself. */
export function hasOpenDialog(): boolean {
	return document.querySelector('[role="alertdialog"], [role="dialog"]') !== null;
}

/** The `⌘K` trigger the person can see (desktop or phone top bar). */
export function firstVisibleAgentTrigger(): HTMLElement | null {
	for (const element of document.querySelectorAll('[data-sb-agent-trigger]')) {
		if (element instanceof HTMLElement && element.getClientRects().length > 0) return element;
	}
	return null;
}
