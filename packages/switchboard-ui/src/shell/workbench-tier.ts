import { useSyncExternalStore } from 'react';

/**
 * Which Workbench layout fits the viewport: `full` (>= 1100px) docks list, reader and inspector side
 * by side; `medium` (640px to 1099px) docks list and reader with the inspector in a right drawer;
 * `phone` (< 640px) shows the list or the reader with the inspector in a bottom sheet.
 */
export type WorkbenchTier = 'phone' | 'medium' | 'full';

const WORKBENCH_FULL_TIER_QUERY = '(min-width: 1100px)';
const WORKBENCH_MEDIUM_TIER_QUERY = '(min-width: 640px)';

function canMatchMedia(): boolean {
	return typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

function readViewportWorkbenchTier(): WorkbenchTier {
	if (!canMatchMedia()) return 'full';
	if (window.matchMedia(WORKBENCH_FULL_TIER_QUERY).matches) return 'full';
	return window.matchMedia(WORKBENCH_MEDIUM_TIER_QUERY).matches ? 'medium' : 'phone';
}

function subscribeViewportWorkbenchTier(listener: () => void): () => void {
	if (!canMatchMedia()) return (): void => {};
	const queries = [
		window.matchMedia(WORKBENCH_FULL_TIER_QUERY),
		window.matchMedia(WORKBENCH_MEDIUM_TIER_QUERY),
	];
	for (const query of queries) query.addEventListener('change', listener);
	return (): void => {
		for (const query of queries) query.removeEventListener('change', listener);
	};
}

/** The forced tier when given (demo and test simulation), else the viewport's (SSR: `full`). */
export function useWorkbenchTier(forcedTier: WorkbenchTier | undefined): WorkbenchTier {
	const viewportTier = useSyncExternalStore(
		subscribeViewportWorkbenchTier,
		readViewportWorkbenchTier,
		(): WorkbenchTier => 'full',
	);
	return forcedTier ?? viewportTier;
}
