import { useSyncExternalStore } from 'react';

/** Visual viewport height lost to an on-screen keyboard (iOS and Android both shrink it). */
export const SOFTWARE_KEYBOARD_VIEWPORT_LOSS_PX = 150;

/** Step of the static selectors in agent-surface.css; the page CSP forbids inline styles. */
const VIEWPORT_STEP_PX = 16;
const MAX_KEYBOARD_INSET_PX = 480;
const MIN_VISIBLE_HEIGHT_PX = 96;
const MAX_VISIBLE_HEIGHT_PX = 1200;

/**
 * What an open software keyboard leaves of the window, in the stylesheet's 16px steps. The inset
 * rounds up and the height rounds down, so a surface placed by them stays inside the visible area,
 * also while iOS has panned the visual viewport (`offsetTop` above 0).
 */
export type PhoneKeyboardViewport =
	| { readonly kind: 'closed' }
	| { readonly kind: 'open'; readonly bottomInsetPx: number; readonly visibleHeightPx: number };

const CLOSED: PhoneKeyboardViewport = { kind: 'closed' };

export function resolvePhoneKeyboardViewport(measured: {
	readonly windowHeight: number;
	readonly visibleHeight: number;
	readonly offsetTop: number;
}): PhoneKeyboardViewport {
	const { windowHeight, visibleHeight, offsetTop } = measured;
	if (windowHeight - visibleHeight <= SOFTWARE_KEYBOARD_VIEWPORT_LOSS_PX) return CLOSED;
	const inset = Math.max(0, windowHeight - visibleHeight - offsetTop);
	return {
		kind: 'open',
		bottomInsetPx: Math.min(
			MAX_KEYBOARD_INSET_PX,
			Math.ceil(inset / VIEWPORT_STEP_PX) * VIEWPORT_STEP_PX,
		),
		visibleHeightPx: Math.min(
			MAX_VISIBLE_HEIGHT_PX,
			Math.max(
				MIN_VISIBLE_HEIGHT_PX,
				Math.floor(visibleHeight / VIEWPORT_STEP_PX) * VIEWPORT_STEP_PX,
			),
		),
	};
}

let snapshot: PhoneKeyboardViewport = CLOSED;

/** Keeps one object per distinct step, so a resize animation renders only when a step changes. */
function readSnapshot(): PhoneKeyboardViewport {
	// Absent (not null) where Visual Viewport is unsupported, whatever lib.dom says.
	const visualViewport = 'visualViewport' in window ? window.visualViewport : null;
	const next =
		visualViewport === null
			? CLOSED
			: resolvePhoneKeyboardViewport({
					windowHeight: window.innerHeight,
					visibleHeight: visualViewport.height,
					offsetTop: visualViewport.offsetTop,
				});
	const unchanged =
		next.kind === 'open' && snapshot.kind === 'open'
			? next.bottomInsetPx === snapshot.bottomInsetPx &&
				next.visibleHeightPx === snapshot.visibleHeightPx
			: next.kind === snapshot.kind;
	if (!unchanged) snapshot = next;
	return snapshot;
}

function subscribe(listener: () => void): () => void {
	const visualViewport = 'visualViewport' in window ? window.visualViewport : null;
	window.addEventListener('resize', listener);
	visualViewport?.addEventListener('resize', listener);
	visualViewport?.addEventListener('scroll', listener);
	return (): void => {
		window.removeEventListener('resize', listener);
		visualViewport?.removeEventListener('resize', listener);
		visualViewport?.removeEventListener('scroll', listener);
	};
}

/** The visible area above an open software keyboard; `closed` while no keyboard covers the page. */
export function useVisualViewportBottomInset(): PhoneKeyboardViewport {
	return useSyncExternalStore(subscribe, readSnapshot, (): PhoneKeyboardViewport => CLOSED);
}
