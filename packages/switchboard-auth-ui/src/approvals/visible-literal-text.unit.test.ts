import { expect, it } from 'vitest';

import { isBlankLiteralText, visibleLiteralText } from './visible-literal-text';

it.each([
	['a direction override', 'rm \u202etxt.exe', 'rm <U+202E>txt.exe'],
	[
		'embeddings and isolates',
		'\u202a\u202b\u202c\u202d\u2066\u2067\u2068\u2069',
		'<U+202A><U+202B><U+202C><U+202D><U+2066><U+2067><U+2068><U+2069>',
	],
	['direction marks', '\u200e\u200f\u061c', '<U+200E><U+200F><U+061C>'],
	[
		'zero-width characters',
		'a\u200b\u200c\u200d\u2060\ufeffb',
		'a<U+200B><U+200C><U+200D><U+2060><U+FEFF>b',
	],
	[
		'fillers and the blank Braille cell',
		'\u3164\u115f\uffa0\u2800',
		'<U+3164><U+115F><U+FFA0><U+2800>',
	],
	['a next line and separators', '\u0085\u2028\u2029', '<U+0085><U+2028><U+2029>'],
	['controls', '\0\u001b[31m\r\u007f\u009b', '<U+0000><U+001B>[31m<U+000D><U+007F><U+009B>'],
	['spaces that are not U+0020', 'a\u00a0b\u3000c', 'a<U+00A0>b<U+3000>c'],
	['tags and selectors outside the basic plane', '\u{e0041}\u{e0100}', '<U+E0041><U+E0100>'],
	['an unpaired surrogate', 'x\ud800y', 'x<U+D800>y'],
])('names %s', (_name, text, shown) => {
	expect(visibleLiteralText(text)).toBe(shown);
});

it.each([
	'  two  spaces\n\n\tand a tab\n',
	'命令 --força naïve Привет שלום مرحبا हिन्दी',
	'a 🚀 <b>&amp;</b>',
])('keeps %j as it is', (text) => {
	expect(visibleLiteralText(text)).toBe(text);
});

it('calls text blank only when nothing of it would show', () => {
	expect(['', ' ', ' \n\t'].map(isBlankLiteralText)).toEqual([true, true, true]);
	expect(['.', '\u200b', '\u00a0'].map(isBlankLiteralText)).toEqual([false, false, false]);
});
