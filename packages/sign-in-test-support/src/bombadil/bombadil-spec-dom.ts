/**
 * DOM reading shared by the Bombadil specifications. These run inside `extract(...)`, against the
 * page Bombadil sampled, and return plain JSON. Bombadil's action generators run outside the page,
 * so every click target is found here and handed to the generator through an extracted cell.
 */
import { always, eventually, type Formula } from '@antithesishq/bombadil';
import { branch, leaf, type Tree } from '@antithesishq/bombadil/actions';
import {
	getFingerprint,
	type ActionTemplate,
	type Fingerprint,
	type State,
} from '@antithesishq/bombadil/browser';

import { readableText } from '#sign-in-test-support/bombadil/bombadil-spec-predicates';

/** A click Bombadil may take: the element's fingerprint and the centre it is clicked at. */
export type ClickTarget = {
	readonly fingerprint: Fingerprint;
	readonly point: { readonly x: number; readonly y: number };
};

/** A click target labelled with the user-facing control it is, for weighting. */
export type LabelledClickTarget = {
	readonly control: string;
	readonly target: ClickTarget;
};

function isDisabled(element: Element): boolean {
	if (element.getAttribute('aria-disabled') === 'true') return true;
	return (
		(element instanceof HTMLButtonElement ||
			element instanceof HTMLInputElement ||
			element instanceof HTMLTextAreaElement) &&
		element.disabled
	);
}

/**
 * The element as a click target when a person could click it now: rendered with size, enabled,
 * its centre inside the viewport and not covered by another element.
 */
export function clickTargetFor(element: Element, view: Window): ClickTarget | null {
	if (isDisabled(element)) return null;
	const rect = element.getBoundingClientRect();
	if (rect.width <= 0 || rect.height <= 0) return null;
	const centreX = rect.x + rect.width / 2;
	const centreY = rect.y + rect.height / 2;
	if (centreX < 0 || centreY < 0 || centreX >= view.innerWidth || centreY >= view.innerHeight) {
		return null;
	}
	const hit = element.ownerDocument.elementFromPoint(centreX, centreY);
	if (hit === null || (hit !== element && !element.contains(hit))) return null;
	return { fingerprint: getFingerprint(element), point: { x: centreX, y: centreY } };
}

export function labelledTargets(
	control: string,
	elements: Iterable<Element>,
	view: Window,
): LabelledClickTarget[] {
	const found: LabelledClickTarget[] = [];
	for (const element of elements) {
		const target = clickTargetFor(element, view);
		if (target !== null) found.push({ control, target });
	}
	return found;
}

/** Errors and blankness a person would notice: uncaught exceptions, console errors, empty body. */
export type PageHealth = {
	readonly uncaughtExceptions: number;
	readonly consoleErrors: number;
	readonly bodyTextLength: number;
};

export function readViewportSize(state: State): { width: number; height: number } {
	return { width: state.window.innerWidth, height: state.window.innerHeight };
}

export function readPageHealth(state: State): PageHealth {
	return {
		uncaughtExceptions: state.errors.uncaughtExceptions.length,
		consoleErrors: state.console.filter((entry) => entry.level === 'error').length,
		bodyTextLength: readableText(state.document.body).length,
	};
}

/** Seconds a freshly loaded page may stay blank before its client island renders. */
const blankPageBoundSeconds = 3;

/**
 * No uncaught exception and no console error in any sampled state, and the page is never blank
 * for longer than the first render takes.
 */
export function noPageErrors(health: () => PageHealth): Formula {
	return always(() => health().uncaughtExceptions === 0 && health().consoleErrors === 0).and(
		always(eventually(() => health().bodyTextLength > 0).within(blankPageBoundSeconds, 'seconds')),
	);
}

/**
 * One weighted choice per control kind present now (weights from `weights`, default 1), each kind
 * choosing uniformly among its targets, plus a rarely chosen wait and scroll so effects that
 * arrive late and controls below the fold are reachable.
 */
export function weightedClickTree(props: {
	readonly targets: readonly LabelledClickTarget[];
	readonly weights: Readonly<Record<string, number>>;
	readonly view: { readonly width: number; readonly height: number };
}): Tree<ActionTemplate> {
	const byControl = new Map<string, ActionTemplate[]>();
	for (const { control, target } of props.targets) {
		const group = byControl.get(control) ?? [];
		group.push({ Click: target });
		byControl.set(control, group);
	}
	const origin = { x: props.view.width / 2, y: props.view.height / 2 };
	const phone = props.view.width < 640;
	const distance = phone ? Math.round(props.view.height * 0.55) : 400;
	const choices: [number, Tree<ActionTemplate>][] = [
		[1, leaf<ActionTemplate>('Wait')],
		[phone ? 3 : 1, leaf<ActionTemplate>({ ScrollDown: { origin, distance } })],
		[phone ? 2 : 1, leaf<ActionTemplate>({ ScrollUp: { origin, distance } })],
	];
	for (const [control, clicks] of byControl) {
		choices.push([
			props.weights[control] ?? 1,
			branch(clicks.map((click): [number, Tree<ActionTemplate>] => [1, leaf(click)])),
		]);
	}
	return branch(choices);
}
