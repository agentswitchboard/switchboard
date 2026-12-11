import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';

/**
 * One element the agent surface is portalled into for its whole life. The surface's React tree
 * stays mounted in it; only this element moves between the shell's pane, dock and floating slots
 * (or a Workbench's reader and docked override), so moving the surface never remounts it and an
 * answer streaming into it keeps streaming (R4).
 */
export function useAgentSurfacePortalNode(): HTMLDivElement | null {
	const [node] = useState((): HTMLDivElement | null => {
		if (typeof document === 'undefined') return null;
		const element = document.createElement('div');
		element.setAttribute('data-agent-surface-portal', '');
		element.className = 'contents';
		return element;
	});
	return node;
}

/** Focus that was inside the surface when its previous anchor let go of it. */
const focusToRestoreAfterMove = new WeakMap<HTMLElement, HTMLElement>();

/**
 * Where the agent surface currently sits: mounting this anchor moves the surface's portal element
 * into it. Focus inside the surface follows it to the new place.
 */
export function AgentSurfaceSlotAnchor(props: {
	readonly node: HTMLDivElement | null;
}): ReactElement {
	const anchorRef = useRef<HTMLDivElement | null>(null);
	const { node } = props;

	useLayoutEffect(() => {
		const anchor = anchorRef.current;
		if (anchor === null || node === null) return undefined;
		const active = document.activeElement;
		const focusInside =
			focusToRestoreAfterMove.get(node) ??
			(active instanceof HTMLElement && node.contains(active) ? active : null);
		focusToRestoreAfterMove.delete(node);
		anchor.append(node);
		if (focusInside !== null && focusInside.isConnected && document.activeElement !== focusInside) {
			focusInside.focus();
		}
		return (): void => {
			const stillActive = document.activeElement;
			if (stillActive instanceof HTMLElement && node.contains(stillActive)) {
				focusToRestoreAfterMove.set(node, stillActive);
			}
			if (node.parentNode === anchor) anchor.removeChild(node);
		};
	}, [node]);

	return <div ref={anchorRef} data-agent-surface-anchor="" className="contents" />;
}
