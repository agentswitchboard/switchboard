// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LazyMarkdownText } from '../shared/lazy-markdown-text';
import { ProviderApprovalCard } from './approval-cards';
import {
	approvalRequestRecordSchema,
	isTerminalApprovalStatus,
	m2ApprovalProvenanceSchema,
	m2DecideCallRequestSchema,
	type ApprovalRequestRecord,
	type ApprovalRequestStatus,
	type M2DecideCallRequest,
} from './approval-schema';
import { buildApprovalWorkbenchItems } from './approvals-workbench-model';
import { MachineLoginApprovalCard } from './device-approval-cards';
import { M2ApprovalsInboxView } from './m2-approvals-inbox-view';
import type { SessionActionApprovalCardRecord } from './session-action-approval-schema';

afterEach(() => {
	cleanup();
});

const TERMINAL_STATUSES = [
	'decided',
	'denied',
	'declined',
	'aborted',
	'expired',
	'timedOut',
	'cancelled',
] as const satisfies readonly ApprovalRequestStatus[];

function buildFixtureRequests(): readonly ApprovalRequestRecord[] {
	return [
		{
			kind: 'providerApproval',
			requestId: 'apr-m2-01',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'machine_session',
			machineId: 'mac-studio-01',
			expiresLabel: 'Expires in 45m',
			status: 'waiting',
			offer: {
				title: 'Run database migration script',
				description: 'Applies staging schema update.',
				subject: 'pnpm --filter @agent-collaboration/sign-in-core build',
				options: [
					{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
					{
						id: 2,
						label: 'Always allow builds',
						effect: 'allow',
						lasts: { kind: 'keptUntilChanged', kept: 'agentRulesFile' },
					},
					{
						id: 3,
						label: 'Allow (adapter scope)',
						effect: 'allow',
						lasts: { kind: 'notVerified' },
					},
					{ id: 4, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
					{
						id: 5,
						label: 'Abort turn',
						effect: 'abort',
						lasts: { kind: 'thisTurn', kept: 'nowhere' },
					},
				],
			},
		},
		{
			kind: 'providerQuestion',
			requestId: 'qst-m2-02',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'switchboard_bot',
			machineId: null,
			expiresLabel: 'Expires in 25m',
			status: 'waiting',
			offer: {
				prompt: 'Configure release verification parameters',
				fields: [
					{
						kind: 'text',
						fieldId: 1,
						label: 'Release note',
						description: 'Recorded on the staging verification log.',
						required: true,
					},
					{
						kind: 'boolean',
						fieldId: 2,
						label: 'Notify channel',
						description: 'Posts a summary once verification completes.',
						required: true,
					},
					{
						kind: 'singleChoice',
						fieldId: 3,
						label: 'Target lane',
						description: 'Choose which staging lane runs first.',
						required: true,
						options: [
							{ optionId: 1, label: 'Canary' },
							{ optionId: 2, label: 'Full' },
						],
					},
				],
			},
		},
		{
			kind: 'providerApproval',
			requestId: 'apr-m2-03',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'machine_session',
			machineId: 'mac-studio-01',
			expiresLabel: 'Expires in 15m',
			status: 'waiting',
			offer: {
				title: 'Restart the staging worker',
				subject: 'pnpm --filter worker restart',
				options: [
					{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
					{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
				],
			},
		},
		{
			kind: 'providerApproval',
			requestId: 'apr-m2-04',
			workspaceId: 'ws-prod',
			workspace: 'production-ops',
			originKind: 'switchboard_bot',
			machineId: null,
			expiresLabel: 'Expires in 10m',
			status: 'waiting',
			offer: {
				title: 'Rotate the deploy key',
				subject: 'ses-01a22c99',
				options: [
					{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
					{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
				],
			},
		},
	];
}

describe('M2 approvals schemas and provenance rules (R12 / V12)', () => {
	it('accepts switchboard_bot with machineId: null and rejects machine_session with machineId: null or omitted originKind', () => {
		expect(
			m2ApprovalProvenanceSchema.safeParse({
				workspaceId: 'ws-staging',
				workspace: 'staging',
				originKind: 'switchboard_bot',
				machineId: null,
			}).success,
		).toBe(true);
		expect(
			m2ApprovalProvenanceSchema.safeParse({
				workspaceId: 'ws-staging',
				workspace: 'staging',
				originKind: 'switchboard_bot',
				machineId: 'mac-studio-01',
			}).success,
		).toBe(true);
		expect(
			m2ApprovalProvenanceSchema.safeParse({
				workspaceId: 'ws-staging',
				workspace: 'staging',
				originKind: 'machine_session',
				machineId: 'mac-studio-01',
			}).success,
		).toBe(true);
		expect(
			m2ApprovalProvenanceSchema.safeParse({
				workspaceId: 'ws-staging',
				workspace: 'staging',
				originKind: 'machine_session',
				machineId: null,
			}).success,
		).toBe(false);

		const fixtures = buildFixtureRequests();
		for (const fixture of fixtures) {
			expect(approvalRequestRecordSchema.safeParse(fixture).success).toBe(true);
		}

		// Direct approvalRequestRecordSchema negative assertions (F1):
		const baseRecord = fixtures[2];
		if (baseRecord === undefined) {
			throw new Error('Expected a third provider approval fixture');
		}
		const sessionId = '019a3dce-2000-7000-8000-0000000000e1';
		const request = approvalRequestRecordSchema.parse({
			kind: baseRecord.kind,
			requestId: baseRecord.requestId,
			expiresLabel: baseRecord.expiresLabel,
			status: baseRecord.status,
			offer: baseRecord.offer,
			sessionId,
		});
		expect(request.sessionId).toBe(sessionId);
		expect(approvalRequestRecordSchema.safeParse({ ...request, sessionId: '' }).success).toBe(
			false,
		);
		expect(buildApprovalWorkbenchItems({ requests: [request] })[0]).toMatchObject({
			requester: sessionId,
			sessionId,
			machineId: null,
			workspaces: [],
		});
		// (a) machine_session with machineId: null is REJECTED
		expect(
			approvalRequestRecordSchema.safeParse({
				...baseRecord,
				originKind: 'machine_session',
				machineId: null,
			}).success,
		).toBe(false);
		// (b) omitted originKind is REJECTED (no implicit default)
		const { originKind: _omitted, ...withoutOriginKind } = baseRecord;
		expect(approvalRequestRecordSchema.safeParse(withoutOriginKind).success).toBe(false);
	});

	it('classifies waiting vs all terminal statuses via isTerminalApprovalStatus', () => {
		expect(isTerminalApprovalStatus('waiting')).toBe(false);
		for (const status of TERMINAL_STATUSES) {
			expect(isTerminalApprovalStatus(status), status).toBe(true);
		}
	});

	it('validates all M2DecideCallRequest answer variants and rejects malformed payloads', () => {
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'apr-1',
				operationId: 'op-1',
				answer: { kind: 'providerApproval', optionId: 1, effect: 'allow' },
			}).success,
		).toBe(true);
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'qst-1',
				operationId: 'op-2',
				answer: { kind: 'providerQuestion', decision: 'submit', values: { '1': 'ready' } },
			}).success,
		).toBe(true);
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'qst-1',
				operationId: 'op-3',
				answer: { kind: 'providerQuestion', decision: 'abort' },
			}).success,
		).toBe(true);
		// D120 retired unproven calls: their answer is no decision at all.
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'unp-1',
				operationId: 'op-4',
				answer: { kind: 'unprovenCall', decision: 'decline' },
			}).success,
		).toBe(false);
		expect(
			approvalRequestRecordSchema.safeParse({
				kind: 'unprovenCall',
				requestId: 'unp-1',
				expiresLabel: 'Expires in 10m',
				status: 'waiting',
				offer: { operation: { kind: 'endSessionForGood', sessionId: 'ses-1' } },
			}).success,
		).toBe(false);

		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: '',
				requestId: 'apr-1',
				operationId: 'op-1',
				answer: { kind: 'providerApproval', optionId: 1, effect: 'allow' },
			}).success,
		).toBe(false);
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'apr-1',
				operationId: 'op-1',
				answer: { kind: 'providerApproval', optionId: 0, effect: 'allow' },
			}).success,
		).toBe(false);
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'qst-1',
				operationId: 'op-2',
				answer: { kind: 'providerQuestion', decision: 'submit' },
			}).success,
		).toBe(false);
	});

	it('strictly rejects unknown top-level keys and unknown answer keys in m2DecideCallRequestSchema', () => {
		// Unknown top-level key
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'apr-1',
				operationId: 'op-1',
				answer: { kind: 'providerApproval', optionId: 1, effect: 'allow' },
				extraTopLevelKey: 'unexpected',
			}).success,
		).toBe(false);

		// Unknown key inside providerApproval answer
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'apr-1',
				operationId: 'op-1',
				answer: { kind: 'providerApproval', optionId: 1, effect: 'allow', unexpected: true },
			}).success,
		).toBe(false);

		// Unknown key inside providerQuestion submit answer
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'qst-1',
				operationId: 'op-2',
				answer: {
					kind: 'providerQuestion',
					decision: 'submit',
					values: { '1': 'ready' },
					unexpected: 'extra',
				},
			}).success,
		).toBe(false);

		// Unknown key inside providerQuestion decline / abort answers
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'qst-1',
				operationId: 'op-3',
				answer: {
					kind: 'providerQuestion',
					decision: 'decline',
					values: { '1': 'must-not-be-allowed' },
				},
			}).success,
		).toBe(false);
		expect(
			m2DecideCallRequestSchema.safeParse({
				organizationId: 'org-1',
				requestId: 'qst-1',
				operationId: 'op-4',
				answer: { kind: 'providerQuestion', decision: 'abort', extra: 1 },
			}).success,
		).toBe(false);
	});
});

