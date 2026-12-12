import { GripHorizontalIcon } from 'lucide-react';
import {
	useLayoutEffect,
	useRef,
	useState,
	type PointerEvent,
	type ReactElement,
	type ReactNode,
} from 'react';

import { useWorkbenchTier, type WorkbenchTier } from '../shell/workbench-tier';
import { Button } from '../ui/button';
import { AgentSurfaceFoldedBar } from './agent-surface-folded-bar';
import {
	clampAgentSurfaceOrigin,
	quantizeAgentSurfaceOriginPercent,
	resolveAgentSurfacePresentation,
	type AgentSurfaceFloatingOrigin,
	type AgentSurfaceFoldedPresentation,
	type AgentSurfaceLocation,
	type AgentSurfaceOpenness,
	type AgentSurfacePresentation,
} from './agent-surface-layout';

/** One message for the surface's polite live region; a new `id` announces the same text again. */
export interface AgentSurfaceAnnouncement {
	readonly id: number;
	readonly text: string;
}

export interface AgentSurfaceFrameProps {
	readonly location: AgentSurfaceLocation;
	readonly openness: AgentSurfaceOpenness;
	readonly floatingOrigin: AgentSurfaceFloatingOrigin | null;
	/** The folded one-line state (R5). */
	readonly foldedLine: string;
	/**
	 * The surface input and its instant matches. The element to focus when the surface opens carries
	 * `data-agent-surface-autofocus`.
	 */
	readonly input: ReactNode;
	/** The task exchange; shown as a log while a task is open, absent otherwise. */
	readonly exchange: ReactNode | null;
	/** A short notice under the exchange (for example "Updated in another tab"). */
	readonly notice?: ReactNode;
	/** The card draft: its fields, then its actions. */
	readonly card: ReactNode | null;
	/** Answer complete, fields filled by the agent and the like (open and fold are announced here). */
	readonly announcement: AgentSurfaceAnnouncement | null;
	readonly onOpen: () => void;
	readonly onFold: () => void;
	readonly onMove: (location: AgentSurfaceLocation) => void;
	readonly onFloatingOriginChange: (origin: AgentSurfaceFloatingOrigin) => void;
	/** Where focus goes when the surface folds: the element that opened it, else the trigger. */
	readonly returnFocusTarget?: () => HTMLElement | null;
	/** Fixes the viewport tier (demo and test simulation); omitted, the viewport decides. */
	readonly forcedTier?: WorkbenchTier;
}

const LOCATION_CONTROLS: readonly {
	readonly location: AgentSurfaceLocation;
	readonly label: string;
}[] = [
	{ location: 'pane', label: 'Pane' },
	{ location: 'floating', label: 'Float' },
	{ location: 'docked', label: 'Dock' },
];

interface FloatingDrag {
	readonly pointerId: number;
	readonly offsetX: number;
	readonly offsetY: number;
	readonly width: number;
	readonly height: number;
}

function isFoldedPresentation(
	presentation: AgentSurfacePresentation,
): presentation is AgentSurfaceFoldedPresentation {
	return (
		presentation === 'pane-line' ||
		presentation === 'pill' ||
		presentation === 'dock-strip' ||
		presentation === 'dock-tab'
	);
}

function surfaceChromeClassName(presentation: AgentSurfacePresentation): string {
	switch (presentation) {
		case 'pane':
			return 'overflow-hidden rounded-lg border border-border bg-card';
		case 'floating':
			return 'overflow-hidden rounded-lg border border-border-strong bg-card shadow-2xl';
		case 'dock-column':
			return 'overflow-hidden border-l border-border-subtle bg-card';
		case 'dock-drawer':
			return 'overflow-hidden border-l border-border-strong bg-card shadow-2xl';
		case 'sheet':
			return 'overflow-hidden rounded-t-xl border-t border-border-strong bg-card shadow-2xl';
		case 'pane-line':
		case 'pill':
		case 'dock-strip':
		case 'dock-tab':
			return 'min-w-0';
	}
}

/**
 * The agent surface's one frame (M2, M5): the same component in the pane, floating or docked, open
 * or folded, and as a bottom sheet on phones (the chosen location is kept for wider windows). It
 * never dims or blocks the page. Its Tab order is input, exchange, card fields, card actions, then
 * the location and fold controls; one polite live region announces opening, folding, finished
 * answers and agent-filled fields; folding returns focus to whatever opened it.
 */
