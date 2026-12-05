// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import {
	approvalRequestRecordSchema,
	type ApprovalRequestRecord,
	type M2DecideCallRequest,
} from './approval-schema';
import { M2ApprovalsInboxView } from './m2-approvals-inbox-view';
import { isQuestionNumberSpelling } from './provider-question-card';

afterEach(() => {
	cleanup();
});

/** Records as Central's Release 1 views map to them: no workspace, origin or machine. */
function buildUnattributedRequests(): readonly ApprovalRequestRecord[] {
	return [
		{
			kind: 'providerApproval',
			requestId: 'live-apr-1',
			expiresLabel: 'Expires in 40m',
			status: 'waiting',
			offer: {
				title: 'Run the test suite',
				options: [
					{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
					{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
				],
			},
		},
		{
			kind: 'providerQuestion',
			requestId: 'live-qst-2',
			expiresLabel: 'Expires in 30m',
			status: 'waiting',
			offer: {
				prompt: 'Tune the release run',
				fields: [
					{ kind: 'number', fieldId: 1, label: 'Retry budget', required: true },
					{
						kind: 'multiChoice',
						fieldId: 2,
						label: 'Lanes',
						description: 'Lanes to run first.',
						required: true,
						options: [
							{ optionId: 1, label: 'Canary' },
							{ optionId: 2, label: 'Full' },
							{ optionId: 3, label: 'Soak' },
						],
						min: 1,
						max: 2,
					},
				],
			},
		},
		{
			kind: 'unprovenCall',
			requestId: 'live-unp-3',
			expiresLabel: 'Expires in 20m',
			status: 'waiting',
			offer: {
				operation: {
					kind: 'startSession',
					agentProgram: 'cursor',
					workingFolder: '/Users/dev/switchboard',
					mode: 'plan',
					workFolders: [],
				},
			},
		},
	];
}

function requireCard(container: HTMLElement, requestId: string): HTMLElement {
	const element = container.querySelector(`[data-sb-approval-card="${requestId}"]`);
	if (!(element instanceof HTMLElement)) throw new Error(`Expected approval card ${requestId}`);
	return element;
}

describe('Records without provenance (Central Release 1 views)', () => {
	it('parses complete provenance or none, and still refuses partial provenance', () => {
		// Arrange
		const [approval, , unproven] = buildUnattributedRequests();
		if (approval === undefined || unproven === undefined) throw new Error('Expected fixtures');

		// Act and Assert
		for (const record of buildUnattributedRequests())
			expect(approvalRequestRecordSchema.safeParse(record).success, record.requestId).toBe(true);
		expect(
			approvalRequestRecordSchema.safeParse({ ...approval, workspace: 'staging' }).success,
		).toBe(false);
		expect(approvalRequestRecordSchema.safeParse({ ...approval, machineId: null }).success).toBe(
			false,
		);
		expect(
			approvalRequestRecordSchema.safeParse({ ...approval, originKind: 'machine_session' }).success,
		).toBe(false);
		expect(
			approvalRequestRecordSchema.safeParse({
				...unproven,
				offer: {
					operation: {
						kind: 'startSession',
						agentProgram: 'claude',
						workingFolder: '/w',
						mode: '',
						workFolders: [],
					},
				},
			}).success,
		).toBe(false);
	});

	it('renders no origin badges or workspace filter, and shows the Router mode as given', () => {
		// Act
		const { container } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-live',
				organizationName: 'Live',
				requests: buildUnattributedRequests(),
				nextOperationId: () => 'op-live',
				onDecide: () => undefined,
			}),
		);

		// Assert
		expect(container.querySelectorAll('[data-sb-approval-card]')).toHaveLength(3);
		expect(container.querySelector('[data-sb-origin]')).toBeNull();
		expect(screen.queryByRole('group', { name: 'Filter by workspace' })).toBeNull();
		expect(container.textContent).not.toMatch(/\bundefined\b/u);
		expect(within(requireCard(container, 'live-unp-3')).getByText('plan')).toBeTruthy();
	});
});

