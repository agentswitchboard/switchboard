// @vitest-environment jsdom
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { act, cleanup, fireEvent, render, type RenderResult } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ArmedActionButton } from './armed-action-button';
import type { ButtonProps } from './button';
import {
	ConfirmActionButton,
	type ConfirmActionButtonProps,
	type ConfirmActionButtonState,
} from './confirm-action-button';

afterEach((): void => {
	cleanup();
	vi.useRealTimers();
});

const hegelSettings = {
	testCases: 200,
	seed: 20261211,
	derandomize: true,
	database: hegel.Database.disabled,
};

// ---------------------------------------------------------------------------------------------
// H5: ArmedActionButton against an independent model of its two-stage arming.
// ---------------------------------------------------------------------------------------------

type ModelPhase = 'idle' | 'arming' | 'armed';
type DisarmCause = 'escape' | 'blur' | 'outside-pointer' | 'disabled' | 'pending';

/**
 * What the button must be doing, from its stated contract alone: a first press arms (at once for a
 * 0 ms delay, otherwise after the delay); presses while arming do nothing; only a press while armed
 * confirms. Escape, an outside press, focus leaving, or becoming unavailable disarms, and a
 * disarmed button's old deadline never arms it.
 */
interface ArmingModel {
	phase: ModelPhase;
	deadline: number | null;
	now: number;
	disabled: boolean;
	pending: boolean;
	confirms: number;
}

type ArmedButtonEvent =
	| 'press'
	| 'advance'
	| 'escape'
	| 'blur'
	| 'outside-pointer'
	| 'toggle-disabled'
	| 'toggle-pending';

/**
 * Presses and clock advances weighted up, so histories regularly arm and confirm. The disabled
 * toggle is weighted twice as well: each toggle only disables half the time, so an equal weight
 * left "disabled while armed" unreached under this seed.
 */
const armedButtonEventGenerator = generators.sampledFrom<ArmedButtonEvent>([
	'press',
	'press',
	'press',
	'advance',
	'advance',
	'advance',
	'escape',
	'blur',
	'outside-pointer',
	'toggle-disabled',
	'toggle-disabled',
	'toggle-pending',
]);

const armDelayGenerator = generators.oneOf(
	generators.sampledFrom([0, 1, 500]),
	generators.integers({ minValue: 2, maxValue: 800 }),
);

const ARMED_LABEL = 'Confirm with passkey';

function buildArmedButton(props: {
	readonly armDelayMs: number;
	readonly disabled: boolean;
	readonly pending: boolean;
	readonly onConfirm: () => void;
}): ReactElement {
	return createElement(
		'div',
		null,
		createElement(ArmedActionButton, {
			label: 'Approve admission',
			armedLabel: ARMED_LABEL,
			pendingLabel: 'Confirming…',
			confirmedLabel: 'Approved',
			armDelayMs: props.armDelayMs,
			disabled: props.disabled,
			pending: props.pending,
			onConfirm: props.onConfirm,
		}),
		createElement('button', { type: 'button' }, 'Elsewhere'),
	);
}

function requireButton(view: RenderResult, selector: string): HTMLElement {
	const element = view.container.querySelector(selector);
	if (!(element instanceof HTMLElement)) throw new Error(`Expected ${selector} to be rendered`);
	return element;
}

function expectMatchesModel(view: RenderResult, model: ArmingModel, onConfirm: () => void): void {
	const button = requireButton(view, '[data-sb-confirm-phase]');
	expect(button.getAttribute('data-sb-confirm-phase')).toBe(
		model.pending ? 'pending' : model.phase,
	);
	expect(vi.mocked(onConfirm).mock.calls.length).toBe(model.confirms);
	expect((button.textContent ?? '').includes(ARMED_LABEL)).toBe(
		model.phase === 'armed' && !model.pending,
	);
	expect(button.getAttribute('aria-busy')).toBe(
		model.phase === 'arming' || model.pending ? 'true' : null,
	);
}

