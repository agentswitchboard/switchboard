import { useCallback, useRef, useState, type RefCallback } from 'react';

/** Whether the end of the request on screen has been in view, and whether that took scrolling. */
export type RequestEndSight = 'unseen' | 'seen-on-open' | 'seen-by-scrolling';

/** The part of the window where the element can be seen, inside every ancestor that clips it. */
function viewBounds(element: HTMLElement): { readonly top: number; readonly bottom: number } {
	let top = 0;
	let bottom = window.innerHeight;
	for (
		let ancestor = element.parentElement;
		ancestor !== null && ancestor !== document.body;
		ancestor = ancestor.parentElement
	) {
		if (window.getComputedStyle(ancestor).overflowY === 'visible') continue;
		const clip = ancestor.getBoundingClientRect();
		top = Math.max(top, clip.top);
		bottom = Math.min(bottom, clip.bottom);
	}
	return { top, bottom };
}

function isInView(element: HTMLElement): boolean {
	if (element.checkVisibility?.() === false) return false;
	const box = element.getBoundingClientRect();
	const { top, bottom } = viewBounds(element);
	return box.bottom >= top && box.top <= bottom;
}

function watchForView(end: HTMLElement, onSeen: () => void): () => void {
	if (typeof IntersectionObserver !== 'undefined') {
		const observer = new IntersectionObserver((entries) => {
			if (entries.some((entry) => entry.isIntersecting)) onSeen();
		});
		observer.observe(end);
		return (): void => observer.disconnect();
	}
	const check = (): void => {
		if (isInView(end)) onSeen();
	};
	document.addEventListener('scroll', check, { capture: true, passive: true });
	window.addEventListener('resize', check);
	return (): void => {
		document.removeEventListener('scroll', check, { capture: true });
		window.removeEventListener('resize', check);
	};
}

/**
 * Tells when the end of a request was in view. `contentKey` identifies the request and everything it
 * shows: another key starts over in the same render, before anything of the new request is drawn.
 */
export function useRequestEndSight(contentKey: string): {
	readonly sight: RequestEndSight;
	/** Attach to the element that ends the request. */
	readonly watchEnd: RefCallback<HTMLElement>;
} {
	const [seen, setSeen] = useState<{
		readonly contentKey: string;
		readonly sight: Exclude<RequestEndSight, 'unseen'>;
	} | null>(null);
	const attachedKey = useRef<string | null>(null);
	const watchEnd = useCallback(
		(end: HTMLElement | null): (() => void) | undefined => {
			if (end === null) return undefined;
			const markSeen = (sight: Exclude<RequestEndSight, 'unseen'>): void =>
				setSeen((current) =>
					current?.contentKey === contentKey ? current : { contentKey, sight },
				);
			const replaced = attachedKey.current !== null && attachedKey.current !== contentKey;
			attachedKey.current = contentKey;
			// A request that replaces another under the reader's eyes starts at its own beginning, not
			// at the end the reader had scrolled to.
			if (replaced && isInView(end)) {
				const card = end.closest<HTMLElement>('[data-sb-approval-card]');
				if (card !== null && card.getBoundingClientRect().top < viewBounds(card).top)
					(card.closest('[data-approvals-card-item]') ?? card).scrollIntoView({
						block: 'start',
						behavior: 'instant',
					});
			}
			if (isInView(end)) {
				markSeen('seen-on-open');
				return undefined;
			}
			return watchForView(end, () => markSeen('seen-by-scrolling'));
		},
		[contentKey],
	);
	return { sight: seen?.contentKey === contentKey ? seen.sight : 'unseen', watchEnd };
}
