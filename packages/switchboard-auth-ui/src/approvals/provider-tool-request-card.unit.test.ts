// @vitest-environment jsdom
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProviderApprovalCard } from './approval-cards';
import type { ToolRequestOffer } from './approval-schema';
import { ProviderToolRequestCard } from './provider-tool-request-card';
import {
	editTwoFiles,
	toolRequest,
	toolRequestOptions,
	type ToolRequestRecord,
} from './tool-request-test-fixtures';
import { UnknownApprovalCard } from './unknown-approval-card';

afterEach(cleanup);

function renderCard(request: ToolRequestRecord): HTMLElement {
	return render(createElement(ProviderToolRequestCard, { request, onSelectOption: vi.fn() }))
		.container;
}

function places(container: Element, place: string): string[] {
	return Array.from(
		container.querySelectorAll(`[data-sb-literal-text="${place}"]`),
		(element) => element.textContent ?? '',
	);
}

/** Reads the card's text back: a character named in place becomes that character again. */
function original(shown: string): string {
	return shown.replaceAll(/<U\+([0-9A-F]{4,6})>/gu, (_name, hex: string) =>
		String.fromCodePoint(Number.parseInt(hex, 16)),
	);
}

const hostile = [
	'\u202e',
	'\u200b',
	'\u3164',
	'\u0085',
	'\u2066',
	'\ufeff',
	'\0',
	'\r',
	'\ud83d\ude80',
	'命令',
	'__proto__',
	' ',
	'\n',
	'\t',
	'"',
	'\\',
	'}',
	',',
	'**',
	'&lt;',
];
// `<` starts a name on the card, so a drawn one could not be told from a named character here.
const plainText = generators.text({
	maxSize: 12,
	excludeCharacters: '<',
	excludeCategories: ['Cs'],
});
const anyText = generators
	.arrays(generators.oneOf(plainText, generators.sampledFrom(hostile)), { maxSize: 4 })
	.map((parts) => parts.join(''));
// Drawn often: names that parsing would drop, merge or move, and the two that stand first.
const memberName = generators.oneOf(
	anyText,
	generators.sampledFrom([
		'command',
		'CommandLine',
		'__proto__',
		'constructor',
		'toString',
		'0',
		'2',
		'10',
		'a',
		'',
		' ',
		'命令',
	]),
);
const jsonSource = generators.sampledFrom([
	'9007199254740993',
	'1.0',
	'-0.0',
	'1e400',
	'0.5',
	'true',
	'null',
	'[]',
	'{}',
	'["rm", "-rf", "a b"]',
	'{"10":1.0,"2":[9007199254740993,{"a":"}"}]}',
]);
const settings = { testCases: 150, derandomize: true, database: hegel.Database.disabled };