function requireCard(container: HTMLElement, requestId: string): HTMLElement {
	const element = container.querySelector(`[data-sb-approval-card="${requestId}"]`);
	if (!(element instanceof HTMLElement)) {
		throw new Error(`Expected approval card ${requestId} to be rendered`);
	}
	return element;
}

/**
 * Presses `buttonName` on the waiting card, settles the request as `settled`, and returns the
 * button showing its confirmation (inside the pre-collapse window), then unmounts.
 */
function confirmedButtonAfterSettling(
	waiting: ApprovalRequestRecord,
	buttonName: string,
	settled: ApprovalRequestRecord,
): { readonly text: string | null; readonly classes: readonly string[] } {
	const props = {
		organizationId: 'org-test',
		organizationName: 'Test',
		defaultFilterStatus: 'all' as const,
		nextOperationId: () => 'op-confirmed',
		onDecide: vi.fn(),
	};
	const { container, rerender, unmount } = render(
		createElement(M2ApprovalsInboxView, { ...props, requests: [waiting] }),
	);
	const card = requireCard(container, waiting.requestId);
	fireEvent.click(within(card).getByRole('button', { name: buttonName }));
	rerender(createElement(M2ApprovalsInboxView, { ...props, requests: [settled] }));
	const confirmed = card.querySelector('[data-confirm-state="confirmed"]');
	if (!(confirmed instanceof HTMLElement)) {
		throw new Error(`Expected ${buttonName} to show its confirmation`);
	}
	const result = { text: confirmed.textContent, classes: [...confirmed.classList] };
	unmount();
	return result;
}

it('keeps a cold Markdown view mounted when its text changes after loading', async () => {
	const { container, rerender } = render(
		createElement(LazyMarkdownText, { markdown: '**First**' }),
	);
	expect(container.textContent).toBe('**First**');
	await screen.findByText('First', { selector: 'strong' }, { timeout: 5_000 });
	const view = container.querySelector('[data-slot="markdown-view"]');
	expect(view).not.toBeNull();
	rerender(createElement(LazyMarkdownText, { markdown: '**Updated**' }));
	expect(container.querySelector('[data-slot="markdown-view"]')).toBe(view);
	expect(view?.querySelector('strong')?.textContent).toBe('Updated');
});

it('shows an expanded decision once and retains detail, expiry and pane outcomes', (): void => {
	const [fixture] = buildFixtureRequests();
	if (fixture?.kind !== 'providerApproval') throw new Error('Expected a provider approval');
	const request: typeof fixture = { ...fixture, status: 'decided', chosenOptionId: 1 };
	const props = { request, onSelectOption: vi.fn(), keepDecidedExpanded: true };
	const { rerender } = render(createElement(ProviderApprovalCard, props));
	expect(screen.getAllByText('Allowed')).toHaveLength(1);
	expect(screen.queryByRole('status')).toBeNull();
	rerender(createElement(ProviderApprovalCard, { ...props, outcomeDetail: 'Approved by Avery' }));
	expect(screen.getByRole('status').textContent).toBe('Approved by Avery');
	rerender(
		createElement(ProviderApprovalCard, { ...props, request: { ...fixture, status: 'expired' } }),
	);
	expect(screen.getByRole('status').textContent).toBe('Expired · no decision');
	rerender(
		createElement(ProviderApprovalCard, { ...props, surface: 'pane', keepDecidedExpanded: false }),
	);
	expect(screen.getByRole('status').textContent).toBe('Allowed');
});