describe('H5: ArmedActionButton event histories', () => {
	it('confirms only on a press while armed, ignores presses while arming, and never re-arms from a cancelled deadline', () => {
		// Reach: counted after the assertions, so a generator that stops producing a case fails here.
		let confirmations = 0;
		let pressesWhileArming = 0;
		let pressesWhileUnavailable = 0;
		let disarmsFromArming = 0;
		let staleDeadlinesPassed = 0;
		let zeroDelayCases = 0;
		const disarmsFromArmedByCause = new Map<DisarmCause, number>();
		// Only the timers the arm delay uses, so Hegel's own clock keeps running.
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		hegel.test((tc) => {
			// Arrange
			vi.clearAllTimers();
			const armDelayMs = tc.draw(armDelayGenerator);
			const onConfirm = vi.fn();
			const model: ArmingModel = {
				phase: 'idle',
				deadline: null,
				now: 0,
				disabled: false,
				pending: false,
				confirms: 0,
			};
			let cancelledDeadline: number | null = null;
			const element = (): ReactElement =>
				buildArmedButton({
					armDelayMs,
					disabled: model.disabled,
					pending: model.pending,
					onConfirm,
				});
			const view = render(element());
			const disarm = (cause: DisarmCause): void => {
				if (model.phase === 'armed') {
					disarmsFromArmedByCause.set(cause, (disarmsFromArmedByCause.get(cause) ?? 0) + 1);
				}
				if (model.phase === 'arming') {
					disarmsFromArming += 1;
					cancelledDeadline = model.deadline;
				}
				model.phase = 'idle';
				model.deadline = null;
			};
			try {
				expectMatchesModel(view, model, onConfirm);
				const eventCount = tc.draw(generators.integers({ minValue: 1, maxValue: 24 }));
				for (let step = 0; step < eventCount; step += 1) {
					const event = tc.draw(armedButtonEventGenerator);
					const button = requireButton(view, '[data-sb-confirm-phase]');
					const elsewhere = requireButton(view, 'button:not([data-sb-confirm-phase])');

					// Act, and step the model the same way.
					switch (event) {
						case 'press': {
							fireEvent.click(button);
							if (model.disabled || model.pending) pressesWhileUnavailable += 1;
							else if (model.phase === 'idle') {
								if (armDelayMs === 0) model.phase = 'armed';
								else {
									model.phase = 'arming';
									model.deadline = model.now + armDelayMs;
								}
							} else if (model.phase === 'arming') pressesWhileArming += 1;
							else {
								model.confirms += 1;
								model.phase = 'idle';
								confirmations += 1;
							}
							break;
						}
						case 'advance': {
							const remaining =
								model.phase === 'arming' && model.deadline !== null
									? model.deadline - model.now
									: armDelayMs;
							const advanceMs = tc.draw(
								generators.oneOf(
									generators.sampledFrom(
										[0, 1, remaining - 1, remaining, remaining + 1].filter((ms) => ms >= 0),
									),
									generators.integers({ minValue: 0, maxValue: 1200 }),
								),
							);
							act(() => {
								vi.advanceTimersByTime(advanceMs);
							});
							model.now += advanceMs;
							if (
								model.phase === 'arming' &&
								model.deadline !== null &&
								model.now >= model.deadline
							) {
								model.phase = 'armed';
								model.deadline = null;
							}
							if (cancelledDeadline !== null && model.now >= cancelledDeadline) {
								staleDeadlinesPassed += 1;
								cancelledDeadline = null;
							}
							break;
						}
						case 'escape': {
							fireEvent.keyDown(button, { key: 'Escape' });
							disarm('escape');
							break;
						}
						case 'blur': {
							fireEvent.blur(button, { relatedTarget: elsewhere });
							disarm('blur');
							break;
						}
						case 'outside-pointer': {
							fireEvent.pointerDown(elsewhere);
							disarm('outside-pointer');
							break;
						}
						case 'toggle-disabled': {
							model.disabled = !model.disabled;
							view.rerender(element());
							if (model.disabled) disarm('disabled');
							break;
						}
						case 'toggle-pending': {
							model.pending = !model.pending;
							view.rerender(element());
							if (model.pending) disarm('pending');
							break;
						}
						default:
							event satisfies never;
					}

					// Assert
					expectMatchesModel(view, model, onConfirm);
				}
			} finally {
				view.unmount();
			}
			if (armDelayMs === 0) zeroDelayCases += 1;
		}, hegelSettings);

		expect(confirmations).toBeGreaterThan(0);
		expect(pressesWhileArming).toBeGreaterThan(0);
		expect(pressesWhileUnavailable).toBeGreaterThan(0);
		expect(disarmsFromArming).toBeGreaterThan(0);
		expect(staleDeadlinesPassed).toBeGreaterThan(0);
		expect(zeroDelayCases).toBeGreaterThan(0);
		const everyCause: readonly DisarmCause[] = [
			'escape',
			'blur',
			'outside-pointer',
			'disabled',
			'pending',
		];
		for (const cause of everyCause) {
			expect(disarmsFromArmedByCause.get(cause) ?? 0, cause).toBeGreaterThan(0);
		}
	});
});