export function AgentSurfaceFrame(props: AgentSurfaceFrameProps): ReactElement {
	const tier = useWorkbenchTier(props.forcedTier);
	const presentation = resolveAgentSurfacePresentation(props.location, props.openness, tier);
	const rootRef = useRef<HTMLElement | null>(null);
	const dragRef = useRef<FloatingDrag | null>(null);
	const [dragging, setDragging] = useState(false);
	const previousOpennessRef = useRef<AgentSurfaceOpenness>(props.openness);
	const { returnFocusTarget, announcement, openness } = props;

	// The live region's text follows the latest change: opening or folding, then any announcement
	// the host makes (answer ready, fields filled). Adjusted while rendering, never in an effect.
	const [announcedOpenness, setAnnouncedOpenness] = useState(openness);
	const [announcedMessage, setAnnouncedMessage] = useState(announcement);
	const [liveMessage, setLiveMessage] = useState('');
	if (announcedOpenness !== openness) {
		setAnnouncedOpenness(openness);
		setLiveMessage(openness === 'open' ? 'Agent open' : 'Agent folded');
	} else if (announcedMessage !== announcement) {
		setAnnouncedMessage(announcement);
		if (announcement !== null) setLiveMessage(announcement.text);
	}

	// Opening moves focus into the input; folding returns it to the opener (R8, M5).
	useLayoutEffect(() => {
		if (previousOpennessRef.current === openness) return;
		previousOpennessRef.current = openness;
		const root = rootRef.current;
		if (openness === 'open') {
			const autofocus = root?.querySelector('[data-agent-surface-autofocus]');
			if (autofocus instanceof HTMLElement) autofocus.focus();
			return;
		}
		const active = document.activeElement;
		const focusLeftTheSurface =
			active === null || active === document.body || (root !== null && root.contains(active));
		if (!focusLeftTheSurface) return;
		const target = returnFocusTarget?.() ?? null;
		if (target !== null) target.focus();
	}, [openness, returnFocusTarget]);

	function startDrag(event: PointerEvent<HTMLDivElement>): void {
		const root = rootRef.current;
		if (event.button !== 0 || root === null) return;
		event.preventDefault();
		const rect = root.getBoundingClientRect();
		event.currentTarget.setPointerCapture(event.pointerId);
		dragRef.current = {
			pointerId: event.pointerId,
			offsetX: event.clientX - rect.left,
			offsetY: event.clientY - rect.top,
			width: rect.width,
			height: rect.height,
		};
		setDragging(true);
	}

	function moveDrag(event: PointerEvent<HTMLDivElement>): void {
		const drag = dragRef.current;
		if (drag === null || drag.pointerId !== event.pointerId) return;
		props.onFloatingOriginChange(
			clampAgentSurfaceOrigin({
				left: event.clientX - drag.offsetX,
				top: event.clientY - drag.offsetY,
				width: drag.width,
				height: drag.height,
				viewportWidth: window.innerWidth,
				viewportHeight: window.innerHeight,
			}),
		);
	}

	function endDrag(event: PointerEvent<HTMLDivElement>): void {
		const drag = dragRef.current;
		if (drag === null || drag.pointerId !== event.pointerId) return;
		dragRef.current = null;
		setDragging(false);
		if (event.currentTarget.hasPointerCapture(event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
	}

	const foldedPresentation = isFoldedPresentation(presentation) ? presentation : null;
	const origin = props.floatingOrigin;
	const showsOrigin = origin !== null && (presentation === 'floating' || presentation === 'pill');

	return (
		<section
			ref={rootRef}
			aria-label="Switchboard agent"
			data-agent-surface=""
			data-agent-location={props.location}
			data-agent-openness={props.openness}
			data-agent-presentation={presentation}
			data-agent-tier={tier}
			data-agent-x={
				showsOrigin ? String(quantizeAgentSurfaceOriginPercent(origin.xPercent)) : undefined
			}
			data-agent-y={
				showsOrigin ? String(quantizeAgentSurfaceOriginPercent(origin.yPercent)) : undefined
			}
			className={surfaceChromeClassName(presentation)}
		>
			<div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
				{liveMessage}
			</div>
			{foldedPresentation === null ? null : (
				<AgentSurfaceFoldedBar
					presentation={foldedPresentation}
					foldedLine={props.foldedLine}
					onOpen={props.onOpen}
				/>
			)}
			{presentation === 'floating' ? (
				<div
					aria-hidden="true"
					data-agent-drag-handle=""
					data-dragging={dragging ? 'true' : 'false'}
					className="flex h-6 shrink-0 items-center justify-center border-b border-border-subtle text-faint-foreground"
					onPointerDown={startDrag}
					onPointerMove={moveDrag}
					onPointerUp={endDrag}
					onPointerCancel={endDrag}
				>
					<GripHorizontalIcon className="size-4" />
				</div>
			) : null}
			{/* Folded, the body stays mounted but hidden (out of view, the Tab order and the
			    accessibility tree), so the same input keeps its unsent text for reopening (R3, R4). */}
			<div
				data-agent-surface-body=""
				hidden={foldedPresentation !== null}
				className={foldedPresentation === null ? 'flex flex-1 flex-col gap-3 p-3' : 'hidden'}
			>
				{props.input}
				{props.exchange !== null ? (
					<div
						role="log"
						aria-label="Task exchange"
						aria-live="off"
						tabIndex={0}
						data-agent-surface-exchange=""
						className="flex flex-col gap-2 rounded-md border border-border-subtle bg-muted p-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						{props.exchange}
					</div>
				) : null}
				{props.notice ?? null}
				{props.card}
			</div>
			{foldedPresentation !== null ? null : (
				<div
					role="group"
					aria-label="Agent surface location"
					data-agent-surface-controls=""
					className="flex shrink-0 items-center gap-1 border-t border-border-subtle px-3 py-2"
				>
					{LOCATION_CONTROLS.map((control) => (
						<Button
							key={control.location}
							type="button"
							variant={props.location === control.location ? 'secondary' : 'ghost'}
							size="xs"
							aria-pressed={props.location === control.location}
							onClick={(): void => {
								props.onMove(control.location);
							}}
						>
							{control.label}
						</Button>
					))}
					<Button
						type="button"
						variant="ghost"
						size="xs"
						className="ml-auto"
						aria-keyshortcuts="Escape"
						onClick={props.onFold}
					>
						Fold
					</Button>
				</div>
			)}
		</section>
	);
}
