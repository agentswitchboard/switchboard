import { cn } from 'cn';
import {
	ChevronDownIcon,
	PanelRightIcon,
	PanelTopIcon,
	PictureInPicture2Icon,
	SparklesIcon,
	SquareMinusIcon,
	XIcon,
	type LucideIcon,
} from 'lucide-react';
import { useState, type PointerEvent, type ReactElement } from 'react';

import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { IconTooltip } from '../ui/tooltip';
import type { AgentSurfaceLocation } from './agent-surface-layout';

interface AgentSurfaceLocationChoice {
	readonly location: AgentSurfaceLocation;
	readonly label: string;
	readonly icon: LucideIcon;
}

const PANE_CHOICE: AgentSurfaceLocationChoice = {
	location: 'pane',
	label: 'In pane',
	icon: PanelTopIcon,
};
const FLOATING_CHOICE: AgentSurfaceLocationChoice = {
	location: 'floating',
	label: 'Float',
	icon: PictureInPicture2Icon,
};
const DOCKED_CHOICE: AgentSurfaceLocationChoice = {
	location: 'docked',
	label: 'Dock',
	icon: PanelRightIcon,
};
const LOCATION_CHOICES: readonly AgentSurfaceLocationChoice[] = [
	PANE_CHOICE,
	FLOATING_CHOICE,
	DOCKED_CHOICE,
];

function locationChoiceFor(location: AgentSurfaceLocation): AgentSurfaceLocationChoice {
	switch (location) {
		case 'pane':
			return PANE_CHOICE;
		case 'floating':
			return FLOATING_CHOICE;
		case 'docked':
			return DOCKED_CHOICE;
	}
}

/** Pointer handlers that drag the floating surface by its header. */
export interface AgentSurfaceHeaderDrag {
	readonly dragging: boolean;
	readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
	readonly onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
	readonly onPointerEnd: (event: PointerEvent<HTMLDivElement>) => void;
}

export interface AgentSurfaceHeaderProps {
	readonly title: string;
	readonly location: AgentSurfaceLocation;
	readonly onMove: (location: AgentSurfaceLocation) => void;
	readonly onFold: () => void;
	/** Present only while floating: the header is the surface's drag handle. */
	readonly drag: AgentSurfaceHeaderDrag | null;
	/**
	 * Offers the location menu (default `true`). The phone sheet leaves it out: on a phone the
	 * surface is always the sheet, so In pane, Float and Dock change nothing there.
	 */
	readonly showLocationMenu?: boolean;
	readonly isSheet?: boolean;
}

/** The location menu (In pane, Float, Dock), portalled to the document so nothing clips it. */
function AgentSurfaceLocationMenu(props: {
	readonly location: AgentSurfaceLocation;
	readonly onMove: (location: AgentSurfaceLocation) => void;
}): ReactElement {
	const current = locationChoiceFor(props.location);
	const CurrentIcon = current.icon;
	// Controlled so the menu is closed before the surface moves: moving reparents the surface, and
	// an open menu must not outlive the trigger position it was anchored to.
	const [locationMenuOpen, setLocationMenuOpen] = useState(false);
	return (
		<DropdownMenu
			open={locationMenuOpen}
			onOpenChange={(open): void => {
				setLocationMenuOpen(open);
			}}
		>
			<IconTooltip label={`Location: ${current.label}`} side="bottom">
				<DropdownMenuTrigger
					variant="agent-control"
					aria-label="Agent location"
					data-agent-control="location"
				>
					<CurrentIcon className="size-agent-control-icon shrink-0" aria-hidden="true" />
					<ChevronDownIcon className="size-3 shrink-0 text-faint-foreground" aria-hidden="true" />
				</DropdownMenuTrigger>
			</IconTooltip>
			<DropdownMenuContent side="bottom" align="end" aria-label="Agent location">
				<DropdownMenuRadioGroup
					value={props.location}
					onValueChange={(next): void => {
						const choice = LOCATION_CHOICES.find((option) => option.location === next);
						setLocationMenuOpen(false);
						if (choice !== undefined && choice.location !== props.location) {
							props.onMove(choice.location);
						}
					}}
				>
					{LOCATION_CHOICES.map((choice) => {
						const ChoiceIcon = choice.icon;
						return (
							// Base UI keeps a menu open after a radio pick by default; a location
							// pick closes it, since the surface then moves away from the trigger.
							<DropdownMenuRadioItem key={choice.location} value={choice.location} closeOnClick>
								<ChoiceIcon className="size-agent-control-icon shrink-0" aria-hidden="true" />
								<span>{choice.label}</span>
							</DropdownMenuRadioItem>
						);
					})}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * The open surface's header (Rule 6): a sparkle badge and the title, then exactly two 26px
 * controls with equal icon centres: the location menu (In pane, Float, Dock; portalled to the
 * document so nothing clips it) and Minimize. The phone sheet has a grab handle
 * (`[data-agent-sheet-handle]`) and a `size-8` × button with `data-agent-dismiss-icon="close"`
 * and `aria-label="Minimize"`. While floating, the header drags the surface.
 */
export function AgentSurfaceHeader(props: AgentSurfaceHeaderProps): ReactElement {
	const { drag, isSheet = false } = props;
	return (
		<div
			data-agent-header=""
			{...(drag === null
				? {}
				: {
						'data-agent-drag-handle': '',
						'data-dragging': drag.dragging ? 'true' : 'false',
						onPointerDown: drag.onPointerDown,
						onPointerMove: drag.onPointerMove,
						onPointerUp: drag.onPointerEnd,
						onPointerCancel: drag.onPointerEnd,
					})}
			className="flex shrink-0 flex-col border-b border-wb-border py-2 pr-2.5 pl-3"
		>
			{isSheet ? (
				<span
					aria-hidden="true"
					data-agent-sheet-handle=""
					className="mx-auto mb-1.5 block h-1 w-10 rounded-full bg-border-strong"
				/>
			) : null}
			<div className="flex items-center gap-2.5">
				<span
					aria-hidden="true"
					className="grid size-agent-spark shrink-0 place-items-center rounded-full border border-wb-border-selected bg-primary-tint text-primary-text"
				>
					<SparklesIcon className="size-3" />
				</span>
				<span data-agent-title="" className="min-w-0 truncate text-sm font-bold text-foreground">
					{props.title}
				</span>
				<div className="ml-auto flex shrink-0 items-center gap-1.5">
					{props.showLocationMenu === false ? null : (
						<AgentSurfaceLocationMenu location={props.location} onMove={props.onMove} />
					)}
					<IconTooltip label={isSheet ? 'Close (Esc)' : 'Minimize (Esc)'} side="bottom">
						<button
							type="button"
							aria-label="Minimize"
							aria-keyshortcuts="Escape"
							data-agent-control="minimize"
							data-agent-dismiss-icon={isSheet ? 'close' : 'minimize'}
							className={cn(
								'grid shrink-0 place-items-center rounded-md border border-wb-border bg-elevated text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
								isSheet ? 'size-8' : 'size-agent-control',
							)}
							onClick={props.onFold}
						>
							{isSheet ? (
								<XIcon className="size-4" aria-hidden="true" />
							) : (
								<SquareMinusIcon className="size-agent-control-icon" aria-hidden="true" />
							)}
						</button>
					</IconTooltip>
				</div>
			</div>
		</div>
	);
}
