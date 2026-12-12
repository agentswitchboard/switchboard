import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { cn } from 'cn';
import type { ReactElement, ReactNode } from 'react';

/** Shares one open delay across neighbouring tooltips (the rail, the agent header). */
export const TooltipProvider = TooltipPrimitive.Provider;
export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export type TooltipSide = 'top' | 'right' | 'bottom' | 'left';

/** How long a pointer rests on a trigger before its tooltip opens; keyboard focus opens it at once. */
const TOOLTIP_OPEN_DELAY_MS = 300;

/**
 * The designed tooltip popup (Rule 4). It is portalled to the document body and positioned against
 * its trigger, flipping to the other side near a viewport edge, so no `overflow` ancestor clips it
 * (Rule 8). It never takes pointer events, so it cannot block what is under it.
 */
export function TooltipContent({
	className,
	side = 'top',
	sideOffset = 6,
	children,
	...props
}: TooltipPrimitive.Popup.Props & {
	readonly side?: TooltipSide;
	readonly sideOffset?: number;
}): ReactElement {
	return (
		<TooltipPrimitive.Portal>
			{/* Rule 4's layer: above menus (z-50) and the floating agent (z-40). */}
			<TooltipPrimitive.Positioner side={side} sideOffset={sideOffset} className="z-90">
				<TooltipPrimitive.Popup
					data-slot="tooltip-content"
					className={cn(
						'pointer-events-none rounded-md border border-border-strong bg-elevated px-2 py-1 text-xs whitespace-nowrap text-foreground shadow-lg',
						className,
					)}
					{...props}
				>
					{children}
				</TooltipPrimitive.Popup>
			</TooltipPrimitive.Positioner>
		</TooltipPrimitive.Portal>
	);
}

export interface IconTooltipProps {
	/** What the control does or names; also what a person hovering or tabbing to it reads. */
	readonly label: ReactNode;
	readonly side?: TooltipSide;
	/**
	 * The control the tooltip describes. It is rendered as the trigger itself (no wrapper), so it
	 * must accept a ref and spread props onto its element (any Base UI or design-system control).
	 */
	readonly children: ReactElement;
}

/**
 * The one designed tooltip for icon-only controls (Rule 4): opens when a pointer rests on the
 * control or keyboard focus reaches it (`:focus-visible`), never as a native `title`.
 */
export function IconTooltip(props: IconTooltipProps): ReactElement {
	const side = props.side ?? 'top';
	return (
		<Tooltip>
			<TooltipTrigger delay={TOOLTIP_OPEN_DELAY_MS} render={props.children} />
			<TooltipContent side={side} sideOffset={sideOffsetFor(side)}>
				{props.label}
			</TooltipContent>
		</Tooltip>
	);
}

/**
 * Gap between a control and its tooltip. Sideways it clears the 10px margin around a 36px rail
 * icon, so a rail tooltip starts past the rail's edge (the prototype's `r.right + 10`).
 */
function sideOffsetFor(side: TooltipSide): number {
	return side === 'right' || side === 'left' ? 12 : 6;
}