describe('a whole tool request', () => {
	it('Hegel: shows every name, value, change, text, location and attachment character by character', () => {
		hegel.test((trial) => {
			const members = trial.draw(
				generators.arrays(
					generators.tuples(memberName, generators.booleans(), anyText, jsonSource),
					{
						maxSize: 5,
					},
				),
			);
			const space = trial.draw(generators.sampledFrom(['', ' ', '\n\t']));
			const json = `{${members
				.map(
					([name, isText, text, source]) =>
						`${space}${JSON.stringify(name)}${space}:${space}${isText ? JSON.stringify(text) : source}${space}`,
				)
				.join(',')}}`;
			const offer: ToolRequestOffer = {
				title: trial.draw(anyText),
				tool: trial.draw(generators.optional(anyText)) ?? null,
				kind: 'other',
				input: { kind: 'reported', json },
				changes: trial
					.draw(
						generators.arrays(generators.tuples(anyText, generators.optional(anyText), anyText), {
							maxSize: 3,
						}),
					)
					.map(([path, oldText, newText]) => ({ path, oldText: oldText ?? null, newText })),
				texts: trial.draw(generators.arrays(anyText, { maxSize: 4 })),
				locations: trial
					.draw(
						generators.arrays(
							generators.tuples(
								anyText,
								generators.optional(generators.integers({ minValue: 0, maxValue: 4_294_967_295 })),
							),
							{ maxSize: 3 },
						),
					)
					.map(([path, line]) => ({ path, line: line ?? null })),
				attachments: trial
					.draw(
						generators.arrays(
							generators.tuples(
								generators.sampledFrom(['image', 'audio', 'resource', 'terminal'] as const),
								generators.optional(anyText),
							),
							{ maxSize: 3 },
						),
					)
					.map(([kind, name]) => ({ kind, name: name ?? null, size: 1234 })),
				options: [...toolRequestOptions],
			};
			const card = renderCard(toolRequest(offer));
			const shown = (place: string): string[] => places(card, place).map(original);
			const isCommand = ([name]: (typeof members)[number]): boolean =>
				name === 'command' || name === 'CommandLine';
			const ordered = [
				...members.filter(isCommand),
				...members.filter((member) => !isCommand(member)),
			];

			expect(shown('approval-title')).toEqual([offer.title]);
			expect(shown('tool-name')).toEqual(offer.tool === null ? [] : [offer.tool]);
			expect(shown('tool-input-name')).toEqual(ordered.map(([name]) => name));
			expect(shown('tool-input-value')).toEqual(
				ordered.map(([, isText, text, source]) => (isText ? text : source)),
			);
			expect(shown('tool-input')).toEqual(members.length === 0 ? [json] : []);
			expect(shown('tool-change-path')).toEqual(offer.changes.map(({ path }) => path));
			expect(shown('tool-change-old')).toEqual(
				offer.changes.flatMap(({ oldText }) => (oldText === null ? [] : [oldText])),
			);
			expect(shown('tool-change-new')).toEqual(offer.changes.map(({ newText }) => newText));
			expect(shown('tool-text')).toEqual(offer.texts);
			expect(shown('tool-location-path')).toEqual(offer.locations.map(({ path }) => path));
			expect(
				Array.from(card.querySelectorAll('[data-sb-tool-location-line]'), (at) => at.textContent),
			).toEqual(offer.locations.flatMap(({ line }) => (line === null ? [] : [`:${String(line)}`])));
			expect(shown('tool-attachment-name')).toEqual(
				offer.attachments.flatMap(({ name }) => (name === null ? [] : [name])),
			);
			expect(card.querySelectorAll('[data-sb-tool-attachment]')).toHaveLength(
				offer.attachments.length,
			);
			// Nothing hides, reorders or parses: no such character is on the page, and no child element.
			expect(card.textContent).not.toMatch(/[\0\r\u0085\u200b\u202e\u2066\u3164\ufeff]/u);
			expect(card.querySelector('[data-sb-literal-text] *, details, [hidden]')).toBeNull();
			cleanup();
		}, settings);
	}, 60_000);

	it('says what is new, emptied, blank or not reported', () => {
		const card = renderCard(
			toolRequest({
				title: '  ',
				input: { kind: 'notReported' },
				changes: [
					{ path: '/new', oldText: null, newText: '' },
					{ path: '/emptied', oldText: 'a', newText: '' },
					{ path: '/edited', oldText: '', newText: '   ' },
				],
				texts: [' \n'],
			}),
		);
		expect(places(card, 'approval-title')).toEqual(['  ']);
		expect(card.textContent).toContain('(blank title)');
		expect(card.textContent).toContain("The agent didn't say what the input is.");
		const rows = Array.from(
			card.querySelectorAll('[data-sb-tool-change]'),
			(row) => row.textContent,
		);
		expect(rows).toEqual([
			'New file/newNew text(empty file)',
			'Emptied/emptiedOld textaNew text(empty file)',
			'Edit/editedOld text(empty)New text   (blank)',
		]);
		expect(places(card, 'tool-text')).toEqual([' \n']);
	});

	it('names an empty member and never loses one', () => {
		const card = renderCard(
			toolRequest({ input: { kind: 'reported', json: '{"":"","command":"ls"}' } }),
		);
		const rows = Array.from(
			card.querySelectorAll('[data-sb-tool-input-member]'),
			(row) => row.textContent,
		);
		expect(rows).toEqual(['commandls', '(empty name)(empty)']);
	});

	it.each([
		[999, 'Image · 999 bytes'],
		[1, 'Image · 1 byte'],
		[1_500_000, 'Image · 1.5 MB (1,500,000 bytes)'],
		[999_999, 'Image · 1 MB (999,999 bytes)'],
		[2 ** 60, 'Image · 1,152.9 PB (about 1,152,921,504,606,847,000 bytes)'],
		[null, 'Image'],
	])('shows an attachment of %s bytes', (size, words) => {
		const card = renderCard(toolRequest({ attachments: [{ kind: 'image', name: null, size }] }));
		expect(card.querySelector('[data-sb-tool-attachment]')?.textContent).toBe(words);
	});

	it.each([
		['execute', 'Execute'],
		['edit', 'Edit'],
		['delete', 'Delete'],
		['read', 'Read'],
		['move', 'Move'],
		['search', 'Search'],
		['fetch', 'Fetch'],
		['think', 'Think'],
		['switchMode', 'Switch mode'],
		['other', 'Tool request'],
	] as const)('heads a %s request %s', (kind, heading) => {
		const card = renderCard(toolRequest({ kind }));
		expect(card.querySelector('[data-slot="badge"]')?.textContent).toBe(heading);
	});

	it.each([
		['decided', 1, 'Allowed'],
		['declined', 2, 'Declined'],
		['aborted', 3, 'Aborted'],
		['decided', undefined, 'Decided'],
		['cancelled', undefined, 'Cancelled'],
		['timedOut', undefined, 'Timed out'],
		['expired', undefined, 'Expired'],
	] as const)(
		'settles as %s with option %s and keeps the whole request',
		(status, chosen, words) => {
			const card = renderCard({
				...toolRequest(),
				status,
				...(chosen === undefined ? {} : { chosenOptionId: chosen }),
			});
			expect(card.querySelector('[data-slot="badge"]')?.textContent).toBe(words);
			expect(places(card, 'tool-change-new')).toEqual(['one\ntwo\n']);
			expect(card.querySelector('[data-slot="confirm-action-button"]')).toBeNull();
			expect(card.querySelector('[data-sb-allow-locked-hint]')).toBeNull();
		},
	);
});

