import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { cn } from 'cn';
import type { ReactElement } from 'react';
export { IconTooltip, type IconTooltipProps } from './icon-tooltip';
/** Shares one open delay across neighbouring tooltips (the rail, the agent header). */
export const TooltipProvider = TooltipPrimitive.Provider;
export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export type TooltipSide = 'top' | 'right' | 'bottom' | 'left';

/**
 * The designed tooltip popup (Rule 4). It is portalled to the document body and positioned against
 * its trigger, flipping to the other side near a viewport edge, so no `overflow` ancestor clips it
 * (Rule 8). It never takes pointer events, so it cannot block what is under it.
 */
export function TooltipContent({
	anchor,
	className,
	side = 'top',
	sideOffset = 6,
	children,
	...props
}: TooltipPrimitive.Popup.Props & {
	readonly anchor?: TooltipPrimitive.Positioner.Props['anchor'];
	readonly side?: TooltipSide;
	readonly sideOffset?: number;
}): ReactElement {
	return (
		<TooltipPrimitive.Portal>
			{/* Rule 4's layer: above menus (z-50) and the floating agent (z-40). */}
			<TooltipPrimitive.Positioner
				anchor={anchor}
				side={side}
				sideOffset={sideOffset}
				className="z-90"
			>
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
