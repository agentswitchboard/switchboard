import { describe, expect, it } from 'vitest';

import {
	mapM2DecideAnswerToWireAnswer,
	mapWireRequestViewToApprovalRecord,
	settleApprovalRecord,
	settlementOfDecision,
} from '#sign-in-core/pages/islands/person-approvals-calls';
import {
	wireApprovalRequestViewSchema,
	type WireApprovalRequestView,
} from '#sign-in-core/person-link/person-link-calls';

const requestIds = [
	'019a3dce-2000-7000-8000-0000000000d1',
	'019a3dce-2000-7000-8000-0000000000d2',
	'019a3dce-2000-7000-8000-0000000000d3',
] as const;
const sessionId = '019a3dce-2000-7000-8000-0000000000e1';
const personId = '019a3dce-2000-7000-8000-0000000000f1';
/** 12:00 central time: the deadline below is 60 minutes and 7 ms away. */
const nowMs = Date.parse('2026-11-23T12:00:00Z');
const approvalWindow = { raisedAt: '2026-11-23T11:30:00Z', deadline: '2026-11-23T13:00:00.007Z' };

/** A view in a state built for one case, checked against central's wire schema. */
function parseView(view: unknown): WireApprovalRequestView {
	return wireApprovalRequestViewSchema.parse(view);
}

function unprovenCallView(
	requestId: string,
): Extract<WireApprovalRequestView, { readonly kind: 'unprovenCall' }> {
	return {
		kind: 'unprovenCall',
		requestId,
		offer: {
			operation: {
				kind: 'startSession',
				agentProgram: 'claude',
				workingFolder: '/work/app',
				mode: 'review',
				workFolders: ['/work/app', '/work/lib'],
			},
		},
		state: { kind: 'waiting' },
		window: approvalWindow,
	};
}

