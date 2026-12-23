import type { ReactElement, ReactNode } from 'react';

import { Tooltip, TooltipContent } from '../ui/tooltip';
import type { TooltipSide } from '../ui/tooltip';
export default function IconTooltipPopup(props: {
	readonly id: string;
	readonly anchor: HTMLElement;
	readonly side: TooltipSide;
	readonly sideOffset: number;
	readonly onClose: () => void;
	readonly children: ReactNode;
}): ReactElement {
	return (
		<Tooltip
			open
			onOpenChange={(open) => {
				if (!open) props.onClose();
			}}
		>
			<TooltipContent
				anchor={props.anchor}
				id={props.id}
				side={props.side}
				sideOffset={props.sideOffset}
			>
				{props.children}
			</TooltipContent>
		</Tooltip>
	);
}
