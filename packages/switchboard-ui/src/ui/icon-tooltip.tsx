import { useRender } from '@base-ui/react/use-render';
import {
	useCallback,
	useId,
	useRef,
	useState,
	Suspense,
	type ReactElement,
	type ReactNode,
	type PointerEvent,
	type FocusEvent,
	type KeyboardEvent,
} from 'react';

import { ChunkErrorBoundary, lazyChunk } from '../primitives/chunk-error-boundary';
import type { TooltipSide } from './tooltip';
const TOOLTIP_OPEN_DELAY_MS = 300;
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

const DeferredTooltip = lazyChunk(() => import('../primitives/icon-tooltip-popup'));

/** Keep the original control and its focus while the positioned popup loads. */
export function IconTooltip(props: IconTooltipProps): ReactElement {
	const id = useId();
	const [anchor, setAnchor] = useState<HTMLElement | null>(null);
	const pointerPressed = useRef(false);
	const timer = useRef<number | undefined>(undefined);
	const hide = useCallback((): void => {
		window.clearTimeout(timer.current);
		timer.current = undefined;
		setAnchor(null);
	}, []);
	const trigger = useRender({
		render: props.children,
		ref: useCallback((node: HTMLElement | null) => {
			if (node) return (): void => window.clearTimeout(timer.current);
			return undefined;
		}, []),
		props: {
			'aria-describedby': anchor ? id : undefined,
			onPointerEnter: (event: PointerEvent<HTMLElement>): void => {
				if (event.pointerType === 'touch') return;
				const element = event.currentTarget;
				window.clearTimeout(timer.current);
				timer.current = window.setTimeout(() => setAnchor(element), TOOLTIP_OPEN_DELAY_MS);
			},
			onPointerLeave: hide,
			onPointerDown: (): void => {
				pointerPressed.current = true;
				hide();
			},
			onPointerUp: (): void => {
				pointerPressed.current = false;
			},
			onPointerCancel: (): void => {
				pointerPressed.current = false;
			},
			onClick: hide,
			onBlur: hide,
			onFocus: (event: FocusEvent<HTMLElement>): void => {
				if (!pointerPressed.current) setAnchor(event.currentTarget);
			},
			onKeyDown: (event: KeyboardEvent<HTMLElement>): void => {
				if (event.key === 'Escape') hide();
			},
		},
	});
	const side = props.side ?? 'top';
	return (
		<>
			{trigger}
			{anchor ? (
				<ChunkErrorBoundary fallback={null} onRetry={DeferredTooltip.retry} onClose={hide}>
					<Suspense
						fallback={
							<span className="sr-only" id={id}>
								{props.label}
							</span>
						}
					>
						<DeferredTooltip
							id={id}
							anchor={anchor}
							side={side}
							sideOffset={sideOffsetFor(side)}
							onClose={hide}
						>
							{props.label}
						</DeferredTooltip>
					</Suspense>
				</ChunkErrorBoundary>
			) : null}
		</>
	);
}

/**
 * Gap between a control and its tooltip. Sideways it clears the 10px margin around a 36px rail
 * icon, so a rail tooltip starts past the rail's edge (the prototype's `r.right + 10`).
 */
function sideOffsetFor(side: TooltipSide): number {
	return side === 'right' || side === 'left' ? 12 : 6;
}
