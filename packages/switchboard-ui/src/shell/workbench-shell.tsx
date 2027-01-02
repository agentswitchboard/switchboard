import { cn } from 'cn';
import { ArrowLeftIcon, InfoIcon, PanelRightIcon, XIcon } from 'lucide-react';
import { Suspense, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { ChunkErrorBoundary, lazyChunk } from '../primitives/chunk-error-boundary';
import { Button } from '../ui/button';
import { IconTooltip } from '../ui/tooltip';
import {
	clampWorkbenchPaneSplit,
	defaultWorkbenchPaneSplit,
	WORKBENCH_INSPECTOR_DEFAULT_PCT,
	WORKBENCH_INSPECTOR_MAX_PCT,
	WORKBENCH_INSPECTOR_MIN_PCT,
	WORKBENCH_LIST_DEFAULT_PCT,
	WORKBENCH_LIST_MAX_PCT,
	WORKBENCH_LIST_MIN_PCT,
	WORKBENCH_READER_MIN_PCT,
	type WorkbenchPaneSplit,
	type WorkbenchResizablePane,
} from './workbench-layout-store';
import { WorkbenchPaneResizeHandle } from './workbench-pane-resize-handle';
import { useWorkbenchTier, type WorkbenchTier } from './workbench-tier';

/**
 * The Workbench's own controls, handed to a reader that draws them in its header row: the
 * inspector toggle (null while there is nothing to toggle) and the phone back button (null
 * unless a phone shows the reader with a way back).
 */
const loadInspector = (): Promise<typeof import('./inspector-drawer')> =>
	import('./inspector-drawer');
const InspectorDrawer = lazyChunk(loadInspector);
function warmInspector(): void {
	void loadInspector().catch(() => undefined);
}
export interface WorkbenchReaderControls {
	readonly inspectorToggle: ReactNode;
	readonly backButton: ReactNode;
}

export interface WorkbenchShellProps {
	/** Left pane: the list a person picks from (for example an inbox and thread list). */
	readonly list: ReactNode;
	/**
	 * Middle pane: the selected item, or a prompt to select one. The Workbench draws its back
	 * button and inspector toggle in a toolbar row above it.
	 */
	readonly reader?: ReactNode;
	/**
	 * Middle pane drawn with the Workbench's controls in its own header (no toolbar row above it).
	 * Takes precedence over `reader`.
	 */
	readonly renderReader?: (controls: WorkbenchReaderControls) => ReactNode;
	/** Right pane: context for the selection (or an overview without one). */
	readonly inspector?: ReactNode;
	/** Persistent phone-only banner rendered inside the workbench grid above the active pane so switching list/reader never remounts it. */
	readonly phoneBanner?: ReactNode;
	/** On phones, `false` shows the list and `true` shows the reader. */
	readonly hasSelection: boolean;
	/** Phone reader's back button; absent, no back button is shown. */
	readonly onBackToList?: () => void;
	/** Names the list pane in the phone back button ("Back to …"). Default `List`. */
	readonly listLabel?: string;
	/** Names the inspector pane, its drawer and the button that opens it. Default `Inspector`. */
	readonly inspectorLabel?: string;
	/**
	 * Whether the medium-tier drawer or phone sheet is open (controlled when given). At full tier
	 * the inspector column is shown until the toggle hides it.
	 */
	readonly inspectorOpen?: boolean;
	readonly onInspectorOpenChange?: (open: boolean) => void;
	/** The side panes' widths (controlled when given). */
	readonly paneSplit?: WorkbenchPaneSplit;
	readonly onPaneSplitChange?: (next: WorkbenchPaneSplit) => void;
	/**
	 * Rendered at the top of the reader column, above the reader pane and pushing it down; the list
	 * and inspector never move for it. A folded agent in it takes no space (Rule 1).
	 */
	readonly paneSlot?: ReactNode;
	/**
	 * Rendered at the bottom of the reader column, directly after the reader pane; an empty slot
	 * collapses via `[data-wb-bottom-pane-slot]:empty { display: none; }`.
	 */
	readonly bottomPaneSlot?: ReactNode;
	/**
	 * Replaces the inspector column (full tier) and the inspector drawer's content (medium tier)
	 * while present. The inspector's open state and the pane split are kept, so removing it
	 * restores the inspector as it was.
	 */
	readonly dockOverrideSlot?: ReactNode;
	/**
	 * How the docked override sits at full tier (default `open`): `open` takes the inspector's
	 * width; `folded` shrinks to a 48px strip with no resize handle, giving the reader the freed
	 * width while the saved inspector width is kept for unfolding. On medium screens the drawer
	 * keeps showing the override; the caller opens or closes it.
	 */
	readonly dockOverrideMode?: WorkbenchDockOverrideMode;
	/** Fixes the tier (demo and test simulation); omitted, the viewport decides. */
	readonly forcedTier?: WorkbenchTier;
}

/** Whether a docked override takes the inspector's width or folds to a narrow strip. */
export type WorkbenchDockOverrideMode = 'open' | 'folded';

function isPresentNode(node: ReactNode): boolean {
	return node !== undefined && node !== null && node !== false;
}

export interface InspectorSheetLoadingFallbackProps {
	readonly tier: 'phone' | 'medium';
	readonly inspectorLabel: string;
	readonly onClose: () => void;
}

export function InspectorSheetLoadingFallback({
	tier,
	inspectorLabel,
	onClose,
}: InspectorSheetLoadingFallbackProps): ReactElement | null {
	if (typeof document === 'undefined') return null;
	const direction = tier === 'phone' ? 'bottom' : 'right';
	return createPortal(
		<>
			<div
				aria-hidden="true"
				data-slot="drawer-overlay"
				className="fixed inset-0 z-50 bg-backdrop backdrop-blur-xs"
				onClick={onClose}
			/>
			<div
				data-slot="drawer-viewport"
				data-direction={direction}
				className={cn(
					'fixed inset-0 z-50 flex pointer-events-none',
					direction === 'bottom' ? 'items-end justify-center' : 'items-stretch justify-end',
				)}
			>
				<div
					role="dialog"
					aria-modal="true"
					aria-label={inspectorLabel}
					aria-busy="true"
					data-slot="drawer-content"
					data-direction={direction}
					className={cn(
						'pointer-events-auto relative flex w-full flex-col bg-rail text-foreground shadow-2xl outline-none',
						direction === 'bottom'
							? 'max-h-dvh min-h-48 rounded-t-xl border-t border-border'
							: 'h-dvh max-w-lg border-l border-border',
					)}
				>
					{direction === 'bottom' ? (
						<div
							aria-hidden="true"
							data-slot="drawer-handle"
							className="mx-auto mt-3 mb-1 h-1.5 w-12 shrink-0 rounded-full bg-border-strong"
						/>
					) : null}
					<div
						data-slot="drawer-header"
						className="flex shrink-0 flex-col gap-1 border-b border-border-subtle px-6 pt-5 pr-12 pb-4"
					>
						<h2 data-slot="drawer-title" className="text-base font-semibold text-foreground">
							{inspectorLabel}
						</h2>
					</div>
					<div data-slot="drawer-body" className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
						<span role="status" className="text-sm text-muted-foreground">
							Loading {inspectorLabel}…
						</span>
					</div>
					<div className="absolute top-4 right-4 flex">
						<Button type="button" variant="ghost" size="icon" onClick={onClose}>
							<XIcon aria-hidden="true" />
							<span className="sr-only">Close</span>
						</Button>
					</div>
				</div>
			</div>
		</>,
		document.body,
	);
}

/**
 * The three-pane Workbench frame: list, reader and inspector docked side by side on wide screens,
 * list and reader with an inspector drawer on medium screens, and one pane at a time with an
 * inspector sheet on phones. Docked, it fills its parent's height on the dark backdrop, each pane a
 * rounded island 6px from the next (Rule 5). Pane widths are resizable and kept as quantized
 * percentages (no inline styles under the page CSP); the reader always keeps at least 40%.
 */
export function WorkbenchShell(props: WorkbenchShellProps): ReactElement {
	const tier = useWorkbenchTier(props.forcedTier);
	const gridRef = useRef<HTMLDivElement | null>(null);
	const [internalSplit, setInternalSplit] = useState<WorkbenchPaneSplit>(
		() => props.paneSplit ?? defaultWorkbenchPaneSplit,
	);
	const [internalInspectorOpen, setInternalInspectorOpen] = useState(false);
	// Full tier: the inspector column shows until the person hides it with the toggle.
	const [fullInspectorShown, setFullInspectorShown] = useState(true);
	const split = clampWorkbenchPaneSplit(props.paneSplit ?? internalSplit);
	const inspectorOpen = props.inspectorOpen ?? internalInspectorOpen;
	const listLabel = props.listLabel ?? 'List';
	const inspectorLabel = props.inspectorLabel ?? 'Inspector';

	const hasInspector = isPresentNode(props.inspector);
	const hasDockOverride = isPresentNode(props.dockOverrideSlot);
	// A docked override always keeps its column; only the inspector itself can be hidden.
	const hasInspectorColumn =
		tier === 'full' && (hasDockOverride || (hasInspector && fullInspectorShown));
	const dockFolded = tier === 'full' && hasDockOverride && props.dockOverrideMode === 'folded';
	// While folded, the list may only grow as far as the saved inspector width allows on unfolding.
	const listMaxPct = dockFolded
		? Math.min(WORKBENCH_LIST_MAX_PCT, 100 - WORKBENCH_READER_MIN_PCT - split.inspectorPct)
		: WORKBENCH_LIST_MAX_PCT;
	// The phone sheet always shows the inspector; the medium drawer shows the docked override.
	const sheetContent: ReactNode =
		tier === 'medium' && hasDockOverride ? props.dockOverrideSlot : props.inspector;
	const hasInspectorSheet =
		tier !== 'full' && (hasInspector || (tier === 'medium' && hasDockOverride));
	const showBackButton = tier === 'phone' && props.hasSelection && props.onBackToList !== undefined;
	const showList = tier !== 'phone' || !props.hasSelection;
	const showReader = tier !== 'phone' || props.hasSelection;

	function changeSplit(next: WorkbenchPaneSplit): void {
		if (props.paneSplit === undefined) setInternalSplit(next);
		props.onPaneSplitChange?.(next);
	}

	function resizePane(pane: WorkbenchResizablePane, nextPct: number): void {
		if (!Number.isFinite(nextPct)) return;
		if (pane === 'list' && dockFolded) {
			// Beside a folded dock the saved inspector width is hidden, not given up: only the list
			// moves, inside the room that width leaves it once unfolded.
			const listPct = Math.min(listMaxPct, Math.max(WORKBENCH_LIST_MIN_PCT, Math.round(nextPct)));
			if (listPct !== split.listPct) {
				changeSplit({ listPct, inspectorPct: split.inspectorPct });
			}
			return;
		}
		const proposed =
			pane === 'list' ? { ...split, listPct: nextPct } : { ...split, inspectorPct: nextPct };
		const next = clampWorkbenchPaneSplit(proposed, pane);
		if (next.listPct !== split.listPct || next.inspectorPct !== split.inspectorPct) {
			changeSplit(next);
		}
	}

	function changeInspectorOpen(open: boolean): void {
		if (props.inspectorOpen === undefined) setInternalInspectorOpen(open);
		props.onInspectorOpenChange?.(open);
	}

	// Full tier toggles the inspector column (not while a docked override holds it); narrower tiers
	// open the inspector drawer or sheet.
	const hasInspectorToggle = tier === 'full' ? hasInspector && !hasDockOverride : hasInspectorSheet;
	const inspectorShown = tier === 'full' ? fullInspectorShown : inspectorOpen;
	const InspectorIcon = tier === 'phone' ? InfoIcon : PanelRightIcon;
	const inspectorToggle: ReactNode = hasInspectorToggle ? (
		<IconTooltip label={inspectorLabel} side="bottom">
			<button
				type="button"
				aria-label={inspectorLabel}
				aria-expanded={inspectorShown}
				onPointerEnter={hasInspectorSheet ? warmInspector : undefined}
				onFocus={hasInspectorSheet ? warmInspector : undefined}
				data-wb-inspector-toggle=""
				className={cn(
					'grid size-8 shrink-0 cursor-pointer place-items-center rounded-md border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
					inspectorShown
						? 'border-wb-border-selected bg-primary-tint text-primary-text'
						: 'border-wb-border bg-wb-raised text-muted-foreground hover:text-foreground',
				)}
				onClick={(): void => {
					if (tier === 'full') {
						setFullInspectorShown(!fullInspectorShown);
						return;
					}
					changeInspectorOpen(!inspectorOpen);
				}}
			>
				<InspectorIcon className="size-4" aria-hidden="true" />
			</button>
		</IconTooltip>
	) : null;
	const backButton: ReactNode = showBackButton ? (
		<Button
			type="button"
			variant="ghost"
			size={tier === 'phone' ? 'xs' : 'sm'}
			className="shrink-0"
			aria-label={`Back to ${listLabel}`}
			onClick={props.onBackToList}
		>
			<ArrowLeftIcon aria-hidden="true" />
			{listLabel}
		</Button>
	) : null;

	const gapCount = hasInspectorColumn ? 2 : 1;
	// From 640px each pane is its own rounded island on the backdrop, 6px from its neighbours and
	// from the edges; phones keep one framed column (their layout is settled separately).
	const docked = tier !== 'phone';
	const paneFrameClassName = docked
		? 'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-wb-pane border border-wb-border'
		: 'flex min-w-0 flex-col';
	const paneScrollClassName = 'flex min-h-0 min-w-0 flex-1 flex-col overflow-auto scrollbar-thin';
	const readerContent: ReactNode =
		props.renderReader !== undefined ? (
			// The reader draws the controls in its own header row: no toolbar above it.
			props.renderReader({ inspectorToggle, backButton })
		) : (
			<>
				{showBackButton || hasInspectorSheet ? (
					<div
						data-wb-reader-toolbar=""
						className="flex min-w-0 items-center gap-2 border-b border-wb-border px-3 py-2"
					>
						{backButton}
						{hasInspectorSheet ? (
							<Button
								type="button"
								variant="outline"
								size="xs"
								className="ml-auto"
								aria-expanded={inspectorOpen}
								onPointerEnter={warmInspector}
								onFocus={warmInspector}
								onClick={(): void => {
									changeInspectorOpen(true);
								}}
							>
								<InspectorIcon className="size-4" aria-hidden="true" />
								{inspectorLabel}
							</Button>
						) : null}
					</div>
				) : null}
				{props.reader}
			</>
		);

	return (
		<div
			ref={gridRef}
			data-sb-workbench-grid=""
			data-sb-workbench-tier={tier}
			data-wb-list-pct={String(split.listPct)}
			data-wb-inspector-pct={String(split.inspectorPct)}
			data-wb-inspector-column={hasInspectorColumn ? 'shown' : 'hidden'}
			data-wb-dock-override-mode={hasDockOverride ? (dockFolded ? 'folded' : 'open') : undefined}
			className={
				docked
					? 'h-full min-h-0 w-full min-w-0 flex-1 bg-wb-backdrop p-wb-gap'
					: props.hasSelection
						? 'flex min-w-0 flex-1 flex-col bg-wb-pane'
						: 'flex min-w-0 flex-1 flex-col bg-wb-list'
			}
		>
			{tier === 'phone' && isPresentNode(props.phoneBanner) && props.phoneBanner !== '' ? (
				<div
					data-wb-phone-banner=""
					className={cn(
						'flex shrink-0 flex-col px-3 empty:hidden',
						props.hasSelection ? 'bg-wb-pane' : 'bg-wb-list',
					)}
				>
					{props.phoneBanner}
				</div>
			) : null}
			{showList ? (
				<div
					data-wb-pane="list"
					className={cn(paneFrameClassName, 'bg-wb-list', !docked && 'flex-1')}
				>
					{/* Keep a stable wrapper across docked/phone transitions so list state never remounts. */}
					<div
						data-wb-pane-scroll={docked ? 'list' : undefined}
						className={docked ? paneScrollClassName : 'contents'}
					>
						{props.list}
					</div>
				</div>
			) : null}
			{tier === 'phone' ? null : (
				<WorkbenchPaneResizeHandle
					pane="list"
					label={`Resize ${listLabel} pane`}
					valuePct={split.listPct}
					minPct={WORKBENCH_LIST_MIN_PCT}
					maxPct={listMaxPct}
					defaultPct={WORKBENCH_LIST_DEFAULT_PCT}
					gridRef={gridRef}
					gapCount={gapCount}
					onResize={(nextPct): void => {
						resizePane('list', nextPct);
					}}
				/>
			)}
			{!showReader && isPresentNode(props.paneSlot) ? (
				// Keep the pane slot attached while the phone shows only the list.
				<div data-wb-pane-slot="" className="contents">
					{props.paneSlot}
				</div>
			) : null}
			{showReader ? (
				<div data-wb-main="" className="flex min-h-0 min-w-0 flex-1 flex-col gap-wb-gap">
					{/* The agent island drops in above the reader, pushing it down in flow (Rule 7). */}
					{isPresentNode(props.paneSlot) ? (
						<div data-wb-pane-slot="" className="min-w-0 shrink-0">
							{props.paneSlot}
						</div>
					) : null}
					<div data-wb-pane="reader" className={cn(paneFrameClassName, 'flex-1 bg-wb-pane')}>
						{/* Keep a stable wrapper across docked/phone transitions so reader DOM and refs never remount. */}
						<div
							data-wb-pane-scroll={docked ? 'reader' : undefined}
							className={docked ? paneScrollClassName : 'contents'}
						>
							{readerContent}
						</div>
					</div>
					{isPresentNode(props.bottomPaneSlot) ? (
						<div data-wb-bottom-pane-slot="" className="min-w-0 shrink-0">
							{props.bottomPaneSlot}
						</div>
					) : null}
				</div>
			) : null}
			{hasInspectorColumn ? (
				<>
					{dockFolded ? (
						// A folded strip has a fixed width: a plain gap, nothing to drag.
						<div aria-hidden="true" data-wb-static-gap="" />
					) : (
						<WorkbenchPaneResizeHandle
							pane="inspector"
							label={`Resize ${inspectorLabel} pane`}
							valuePct={split.inspectorPct}
							minPct={WORKBENCH_INSPECTOR_MIN_PCT}
							maxPct={WORKBENCH_INSPECTOR_MAX_PCT}
							defaultPct={WORKBENCH_INSPECTOR_DEFAULT_PCT}
							gridRef={gridRef}
							gapCount={gapCount}
							onResize={(nextPct): void => {
								resizePane('inspector', nextPct);
							}}
						/>
					)}
					{hasDockOverride ? (
						<div
							data-wb-pane="inspector"
							data-wb-surface="dock-override"
							className={cn(paneFrameClassName, 'bg-wb-pane')}
						>
							{props.dockOverrideSlot}
						</div>
					) : (
						<aside
							data-wb-pane="inspector"
							data-wb-surface="inspector"
							aria-label={inspectorLabel}
							className={cn(paneFrameClassName, 'bg-wb-list')}
						>
							<div data-wb-pane-scroll="inspector" className={paneScrollClassName}>
								{props.inspector}
							</div>
						</aside>
					)}
				</>
			) : null}
			{hasInspectorSheet && inspectorOpen ? (
				<ChunkErrorBoundary
					onRetry={InspectorDrawer.retry}
					onClose={() => changeInspectorOpen(false)}
				>
					<Suspense
						fallback={
							<InspectorSheetLoadingFallback
								tier={tier}
								inspectorLabel={inspectorLabel}
								onClose={() => changeInspectorOpen(false)}
							/>
						}
					>
						<InspectorDrawer
							{...{ tier, inspectorLabel, changeInspectorOpen, hasDockOverride, sheetContent }}
						/>
					</Suspense>
				</ChunkErrorBoundary>
			) : null}
		</div>
	);
}
