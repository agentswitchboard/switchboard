import { useCallback, useRef, useState, type FocusEvent } from 'react';

export const DEFAULT_ARM_GUARD_MS = 180;

export type ArmedTriggerPhase = 'idle' | 'arming' | 'armed';

export interface UseArmedTriggerOptions {
	readonly armDelayMs: number;
	readonly unavailable: boolean;
	readonly onPhaseChange?: ((phase: ArmedTriggerPhase) => void) | undefined;
}

export interface ArmedTriggerController {
	readonly phase: ArmedTriggerPhase;
	readonly buttonRefCallback: (node: HTMLButtonElement | null) => (() => void) | undefined;
	readonly handleBlur: (event: FocusEvent<HTMLButtonElement>) => void;
	readonly arm: () => void;
	readonly disarm: () => void;
}

export function useArmedTrigger({
	armDelayMs,
	unavailable,
	onPhaseChange,
}: UseArmedTriggerOptions): ArmedTriggerController {
	const [phase, setPhase] = useState<ArmedTriggerPhase>('idle');
	const lastReportedPhase = useRef<ArmedTriggerPhase | null>(null);
	const arming = useRef<{ readonly delayMs: number; readonly deadline: number } | null>(null);
	const clearResources = useRef<(() => void) | null>(null);

	if (unavailable && phase !== 'idle') setPhase('idle');

	const disarm = useCallback((): void => {
		clearResources.current?.();
		arming.current = null;
		setPhase('idle');
	}, []);

	function arm(): void {
		setPhase(armDelayMs === 0 ? 'armed' : 'arming');
	}

	// Attach after the previous ref's cleanup so it can't cancel a new press.
	// The parent can safely update its caption when the phase commits.
	const buttonRefCallback = useCallback(
		(node: HTMLButtonElement | null): (() => void) | undefined => {
			if (node === null) return undefined;
			if (lastReportedPhase.current !== phase) {
				lastReportedPhase.current = phase;
				onPhaseChange?.(phase);
			}
			if (phase === 'idle') {
				arming.current = null;
				return undefined;
			}

			const handlePointerDown = (event: PointerEvent): void => {
				if (event.target instanceof Node && node.contains(event.target)) return;
				disarm();
			};
			const handleKeyDown = (event: KeyboardEvent): void => {
				if (event.key !== 'Escape') return;
				// Escape disarms the trigger without dismissing the surface behind it.
				event.stopPropagation();
				disarm();
			};
			document.addEventListener('pointerdown', handlePointerDown, true);
			document.addEventListener('keydown', handleKeyDown, true);

			let timer: number | undefined;
			if (phase === 'arming') {
				// Only a change to the delay itself starts a fresh countdown.
				const now = performance.now();
				let remainingMs = armDelayMs;
				if (arming.current?.delayMs === armDelayMs) {
					remainingMs = Math.max(0, Math.ceil(arming.current.deadline - now));
				} else {
					arming.current = { delayMs: armDelayMs, deadline: now + armDelayMs };
				}
				timer = window.setTimeout((): void => {
					timer = undefined;
					setPhase((current: ArmedTriggerPhase): ArmedTriggerPhase =>
						current === 'arming' ? 'armed' : current,
					);
				}, remainingMs);
			}
			const detach = (): void => {
				if (timer !== undefined) window.clearTimeout(timer);
				document.removeEventListener('pointerdown', handlePointerDown, true);
				document.removeEventListener('keydown', handleKeyDown, true);
				clearResources.current = null;
			};
			clearResources.current = detach;
			return detach;
		},
		[armDelayMs, disarm, onPhaseChange, phase],
	);

	function handleBlur(event: FocusEvent<HTMLButtonElement>): void {
		if (phase === 'idle') return;
		const nextFocus = event.relatedTarget;
		if (nextFocus instanceof Node && event.currentTarget.contains(nextFocus)) return;
		disarm();
	}

	return { phase: unavailable ? 'idle' : phase, buttonRefCallback, handleBlur, arm, disarm };
}
