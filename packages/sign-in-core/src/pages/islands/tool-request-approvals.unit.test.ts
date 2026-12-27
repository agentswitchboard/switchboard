// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { QUESTION_ANSWER_MAX_BYTES } from '@agent-collaboration/switchboard-auth-ui/approval-workbench';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	publicAgentLocation,
	type PublishedAgentLocation,
} from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import {
	agentSessionId,
	allowDeclineApprovalView,
	card,
	cardButton,
	cardStatus,
	click,
	personId,
	providerApprovalView,
	renderLiveApprovals,
	standInCentral,
	statusWords,
	useLiveApprovalsRoot,
} from '#sign-in-core/pages/islands/live-approvals-test-harness';
import {
	mapM2DecideAnswerToWireAnswer,
	mapWireRequestViewToApprovalRecord,
	settleApprovalRecord,
} from '#sign-in-core/pages/islands/person-approvals-calls';
import {
	wireApprovalRequestViewSchema,
	type WireApprovalRequestView,
	type WireToolRequestOffer,
} from '#sign-in-core/person-link/person-link-calls';

import { isWaitingApprovalView } from './approval-list-queries';

useLiveApprovalsRoot();

const toolRequestId = '019a3dce-2000-7000-8000-0000000000e1';
const unknownId = '019a3dce-2000-7000-8000-0000000000e2';
const nowMs = Date.parse('2026-11-23T12:00:00Z');
const approvalWindow = { raisedAt: '2026-11-23T11:30:00Z', deadline: '2026-11-23T13:00:00Z' };
const options: WireToolRequestOffer['options'] = [
	{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
	{ id: 2, label: 'Deny', effect: 'decline', lasts: { kind: 'thisRequest' } },
	{ id: 3, label: ' ', effect: 'abort', lasts: { kind: 'thisRequest' } },
];
const waiting = { kind: 'waiting', status: 'pending' } as const;

type ToolRequestView = Extract<WireApprovalRequestView, { readonly kind: 'providerToolRequest' }>;
function toolRequestView(
	offer: Partial<WireToolRequestOffer> = {},
	state: ToolRequestView['state'] = waiting,
	requestId = toolRequestId,
): ToolRequestView {
	return {
		kind: 'providerToolRequest',
		requestId,
		sessionId: agentSessionId,
		offer: {
			title: 'Edit two files',
			tool: 'write_to_file',
			kind: 'edit',
			input: { kind: 'reported', json: '{"path":"/a"}' },
			changes: [],
			texts: [],
			locations: [],
			attachments: [],
			options,
			...offer,
		},
		state,
		window: approvalWindow,
	};
}
const unknownView = wireApprovalRequestViewSchema.parse({
	kind: 'futureRequest',
	requestId: unknownId,
	sessionId: agentSessionId,
	state: waiting,
	window: approvalWindow,
});

describe('the inbox record of a tool request', () => {
	it('keeps every text verbatim, blank or not, and only names a button without a label', () => {
		const offer: WireToolRequestOffer = {
			title: '  ',
			tool: ' ',
			kind: 'other',
			input: { kind: 'reported', json: ' ' },
			changes: [{ path: ' ', oldText: ' ', newText: '\n' }],
			texts: ['', ' \t', '{"type":"diff"}'],
			locations: [{ path: ' ', line: 0 }],
			attachments: [{ kind: 'resource', name: ' ', size: 0 }],
			options,
		};
		const record = mapWireRequestViewToApprovalRecord(toolRequestView(offer), nowMs);
		expect(record).toStrictEqual({
			kind: 'providerToolRequest',
			requestId: toolRequestId,
			sessionId: agentSessionId,
			expiresLabel: 'Expires in 1h',
			status: 'waiting',
			offer: {
				...offer,
				options: [options[0], options[1], { ...options[2], label: 'Option 3' }],
			},
		});
	});

	it.each([
		[1, 'decided'],
		[2, 'declined'],
		[3, 'aborted'],
	])('says that option %s was answered as %s, read back or just saved', (answer, status) => {
		const ended = mapWireRequestViewToApprovalRecord(
			toolRequestView(
				{},
				{
					kind: 'ended',
					ending: { kind: 'giver', decision: { by: { kind: 'person', personId }, answer } },
					endedAt: '2026-11-23T12:01:00Z',
					delivery: { kind: 'owed' },
				},
			),
			nowMs,
		);
		expect(ended).toMatchObject({
			status,
			chosenOptionId: answer,
			decidedAt: '2026-11-23T12:01:00Z',
			expiresLabel: 'Ended',
		});
		const saved = settleApprovalRecord(
			mapWireRequestViewToApprovalRecord(toolRequestView(), nowMs),
			{ kind: 'saved', answer: { kind: 'approval', optionId: answer } },
		);
		expect(saved).toMatchObject({ status, chosenOptionId: answer });
	});

	it.each([
		[{ kind: 'timedOut' }, 'timedOut'],
		[{ kind: 'cancelled', reason: { kind: 'requesterGone' } }, 'cancelled'],
		[{ kind: 'decided', by: { kind: 'session', session: agentSessionId } }, 'decided'],
	] as const)('names no option when it ended with %j', (ending, status) => {
		const record = mapWireRequestViewToApprovalRecord(
			toolRequestView(
				{},
				{
					kind: 'ended',
					ending: { kind: 'standing', ending },
					endedAt: '2026-11-23T12:01:00Z',
					delivery: { kind: 'owed' },
				},
			),
			nowMs,
		);
		expect(record).toMatchObject({ status });
		expect(record).not.toHaveProperty('chosenOptionId');
	});

	it('answers with the option alone, and only for a request that offered it', () => {
		const answer = { kind: 'providerToolRequest', optionId: 2, effect: 'decline' } as const;
		expect(mapM2DecideAnswerToWireAnswer(answer, toolRequestView())).toStrictEqual({
			kind: 'approval',
			optionId: 2,
		});
		expect(mapM2DecideAnswerToWireAnswer({ ...answer, optionId: 9 }, toolRequestView())).toBeNull();
		for (const other of [providerApprovalView, unknownView])
			expect(mapM2DecideAnswerToWireAnswer(answer, other)).toBeNull();
	});
});

it('counts waiting tool requests and unknown requests, and neither once it ended', () => {
	expect([toolRequestView(), unknownView].map(isWaitingApprovalView)).toEqual([true, true]);
	const ended = wireApprovalRequestViewSchema.parse({
		...unknownView,
		kind: 'futureRequest',
		state: { kind: 'ended', endedAt: '2026-11-23T12:01:00Z' },
	});
	expect(isWaitingApprovalView(ended)).toBe(false);
	expect(mapWireRequestViewToApprovalRecord(ended, nowMs)).toMatchObject({
		kind: 'unknownApproval',
		status: 'decided',
		decidedAt: '2026-11-23T12:01:00Z',
	});
});

it('sends a question answer of exactly 128 KiB and none that is one byte longer', () => {
	const view: WireApprovalRequestView = {
		kind: 'providerQuestion',
		requestId: toolRequestId,
		sessionId: agentSessionId,
		offer: {
			prompt: 'Notes?',
			fields: [{ kind: 'text', fieldId: 1, label: 'Notes', description: null, required: true }],
		},
		state: waiting,
		window: approvalWindow,
	};
	const encoded = (value: string): ReturnType<typeof mapM2DecideAnswerToWireAnswer> =>
		mapM2DecideAnswerToWireAnswer(
			{ kind: 'providerQuestion', decision: 'submit', values: { '1': value } },
			view,
		);
	const bytesOf = (answer: unknown): number => Buffer.byteLength(JSON.stringify(answer));
	const envelope = bytesOf({
		kind: 'answered',
		fields: [{ fieldId: 1, value: { kind: 'text', value: '' } }],
	});
	// Each of these takes more encoded bytes than it has characters.
	const wide = '命"\n';
	const filler = 'x'.repeat(QUESTION_ANSWER_MAX_BYTES - envelope - (bytesOf(wide) - 2));
	const longest = encoded(wide + filler);
	if (longest?.kind !== 'question') throw new Error('The longest answer was refused');
	expect(bytesOf(longest.answer)).toBe(131_072);
	expect(encoded(`${wide}${filler}x`)).toBeNull();
});

describe('the approvals page', () => {
	it('shows a card each for a new, an old and an unknown kind, and counts all three', async () => {
		const waitingCounts: number[] = [];
		const central = standInCentral({
			views: [
				toolRequestView(),
				allowDeclineApprovalView('019a3dce-2000-7000-8000-0000000000d2', waiting),
			],
			list: () => ({
				kind: 'answer',
				body: {
					kind: 'page',
					next: null,
					items: [
						toolRequestView(),
						allowDeclineApprovalView('019a3dce-2000-7000-8000-0000000000d2', waiting),
						{
							kind: 'futureRequest',
							requestId: unknownId,
							sessionId: agentSessionId,
							offer: { anything: 1 },
							state: waiting,
							window: approvalWindow,
						},
					],
				},
			}),
		});
		await renderLiveApprovals({ ports: central.ports, pendingLogins: [], waitingCounts });
		expect(document.querySelectorAll('[data-sb-approval-card]')).toHaveLength(3);
		expect(card(toolRequestId)?.dataset['sbApprovalKind']).toBe('providerToolRequest');
		expect(card(unknownId)?.textContent).toContain('This page is too old to show this request');
		expect(card(unknownId)?.querySelectorAll('button')).toHaveLength(0);
		expect(statusWords()).toBe('');
		expect(waitingCounts.at(-1)).toBe(3);
	});

	it('answers a tool request with one tap and settles its card', async () => {
		const central = standInCentral({
			views: [toolRequestView()],
			decide: () => {
				central.views.set(
					toolRequestId,
					toolRequestView(
						{},
						{
							kind: 'ended',
							ending: { kind: 'giver', decision: { by: { kind: 'person', personId }, answer: 1 } },
							endedAt: '2026-11-23T12:01:00Z',
							delivery: { kind: 'owed' },
						},
					),
				);
				return {
					kind: 'answer',
					body: {
						kind: 'savedDecision',
						decision: {
							by: { kind: 'person', personId },
							answer: { kind: 'approval', optionId: 1 },
						},
					},
				};
			},
		});
		await renderLiveApprovals({ ports: central.ports });
		await click(cardButton(toolRequestId, 'Allow'));
		expect(central.decisions()).toEqual([
			expect.objectContaining({
				requestId: toolRequestId,
				answer: { kind: 'approval', optionId: 1 },
			}),
		]);
		expect(cardStatus(toolRequestId)).toBe('decided');
	});

	it('puts no part of a tool request in what the page tells an agent', async () => {
		const secrets = {
			title: 'sentinel-title',
			tool: 'sentinel-tool',
			input: { kind: 'reported', json: '{"sentinel-name":"sentinel-value"}' },
			changes: [{ path: 'sentinel-path', oldText: 'sentinel-old', newText: 'sentinel-new' }],
			texts: ['sentinel-text'],
			locations: [{ path: 'sentinel-location', line: 1 }],
			attachments: [{ kind: 'image', name: 'sentinel-attachment', size: 1 }],
		} satisfies Partial<WireToolRequestOffer>;
		const central = standInCentral({ views: [toolRequestView(secrets)] });
		let read: () => PublishedAgentLocation | null = vi.fn();
		await renderLiveApprovals({
			ports: central.ports,
			captureLocation: (get) => {
				read = get;
			},
		});
		await React.act(async () =>
			read()?.onViewAction?.({
				kind: 'select-item',
				itemKind: 'approval',
				itemId: toolRequestId,
			}),
		);
		const location = read();
		if (location === null) throw new Error('Missing agent location');
		// Every part is on the card, so its absence below is not an empty request.
		expect(card(toolRequestId)?.textContent?.match(/sentinel-/gu)).toHaveLength(10);
		const published = publicAgentLocation(location);
		expect(published.selection?.title).toBe('Tool request');
		expect(JSON.stringify(published)).not.toContain('sentinel');
		// `⌘K` stays in this browser: it finds a request by title, tool and kind, by nothing else.
		const [item] = location.localSearch?.items ?? [];
		expect(item?.searchText).toContain('sentinel-title sentinel-tool edit');
		expect(item?.searchText?.match(/sentinel-/gu)).toHaveLength(3);
	});
});

const recordedAskSchema = z.array(
	z.object({
		toolCall: z.object({
			name: z.string(),
			kind: z.enum(['execute', 'edit']),
			title: z.string(),
			rawInput: z.record(z.string(), z.unknown()),
			locations: z.array(z.object({ path: z.string() })).default([]),
			content: z
				.array(z.object({ path: z.string(), oldText: z.string(), newText: z.string() }))
				.default([]),
		}),
		options: z.array(z.object({ name: z.string(), kind: z.enum(['allow_once', 'reject_once']) })),
	}),
);

it('shows the recorded command and file edit of a real agent to the last character', async () => {
	const recorded = recordedAskSchema.parse(
		JSON.parse(
			await readFile(
				join(
					import.meta.dirname,
					'../../../contract-fixtures/recorded-tool-requests/agent-permission-asks.json',
				),
				'utf8',
			),
		),
	);
	const requestIds = [toolRequestId, unknownId];
	const central = standInCentral({
		views: recorded.map(({ toolCall, options: offered }, index) =>
			toolRequestView(
				{
					title: toolCall.title,
					tool: toolCall.name,
					kind: toolCall.kind,
					input: { kind: 'reported', json: JSON.stringify(toolCall.rawInput) },
					changes: toolCall.content,
					locations: toolCall.locations.map(({ path }) => ({ path, line: null })),
					options: offered.map(({ kind, name }, at) => ({
						id: at + 1,
						label: name,
						effect: kind === 'allow_once' ? 'allow' : 'decline',
						lasts: { kind: 'thisRequest' },
					})),
				},
				waiting,
				requestIds[index],
			),
		),
	});
	await renderLiveApprovals({ ports: central.ports });
	const texts = (requestId: string, place: string): (string | null)[] =>
		Array.from(
			card(requestId)?.querySelectorAll(`[data-sb-literal-text="${place}"]`) ?? [],
			(element) => element.textContent,
		);
	const command = `printf "%s\\n" "a b"  c > probe-marker.txt && echo ${'x'.repeat(260)}`;
	expect(texts(toolRequestId, 'tool-input-name')).toEqual([
		'CommandLine',
		'IsDaemon',
		'NotificationTimeoutSeconds',
		'WaitMsBeforeAsync',
		'toolSummary',
	]);
	expect(texts(toolRequestId, 'tool-input-value')).toEqual([
		command,
		'false',
		'20',
		'500',
		'Probe marker shell command',
	]);
	expect(texts(unknownId, 'tool-input-name')).toEqual(['Path', 'Replacement', 'Target']);
	expect(texts(unknownId, 'tool-change-path')).toEqual(['/workspace/a.txt']);
	expect(texts(unknownId, 'tool-change-old')).toEqual(['two']);
	expect(texts(unknownId, 'tool-change-new')).toEqual(['TWO']);
	expect(texts(unknownId, 'tool-location-path')).toEqual(['/workspace/a.txt']);
});