it('renders safe Markdown for approval descriptions, question fields and full access notes', async () => {
	const [approval, question] = buildFixtureRequests();
	if (approval?.kind !== 'providerApproval' || question?.kind !== 'providerQuestion')
		throw new Error('Missing request fixtures');
	const markdown = [
		'# Proposed action',
		'## Details',
		'### Scope',
		'#### Note',
		'##### Context',
		'###### Extra detail',
		'**Review** `changes`',
		'- [Release runbook](https://example.invalid/runbook)\n- [Checklist](https://example.invalid/checklist)',
		'- [x] Done\n- [ ] Pending',
		'> Read carefully',
		'[Audit notes][r]',
		'[r]: https://evil.example/phish',
		'![Remote image](https://example.invalid/pixel)',
		'[Unsafe](javascript:alert(1))',
		'<script>alert(1)</script>',
	].join('\n\n');
	const { container } = render(
		createElement(M2ApprovalsInboxView, {
			organizationId: 'org-test',
			organizationName: 'Test',
			nextOperationId: () => 'op-fixed',
			onDecide: vi.fn(),
			requests: [
				{ ...approval, offer: { ...approval.offer, description: markdown } },
				{
					...question,
					offer: {
						...question.offer,
						fields: question.offer.fields.map((field) => ({ ...field, description: markdown })),
					},
				},
			],
			sessionActions: {
				requests: [
					{
						kind: 'sessionAction',
						requestId: 'access',
						workspace: 'staging',
						workspaceId: 'ws-staging',
						machineLabel: 'Build Mac',
						status: 'waiting',
						expiresLabel: 'Expires in 5m',
						decidedAt: null,
						consumedAt: null,
						subject: {
							kind: 'sessionFullAccess',
							target: {
								kind: 'createSession',
								endpointId: 'fixture',
								operationId: 'op-fixture',
								mode: 'fullAccess',
							},
							requestedBySessionId: null,
							note: markdown,
						},
					},
				],
				busyRequestIds: new Set<string>(),
				onDecide: vi.fn(),
			},
		}),
	);
	expect(container.textContent).toContain('Review');
	const views = await screen.findAllByText('Review', { selector: 'strong' }, { timeout: 5_000 });
	expect(views).toHaveLength(5);
	for (const [id, count] of [
		[approval.requestId, 1],
		[question.requestId, 3],
		['access', 1],
	] as const) {
		const card = requireCard(container, id);
		const rendered = card.querySelectorAll('[data-slot="markdown-view"]');
		expect(rendered).toHaveLength(count);
		for (const view of rendered) {
			expect(view.querySelector('strong')?.textContent).toBe('Review');
			expect(view.querySelector('code')?.textContent).toBe('changes');
			expect([...view.querySelectorAll('ul li')].map((item) => item.textContent?.trim())).toEqual([
				'Release runbook',
				'Checklist',
				'[x] Done',
				'[ ] Pending',
			]);
			expect(view.querySelector('blockquote')?.textContent?.trim()).toBe('Read carefully');
			const triggers = view.querySelectorAll('button[data-slot="approval-link-trigger"]');
			expect(Array.from(triggers, (trigger) => trigger.textContent)).toEqual([
				'Release runbook',
				'Checklist',
				'Audit notes',
			]);
			expect(view.textContent).not.toContain('https://');
			expect(view.querySelector('input, .lucide-check, .task-list-item svg')).toBeNull();
			expect(
				Array.from(
					view.querySelectorAll('[data-slot="approval-task-marker"]'),
					(marker) => marker.textContent,
				),
			).toEqual(['[x]', '[ ]']);
			expect(Array.from(view.querySelectorAll('p'), (paragraph) => paragraph.textContent)).toEqual(
				expect.arrayContaining(['Context', 'Extra detail']),
			);
			expect(view.textContent).toContain('Remote image');
			expect(
				[...view.querySelectorAll('span')].some(
					(item) => item.textContent === 'Unsafe' && !item.closest('button'),
				),
			).toBe(true);
			expect(view.textContent).not.toContain('javascript:');
			expect(view.querySelector('a, h1, h2, h3, h4, h5, h6, img')).toBeNull();
			expect(view.querySelector('p')?.textContent).toBe('Proposed action');
			expect(view.textContent).toContain('<script>alert(1)</script>');
			expect(view.querySelector('script')).toBeNull();
		}
	}
	const card = within(requireCard(container, approval.requestId));
	expect(document.querySelector('[data-slot="approval-link-popover"]')).toBeNull();
	fireEvent.click(card.getByRole('button', { name: 'Release runbook' }));
	const preview = await screen.findByRole('dialog', { name: 'Release runbook' });
	expect(preview.dataset.slot).toBe('approval-link-popover');
	expect(preview.querySelector('[data-slot="approval-link-host"]')?.textContent).toBe(
		'example.invalid',
	);
	expect(preview.querySelector('[data-slot="approval-link-url"]')?.textContent).toBe(
		'https://example.invalid/runbook',
	);
	const open = within(preview).getByRole('link', { name: 'Open link' });
	expect(open.matches('a[data-slot="approval-link-open"]')).toBe(true);
	expect(open.getAttribute('href')).toBe('https://example.invalid/runbook');
	expect(open.getAttribute('target')).toBe('_blank');
	expect(open.getAttribute('rel')).toBe('noopener noreferrer');
	fireEvent.click(within(preview).getByRole('button', { name: 'Close link preview' }));
	fireEvent.click(card.getByRole('button', { name: 'Audit notes' }));
	const reference = await screen.findByRole('dialog', { name: 'Audit notes' });
	expect(reference.querySelector('[data-slot="approval-link-url"]')?.textContent).toBe(
		'https://evil.example/phish',
	);
});