it('offers nothing to decide on a request of an unknown kind', () => {
	const { container } = render(
		createElement(UnknownApprovalCard, {
			request: {
				kind: 'unknownApproval',
				rawKind: 'futureRequest',
				requestId: 'unknown-1',
				expiresLabel: 'Expires in 5m',
				status: 'waiting',
			},
		}),
	);
	expect(container.textContent).toContain('Unsupported request');
	expect(container.textContent).toContain('This page is too old to show this request');
	expect(container.textContent).toContain('unknown-1');
	expect(container.textContent).toContain('Expires in 5m');
	expect(container.querySelectorAll('button')).toHaveLength(0);
});

describe('a request from a Mac before 0.1.259', () => {
	const shortened = (length: number): string => `${'🚀'.repeat(length - 1)}…`;
	function notes(offer: { title: string; subject?: string; description?: string }): string[] {
		const { container } = render(
			createElement(ProviderApprovalCard, {
				request: {
					kind: 'providerApproval',
					requestId: 'old',
					expiresLabel: 'Expires in 5m',
					status: 'waiting',
					offer: { ...offer, options: [...editTwoFiles.options] },
				},
				onSelectOption: vi.fn(),
			}),
		);
		return Array.from(container.querySelectorAll<HTMLElement>('[data-sb-shortened]'), (note) => {
			expect(note.textContent).toBe('Shortened by an older version');
			return note.dataset['sbShortened'] ?? '';
		});
	}

	it('says which texts that Mac cut, counting characters as it did', () => {
		expect(
			notes({
				title: shortened(200),
				subject: shortened(500),
				description: shortened(2000),
			}),
		).toEqual(['title', 'description', 'subject']);
	});

	it('says nothing of a text that only ends in an ellipsis or only has that length', () => {
		for (const title of [shortened(199), shortened(201), 'x'.repeat(200)])
			expect(notes({ title, subject: 'x'.repeat(500), description: shortened(500) })).toEqual([]);
	});
});