const providerApprovalView: WireApprovalRequestView = {
	kind: 'providerApproval',
	requestId: requestIds[0],
	offer: {
		title: 'Run the migration',
		description: null,
		subject: 'pnpm db:migrate',
		options: [
			{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
			{ id: 2, label: '', effect: 'decline', lasts: { kind: 'notVerified' } },
			{ id: 3, label: 'Stop', effect: 'abort', lasts: { kind: 'thisTurn', kept: 'nowhere' } },
		],
	},
	state: { kind: 'waiting', status: 'pending' },
	window: approvalWindow,
};

const providerQuestionView: WireApprovalRequestView = {
	kind: 'providerQuestion',
	requestId: requestIds[1],
	offer: {
		prompt: 'Configure the release',
		fields: [
			{ kind: 'text', fieldId: 1, label: 'Notes', description: null, required: false },
			{ kind: 'number', fieldId: 2, label: 'Replicas', description: 'How many', required: true },
			{ kind: 'boolean', fieldId: 3, label: '', description: null, required: true },
			{
				kind: 'singleChoice',
				fieldId: 4,
				label: 'Region',
				description: null,
				required: true,
				options: [
					{ optionId: 1, label: 'East' },
					{ optionId: 2, label: 'West' },
				],
			},
			{
				kind: 'multiChoice',
				fieldId: 5,
				label: 'Targets',
				description: null,
				required: false,
				selection: {
					options: [
						{ optionId: 1, label: 'Web' },
						{ optionId: 2, label: 'Worker' },
						{ optionId: 3, label: 'Cron' },
					],
					min: 1,
					max: 2,
				},
			},
		],
	},
	state: { kind: 'waiting', status: 'passedOn' },
	window: approvalWindow,
};

describe('mapWireRequestViewToApprovalRecord', () => {
	it('maps a waiting provider approval without provenance, null text or empty labels', () => {
		// Act
		const record = mapWireRequestViewToApprovalRecord(providerApprovalView, nowMs);

		// Assert
		expect(record).toStrictEqual({
			kind: 'providerApproval',
			requestId: requestIds[0],
			expiresLabel: 'Expires in 1h',
			status: 'waiting',
			offer: {
				title: 'Run the migration',
				subject: 'pnpm db:migrate',
				options: [
					{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
					{ id: 2, label: 'Option 2', effect: 'decline', lasts: { kind: 'notVerified' } },
					{ id: 3, label: 'Stop', effect: 'abort', lasts: { kind: 'thisTurn', kept: 'nowhere' } },
				],
			},
		});
	});

	it.each<{ readonly answer: number; readonly status: string }>([
		{ answer: 1, status: 'decided' },
		{ answer: 2, status: 'declined' },
		{ answer: 3, status: 'aborted' },
	])('marks a giver’s option $answer as $status and keeps it chosen', ({ answer, status }) => {
		// Act
		const record = mapWireRequestViewToApprovalRecord(
			parseView({
				...providerApprovalView,
				state: {
					kind: 'ended',
					ending: { kind: 'giver', decision: { by: { kind: 'person', personId }, answer } },
					endedAt: '2026-11-23T12:15:00Z',
					delivery: { kind: 'owed' },
				},
			}),
			nowMs,
		);

		// Assert
		expect(record).toMatchObject({ status, chosenOptionId: answer, expiresLabel: 'Ended' });
	});

	it.each<{ readonly ending: unknown; readonly status: string; readonly withheld: boolean }>([
		{
			ending: { kind: 'decided', by: { kind: 'session', session: sessionId } },
			status: 'decided',
			withheld: true,
		},
		{
			ending: { kind: 'cancelled', reason: { kind: 'requesterGone' } },
			status: 'cancelled',
			withheld: false,
		},
		{ ending: { kind: 'timedOut' }, status: 'timedOut', withheld: false },
	])(
		'maps another destination’s standing to $status, withholding the answer: $withheld',
		({ ending, status, withheld }) => {
			// Arrange
			const standing = {
				kind: 'ended',
				ending: { kind: 'standing', ending },
				endedAt: '2026-11-23T12:15:00Z',
				delivery: { kind: 'closedWithoutReceipt' },
			};

			// Act
			const question = mapWireRequestViewToApprovalRecord(
				parseView({ ...providerQuestionView, state: standing }),
				nowMs,
			);
			const approval = mapWireRequestViewToApprovalRecord(
				parseView({ ...providerApprovalView, state: standing }),
				nowMs,
			);

			// Assert: a decision made elsewhere names no option and claims no answer.
			expect(question).toMatchObject({ kind: 'providerQuestion', status, expiresLabel: 'Ended' });
			expect('answerWithheld' in question && question.answerWithheld === true).toBe(withheld);
			expect(approval).toMatchObject({ kind: 'providerApproval', status, expiresLabel: 'Ended' });
			expect(approval).not.toHaveProperty('chosenOptionId');
		},
	);

	it('maps all five question fields, dropping null descriptions and naming an unlabelled field', () => {
		// Act
		const record = mapWireRequestViewToApprovalRecord(providerQuestionView, nowMs);

		// Assert
		expect(record).toStrictEqual({
			kind: 'providerQuestion',
			requestId: requestIds[1],
			expiresLabel: 'Expires in 1h',
			status: 'waiting',
			offer: {
				prompt: 'Configure the release',
				fields: [
					{ kind: 'text', fieldId: 1, label: 'Notes', required: false },
					{
						kind: 'number',
						fieldId: 2,
						label: 'Replicas',
						required: true,
						description: 'How many',
					},
					{ kind: 'boolean', fieldId: 3, label: 'Field 3', required: true },
					{
						kind: 'singleChoice',
						fieldId: 4,
						label: 'Region',
						required: true,
						options: [
							{ optionId: 1, label: 'East' },
							{ optionId: 2, label: 'West' },
						],
					},
					{
						kind: 'multiChoice',
						fieldId: 5,
						label: 'Targets',
						required: false,
						options: [
							{ optionId: 1, label: 'Web' },
							{ optionId: 2, label: 'Worker' },
							{ optionId: 3, label: 'Cron' },
						],
						min: 1,
						max: 2,
					},
				],
			},
		});
	});

	it('maps a waiting unproven call, its giver decision and a passed deadline', () => {
		// Arrange
		const waiting = unprovenCallView(requestIds[2]);
		const declined = parseView({
			...waiting,
			state: {
				kind: 'ended',
				ending: { kind: 'giver', decision: 'decline', personId },
				endedAt: '2026-11-23T12:15:00Z',
				delivery: { kind: 'owed' },
			},
		});

		// Act
		const open = mapWireRequestViewToApprovalRecord(waiting, nowMs);
		const late = mapWireRequestViewToApprovalRecord(waiting, Date.parse('2026-11-23T13:00:01Z'));
		const ended = mapWireRequestViewToApprovalRecord(declined, nowMs);

		// Assert
		expect(open).toStrictEqual({
			kind: 'unprovenCall',
			requestId: requestIds[2],
			expiresLabel: 'Expires in 1h',
			status: 'waiting',
			offer: { operation: waiting.offer.operation },
		});
		expect(late.expiresLabel).toBe('Deadline passed');
		expect(ended).toMatchObject({ status: 'declined', decision: 'decline', expiresLabel: 'Ended' });
	});

	it('scales waiting expiry labels cleanly across exact minute, hour, day, and >90d boundaries', () => {
		const waiting = unprovenCallView(requestIds[2]);
		const deadlineMs = Date.parse(waiting.window.deadline);

		expect(mapWireRequestViewToApprovalRecord(waiting, deadlineMs - 5 * 60_000).expiresLabel).toBe(
			'Expires in 5m',
		);
		expect(
			mapWireRequestViewToApprovalRecord(waiting, deadlineMs - (60 * 60_000 - 1_000)).expiresLabel,
		).toBe('Expires in 59m');
		expect(mapWireRequestViewToApprovalRecord(waiting, deadlineMs - 3_600_000).expiresLabel).toBe(
			'Expires in 1h',
		);
		expect(
			mapWireRequestViewToApprovalRecord(waiting, deadlineMs - (24 * 3_600_000 - 1_000))
				.expiresLabel,
		).toBe('Expires in 23h');
		expect(mapWireRequestViewToApprovalRecord(waiting, deadlineMs - 86_400_000).expiresLabel).toBe(
			'Expires in 1d',
		);
		expect(
			mapWireRequestViewToApprovalRecord(waiting, deadlineMs - 90 * 86_400_000).expiresLabel,
		).toBe('Expires in 90d');
		expect(
			mapWireRequestViewToApprovalRecord(waiting, deadlineMs - (90 * 86_400_000 + 1_000))
				.expiresLabel,
		).toBe('Expires in >90d');
	});
});

describe('mapM2DecideAnswerToWireAnswer', () => {
	it('maps one-tap approval and unproven-call decisions, and refuses what central does not offer', () => {
		// Arrange
		const call = unprovenCallView(requestIds[2]);

		// Act and Assert
		expect(
			mapM2DecideAnswerToWireAnswer(
				{ kind: 'providerApproval', optionId: 1, effect: 'allow' },
				providerApprovalView,
			),
		).toStrictEqual({ kind: 'approval', optionId: 1 });
		expect(
			mapM2DecideAnswerToWireAnswer(
				{ kind: 'providerApproval', optionId: 9, effect: 'allow' },
				providerApprovalView,
			),
		).toBeNull();
		expect(
			mapM2DecideAnswerToWireAnswer(
				{ kind: 'providerApproval', optionId: 1, effect: 'allow' },
				call,
			),
		).toBeNull();
		expect(
			mapM2DecideAnswerToWireAnswer({ kind: 'unprovenCall', decision: 'allow' }, call),
		).toStrictEqual({ kind: 'unprovenCall', decision: 'allow' });
		expect(
			mapM2DecideAnswerToWireAnswer({ kind: 'unprovenCall', decision: 'decline' }, call),
		).toStrictEqual({ kind: 'unprovenCall', decision: 'decline' });
		expect(
			mapM2DecideAnswerToWireAnswer({ kind: 'unprovenCall', decision: 'abort' }, call),
		).toBeNull();
	});

	it('answers all five field kinds in central’s spelling and omits unanswered optional fields', () => {
		// Act
		const full = mapM2DecideAnswerToWireAnswer(
			{
				kind: 'providerQuestion',
				decision: 'submit',
				values: { '1': 'Ship it', '2': ' 3.50 ', '3': 'false', '4': '2', '5': '3,1' },
			},
			providerQuestionView,
		);
		const minimal = mapM2DecideAnswerToWireAnswer(
			{
				kind: 'providerQuestion',
				decision: 'submit',
				values: { '1': '  ', '2': '-4', '3': 'true', '4': '1' },
			},
			providerQuestionView,
		);

		// Assert
		expect(full).toStrictEqual({
			kind: 'question',
			answer: {
				kind: 'answered',
				fields: [
					{ fieldId: 1, value: { kind: 'text', value: 'Ship it' } },
					{ fieldId: 2, value: { kind: 'number', value: '3.50' } },
					{ fieldId: 3, value: { kind: 'boolean', value: false } },
					{ fieldId: 4, value: { kind: 'selectedOptions', selectedOptionIds: [2] } },
					{ fieldId: 5, value: { kind: 'selectedOptions', selectedOptionIds: [3, 1] } },
				],
			},
		});
		expect(minimal).toStrictEqual({
			kind: 'question',
			answer: {
				kind: 'answered',
				fields: [
					{ fieldId: 2, value: { kind: 'number', value: '-4' } },
					{ fieldId: 3, value: { kind: 'boolean', value: true } },
					{ fieldId: 4, value: { kind: 'selectedOptions', selectedOptionIds: [1] } },
				],
			},
		});
	});

	it.each<{ readonly name: string; readonly values: Readonly<Record<string, string>> }>([
		{ name: 'a missing required number', values: { '3': 'true', '4': '1' } },
		{ name: 'a number central cannot spell', values: { '2': '01', '3': 'true', '4': '1' } },
		{ name: 'a boolean that is not true or false', values: { '2': '1', '3': 'yes', '4': '1' } },
		{ name: 'an unoffered single choice', values: { '2': '1', '3': 'true', '4': '9' } },
		{
			name: 'a repeated multiple choice',
			values: { '2': '1', '3': 'true', '4': '1', '5': '1,1' },
		},
		{
			name: 'more choices than the maximum',
			values: { '2': '1', '3': 'true', '4': '1', '5': '1,2,3' },
		},
		{ name: 'an unoffered field', values: { '2': '1', '3': 'true', '4': '1', '9': 'x' } },
	])('refuses a question submission with $name', ({ values }) => {
		// Act and Assert
		expect(
			mapM2DecideAnswerToWireAnswer(
				{ kind: 'providerQuestion', decision: 'submit', values },
				providerQuestionView,
			),
		).toBeNull();
	});

	it('maps a question decline and refuses abort, which person decisions do not have', () => {
		// Act and Assert
		expect(
			mapM2DecideAnswerToWireAnswer(
				{ kind: 'providerQuestion', decision: 'decline' },
				providerQuestionView,
			),
		).toStrictEqual({ kind: 'question', answer: { kind: 'declined' } });
		expect(
			mapM2DecideAnswerToWireAnswer(
				{ kind: 'providerQuestion', decision: 'abort' },
				providerQuestionView,
			),
		).toBeNull();
		expect(
			mapM2DecideAnswerToWireAnswer(
				{ kind: 'providerQuestion', decision: 'decline' },
				providerApprovalView,
			),
		).toBeNull();
	});
});

describe('settlementOfDecision and settleApprovalRecord', () => {
	const approval = mapWireRequestViewToApprovalRecord(providerApprovalView, nowMs);
	const question = mapWireRequestViewToApprovalRecord(providerQuestionView, nowMs);
	const call = mapWireRequestViewToApprovalRecord(unprovenCallView(requestIds[2]), nowMs);
	const by = { kind: 'person', personId } as const;

	it('settles only on an answer central gave about the request itself', () => {
		// Act and Assert
		expect(
			settlementOfDecision({
				kind: 'savedDecision',
				decision: { by, answer: { kind: 'approval', optionId: 1 } },
			}),
		).toStrictEqual({ kind: 'saved', answer: { kind: 'approval', optionId: 1 } });
		expect(
			settlementOfDecision({ kind: 'alreadyDecided', by, at: '2026-11-23T12:15:00Z' }),
		).toStrictEqual({ kind: 'decided-elsewhere' });
		expect(settlementOfDecision({ kind: 'tooLate' })).toStrictEqual({ kind: 'ended' });
		expect(settlementOfDecision({ kind: 'notVisible' })).toStrictEqual({ kind: 'gone' });
		for (const open of [
			{ kind: 'operationConflict' },
			{ kind: 'unavailable' },
			{ kind: 'not-permitted' },
			{ kind: 'invalid', reason: { kind: 'invalidAnswer', reason: { kind: 'wrongKind' } } },
		] as const)
			expect(settlementOfDecision(open), open.kind).toBeNull();
	});

	it("records this person's saved answer as they gave it", () => {
		// Act and Assert
		expect(
			settleApprovalRecord(approval, {
				kind: 'saved',
				answer: { kind: 'approval', optionId: 3 },
			}),
		).toMatchObject({ status: 'aborted', chosenOptionId: 3, expiresLabel: 'Ended' });
		expect(
			settleApprovalRecord(approval, {
				kind: 'saved',
				answer: { kind: 'approval', optionId: 1 },
			}),
		).toMatchObject({ status: 'decided', chosenOptionId: 1 });
		const answered = settleApprovalRecord(question, {
			kind: 'saved',
			answer: { kind: 'question', answer: { kind: 'answered', fields: [] } },
		});
		expect(answered).toMatchObject({ status: 'decided' });
		expect(answered).not.toHaveProperty('answerWithheld');
		expect(
			settleApprovalRecord(question, {
				kind: 'saved',
				answer: { kind: 'question', answer: { kind: 'declined' } },
			}),
		).toMatchObject({ status: 'declined' });
		expect(
			settleApprovalRecord(call, {
				kind: 'saved',
				answer: { kind: 'unprovenCall', decision: 'decline' },
			}),
		).toMatchObject({ status: 'declined', decision: 'decline' });
	});

	it('records a decision made elsewhere as decided, naming no option and claiming no answer', () => {
		// Act
		const settled = [approval, question, call].map((record) =>
			settleApprovalRecord(record, { kind: 'decided-elsewhere' }),
		);

		// Assert
		for (const record of settled) {
			expect(record).toMatchObject({ status: 'decided', expiresLabel: 'Ended' });
			expect(record).not.toHaveProperty('chosenOptionId');
			expect(record).not.toHaveProperty('decision');
		}
		expect(settled[1]).toMatchObject({ kind: 'providerQuestion', answerWithheld: true });
	});

	it('marks a request that ended first as expired, and leaves one central already ended as it is', () => {
		// Arrange
		const timedOut = mapWireRequestViewToApprovalRecord(
			parseView({
				...unprovenCallView(requestIds[2]),
				state: {
					kind: 'ended',
					ending: { kind: 'timedOut' },
					endedAt: '2026-11-23T13:00:00Z',
					delivery: { kind: 'owed' },
				},
			}),
			nowMs,
		);

		// Act and Assert
		expect(settleApprovalRecord(call, { kind: 'ended' })).toMatchObject({
			status: 'expired',
			expiresLabel: 'Ended',
		});
		expect(
			settleApprovalRecord(timedOut, {
				kind: 'saved',
				answer: { kind: 'unprovenCall', decision: 'allow' },
			}),
		).toStrictEqual(timedOut);
	});
});
