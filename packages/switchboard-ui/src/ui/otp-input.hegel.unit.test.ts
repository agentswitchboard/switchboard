// @vitest-environment jsdom
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { cleanup, fireEvent, render, type RenderResult } from '@testing-library/react';
import { createElement, useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OtpInput } from './otp-input';

afterEach(cleanup);

const hegelSettings = {
	testCases: 200,
	seed: 20261211,
	derandomize: true,
	database: hegel.Database.disabled,
};

/**
 * The OTP rule, written independently of the component: walk the text one code point at a time,
 * keep only the ASCII digits U+0030..U+0039, and take the first `length` of them. Other numerals
 * (Arabic-Indic, fullwidth, mathematical) are not code digits.
 */
function expectedCode(raw: string, length: number): string {
	let code = '';
	for (const character of raw) {
		const codePoint = character.codePointAt(0) ?? 0;
		if (codePoint >= 0x30 && codePoint <= 0x39 && code.length < length) code += character;
	}
	return code;
}

function countAsciiDigits(raw: string): number {
	return expectedCode(raw, Number.MAX_SAFE_INTEGER).length;
}

interface OtpHarnessProps {
	readonly length: number;
	readonly initialValue: string;
	readonly onChange: (value: string) => void;
	readonly onComplete: (value: string) => void;
}

/** A controlled OtpInput that keeps whatever value it reports, as every caller does. */
function ControlledOtpHarness(props: OtpHarnessProps): ReactElement {
	const [value, setValue] = useState(props.initialValue);
	return createElement(OtpInput, {
		value,
		length: props.length,
		ariaLabel: 'Code',
		onChange: (next: string): void => {
			setValue(next);
			props.onChange(next);
		},
		onComplete: props.onComplete,
	});
}

function renderHarness(props: OtpHarnessProps): {
	readonly view: RenderResult;
	readonly input: HTMLInputElement;
} {
	const view = render(createElement(ControlledOtpHarness, props));
	const input = view.container.querySelector('input');
	if (!(input instanceof HTMLInputElement)) throw new Error('OtpInput rendered no input');
	return { view, input };
}

function visibleSlots(view: RenderResult): readonly string[] {
	return [...view.container.querySelectorAll('[data-slot="otp-slot"]')].map(
		(slot) => slot.textContent ?? '',
	);
}

function expectShows(
	view: RenderResult,
	input: HTMLInputElement,
	code: string,
	length: number,
): void {
	expect(input.value).toBe(code);
	expect(visibleSlots(view)).toEqual(
		Array.from({ length }, (_, slotIndex) => code[slotIndex] ?? ''),
	);
}

function pasteText(input: HTMLInputElement, text: string): void {
	fireEvent.paste(input, { clipboardData: { getData: (): string => text } });
}

/** Pieces a typed, pasted or autofilled code is made of. No line breaks: a text input drops them. */
const codeChunkGenerator = generators.oneOf(
	generators.text({ alphabet: '0123456789', minSize: 1, maxSize: 8 }),
	generators.sampledFrom([
		' ',
		'-',
		'\t',
		'a',
		'abc',
		'Z',
		'١٢٣', // Arabic-Indic digits
		'٣',
		'０１２', // fullwidth digits
		'𝟘𝟙', // mathematical double-struck digits (astral)
		'😀',
		'߀', // NKo digit zero
		'',
	]),
	generators.text({ maxSize: 4, excludeCharacters: '\n\r' }),
);

const rawCodeGenerator = generators
	.arrays(codeChunkGenerator, { maxSize: 6 })
	.map((chunks) => chunks.join(''));

type OtpUpdate =
	| { readonly kind: 'change'; readonly raw: string }
	| { readonly kind: 'paste'; readonly raw: string }
	| { readonly kind: 'clear' };

const otpUpdateGenerator: generators.Generator<OtpUpdate> = generators.oneOf(
	rawCodeGenerator.map((raw): OtpUpdate => ({ kind: 'change', raw })),
	rawCodeGenerator.map((raw): OtpUpdate => ({ kind: 'paste', raw })),
	generators.just<OtpUpdate>({ kind: 'clear' }),
);

const otpLengthGenerator = generators.oneOf(
	generators.sampledFrom([1, 6]),
	generators.integers({ minValue: 1, maxValue: 8 }),
);

