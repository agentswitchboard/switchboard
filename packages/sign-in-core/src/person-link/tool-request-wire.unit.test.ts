import { expect, it } from 'vitest';

import {
	personLinkCalls,
	wireApprovalRequestViewSchema,
	wireQuestionFieldSchema,
} from '#sign-in-core/person-link/person-link-calls';

const requestId = '019a3dce-2000-7000-8000-000000000001';
const sessionId = '019a3dce-2000-7000-8000-000000000002';
const window = { raisedAt: '2026-12-27T09:00:00Z', deadline: '2026-12-27T10:00:00Z' };
const waiting = { kind: 'waiting', status: 'pending' };
const allow = { id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } };
/** The producer's own first example of a tool request. */
const offer = {
	title: 'Edit two files',
	tool: 'write_to_file',
	kind: 'edit',
	input: { kind: 'reported', json: '{"path":"/a","force":true,"ratio":0.5}' },
	changes: [{ path: '/a', oldText: null, newText: 'one\ntwo\n' }],
	texts: ['why'],
	locations: [{ path: '/a', line: 3 }],
	attachments: [{ kind: 'image', name: 'shot.png', size: 1_500_000 }],
	options: [allow, { id: 2, label: 'Reject', effect: 'decline', lasts: { kind: 'thisRequest' } }],
};
const toolRequest = {
	kind: 'providerToolRequest',
	requestId,
	sessionId,
	offer,
	state: waiting,
	window,
};
const oldApproval = {
	...toolRequest,
	kind: 'providerApproval',
	offer: { title: 'Run', description: null, subject: 'ls', options: [allow] },
};

function decodeList(items: readonly unknown[]): readonly unknown[] {
	const page = personLinkCalls.listPersonApprovals.answer.parse({
		kind: 'page',
		items,
		next: null,
	});
	return page.items;
}
function reads(view: unknown): boolean {
	return wireApprovalRequestViewSchema.safeParse(view).success;
}

it('reads a tool request exactly as Central sends it, waiting or answered', () => {
	const answered = {
		...toolRequest,
		state: {
			kind: 'ended',
			ending: {
				kind: 'giver',
				decision: { by: { kind: 'person', personId: 'person' }, answer: 2 },
			},
			endedAt: '2026-12-27T09:05:00Z',
			delivery: { kind: 'owed' },
		},
	};
	expect(decodeList([toolRequest, answered])).toStrictEqual([toolRequest, answered]);
});

it('keeps blank text, `null` and a size past exact numbers readable', () => {
	const odd = {
		...toolRequest,
		offer: {
			...offer,
			title: '  ',
			tool: null,
			input: { kind: 'notReported' },
			changes: [{ path: '', oldText: 'a', newText: '' }],
			texts: ['', '{"type":"diff"}'],
			locations: [{ path: ' ', line: null }],
			attachments: [{ kind: 'terminal', name: null, size: 2 ** 63 }],
		},
	};
	expect(decodeList([odd])).toStrictEqual([odd]);
});

it('reads a list of a new, an old and an unknown kind as three requests', () => {
	const future = {
		...toolRequest,
		kind: 'futureRequest',
		offer: { secret: 'not for this page' },
	};
	expect(decodeList([toolRequest, oldApproval, future])).toStrictEqual([
		toolRequest,
		oldApproval,
		{
			kind: 'unknown',
			rawKind: 'futureRequest',
			requestId,
			sessionId,
			state: { kind: 'waiting' },
			window,
		},
	]);
});

it.each([
	['no session, state or window', {}, { state: { kind: 'waiting' } }],
	[
		'values of other shapes',
		{ sessionId: 7, state: 'new', window: { deadline: 'soon' } },
		{ state: { kind: 'waiting' } },
	],
	[
		'an ending without a time',
		{ state: { kind: 'ended', how: 'new' } },
		{ state: { kind: 'ended', endedAt: null } },
	],
])('still reads an unknown kind with %s', (_name, fields, expected) => {
	expect(decodeList([{ kind: 'futureRequest', requestId, ...fields }])).toStrictEqual([
		{
			kind: 'unknown',
			rawKind: 'futureRequest',
			requestId,
			sessionId: null,
			window: null,
			...expected,
		},
	]);
});

it.each([
	['an extra field', { ...toolRequest, note: 'x' }],
	['an extra offer field', { ...toolRequest, offer: { ...offer, shortened: true } }],
	['no input', { ...toolRequest, offer: { ...offer, input: undefined } }],
	['no option', { ...toolRequest, offer: { ...offer, options: [] } }],
	['a tool kind Central does not name', { ...toolRequest, offer: { ...offer, kind: 'new' } }],
	[
		'a size that is not whole',
		{
			...toolRequest,
			offer: { ...offer, attachments: [{ kind: 'image', name: null, size: 1.5 }] },
		},
	],
	['no request ID', { kind: 'futureRequest', sessionId, state: waiting, window }],
])('never reads a malformed request with %s as an unknown one', (_name, view) => {
	expect(reads(view)).toBe(false);
});

it('takes 1 to 255 options, choices and question fields, and 16 options of an old approval', () => {
	const options = (count: number): readonly unknown[] =>
		Array.from({ length: count }, (_, index) => ({ ...allow, id: index + 1 }));
	const withOptions = (view: { readonly offer: object }, count: number): unknown => ({
		...view,
		offer: { ...view.offer, options: options(count) },
	});
	expect([255, 256].map((count) => reads(withOptions(toolRequest, count)))).toEqual([true, false]);
	expect([16, 17].map((count) => reads(withOptions(oldApproval, count)))).toEqual([true, false]);

	const field = (fieldId: number, choices: number): unknown => ({
		kind: 'singleChoice',
		fieldId,
		label: 'x'.repeat(5000),
		description: null,
		required: true,
		options: Array.from({ length: choices }, (_, index) => ({ optionId: index + 1, label: '' })),
	});
	expect(
		[field(255, 255), field(256, 1), field(0, 1), field(1, 256)].map(
			(candidate) => wireQuestionFieldSchema.safeParse(candidate).success,
		),
	).toEqual([true, false, false, false]);
	const question = (count: number): unknown => ({
		...toolRequest,
		kind: 'providerQuestion',
		offer: {
			prompt: 'p',
			fields: Array.from({ length: count }, (_, index) => field(index + 1, 1)),
		},
	});
	expect([255, 256].map((count) => reads(question(count)))).toEqual([true, false]);
});
