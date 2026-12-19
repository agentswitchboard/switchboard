// @vitest-environment jsdom
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import {
	computeApprovalStepUpValidUntil,
	documentBootstrapAnchorMs,
	isApprovalStepUpFresh,
	resolveSessionActionStepUpMode,
	useApprovalStepUpFreshness,
} from './approval-step-up-freshness';

let root: Root | undefined;
afterEach(() => {
	act(() => root?.unmount());
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it('subtracts the safety margin and refuses an absent or nearly expired confirmation', () => {
	expect(computeApprovalStepUpValidUntil({ anchorMs: 1_000, remainingMs: 100_000 })).toBe(71_000);
	for (const remainingMs of [undefined, 0, 29_999, 30_000]) {
		expect(computeApprovalStepUpValidUntil({ anchorMs: 1_000, remainingMs })).toBeNull();
	}
});

it('accounts for a lagging tick even before the conservative deadline itself', () => {
	expect(isApprovalStepUpFresh({ validUntilMs: 71_000, deadlineTickMs: 40_999 })).toBe(true);
	expect(isApprovalStepUpFresh({ validUntilMs: 71_000, deadlineTickMs: 41_000 })).toBe(false);
	expect(isApprovalStepUpFresh({ validUntilMs: null, deadlineTickMs: 0 })).toBe(false);
});

it.each([
	[false, false, 'immediate'],
	[false, true, 'immediate'],
	[true, false, 'armed-passkey'],
	[true, true, 'armed-confirm'],
] as const)('passkey %s, fresh %s selects %s', (hasPasskeyConfirmation, fresh, expected) => {
	expect(resolveSessionActionStepUpMode({ hasPasskeyConfirmation, fresh })).toBe(expected);
});

it('uses navigation start only for document bootstrap, falling back when unavailable', () => {
	vi.stubGlobal('performance', { timeOrigin: 10_000.9 });
	expect(documentBootstrapAnchorMs(() => 20_000)).toBe(10_000);
	vi.stubGlobal('performance', { timeOrigin: Number.NaN });
	expect(documentBootstrapAnchorMs(() => 20_000)).toBe(20_000);
});

it('lapses on Central refusal, renews only on confirmation, and resets on a new answer', () => {
	const props = {
		scopeKey: 'organization-a',
		initialRemainingMs: 100_000,
		initialAnchorMs: 1_000,
		deadlineTickMs: 1_000,
		stepUpLapsedGeneration: 0,
		hasPasskeyConfirmation: true,
		now: () => 200_000,
	};
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const container = document.body.appendChild(document.createElement('div'));
	root = createRoot(container);
	function Probe(input: typeof props): ReactElement {
		const freshness = useApprovalStepUpFreshness(input);
		return createElement(
			'div',
			null,
			createElement('output', null, freshness.stepUpMode),
			createElement('button', { onClick: freshness.markStepUpRenewed }, 'Renew'),
			createElement('button', { onClick: freshness.markStepUpLapsed }, 'Lapse'),
		);
	}
	function rerender(input: typeof props): void {
		act(() => root?.render(createElement(Probe, input)));
	}
	const mode = (): string | undefined => container.querySelector('output')?.textContent;
	rerender(props);
	expect(mode()).toBe('armed-confirm');
	rerender({ ...props, stepUpLapsedGeneration: 1 });
	expect(mode()).toBe('armed-passkey');
	act(() => container.querySelectorAll('button')[0]?.click());
	expect(mode()).toBe('armed-confirm');
	rerender({ ...props, stepUpLapsedGeneration: 1, deadlineTickMs: 3_740_000 });
	expect(mode()).toBe('armed-passkey');
	rerender({
		...props,
		scopeKey: 'organization-b',
		stepUpLapsedGeneration: 1,
		initialAnchorMs: 4_000_000,
		deadlineTickMs: 4_000_000,
	});
	expect(mode()).toBe('armed-confirm');
	act(() => container.querySelectorAll('button')[1]?.click());
	expect(mode()).toBe('armed-passkey');
	rerender({
		...props,
		scopeKey: 'organization-b',
		stepUpLapsedGeneration: 2,
		initialAnchorMs: 4_010_000,
		deadlineTickMs: 4_000_000,
	});
	expect(mode()).toBe('armed-passkey');
});
