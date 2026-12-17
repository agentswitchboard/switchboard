import {
	useLayoutEffect,
	useRef,
	useState,
	type PointerEvent,
	type ReactElement,
	type ReactNode,
} from 'react';

import { useWorkbenchTier, type WorkbenchTier } from '../shell/workbench-tier';
import {
	MessageScroller,
	MessageScrollerButton,
	MessageScrollerContent,
	MessageScrollerProvider,
	MessageScrollerViewport,
} from '../ui/message-scroller';
import { IconTooltip } from '../ui/tooltip';
import {
	AgentSurfaceFoldedBar,
	type AgentSurfaceFoldedBarPresentation,
} from './agent-surface-folded-bar';
import { AgentSurfaceHeader } from './agent-surface-header';
import {
	clampAgentSurfaceOrigin,
	quantizeAgentSurfaceOriginPercent,
	resolveAgentSurfacePresentation,
	type AgentSurfaceFloatingOrigin,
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
	/** The header title while open. Default `Agent · Ask anything`. */
	readonly title?: string;
	/** The folded one-line state (R5), shown where a folded surface still shows (pill, dock). */
	readonly foldedLine: string;
	/**
	 * The surface input and its instant matches. The element to focus when the surface opens carries
	 * `data-agent-surface-autofocus`.
	 */
	readonly input: ReactNode;
	/** Optional quick-action chips below the input while no exchange or card is active. */
	readonly quickActions?: ReactNode;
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

const DEFAULT_AGENT_TITLE = 'Agent · Ask anything';

interface FloatingDrag {
	readonly pointerId: number;
	readonly offsetX: number;
	readonly offsetY: number;
	readonly width: number;
	readonly height: number;
}

/**
 * How a presentation draws: open, folded floating as a pill, or folded in the pane or docked with
 * nothing shown (R5).
 */
type PresentationDisplay =
	| { readonly kind: 'open' }
	| { readonly kind: 'folded-bar'; readonly bar: AgentSurfaceFoldedBarPresentation }
	| { readonly kind: 'folded-hidden' };

function presentationDisplay(presentation: AgentSurfacePresentation): PresentationDisplay {
	switch (presentation) {
		case 'pane':
		case 'floating':
		case 'dock-column':
		case 'dock-drawer':
		case 'sheet':
			return { kind: 'open' };
		case 'pane-line':
			return { kind: 'folded-hidden' };
		case 'pill':
			return { kind: 'folded-bar', bar: presentation };
	}
}

function surfaceChromeClassName(presentation: AgentSurfacePresentation): string {
	switch (presentation) {
		case 'pane':
			// Not clipped: the drip line (CSS `::before`) reaches up out of the island to the top bar.
			return 'rounded-lg border border-wb-border-selected bg-card';
		case 'floating':
			return 'overflow-hidden rounded-lg border border-float-border bg-card shadow-float';
		case 'dock-column':
			return 'overflow-hidden rounded-lg border border-wb-border-selected bg-card';
		case 'dock-drawer':
			return 'overflow-hidden border-l border-float-border bg-card shadow-float';
		case 'sheet':
			return 'overflow-hidden rounded-xl border border-wb-border-selected bg-elevated shadow-float';
		case 'pane-line':
		case 'pill':
			return 'min-w-0';
	}
}

function isInsideButton(target: EventTarget): boolean {
	return target instanceof Element && target.closest('button') !== null;
}

/**
 * The agent surface's one frame (M2, M5): the same component in the pane, floating or docked, open
 * or folded, with an island or inset card on phones. It
 * never dims or blocks the page. Folded in the pane nothing shows (Rule 1), yet it stays mounted so
 * its input keeps unsent text. Open, a header with the location menu and Minimize sits on top
 * (Rule 6); the body stacks input, exchange and card, or at 900px and wider with a card puts the
 * card left and the conversation right (Rule 9). Its Tab order is input, exchange, card fields,
 * card actions, then the location and minimize controls; one polite live region announces opening,
 * folding, finished answers and agent-filled fields; folding returns focus to whatever opened it.
 */
export function AgentSurfaceFrame(props: AgentSurfaceFrameProps): ReactElement {
	const tier = useWorkbenchTier(props.forcedTier);
	const presentation = resolveAgentSurfacePresentation(props.location, props.openness, tier);
	const display = presentationDisplay(presentation);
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
			if (autofocus instanceof HTMLElement) {
				autofocus.focus({ preventScroll: tier === 'phone' && presentation === 'pane' });
			}
			return;
		}
		const active = document.activeElement;
		const focusLeftTheSurface =
			active === null || active === document.body || (root !== null && root.contains(active));
		if (!focusLeftTheSurface) return;
		const target = returnFocusTarget?.() ?? null;
		if (target !== null) target.focus();
	}, [openness, returnFocusTarget, tier, presentation]);

	function startDrag(event: PointerEvent<HTMLDivElement>): void {
		const root = rootRef.current;
		// React bubbles events from portals along the component tree, so a press in the header's
		// location menu (portalled to the body) arrives here too; only presses on the header's own
		// DOM drag. Its controls keep their clicks: only its empty space and title drag.
		const target = event.target;
		if (!(target instanceof Node) || !event.currentTarget.contains(target)) return;
		if (event.button !== 0 || root === null || isInsideButton(target)) return;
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

	const isOpen = display.kind === 'open';
	const origin = props.floatingOrigin;
	const showsOrigin =
		origin !== null &&
		(presentation === 'floating' || (tier !== 'phone' && presentation === 'pill'));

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
			{display.kind === 'folded-bar' ? (
				<AgentSurfaceFoldedBar
					presentation={display.bar}
					foldedLine={props.foldedLine}
					onOpen={props.onOpen}
				/>
			) : null}
			{/* Folded, the body stays mounted but hidden (out of view, the Tab order and the
			    accessibility tree), so the same input keeps its unsent text for reopening (R3, R4). */}
			<div
				data-agent-surface-body=""
				hidden={!isOpen}
				className={isOpen ? 'flex min-h-0 flex-1 flex-col px-3 pt-2.5 pb-3' : 'hidden'}
			>
				<div data-agent-layout="">
					<div data-agent-talk="">
						<div data-agent-input-slot="">{props.input}</div>
						{props.quickActions !== undefined &&
						props.quickActions !== null &&
						props.quickActions !== false &&
						props.quickActions !== '' &&
						props.exchange === null &&
						props.card === null ? (
							<div data-agent-quick-actions="" className="flex flex-wrap items-center gap-1.5">
								{props.quickActions}
							</div>
						) : null}
						{props.exchange !== null ? (
							<MessageScrollerProvider autoScroll>
								<MessageScroller>
									<MessageScrollerViewport
										role="log"
										aria-label="Task exchange"
										aria-live="off"
										tabIndex={0}
										data-agent-surface-exchange=""
									>
										<MessageScrollerContent role="presentation">
											{props.exchange}
										</MessageScrollerContent>
									</MessageScrollerViewport>
									<IconTooltip label="Scroll to end">
										<MessageScrollerButton aria-label="Scroll to end" />
									</IconTooltip>
								</MessageScroller>
							</MessageScrollerProvider>
						) : null}
						{props.notice ?? null}
					</div>
					{props.card !== null ? (
						<div data-agent-card-slot="">
							<div data-agent-card-reveal="">{props.card}</div>
						</div>
					) : null}
				</div>
			</div>
			{/* After the body in the Tab order (R8); drawn on top by `order` in agent-surface.css. */}
			{isOpen ? (
				<AgentSurfaceHeader
					title={props.title ?? DEFAULT_AGENT_TITLE}
					location={props.location}
					onMove={props.onMove}
					onFold={props.onFold}
					phoneMode={tier !== 'phone' ? null : presentation === 'pane' ? 'island' : 'floating'}
					drag={
						presentation === 'floating'
							? {
									dragging,
									onPointerDown: startDrag,
									onPointerMove: moveDrag,
									onPointerEnd: endDrag,
								}
							: null
					}
				/>
			) : null}
		</section>
	);
}