// ---------------------------------------------------------------------------------------------
// H6: the confirmed look of every tone, against a literal table of the classes each look carries.
// A caller's own variant only governs the idle and sibling looks; `tone` governs the confirmed one.
// ---------------------------------------------------------------------------------------------

type ConfirmTone = NonNullable<ConfirmActionButtonProps['tone']>;
type CallerVariant = 'default' | 'secondary' | 'positive' | 'warning' | 'ghost-destructive';

const everyTone: readonly ConfirmTone[] = ['positive', 'neutral', 'destructive'];
const everyState: readonly ConfirmActionButtonState[] = ['idle', 'confirmed', 'sibling'];
const everyCallerVariant: readonly CallerVariant[] = [
	'default',
	'secondary',
	'positive',
	'warning',
	'ghost-destructive',
];

/** The one class that identifies each confirmed look (Option B: Decline/Deny confirm in grey). */
const confirmedLookClass: Readonly<Record<ConfirmTone, string>> = {
	positive: 'bg-positive-tint',
	neutral: 'bg-elevated',
	destructive: 'bg-destructive-tint',
};

/** The one class that identifies each caller variant's resting look. */
const restingLookClass: Readonly<Record<CallerVariant, string>> = {
	default: 'bg-primary-solid',
	secondary: 'bg-elevated',
	positive: 'bg-positive-tint',
	warning: 'bg-warning-tint',
	'ghost-destructive': 'text-destructive',
};

const confirmedIconClass: Readonly<Record<ConfirmTone, string>> = {
	positive: 'lucide-check',
	neutral: 'lucide-x',
	destructive: 'lucide-x',
};

function hasDestructiveClass(element: Element): boolean {
	return [...element.classList].some((className) => className.includes('destructive'));
}

describe('H6: ConfirmActionButton tone and state mapping', () => {
	it('shows the tone-owned look when confirmed and the caller-owned look when idle or sibling, for every tone, state and caller variant', () => {
		let checked = 0;
		for (const tone of everyTone) {
			for (const state of everyState) {
				for (const variant of everyCallerVariant) {
					const view = render(
						createElement(
							ConfirmActionButton,
							{ tone, state, variant, confirmedLabel: 'Done', type: 'button' },
							'Act',
						),
					);
					const button = requireButton(view, '[data-slot="confirm-action-button"]');
					const label = `${tone}/${state}/${variant}`;

					expect(button.getAttribute('data-confirm-state'), label).toBe(state);
					expect(button.hasAttribute('disabled'), label).toBe(state !== 'idle');
					expect(button.getAttribute('aria-hidden'), label).toBe(
						state === 'sibling' ? 'true' : null,
					);
					if (state === 'confirmed') {
						expect(button.textContent, label).toBe('Done');
						expect(button.classList.contains(confirmedLookClass[tone]), label).toBe(true);
						expect(button.querySelector(`.${confirmedIconClass[tone]}`), label).not.toBeNull();
						// Only an explicitly destructive tone confirms in red, whatever the caller's variant.
						expect(hasDestructiveClass(button), label).toBe(tone === 'destructive');
					} else {
						expect(button.textContent, label).toBe('Act');
						expect(button.classList.contains(restingLookClass[variant]), label).toBe(true);
					}
					view.unmount();
					checked += 1;
				}
			}
		}
		expect(checked).toBe(everyTone.length * everyState.length * everyCallerVariant.length);
	});

	it('carries the same confirmed look through ArmedActionButton for every tone', () => {
		const armedVariant: ButtonProps['variant'] = 'secondary';
		for (const tone of everyTone) {
			const view = render(
				createElement(ArmedActionButton, {
					label: 'Decline',
					armedLabel: 'Decline with passkey',
					confirmedLabel: 'Declined',
					variant: 'secondary',
					armedVariant,
					tone,
					confirmState: 'confirmed',
					onConfirm: vi.fn(),
				}),
			);
			const button = requireButton(view, '[data-slot="confirm-action-button"]');

			expect(button.textContent, tone).toBe('Declined');
			expect(button.classList.contains(confirmedLookClass[tone]), tone).toBe(true);
			expect(hasDestructiveClass(button), tone).toBe(tone === 'destructive');
			view.unmount();
		}
	});
});
