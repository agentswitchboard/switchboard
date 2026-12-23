/**
 * Bombadil specification for the signed-out `/sign-in` page served by the real local auth harness
 * (sign-in-surface-proxy.ts). Properties come from the B1-B sign-in page contract and the page
 * document's CSP and client-only island; see the verify-auth reference `bombadil-ui-exploration.md`.
 * GitHub and Google are never offered: they navigate to a provider outside loopback.
 */
import { always, eventually } from '@antithesishq/bombadil';
import { branch, leaf, type Tree } from '@antithesishq/bombadil/actions';
import { actions, extract } from '@antithesishq/bombadil/browser';
import type { ActionTemplate } from '@antithesishq/bombadil/browser';

import {
	labelledTargets,
	readPageHealth,
	readViewportSize,
	weightedClickTree,
	type LabelledClickTarget,
} from '#sign-in-test-support/bombadil/bombadil-spec-dom';
import {
	arePhoneInputsReadable,
	isAppViewportZoomLocked,
	hasNoFixedInsideMain,
	hasNoHorizontalOverflow,
	readLayoutHealth,
	readableText,
} from '#sign-in-test-support/bombadil/bombadil-spec-predicates';

const landmarkBoundSeconds = 5;
const witnessBoundSeconds = 12;
const viewport = extract((state) => readViewportSize(state));
const layout = extract((state) => readLayoutHealth(state.document, state.window));
export const noHorizontalOverflow = always(() => hasNoHorizontalOverflow(layout.current));
export const appViewportZoomLocked = always(() => isAppViewportZoomLocked(layout.current));
export const phoneInputsReadable = always(() => arePhoneInputsReadable(layout.current));
export const noFixedInsideMain = always(() => hasNoFixedInsideMain(layout.current));
const tabKeyCode = 9;

const signInCardSelector = '[data-sign-in-island-mounted] [data-sb-view="sign-in-card"]';

const pageLocation = extract((state) => ({
	origin: state.window.location.origin,
	pathname: state.window.location.pathname,
}));

const signInLandmark = extract((state) => {
	const card = state.document.querySelector(signInCardSelector);
	return {
		mounted: card !== null,
		heading: readableText(card?.querySelector('h1, h2') ?? null),
		passkeyButtonPresent: [...(card?.querySelectorAll('button') ?? [])].some((button) =>
			/Continue with Passkey|Waiting for passkey/u.test(readableText(button)),
		),
	};
});

const pageHealth = extract((state) => readPageHealth(state));

const witnessProgress = extract((state) => {
	const card = state.document.querySelector(signInCardSelector);
	const status = readableText(card?.querySelector('#status') ?? null);
	const alert = readableText(card?.querySelector('[role="alert"]') ?? null);
	const active = state.document.activeElement;
	return {
		passkeyAttempted:
			readableText(card).includes('Waiting for passkey') || status.length > 0 || alert.length > 0,
		keyboardFocusMoved:
			active !== null && card !== null && card.contains(active) && active.tagName === 'BUTTON',
	};
});

const clickTargets = extract((state): LabelledClickTarget[] => {
	const card = state.document.querySelector(signInCardSelector);
	const passkey = [...(card?.querySelectorAll('button') ?? [])].filter((button) =>
		readableText(button).includes('Continue with Passkey'),
	);
	return labelledTargets('passkey', passkey, state.window);
});

export const signInActions = actions((): Tree<ActionTemplate> =>
	branch([
		[
			4,
			weightedClickTree({
				targets: clickTargets.current,
				weights: { passkey: 6 },
				view: viewport.current,
			}),
		],
		[3, leaf<ActionTemplate>({ PressKey: { code: tabKeyCode } })],
		[1, leaf<ActionTemplate>('Reload')],
	]),
);

/** Every sampled page stays on a loopback HTTP origin (no hop to a provider or vendor site). */
export const originStaysOnLoopback = always(() => {
	const { origin } = pageLocation.current;
	return origin === 'null' || /^http:\/\/127\.0\.0\.1:\d+$/u.test(origin);
});

/** The sign-in card renders within a few seconds of any load and then carries its heading. */
export const signInLandmarkRendered = always(
	eventually(
		() =>
			signInLandmark.current.mounted &&
			signInLandmark.current.heading === 'Sign in to Switchboard' &&
			signInLandmark.current.passkeyButtonPresent,
	).within(landmarkBoundSeconds, 'seconds'),
);

export const noUncaughtExceptions = always(() => pageHealth.current.uncaughtExceptions === 0);
export const noConsoleErrors = always(() => pageHealth.current.consoleErrors === 0);

/** The walk pressed Continue with Passkey and saw its effect, and moved keyboard focus. */
export const signInInteractionWitnessed = eventually(() => witnessProgress.current.passkeyAttempted)
	.within(witnessBoundSeconds, 'seconds')
	.and(
		eventually(() => witnessProgress.current.keyboardFocusMoved).within(
			witnessBoundSeconds,
			'seconds',
		),
	);
