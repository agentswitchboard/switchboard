import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import { createReachTracker } from '../../../sign-in-test-support/src/fuzz/reach-assertions';
import { formatArgumentsSize, summarizePortalArguments } from './portal-arguments-summary';

const settings = {
	testCases: 400,
	seed: 20261227,
	derandomize: true,
	database: hegel.Database.disabled,
};

it.each([
	[
		'{"draft_id":"r-8941","to":"ops-leads@acme.example"}',
		'draft_id: "r-8941" · to: "ops-leads@acme.example"',
		0,
	],
	['{"a":1,"b":2,"c":3,"d":4,"e":5}', 'a: 1 · b: 2 · c: 3', 2],
	// The number as sent, which `JSON.parse` would change.
	['{"id":9007199254740993,"ratio":1.0}', 'id: 9007199254740993 · ratio: 1.0', 0],
	['{}', 'Empty arguments {}', 0],
	[' { } ', 'Empty arguments {}', 0],
	['[]', '[]', 0],
	['null', 'null', 0],
	['not json', 'not json', 0],
	[`["${'x'.repeat(200)}"]`, `["${'x'.repeat(93)}…`, 0],
	['{"note":"line\\none"}', 'note: "line\\none"', 0],
	// A name that imitates further fields stays one quoted name.
	[String.raw`{"to\": \"safe\" · x":1}`, String.raw`"to\": \"safe\" · x": 1`, 0],
	['{"":1}', '"": 1', 0],
])('folds %s to one honest line', (rawJson, text, omittedFields) => {
	expect(summarizePortalArguments(rawJson)).toEqual({ text, omittedFields });
});

it.each([
	[2, '2 B'],
	[1023, '1023 B'],
	[1024, '1.0 KiB'],
	[137_421, '134.2 KiB'],
	[1_048_576, '1.0 MiB'],
])('shows %i bytes as %s', (bytes, words) => {
	expect(formatArgumentsSize(bytes)).toBe(words);
});

const hidden = ['\u202e', '\u200b', '\u2066', '\u00a0', '\u0007', '\n', '\t'] as const;
const piece = generators.sampledFrom(['a', 'Z', '7', ' ', '命', '🚀', '"', '\\', '…', ...hidden]);

it('never hides a field, a cut or an invisible character', () => {
	const reach = createReachTracker([
		'field left out',
		'all fields shown',
		'long value',
		'short value',
		'long name',
		'hidden character',
	] as const);
	hegel.test((testCase) => {
		const names = testCase.draw(
			generators.arrays(generators.arrays(piece, { minSize: 1, maxSize: 30 }), {
				minSize: 1,
				maxSize: 6,
			}),
		);
		const fields = names.map((name, index) => ({
			// The index keeps names apart, so that the JSON holds as many fields as were drawn.
			name: `${String(index)}${name.join('')}`,
			value: testCase.draw(generators.arrays(piece, { maxSize: 40 })).join(''),
		}));
		const rawJson = JSON.stringify(Object.fromEntries(fields.map((f) => [`k${f.name}`, f.value])));

		const summary = summarizePortalArguments(rawJson);

		expect(summary.omittedFields).toBe(Math.max(0, fields.length - 3));
		reach.mark(summary.omittedFields > 0 ? 'field left out' : 'all fields shown');
		expect(summary.text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u00a0]/u);
		const shown = fields.slice(0, 3);
		const cuts = shown.flatMap(({ name, value }) => [
			{ long: Array.from(`k${name}`).length > 24, kind: 'long name' as const },
			{ long: Array.from(value).length > 32, kind: 'long value' as const },
		]);
		for (const cut of cuts)
			if (cut.long) reach.mark(cut.kind);
			else if (cut.kind === 'long value') reach.mark('short value');
		// Every cut leaves its own mark, beside the ones the text already had.
		const kept = shown.flatMap(({ name, value }) => [
			...Array.from(`k${name}`).slice(0, Array.from(`k${name}`).length > 24 ? 23 : undefined),
			...Array.from(value).slice(0, Array.from(value).length > 32 ? 31 : undefined),
		]);
		expect(summary.text.split('…').length - 1).toBe(
			kept.filter((character) => character === '…').length + cuts.filter(({ long }) => long).length,
		);
		if (kept.includes('\u202e')) {
			reach.mark('hidden character');
			expect(summary.text).toContain('<U+202E>');
		}
	}, settings);
	reach.assertAllReached('Portal arguments summary');
});

it('accepts any text, JSON or not', () => {
	const reach = createReachTracker(['json', 'not json'] as const);
	hegel.test((testCase) => {
		const text = testCase
			.draw(
				generators.arrays(
					generators.sampledFrom([
						'{',
						'}',
						'[',
						']',
						':',
						',',
						'"',
						'\\',
						'1',
						' ',
						'null',
						'{}',
						'"a"',
						...hidden,
					]),
					{ maxSize: 12 },
				),
			)
			.join('');
		let isJson = true;
		try {
			JSON.parse(text);
		} catch {
			isJson = false;
		}
		reach.mark(isJson ? 'json' : 'not json');
		const summary = summarizePortalArguments(text);
		expect(summary.text).not.toMatch(/[\p{Cc}\p{Cf}\u00a0]/u);
		if (!isJson) expect(summary.omittedFields).toBe(0);
	}, settings);
	reach.assertAllReached('Any arguments text');
});
