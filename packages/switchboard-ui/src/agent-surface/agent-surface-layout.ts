import type { WorkbenchTier } from '../shell/workbench-tier';

/** Where the agent surface sits: the main view's top, floating over the page, or docked right. */
export type AgentSurfaceLocation = 'pane' | 'floating' | 'docked';
export type AgentSurfaceOpenness = 'open' | 'folded';

/** The floating surface's top-left corner as a percentage of the window. */
export interface AgentSurfaceFloatingOrigin {
	readonly xPercent: number;
	readonly yPercent: number;
}

/**
 * A phone keeps the pane in flow and shows both floating and docked locations as an
 * inset card (sheet) that folds to a pill. Wider windows restore the saved location:
 * the dock uses a column at 1100px and a drawer below it, and folds away like the pane.
 */
export type AgentSurfacePresentation =
	| 'pane'
	| 'floating'
	| 'dock-column'
	| 'dock-drawer'
	| 'sheet'
	| 'pane-line'
	| 'pill';

export type AgentSurfaceFoldedPresentation = Extract<
	AgentSurfacePresentation,
	'pane-line' | 'pill'
>;

export function resolveAgentSurfacePresentation(
	location: AgentSurfaceLocation,
	openness: AgentSurfaceOpenness,
	tier: WorkbenchTier,
): AgentSurfacePresentation {
	if (tier === 'phone' && location !== 'pane') {
		return openness === 'folded' ? 'pill' : 'sheet';
	}
	if (openness === 'folded') return location === 'floating' ? 'pill' : 'pane-line';
	switch (location) {
		case 'pane':
			return 'pane';
		case 'floating':
			return 'floating';
		case 'docked':
			return tier === 'full' ? 'dock-column' : 'dock-drawer';
	}
}

/** Highest quantized origin step; the stylesheet clamps the surface inside the window. */
const MAX_QUANTIZED_ORIGIN_PERCENT = 96;

/**
 * The origin percentage as one of the stylesheet's even steps (0 to 96). Under the page CSP the
 * position travels in `data-agent-x` / `data-agent-y`, never as an inline style.
 */
export function quantizeAgentSurfaceOriginPercent(percent: number): number {
	if (!Number.isFinite(percent)) return 0;
	const stepped = Math.floor(percent / 2) * 2;
	return Math.min(MAX_QUANTIZED_ORIGIN_PERCENT, Math.max(0, stepped));
}

/**
 * The origin that keeps a surface of the given size inside the window when its top-left corner is
 * placed at (`left`, `top`) in pixels.
 */
export function clampAgentSurfaceOrigin(props: {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
	readonly viewportWidth: number;
	readonly viewportHeight: number;
}): AgentSurfaceFloatingOrigin {
	const maxLeft = Math.max(0, props.viewportWidth - props.width);
	const maxTop = Math.max(0, props.viewportHeight - props.height);
	const left = Math.min(maxLeft, Math.max(0, props.left));
	const top = Math.min(maxTop, Math.max(0, props.top));
	return {
		xPercent: props.viewportWidth > 0 ? (left / props.viewportWidth) * 100 : 0,
		yPercent: props.viewportHeight > 0 ? (top / props.viewportHeight) * 100 : 0,
	};
}