describe('H1: OtpInput keeps the first ASCII digits of whatever reaches it', () => {
	it('agrees on value, visible slots, onChange and onComplete with the code-point rule across changes, pastes and clears', () => {
		// Reach: counted after the assertions, so a generator that stops producing a case fails here.
		const casesByLength = new Map<number, number>();
		let completingUpdates = 0;
		let partialUpdates = 0;
		let emptyUpdates = 0;
		let excessDigitUpdates = 0;
		let otherNumeralUpdates = 0;
		let astralUpdates = 0;
		let pastes = 0;
		let unchangedChanges = 0;
		hegel.test((tc) => {
			// Arrange
			const length = tc.draw(otpLengthGenerator);
			const initialValue = tc.draw(rawCodeGenerator);
			const onChange = vi.fn();
			const onComplete = vi.fn();
			const { view, input } = renderHarness({ length, initialValue, onChange, onComplete });
			try {
				let shown = expectedCode(initialValue, length);
				expectShows(view, input, shown, length);
				const updates = tc.draw(generators.arrays(otpUpdateGenerator, { minSize: 1, maxSize: 6 }));

				for (const update of updates) {
					const raw = update.kind === 'clear' ? '' : update.raw;
					const changeCallsBefore = onChange.mock.calls.length;
					const completeCallsBefore = onComplete.mock.calls.length;

					// Act
					if (update.kind === 'paste') pasteText(input, raw);
					else fireEvent.change(input, { target: { value: raw } });

					// Assert: an empty paste and a change to the text already shown report nothing.
					const reports = update.kind === 'paste' ? raw.length > 0 : raw !== shown;
					if (!reports) {
						expect(onChange.mock.calls.length).toBe(changeCallsBefore);
						expect(onComplete.mock.calls.length).toBe(completeCallsBefore);
						expectShows(view, input, shown, length);
						if (update.kind !== 'paste') unchangedChanges += 1;
						continue;
					}
					const expected = expectedCode(raw, length);
					expect(onChange.mock.calls.length).toBe(changeCallsBefore + 1);
					expect(onChange).toHaveBeenLastCalledWith(expected);
					if (expected.length === length) {
						expect(onComplete.mock.calls.length).toBe(completeCallsBefore + 1);
						expect(onComplete).toHaveBeenLastCalledWith(expected);
						completingUpdates += 1;
					} else {
						expect(onComplete.mock.calls.length).toBe(completeCallsBefore);
						if (expected.length === 0) emptyUpdates += 1;
						else partialUpdates += 1;
					}
					expectShows(view, input, expected, length);
					shown = expected;

					if (countAsciiDigits(raw) > length) excessDigitUpdates += 1;
					if (/(?![0-9])\p{Nd}/u.test(raw)) otherNumeralUpdates += 1;
					if (/[\u{10000}-\u{10FFFF}]/u.test(raw)) astralUpdates += 1;
					if (update.kind === 'paste') pastes += 1;
				}
			} finally {
				view.unmount();
			}
			casesByLength.set(length, (casesByLength.get(length) ?? 0) + 1);
		}, hegelSettings);

		expect(casesByLength.get(1) ?? 0, 'length 1').toBeGreaterThan(0);
		expect(casesByLength.get(6) ?? 0, 'length 6').toBeGreaterThan(0);
		expect(casesByLength.size, 'distinct lengths').toBeGreaterThan(2);
		expect(completingUpdates).toBeGreaterThan(0);
		expect(partialUpdates).toBeGreaterThan(0);
		expect(emptyUpdates).toBeGreaterThan(0);
		expect(excessDigitUpdates).toBeGreaterThan(0);
		expect(otherNumeralUpdates).toBeGreaterThan(0);
		expect(astralUpdates).toBeGreaterThan(0);
		expect(pastes).toBeGreaterThan(0);
		expect(unchangedChanges).toBeGreaterThan(0);
	});
});

describe('OtpInput regression pins', () => {
	function renderSixDigitInput(): {
		readonly view: RenderResult;
		readonly input: HTMLInputElement;
		readonly onChange: ReturnType<typeof vi.fn>;
		readonly onComplete: ReturnType<typeof vi.fn>;
	} {
		const onChange = vi.fn();
		const onComplete = vi.fn();
		const { view, input } = renderHarness({ length: 6, initialValue: '', onChange, onComplete });
		return { view, input, onChange, onComplete };
	}

	it.each([
		{ inserted: '123 456', code: '123456', completes: true },
		{ inserted: 'abc12-34', code: '1234', completes: false },
		{ inserted: '1234567', code: '123456', completes: true },
	])('reads "$inserted" as $code', ({ inserted, code, completes }) => {
		const { view, input, onChange, onComplete } = renderSixDigitInput();

		fireEvent.change(input, { target: { value: inserted } });

		expect(onChange).toHaveBeenCalledExactlyOnceWith(code);
		if (completes) expect(onComplete).toHaveBeenCalledExactlyOnceWith(code);
		else expect(onComplete).not.toHaveBeenCalled();
		expectShows(view, input, code, 6);
	});

	it('clears a complete code to empty slots without completing again', () => {
		const { view, input, onChange, onComplete } = renderSixDigitInput();
		fireEvent.change(input, { target: { value: '123456' } });
		expect(onComplete).toHaveBeenCalledOnce();

		fireEvent.change(input, { target: { value: '' } });

		expect(onChange).toHaveBeenLastCalledWith('');
		expect(onComplete).toHaveBeenCalledOnce();
		expectShows(view, input, '', 6);
	});
});
