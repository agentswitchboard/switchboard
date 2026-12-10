import {
	useRef,
	type KeyboardEvent,
	type PointerEvent,
	type ReactElement,
	type RefObject,
} from 'react';

import type { WorkbenchResizablePane } from './workbench-layout-store';

/** Keyboard step for a pane width, in whole percentages of the track space. */
const KEYBOARD_STEP_PCT = 2;
/** Width of each gap column between docked panes (matches `--wb-gap` in theme.css). */
export const WORKBENCH_GAP_PX = 6;

export interface WorkbenchPaneResizeHandleProps {
	/** The side pane this handle resizes: the list sits left of it, the inspector right of it. */
	readonly pane: WorkbenchResizablePane;
	readonly label: string;
	readonly valuePct: number;
	readonly minPct: number;
	readonly maxPct: number;
	readonly defaultPct: number;
	/** The Workbench grid, whose width the percentages are measured against. */
	readonly gridRef: RefObject<HTMLDivElement | null>;
	/** How many gap columns the grid has (the track space excludes them). */
	readonly gapCount: number;
	readonly onResize: (nextPct: number) => void;
}

/**
 * The 6px gap between two docked panes, as a focusable vertical separator: drag it with a pointer,
 * or use Arrow keys (2% steps, widening toward the arrow for the list and away from it for the
 * inspector), Home/End for the pane's minimum/maximum and Enter/Space to restore the default.
 */
export function WorkbenchPaneResizeHandle(props: WorkbenchPaneResizeHandleProps): ReactElement {
	const draggingPointerIdRef = useRef<number | null>(null);

	function pctAtPointer(clientX: number): number | null {
		const grid = props.gridRef.current;
		if (grid === null) return null;
		const rect = grid.getBoundingClientRect();
		const trackWidth = rect.width - props.gapCount * WORKBENCH_GAP_PX;
		if (trackWidth <= 0) return null;
		const paneWidth = props.pane === 'list' ? clientX - rect.left : rect.right - clientX;
		return Math.round((paneWidth / trackWidth) * 100);
	}

	function handlePointerDown(event: PointerEvent<HTMLDivElement>): void {
		if (event.button !== 0) return;
		// No text selection while dragging; the handle keeps focus so arrow keys continue from here.
		event.preventDefault();
		event.currentTarget.focus();
		event.currentTarget.setPointerCapture(event.pointerId);
		draggingPointerIdRef.current = event.pointerId;
	}

	function handlePointerMove(event: PointerEvent<HTMLDivElement>): void {
		if (draggingPointerIdRef.current !== event.pointerId) return;
		const nextPct = pctAtPointer(event.clientX);
		if (nextPct !== null && nextPct !== props.valuePct) props.onResize(nextPct);
	}

	function handlePointerEnd(event: PointerEvent<HTMLDivElement>): void {
		if (draggingPointerIdRef.current !== event.pointerId) return;
		draggingPointerIdRef.current = null;
		if (event.currentTarget.hasPointerCapture(event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	}

	function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
		const widenKey = props.pane === 'list' ? 'ArrowRight' : 'ArrowLeft';
		const narrowKey = props.pane === 'list' ? 'ArrowLeft' : 'ArrowRight';
		let nextPct: number | null = null;
		if (event.key === widenKey) nextPct = props.valuePct + KEYBOARD_STEP_PCT;
		else if (event.key === narrowKey) nextPct = props.valuePct - KEYBOARD_STEP_PCT;
		else if (event.key === 'Home') nextPct = props.minPct;
		else if (event.key === 'End') nextPct = props.maxPct;
		else if (event.key === 'Enter' || event.key === ' ') nextPct = props.defaultPct;
		if (nextPct === null) return;
		event.preventDefault();
		props.onResize(nextPct);
	}

	return (
		<div
			role="separator"
			tabIndex={0}
			aria-orientation="vertical"
			aria-label={props.label}
			aria-valuenow={props.valuePct}
			aria-valuemin={props.minPct}
			aria-valuemax={props.maxPct}
			data-wb-resize-handle={props.pane}
			className="cursor-col-resize touch-none bg-wb-backdrop outline-none transition-colors hover:bg-primary/40 focus-visible:bg-primary/60"
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={handlePointerEnd}
			onPointerCancel={handlePointerEnd}
			onKeyDown={handleKeyDown}
		/>
	);
}