describe('M2ApprovalsInboxView rendering, one-tap decisions, and terminal locking', () => {
	it('renders both request kinds, numbered options/fields, descriptions, warning badges, and bot provenance without null text', () => {
		const { container } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-staging',
				organizationName: 'staging',
				requests: buildFixtureRequests(),
				nextOperationId: () => 'op-fixed',
				onDecide: vi.fn(),
			}),
		);

		expect(container.querySelector('[data-sb-view="m2-approvals-inbox"]')).not.toBeNull();
		expect(screen.getByRole('tab', { name: 'Waiting (4)', selected: true })).toBeTruthy();

		// Provider approval: keyboard shortcuts via aria-keyshortcuts (no raw #N prefixes) + Persistent & Not verified badges
		const approvalCard = requireCard(container, 'apr-m2-01');
		expect(
			within(approvalCard)
				.getByRole('button', { name: 'Allow once' })
				.getAttribute('aria-keyshortcuts'),
		).toBe('1');
		expect(
			within(approvalCard)
				.getByRole('button', { name: 'Decline' })
				.getAttribute('aria-keyshortcuts'),
		).toBe('4');
		expect(
			within(approvalCard)
				.getByRole('button', { name: 'Abort turn' })
				.getAttribute('aria-keyshortcuts'),
		).toBe('5');
		expect(within(approvalCard).queryByText('#1')).toBeNull();
		expect(within(approvalCard).getByText('Persistent')).toBeTruthy();
		expect(within(approvalCard).getByText('Not verified')).toBeTruthy();
		expect(within(approvalCard).getByText('Kept until changed · Rules file')).toBeTruthy();
		expect(within(approvalCard).getByText('Duration unverified by adapter')).toBeTruthy();

		// Provider question from switchboard_bot (machineId: null)
		const questionCard = requireCard(container, 'qst-m2-02');
		const qScope = within(questionCard);
		expect(qScope.getByText('Switchboard bot')).toBeTruthy();
		expect(questionCard.querySelector('.lucide-cpu')).toBeNull();
		expect(questionCard.textContent).not.toMatch(/\bnull\b/u);
		expect(qScope.getByText('Recorded on the staging verification log.')).toBeTruthy();
		expect(qScope.getByText('Posts a summary once verification completes.')).toBeTruthy();
		expect(qScope.getByText('Choose which staging lane runs first.')).toBeTruthy();

		// Clean question labels without raw #1/#2/#3 prefixes; singleChoice buttons carry aria-keyshortcuts
		expect(qScope.queryByText('#1')).toBeNull();
		expect(qScope.queryByText('#2')).toBeNull();
		expect(qScope.queryByText('#3')).toBeNull();
		expect(qScope.getByText('Release note')).toBeTruthy();
		expect(qScope.getByText('Notify channel')).toBeTruthy();
		expect(qScope.getByText('Target lane')).toBeTruthy();

		const targetLaneGroup = qScope.getByRole('group', { name: 'Target lane' });
		const canaryButton = within(targetLaneGroup).getByRole('button', { name: 'Canary' });
		const fullButton = within(targetLaneGroup).getByRole('button', { name: 'Full' });
		expect(canaryButton.getAttribute('aria-keyshortcuts')).toBe('1');
		expect(fullButton.getAttribute('aria-keyshortcuts')).toBe('2');

		// Allow/Decline provider approvals from a machine session and from the bot
		const workerCard = requireCard(container, 'apr-m2-03');
		expect(within(workerCard).getByText('Restart the staging worker')).toBeTruthy();
		expect(within(workerCard).getByText('pnpm --filter worker restart')).toBeTruthy();
		expect(workerCard.getAttribute('data-sb-approval-kind')).toBe('providerApproval');

		const botCard = requireCard(container, 'apr-m2-04');
		expect(within(botCard).getByText('Rotate the deploy key')).toBeTruthy();
		expect(within(botCard).getByText('ses-01a22c99')).toBeTruthy();
		expect(within(botCard).getByText('Switchboard bot')).toBeTruthy();
		expect(botCard.textContent).not.toMatch(/\bnull\b/u);
		expect(botCard.querySelectorAll('[data-sb-origin]')).toHaveLength(1);
		expect(botCard.querySelector('[data-sb-origin]')?.getAttribute('data-sb-origin')).toBe(
			'switchboard_bot',
		);
		expect(botCard.querySelector('[data-sb-machine-id]')).toBeNull();
		expect(container.querySelector('[data-sb-approval-kind="unprovenCall"]')).toBeNull();
	});

	it('keeps the entire command and exposes the full machine ID behind its short label', (): void => {
		const [fixture] = buildFixtureRequests();
		if (fixture?.kind !== 'providerApproval' || fixture.originKind !== 'machine_session')
			throw new Error('Expected a machine-session provider approval');
		const machineId = '019a3dce-2000-7000-8000-0000000000a1';
		const subject = `deploy --target=${'abc'.repeat(140)}\n  verify --env staging`;
		const { container } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-test',
				organizationName: 'Example',
				requests: [{ ...fixture, machineId, offer: { ...fixture.offer, subject } }],
				nextOperationId: (): string => 'op-command',
				onDecide: vi.fn(),
			}),
		);
		const card = requireCard(container, fixture.requestId);
		const command = card.querySelector('pre[data-sb-approval-command]');
		expect(command?.previousElementSibling?.textContent).toBe('Target');
		expect(command?.textContent).toBe(subject);
		expect(command?.classList.contains('truncate')).toBe(false);
		const badge = card.querySelector(`[data-sb-machine-id="${machineId}"]`);
		expect(badge?.textContent).toBe('…000000a1');
		expect(badge?.getAttribute('title')).toBe(machineId);
	});

	it('colors a tool approval by Option A: green tint to allow, green outline to allow for a while, red outline to decline, a tinted red stop to abort', () => {
		const [fixture] = buildFixtureRequests();
		if (fixture?.kind !== 'providerApproval') throw new Error('Expected a provider approval');
		const request: ApprovalRequestRecord = {
			...fixture,
			offer: {
				...fixture.offer,
				options: [
					...fixture.offer.options,
					{
						id: 6,
						label: 'Allow for 10 min',
						effect: 'allow',
						lasts: { kind: 'forDuration', durationMinutes: 10, kept: 'agentMemory' },
					},
				],
			},
		};
		const { container } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-staging',
				organizationName: 'staging',
				requests: [request],
				nextOperationId: () => 'op-colors',
				onDecide: vi.fn(),
			}),
		);
		const toolScope = within(requireCard(container, 'apr-m2-01'));
		const classesOf = (name: string | RegExp): readonly string[] => [
			...toolScope.getByRole('button', { name }).classList,
		];
		expect(classesOf('Allow once')).toContain('bg-positive-tint');
		// Its lifetime badge may add to the accessible name, so match the label's start.
		expect(classesOf(/^Allow for 10 min/u)).toEqual(
			expect.arrayContaining(['bg-transparent', 'border-positive-border', 'text-positive']),
		);
		expect(classesOf('Decline')).toEqual(
			expect.arrayContaining(['bg-transparent', 'border-destructive-border', 'text-destructive']),
		);
		expect(classesOf('Decline')).not.toContain('bg-destructive-tint');
		expect(classesOf('Abort turn')).toEqual(
			expect.arrayContaining([
				'bg-destructive-tint',
				'border-destructive-border',
				'text-destructive',
			]),
		);
		// The stop is a filled square, not the old octagon.
		const abortIcon = toolScope.getByRole('button', { name: 'Abort turn' }).querySelector('svg');
		expect(abortIcon?.getAttribute('class')?.split(/\s+/u)).toEqual(
			expect.arrayContaining(['lucide-square', 'fill-current']),
		);
		cleanup();

		render(
			createElement(MachineLoginApprovalCard, {
				userCode: 'ABCD-EFGH',
				machineLabel: 'mac-studio-01',
				status: 'waiting',
				workspaces: [],
				onApprove: vi.fn(),
				onDeny: vi.fn(),
			}),
		);
		const approveLogin = screen.getByRole('button', { name: 'Approve login' });
		const deny = screen.getByRole('button', { name: 'Deny' });
		expect(approveLogin.classList.contains('bg-positive-tint')).toBe(true);
		expect([...deny.classList]).toEqual(
			expect.arrayContaining(['bg-transparent', 'border-destructive-border', 'text-destructive']),
		);
		expect(deny.classList.contains('bg-destructive-tint')).toBe(false);
	});

	it('settles a confirmed Decline and a confirmed Abort in tinted red on tool approvals and questions', () => {
		const [toolRequest, questionRequest] = buildFixtureRequests();
		if (toolRequest?.kind !== 'providerApproval' || questionRequest?.kind !== 'providerQuestion') {
			throw new Error('Expected a waiting tool approval and question');
		}

		const toolDeclined = confirmedButtonAfterSettling(toolRequest, 'Decline', {
			...toolRequest,
			status: 'declined',
			chosenOptionId: 4,
			expiresLabel: 'Ended',
		});
		expect(toolDeclined.text).toBe('Declined');
		expect(toolDeclined.classes).toContain('bg-destructive-tint');
		expect(toolDeclined.classes).not.toContain('bg-transparent');

		const toolAborted = confirmedButtonAfterSettling(toolRequest, 'Abort turn', {
			...toolRequest,
			status: 'aborted',
			chosenOptionId: 5,
			expiresLabel: 'Ended',
		});
		expect(toolAborted.text).toBe('Aborted');
		expect(toolAborted.classes).toContain('bg-destructive-tint');

		const questionDeclined = confirmedButtonAfterSettling(questionRequest, 'Decline', {
			...questionRequest,
			status: 'declined',
			expiresLabel: 'Ended',
		});
		expect(questionDeclined.text).toBe('Declined');
		expect(questionDeclined.classes).toContain('bg-destructive-tint');
		expect(questionDeclined.classes).not.toContain('bg-transparent');

		const questionAborted = confirmedButtonAfterSettling(questionRequest, 'Abort', {
			...questionRequest,
			status: 'aborted',
			expiresLabel: 'Ended',
		});
		expect(questionAborted.text).toBe('Aborted');
		expect(questionAborted.classes).toContain('bg-destructive-tint');
	});

	it('settles a confirmed machine login Deny in tinted red', () => {
		const props = {
			userCode: 'ABCD-EFGH',
			machineLabel: 'mac-studio-01',
			workspaces: [],
			onApprove: vi.fn(),
			onDeny: vi.fn(),
		};
		const { rerender } = render(
			createElement(MachineLoginApprovalCard, { ...props, status: 'waiting' }),
		);
		fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
		rerender(createElement(MachineLoginApprovalCard, { ...props, status: 'denied' }));
		const confirmed = document.querySelector('[data-confirm-state="confirmed"]');
		expect(confirmed?.textContent).toBe('Denied');
		expect(confirmed?.classList.contains('bg-destructive-tint')).toBe(true);
		expect(confirmed?.classList.contains('bg-transparent')).toBe(false);
	});

	it('emits a single data-sb-origin and data-sb-machine-id when a switchboard_bot also names a machine', () => {
		const botWithMachine: ApprovalRequestRecord = {
			kind: 'providerApproval',
			requestId: 'apr-m2-bot-mac',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'switchboard_bot',
			machineId: 'mac-studio-01',
			expiresLabel: 'Expires in 10m',
			status: 'waiting',
			offer: {
				title: 'Rotate the bot key',
				options: [{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } }],
			},
		};
		const { container } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-staging',
				organizationName: 'staging',
				requests: [botWithMachine],
				nextOperationId: () => 'op-bot',
				onDecide: vi.fn(),
			}),
		);
		const card = requireCard(container, 'apr-m2-bot-mac');
		const originNodes = card.querySelectorAll('[data-sb-origin]');
		expect(originNodes).toHaveLength(1);
		expect(originNodes[0]?.getAttribute('data-sb-origin')).toBe('switchboard_bot');
		expect(card.querySelector('[data-sb-machine-id]')?.getAttribute('data-sb-machine-id')).toBe(
			'mac-studio-01',
		);
	});

	it('dispatches exact validated M2DecideCallRequest payloads with zero 2FA step-up dialog', () => {
		const recorded: M2DecideCallRequest[] = [];
		let opCounter = 0;

		const { container } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-staging',
				organizationName: 'staging',
				requests: buildFixtureRequests(),
				nextOperationId: () => {
					opCounter += 1;
					return `op-00${String(opCounter)}`;
				},
				onDecide: (payload) => {
					recorded.push(payload);
				},
			}),
		);

		// 1. Tap primary allow on providerApproval
		const approvalCard = requireCard(container, 'apr-m2-01');
		fireEvent.click(within(approvalCard).getByRole('button', { name: 'Allow once' }));

		// 2. Fill numbered fields + submit providerQuestion
		const questionCard = requireCard(container, 'qst-m2-02');
		const qScope = within(questionCard);
		fireEvent.change(qScope.getByLabelText('Release note'), {
			target: { value: 'DEL-UI-4 green' },
		});
		fireEvent.click(
			within(qScope.getByRole('group', { name: 'Notify channel' })).getByRole('button', {
				name: 'Yes',
			}),
		);
		fireEvent.click(
			within(qScope.getByRole('group', { name: 'Target lane' })).getByRole('button', {
				name: 'Canary',
			}),
		);
		fireEvent.click(qScope.getByRole('button', { name: 'Submit answer' }));

		// 3. Tap Abort on providerQuestion as well
		fireEvent.click(qScope.getByRole('button', { name: 'Abort' }));

		// 4. Tap Decline on the Allow/Decline provider approval
		const workerCard = requireCard(container, 'apr-m2-03');
		fireEvent.click(within(workerCard).getByRole('button', { name: 'Decline' }));

		// Zero 2FA step-up dialog rendered
		expect(container.querySelector('[data-sb-view="step-up-confirmation"]')).toBeNull();
		expect(container.querySelector('#step-up')).toBeNull();
		expect(screen.queryByText(/Confirm with passkey/i)).toBeNull();

		expect(recorded).toEqual([
			{
				organizationId: 'org-staging',
				requestId: 'apr-m2-01',
				operationId: 'op-001',
				answer: { kind: 'providerApproval', optionId: 1, effect: 'allow' },
			},
			{
				organizationId: 'org-staging',
				requestId: 'qst-m2-02',
				operationId: 'op-002',
				answer: {
					kind: 'providerQuestion',
					decision: 'submit',
					values: { '1': 'DEL-UI-4 green', '2': 'true', '3': '1' },
				},
			},
			{
				organizationId: 'org-staging',
				requestId: 'qst-m2-02',
				operationId: 'op-003',
				answer: { kind: 'providerQuestion', decision: 'abort' },
			},
			{
				organizationId: 'org-staging',
				requestId: 'apr-m2-03',
				operationId: 'op-004',
				answer: { kind: 'providerApproval', optionId: 2, effect: 'decline' },
			},
		]);
	});

	it.each(TERMINAL_STATUSES)(
		'shows read-only details without decision actions when status is %s',
		(terminalStatus) => {
			const onDecide = vi.fn();
			const terminalRequests = buildFixtureRequests()
				.slice(0, 3)
				.map((record) => ({
					...record,
					status: terminalStatus,
				}));

			const { container } = render(
				createElement(M2ApprovalsInboxView, {
					organizationId: 'org-staging',
					organizationName: 'staging',
					requests: terminalRequests,
					nextOperationId: () => 'op-unused',
					onDecide,
				}),
			);

			expect(screen.getByRole('tab', { name: 'Waiting (0)', selected: true })).toBeTruthy();
			expect(container.querySelectorAll('[data-sb-approval-card]')).toHaveLength(0);
			fireEvent.click(screen.getByRole('tab', { name: 'Decided (3)' }));

			for (const record of terminalRequests) {
				const card = requireCard(container, record.requestId);
				const scope = within(card);
				const details = scope.getByRole('button', { name: /Details/u });
				expect(details.getAttribute('aria-expanded')).toBe('false');
				fireEvent.click(details);
				expect(scope.getByText(/Decision receipt/u)).toBeTruthy();
				expect(scope.queryByText(/Expires in/u)).toBeNull();
				for (const action of [
					'Allow',
					'Allow once',
					'Decline',
					'Submit answer',
					'Abort',
					'Abort turn',
					'More allow scopes',
				]) {
					expect(scope.queryByRole('button', { name: action })).toBeNull();
				}
				for (const button of scope
					.getAllByRole('button')
					.filter((control) => control !== details)) {
					expect(button.closest('button')?.disabled, `${record.kind}:${terminalStatus}`).toBe(true);
					fireEvent.click(button);
				}
				const inputs = card.querySelectorAll('input');
				for (const input of inputs) {
					expect(input.disabled, `${record.kind}:${terminalStatus}`).toBe(true);
				}
			}

			expect(onDecide).not.toHaveBeenCalled();
		},
	);

	it('filters by status and workspace and displays empty state cleanly', () => {
		const fixtures = buildFixtureRequests();
		const lastFixture = fixtures[3];
		if (lastFixture === undefined) {
			throw new Error('Expected 4 fixture requests');
		}
		const requests: readonly ApprovalRequestRecord[] = [
			...fixtures.slice(0, 2),
			{
				...lastFixture,
				status: 'expired',
			},
		];

		const { container, rerender } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-staging',
				organizationName: 'staging',
				requests,
				nextOperationId: () => 'op-filter',
				onDecide: vi.fn(),
			}),
		);

		expect(screen.getByRole('tab', { name: 'Waiting (2)', selected: true })).toBeTruthy();
		expect(container.querySelectorAll('[data-sb-approval-card]')).toHaveLength(2);
		expect(container.querySelector('select')).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Filter by workspace' }));
		fireEvent.click(screen.getByRole('button', { name: 'production-ops (1)' }));
		expect(screen.getByText('No matching approvals')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
		expect(screen.getByRole('tab', { name: 'All (3)', selected: true })).toBeTruthy();
		expect(container.querySelectorAll('[data-sb-approval-card]')).toHaveLength(3);

		rerender(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-staging',
				organizationName: 'staging',
				requests: [],
				nextOperationId: () => 'op-empty',
				onDecide: vi.fn(),
			}),
		);
		expect(screen.getByText('No pending approvals')).toBeTruthy();
	});

	it('searches counted workspaces, closes on selection, and clears the chip below the toolbar', () => {
		const fixtures = buildFixtureRequests();
		const [request] = fixtures;
		if (request?.originKind === undefined) throw new Error('Expected a workspace fixture');
		const otherWorkspaces = ['East', 'West', 'North'].map((workspace) => ({
			...request,
			requestId: `apr-${workspace}`,
			workspace,
			workspaceId: `ws-${workspace}`,
		}));
		const sessionAdmission: SessionActionApprovalCardRecord = {
			kind: 'sessionAction',
			requestId: 'session-staging',
			workspace: 'staging',
			workspaceId: 'ws-staging',
			machineLabel: 'Build Mac',
			status: 'waiting',
			subject: { kind: 'sessionAdmission', harness: 'codex', agentSessionId: 'chat-test' },
			expiresLabel: 'Expires in 5m',
			decidedAt: null,
			consumedAt: null,
		};
		const sessionFullAccess: SessionActionApprovalCardRecord = {
			...sessionAdmission,
			requestId: 'session-review',
			workspace: 'review-lab',
			workspaceId: 'ws-review',
			subject: {
				kind: 'sessionFullAccess',
				target: {
					kind: 'createSession',
					endpointId: 'fixture',
					operationId: 'op-fixture',
					mode: 'fullAccess',
				},
				requestedBySessionId: null,
				note: null,
			},
		};
		const { container } = render(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-test',
				organizationName: 'Test',
				requests: [...fixtures, ...otherWorkspaces],
				sessionActions: {
					requests: [sessionAdmission, sessionFullAccess],
					busyRequestIds: new Set<string>(),
					onDecide: vi.fn(),
				},
				nextOperationId: () => 'op-test',
				onDecide: vi.fn(),
			}),
		);
		const trigger = screen.getByRole('button', { name: 'Filter by workspace' });
		expect(container.querySelector('[data-slot="filter-bar-chips"]')).toBeNull();
		fireEvent.click(trigger);
		const picker = within(screen.getByRole('dialog', { name: 'Filter by workspace' }));
		expect(picker.getByRole('button', { name: 'All workspaces (9)', pressed: true })).toBeTruthy();
		expect(picker.getByRole('button', { name: 'review-lab (1)' })).toBeTruthy();
		fireEvent.change(picker.getByRole('searchbox', { name: 'Filter workspaces…' }), {
			target: { value: 'STAG' },
		});
		expect(picker.getAllByRole('button')).toHaveLength(1);
		fireEvent.click(picker.getByRole('button', { name: 'staging (4)' }));
		expect(trigger.getAttribute('aria-expanded')).toBe('false');
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(container.querySelectorAll('[data-sb-approval-card]')).toHaveLength(4);
		expect(requireCard(container, sessionAdmission.requestId).dataset.sbApprovalKind).toBe(
			'sessionAdmission',
		);
		const clear = screen.getByRole('button', { name: 'Clear Workspace filter' });
		const toolbar = screen.getByRole('tablist', { name: 'Filter by status' }).parentElement;
		const chipRow = clear.closest('[data-slot="filter-bar-chips"]');
		expect(chipRow).not.toBeNull();
		expect(toolbar?.classList.contains('border-b')).toBe(true);
		expect(toolbar?.nextElementSibling).toBe(chipRow);
		expect(clear.closest('[data-slot="filter-chip"]')?.textContent).toBe('Workspace:staging');
		fireEvent.click(trigger);
		expect(screen.getByRole('button', { name: 'staging (4)', pressed: true })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'staging (4)' }));
		fireEvent.click(clear);
		expect(screen.queryByRole('button', { name: 'Clear Workspace filter' })).toBeNull();
		expect(container.querySelector('[data-slot="filter-bar-chips"]')).toBeNull();
		expect(document.activeElement).toBe(trigger);
		expect(container.querySelectorAll('[data-sb-approval-card]')).toHaveLength(9);
		const sessionCard = requireCard(container, sessionFullAccess.requestId);
		fireEvent.click(
			within(sessionCard).getByRole('button', { name: 'Filter by workspace: review-lab' }),
		);
		expect([...container.querySelectorAll('[data-sb-approval-card]')]).toEqual([sessionCard]);
		const clearSessionFilter = screen.getByRole('button', { name: 'Clear Workspace filter' });
		expect(clearSessionFilter.closest('[data-slot="filter-chip"]')?.textContent).toBe(
			'Workspace:review-lab',
		);
		fireEvent.click(clearSessionFilter);
		fireEvent.click(
			within(requireCard(container, 'apr-m2-04')).getByRole('button', {
				name: 'Filter by workspace: production-ops',
			}),
		);
		expect(container.querySelectorAll('[data-sb-approval-card]')).toHaveLength(1);
		expect(
			screen
				.getByRole('button', { name: 'Clear Workspace filter' })
				.closest('[data-slot="filter-chip"]')?.textContent,
		).toBe('Workspace:production-ops');
	});

	it.each([
		{ label: 'default motion', reducedMotion: false, delay: undefined, expectedDelay: 400 },
		{ label: 'an injected delay', reducedMotion: false, delay: 500, expectedDelay: 500 },
		{ label: 'reduced motion', reducedMotion: true, delay: undefined, expectedDelay: 0 },
	])(
		'settles then collapses the mounted card with $label',
		({ reducedMotion, delay, expectedDelay }) => {
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
			vi.stubGlobal('matchMedia', (query: string) => ({
				matches: query === '(prefers-reduced-motion: reduce)' && reducedMotion,
			}));
			try {
				const [request] = buildFixtureRequests();
				if (request?.kind !== 'providerApproval') throw new Error('Expected a waiting approval');
				const settled: ApprovalRequestRecord = {
					...request,
					status: 'decided',
					chosenOptionId: 1,
					expiresLabel: 'Ended',
				};
				const props = {
					organizationId: 'org-test',
					organizationName: 'Test',
					defaultFilterStatus: 'all' as const,
					nextOperationId: () => 'op-test',
					onDecide: vi.fn(),
					...(delay === undefined ? {} : { collapseDelayMs: delay }),
				};
				const { container, rerender, unmount } = render(
					createElement(M2ApprovalsInboxView, { ...props, requests: [request] }),
				);
				const card = requireCard(container, request.requestId);
				const scope = within(card);
				const allow = scope.getByRole('button', { name: 'Allow once' });
				const grid = card.querySelector('.approval-details-grid');
				const waitingBadge = scope.getByText('Tool Approval');
				const waitingExpiry = scope.getByText(request.expiresLabel);
				const waitingOrigin = card.querySelector('[data-sb-origin]');
				expect(waitingOrigin).not.toBeNull();
				fireEvent.click(allow);
				expect(allow.getAttribute('data-confirm-state')).toBe('idle');
				rerender(createElement(M2ApprovalsInboxView, { ...props, requests: [settled] }));
				if (expectedDelay > 0) {
					expect(scope.getByRole('button', { name: 'Allowed' })).toBe(allow);
					expect(allow.getAttribute('data-confirm-state')).toBe('confirmed');
					expect(card.querySelector('[data-confirm-state="sibling"]')).not.toBeNull();
					expect(scope.getByText('Tool Approval')).toBe(waitingBadge);
					expect(scope.getByText(request.expiresLabel)).toBe(waitingExpiry);
					expect([...card.querySelectorAll('[data-sb-origin]')]).toEqual([waitingOrigin]);
					expect(grid?.querySelector('[data-sb-origin]')).toBeNull();
					expect(
						scope.queryByRole('button', {
							name: /Run database migration script.*(?:Details|Hide)/u,
						}),
					).toBeNull();
					expect(grid?.getAttribute('aria-hidden')).toBe('false');
					act(() => {
						vi.advanceTimersByTime(expectedDelay - 1);
					});
					expect(allow.getAttribute('data-confirm-state')).toBe('confirmed');
					expect(scope.getByText('Tool Approval')).toBe(waitingBadge);
					expect(scope.getByText(request.expiresLabel)).toBe(waitingExpiry);
					expect([...card.querySelectorAll('[data-sb-origin]')]).toEqual([waitingOrigin]);
					expect(grid?.getAttribute('aria-hidden')).toBe('false');
					act(() => {
						vi.advanceTimersByTime(1);
					});
				}
				const details = scope.getByRole('button', {
					name: /Run database migration script.*Details/u,
				});
				expect(details?.getAttribute('aria-expanded')).toBe('false');
				expect(scope.queryByText(request.expiresLabel)).toBeNull();
				expect(grid?.getAttribute('aria-hidden')).toBe('true');
				expect(grid?.querySelector('[data-sb-origin="machine_session"]')).not.toBeNull();
				expect(scope.queryByRole('button', { name: 'Allowed' })).toBeNull();
				if (expectedDelay > 0) {
					expect(grid?.contains(allow)).toBe(true);
					act(() => {
						vi.advanceTimersByTime(300);
					});
				}
				expect(card.querySelector('[data-confirm-state]')).toBeNull();
				unmount();
				const mountedDecided = render(
					createElement(M2ApprovalsInboxView, { ...props, requests: [settled] }),
				);
				const decidedCard = requireCard(mountedDecided.container, settled.requestId);
				expect(
					decidedCard.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded'),
				).toBe('false');
				expect(decidedCard.querySelector('[data-confirm-state]')).toBeNull();
			} finally {
				cleanup();
				vi.unstubAllGlobals();
				vi.useRealTimers();
			}
		},
	);

	it('keeps a confirming question’s bot provenance in the waiting header until the collapse', () => {
		vi.useFakeTimers();
		try {
			const [, request] = buildFixtureRequests();
			if (request?.kind !== 'providerQuestion') throw new Error('Expected a waiting question');
			const props = {
				organizationId: 'org-test',
				organizationName: 'Test',
				defaultFilterStatus: 'all' as const,
				nextOperationId: () => 'op-question',
				onDecide: vi.fn(),
			};
			const { container, rerender } = render(
				createElement(M2ApprovalsInboxView, { ...props, requests: [request] }),
			);
			const card = requireCard(container, request.requestId);
			const scope = within(card);
			const grid = card.querySelector('.approval-details-grid');
			const waitingOrigin = card.querySelector('[data-sb-origin="switchboard_bot"]');
			expect(waitingOrigin).not.toBeNull();
			fireEvent.click(scope.getByRole('button', { name: 'Decline' }));
			rerender(
				createElement(M2ApprovalsInboxView, {
					...props,
					requests: [{ ...request, status: 'declined', expiresLabel: 'Ended' }],
				}),
			);
			expect(scope.getByRole('button', { name: 'Declined' }).dataset.confirmState).toBe(
				'confirmed',
			);
			expect([...card.querySelectorAll('[data-sb-origin]')]).toEqual([waitingOrigin]);
			expect(grid?.querySelector('[data-sb-origin]')).toBeNull();
			act(() => {
				vi.advanceTimersByTime(399);
			});
			expect([...card.querySelectorAll('[data-sb-origin]')]).toEqual([waitingOrigin]);
			act(() => {
				vi.advanceTimersByTime(1);
			});
			expect(
				scope
					.getByRole('button', { name: /Configure release verification parameters.*Details/u })
					.getAttribute('aria-expanded'),
			).toBe('false');
			expect(grid?.querySelector('[data-sb-origin="switchboard_bot"]')).not.toBeNull();
		} finally {
			cleanup();
			vi.useRealTimers();
		}
	});

	it.each([
		{
			label: 'external expiry',
			clickedAllow: false,
			status: 'expired',
			chosenOptionId: undefined,
			summary: /Expired.*Details/u,
		},
		{
			label: 'a decision elsewhere',
			clickedAllow: false,
			status: 'decided',
			chosenOptionId: 1,
			summary: /Allowed.*Details/u,
		},
		{
			label: 'a mismatched decision',
			clickedAllow: true,
			status: 'decided',
			chosenOptionId: 4,
			summary: /Declined.*Details/u,
		},
	] satisfies readonly {
		label: string;
		clickedAllow: boolean;
		status: ApprovalRequestStatus;
		chosenOptionId: number | undefined;
		summary: RegExp;
	}[])(
		'collapses $label immediately without retaining the waiting header',
		({ clickedAllow, status, chosenOptionId, summary }) => {
			vi.useFakeTimers();
			try {
				const [request] = buildFixtureRequests();
				if (request?.kind !== 'providerApproval') throw new Error('Expected a waiting approval');
				const props = {
					organizationId: 'org-test',
					organizationName: 'Test',
					defaultFilterStatus: 'all' as const,
					nextOperationId: () => 'op-elsewhere',
					onDecide: vi.fn(),
				};
				const { container, rerender } = render(
					createElement(M2ApprovalsInboxView, { ...props, requests: [request] }),
				);
				const card = requireCard(container, request.requestId);
				const scope = within(card);
				if (clickedAllow) fireEvent.click(scope.getByRole('button', { name: 'Allow once' }));
				rerender(
					createElement(M2ApprovalsInboxView, {
						...props,
						requests: [{ ...request, status, chosenOptionId, expiresLabel: 'Ended' }],
					}),
				);
				const details = scope.getByRole('button', { name: summary });
				expect(details.getAttribute('aria-expanded')).toBe('false');
				expect(details.hasAttribute('disabled')).toBe(false);
				expect(scope.queryByText(request.expiresLabel)).toBeNull();
				expect(card.querySelector('.approval-details-grid')?.hasAttribute('inert')).toBe(true);
				expect(card.querySelector('[data-confirm-state]')).toBeNull();
			} finally {
				cleanup();
				vi.useRealTimers();
			}
		},
	);

	it('clears the grace period when leaving Waiting so a just-decided card appears immediately', () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		const scheduleTimeout = vi.spyOn(window, 'setTimeout');
		const cancelTimeout = vi.spyOn(window, 'clearTimeout');
		try {
			const [request] = buildFixtureRequests();
			if (request?.kind !== 'providerApproval') throw new Error('Expected a provider approval');
			const props = {
				organizationId: 'org-staging',
				organizationName: 'staging',
				nextOperationId: () => 'op-grace',
				onDecide: vi.fn(),
			};
			const { container, rerender, unmount } = render(
				createElement(M2ApprovalsInboxView, { ...props, requests: [request] }),
			);
			try {
				fireEvent.click(
					within(requireCard(container, request.requestId)).getByRole('button', {
						name: 'Allow once',
					}),
				);
				expect(props.onDecide).toHaveBeenCalledOnce();
				rerender(
					createElement(M2ApprovalsInboxView, {
						...props,
						requests: [{ ...request, status: 'decided', chosenOptionId: 1 }],
					}),
				);
				expect(
					requireCard(container, request.requestId).getAttribute('data-sb-approval-status'),
				).toBe('decided');
				expect(screen.getByRole('tab', { name: 'Waiting (1)', selected: true })).toBeTruthy();
				const timerIndex = scheduleTimeout.mock.calls.findIndex(([, delay]) => delay === 30_000);
				const scheduledGrace = scheduleTimeout.mock.results[timerIndex];
				expect(scheduledGrace?.type).toBe('return');

				fireEvent.click(screen.getByRole('tab', { name: 'Decided (0)' }));
				expect(screen.getByRole('tab', { name: 'Decided (1)', selected: true })).toBeTruthy();
				expect(
					requireCard(container, request.requestId).getAttribute('data-sb-approval-status'),
				).toBe('decided');
				expect(cancelTimeout).toHaveBeenCalledWith(scheduledGrace?.value);

				fireEvent.click(screen.getByRole('tab', { name: 'Waiting (0)' }));
				expect(container.querySelector('[data-sb-approval-card]')).toBeNull();
			} finally {
				unmount();
			}
		} finally {
			scheduleTimeout.mockRestore();
			cancelTimeout.mockRestore();
			vi.useRealTimers();
		}
	});
});