describe('Number and multiple-choice question fields', () => {
	it('accepts only Central decimal spellings', () => {
		for (const spelling of ['0', '12', '-3', '4.50', '-0.5'])
			expect(isQuestionNumberSpelling(spelling)).toBe(true);
		for (const spelling of ['-0', '01', '1.', '.5', '1e3', '+1', '', 'NaN', '1'.repeat(41)])
			expect(isQuestionNumberSpelling(spelling), spelling).toBe(false);
	});

	it('holds Submit until the number is valid and the selection count is in range, then sends both', () => {
		// Arrange
		const recorded: M2DecideCallRequest[] = [];
		const { container } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-live',
				organizationName: 'Live',
				requests: buildUnattributedRequests(),
				nextOperationId: () => 'op-question',
				onDecide: (request: M2DecideCallRequest) => {
					recorded.push(request);
				},
			}),
		);
		const card = within(requireCard(container, 'live-qst-2'));
		const submit = card.getByRole('button', { name: 'Submit answer' });
		const lanes = within(card.getByRole('group', { name: 'Lanes' }));

		// Act: an invalid spelling, then a valid one.
		fireEvent.change(card.getByLabelText('Retry budget'), { target: { value: '01' } });
		expect(card.getByLabelText('Retry budget').getAttribute('aria-invalid')).toBe('true');
		fireEvent.change(card.getByLabelText('Retry budget'), { target: { value: '2.5' } });
		expect(submit.hasAttribute('disabled')).toBe(true);
		fireEvent.click(lanes.getByRole('button', { name: 'Canary' }));
		fireEvent.click(lanes.getByRole('button', { name: 'Soak' }));

		// Assert: the maximum is reached, so the third option cannot be added.
		expect(card.getByText('Choose 1 to 2')).toBeTruthy();
		expect(lanes.getByRole('button', { name: 'Full' }).hasAttribute('disabled')).toBe(true);
		expect(lanes.getByRole('button', { name: 'Soak' }).getAttribute('aria-pressed')).toBe('true');
		expect(submit.hasAttribute('disabled')).toBe(false);

		// Act: deselecting frees the maximum again; submit.
		fireEvent.click(lanes.getByRole('button', { name: 'Canary' }));
		expect(lanes.getByRole('button', { name: 'Full' }).hasAttribute('disabled')).toBe(false);
		fireEvent.click(submit);

		// Assert
		expect(recorded).toEqual([
			{
				organizationId: 'org-live',
				requestId: 'live-qst-2',
				operationId: 'op-question',
				answer: { kind: 'providerQuestion', decision: 'submit', values: { '1': '2.5', '2': '3' } },
			},
		]);
	});
});

describe('Decided requests whose answer the reader may not see', () => {
	function renderOne(record: ApprovalRequestRecord): HTMLElement {
		const { container } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-live',
				organizationName: 'Live',
				requests: [record],
				nextOperationId: () => 'op-decided',
				onDecide: () => undefined,
			}),
		);
		return requireCard(container, record.requestId);
	}

	it('labels an approval by its chosen option, and only "Decided" when no option is known', () => {
		// Arrange
		const [approval] = buildUnattributedRequests();
		if (approval?.kind !== 'providerApproval') throw new Error('Expected an approval fixture');

		// Act
		const withheld = renderOne({ ...approval, status: 'decided' });
		const allowed = renderOne({
			...approval,
			requestId: 'live-apr-allowed',
			status: 'decided',
			chosenOptionId: 1,
		});

		// Assert
		expect(within(withheld).getByText('Decided')).toBeTruthy();
		expect(within(withheld).queryByText('Allowed')).toBeNull();
		expect(within(allowed).getByText('Allowed')).toBeTruthy();
	});

	it('labels a question decided elsewhere "Decided", and only an answer it knows "Answered"', () => {
		// Arrange
		const [, question] = buildUnattributedRequests();
		if (question?.kind !== 'providerQuestion') throw new Error('Expected a question fixture');

		// Act
		const withheld = renderOne({ ...question, status: 'decided', answerWithheld: true });
		const answered = renderOne({ ...question, requestId: 'live-qst-answered', status: 'decided' });

		// Assert
		expect(within(withheld).getByText('Decided')).toBeTruthy();
		expect(within(withheld).queryByText('Answered')).toBeNull();
		expect(within(answered).getByText('Answered')).toBeTruthy();
	});
});

describe('Live inbox controls', () => {
	it('omits Abort when allowAbort is false and disables only the busy cards', () => {
		// Act
		const { container } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-live',
				organizationName: 'Live',
				requests: buildUnattributedRequests(),
				nextOperationId: () => 'op-busy',
				onDecide: () => undefined,
				allowAbort: false,
				busyRequestIds: new Set(['live-apr-1']),
			}),
		);

		// Assert
		expect(screen.queryByRole('button', { name: 'Abort' })).toBeNull();
		const unproven = within(requireCard(container, 'live-unp-3'));
		expect(unproven.getByRole('button', { name: 'Allow' }).hasAttribute('disabled')).toBe(false);
		expect(unproven.getByRole('button', { name: 'Decline' }).hasAttribute('disabled')).toBe(false);
		for (const button of requireCard(container, 'live-apr-1').querySelectorAll('button'))
			expect(button.disabled).toBe(true);
		expect(
			within(requireCard(container, 'live-qst-2'))
				.getByRole('button', { name: 'Decline' })
				.hasAttribute('disabled'),
		).toBe(false);
	});

	it('keeps Abort by default for the existing inbox', () => {
		// Act
		render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-live',
				organizationName: 'Live',
				requests: buildUnattributedRequests(),
				nextOperationId: () => 'op-default',
				onDecide: () => undefined,
			}),
		);

		// Assert: the question and the unproven call each offer Abort.
		expect(screen.getAllByRole('button', { name: 'Abort' })).toHaveLength(2);
	});
});
