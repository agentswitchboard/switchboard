// @vitest-environment jsdom
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { armWithRapidPresses } from '../confirmation-test-harness';
import { ApprovalCardDetails } from './approval-card-details';
import { SessionActionApprovalCard } from './session-action-approval-card';
import {
	sessionActionApprovalCardRecordSchema,
	type SessionActionApprovalCardRecord,
} from './session-action-approval-schema';

afterEach(cleanup);

const baseRequest = {
	kind: 'sessionAction',
	requestId: 'session-approval',
	status: 'waiting',
	subject: { kind: 'sessionAdmission', harness: 'claude', agentSessionId: 'chat-1' },
	workspace: 'release-lab',
	workspaceId: 'ws-release',
	machineLabel: 'Build Mac',
	expiresLabel: 'Expires in 8m',
	decidedAt: null,
	consumedAt: null,
} satisfies SessionActionApprovalCardRecord;

it('renders the admission context and dispatches both decisions immediately', () => {
	const onDecide = vi.fn();
	const request = sessionActionApprovalCardRecordSchema.parse(baseRequest);
	const onSelectWorkspace = vi.fn();
	render(createElement(SessionActionApprovalCard, { request, onDecide, onSelectWorkspace }));
	const workspaceFilter = screen.getByRole('button', { name: 'Filter by workspace: release-lab' });
	expect([...workspaceFilter.classList]).toEqual(
		expect.arrayContaining(['font-mono', 'text-primary-text', 'bg-primary-tint']),
	);
	fireEvent.click(workspaceFilter);
	expect(onSelectWorkspace).toHaveBeenCalledExactlyOnceWith(request.workspaceId);
	expect(
		screen.getByRole('heading', { name: 'Admit local chat session to workspace?' }),
	).toBeTruthy();
	expect(screen.getByText('Session admission')).toBeTruthy();
	expect(screen.getByText('Expires in 8m')).toBeTruthy();
	expect(screen.queryByText('Confirm your second factor if prompted.')).toBeNull();
	const metadata = within(screen.getByText('Harness').closest('dl') ?? document.body);
	for (const text of ['Claude Code', 'Build Mac', 'release-lab']) {
		expect(metadata.getByText(text)).toBeTruthy();
	}
	expect(metadata.queryByText('chat-1')).toBeNull();
	expect(screen.getByRole('heading').nextElementSibling?.textContent).toBe(
		'Lets this local Claude Code session read and post in release-lab.',
	);
	const details = screen.getByText('Technical details').closest('details');
	expect(details?.open).toBe(false);
	fireEvent.click(screen.getByText('Technical details'));
	expect(details?.open).toBe(true);
	expect(details?.querySelector('dt')?.textContent).toBe('Session ID');
	expect(details?.querySelector('dd')?.textContent).toBe('chat-1');
	fireEvent.click(screen.getByRole('button', { name: 'Approve admission' }));
	fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
	expect(onDecide.mock.calls).toEqual([
		[request.requestId, 'approve'],
		[request.requestId, 'decline'],
	]);
});

it('in armed-passkey mode, arms each decision for 180 ms and decides only on the second press', () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	try {
		const onDecide = vi.fn();
		const { rerender } = render(
			createElement(SessionActionApprovalCard, {
				request: baseRequest,
				stepUpMode: 'armed-passkey',
				onDecide,
			}),
		);
		expect(screen.queryByText('Click to arm, then confirm with your passkey.')).toBeNull();
		expect(screen.queryByText('Confirm with your passkey to finish.')).toBeNull();

		const approve = screen.getByRole('button', { name: 'Approve admission' });
		expect(approve.parentElement?.parentElement?.querySelector('p')).toBeNull();
		fireEvent.click(approve);
		expect(approve.getAttribute('data-sb-confirm-phase')).toBe('arming');
		expect(screen.queryByText('Confirm with your passkey to finish.')).toBeNull();
		fireEvent.click(approve);
		expect(onDecide).not.toHaveBeenCalled();
		act(() => {
			vi.advanceTimersByTime(180);
		});
		expect(screen.getByRole('button', { name: 'Confirm with passkey' })).toBe(approve);
		expect(screen.getByText('Confirm with your passkey to finish.')).toBeTruthy();

		fireEvent.click(approve);
		expect(onDecide.mock.calls).toEqual([[baseRequest.requestId, 'approve']]);

		// While the decision runs, only its own button shows it confirming.
		rerender(
			createElement(SessionActionApprovalCard, {
				request: baseRequest,
				stepUpMode: 'armed-passkey',
				busy: true,
				pendingDecision: 'approve',
				onDecide,
			}),
		);
		expect(approve.textContent).toBe('Confirming…');
		expect(approve.getAttribute('data-sb-confirm-phase')).toBe('pending');
		expect(
			screen.getByRole('button', { name: 'Decline' }).getAttribute('data-sb-confirm-phase'),
		).toBe('idle');
	} finally {
		vi.useRealTimers();
	}
});

const fullAccessCases = [
	{
		target: {
			kind: 'createSession',
			endpointId: 'acp-codex',
			mode: 'auto',
			operationId: 'create-auto',
		},
		title: 'Allow full access for new session?',
		labels: ['Create session', 'acp-codex', 'Auto', 'create-auto'],
	},
	{
		target: {
			kind: 'createSession',
			endpointId: 'acp-codex',
			mode: 'fullAccess',
			operationId: 'create-ops',
		},
		title: 'Allow full access for new session?',
		labels: ['Create session', 'acp-codex', 'fullAccess', 'create-ops'],
	},
	{
		target: {
			kind: 'elevateSession',
			agentSessionId: 'chat-2',
			centralSessionId: 'central-2',
			mode: 'bypassPermissions',
		},
		title: 'Elevate running session to full access?',
		labels: ['Elevate session', 'chat-2', 'central-2', 'Full access (bypass permissions)'],
	},
] satisfies readonly {
	readonly target: Extract<
		SessionActionApprovalCardRecord['subject'],
		{ kind: 'sessionFullAccess' }
	>['target'];
	readonly title: string;
	readonly labels: readonly string[];
}[];

it.each(fullAccessCases)(
	'renders the $target.kind full-access context and immediate action for $target.mode',
	({ target, title, labels }) => {
		const onDecide = vi.fn();
		render(
			createElement(SessionActionApprovalCard, {
				request: {
					...baseRequest,
					subject: {
						kind: 'sessionFullAccess',
						target,
						requestedBySessionId: 'central-1',
						note: 'Run release checks.',
					},
				},
				onDecide,
			}),
		);
		expect(screen.getByRole('heading', { name: title })).toBeTruthy();
		expect(screen.getByText('Full access')).toBeTruthy();
		for (const text of [...labels, 'Requested by', 'central-1', 'Note', 'Run release checks.']) {
			expect(screen.getByText(text)).toBeTruthy();
		}
		const primary = screen.getByText('Mode').closest('dl');
		const note = primary?.previousElementSibling;
		expect(note?.matches('[data-sb-approval-note]')).toBe(true);
		expect(note?.querySelector('p')?.textContent).toBe('Run release checks.');
		const details = screen.getByText('Technical details').closest('details');
		expect(details?.open).toBe(false);
		fireEvent.click(screen.getByText('Technical details'));
		expect(details?.open).toBe(true);
		expect(
			Array.from(
				details?.querySelectorAll('dt') ?? [],
				(term: Element): string => term.textContent ?? '',
			),
		).toEqual(
			target.kind === 'createSession'
				? ['Operation ID', 'Requested by']
				: ['Session ID', 'Switchboard session', 'Requested by'],
		);
		expect(details?.textContent).toContain('central-1');
		expect(screen.getByRole('heading').nextElementSibling?.textContent).toBe(
			target.kind === 'createSession'
				? `Starts a new session on acp-codex in release-lab with ${target.mode === 'auto' ? 'auto' : 'fullaccess'} without per-command approval.`
				: 'Grants this running session in release-lab full access (bypass permissions) without per-command approval.',
		);
		const mode = screen.getByText('Mode').nextElementSibling;
		expect(mode?.classList.contains('font-mono')).toBe(target.mode === 'fullAccess');
		const approve = screen.getByRole('button', { name: 'Approve full access' });
		expect(approve.classList.contains('bg-warning-tint')).toBe(true);
		expect(approve.classList.contains('text-warning')).toBe(true);
		expect(approve.className).not.toContain('destructive');
		fireEvent.click(approve);
		expect(onDecide).toHaveBeenCalledWith(baseRequest.requestId, 'approve');
	},
);

const fullAccessSubject = {
	kind: 'sessionFullAccess',
	target: {
		kind: 'createSession',
		endpointId: 'acp-codex',
		mode: 'fullAccess',
		operationId: 'op-1',
	},
	requestedBySessionId: null,
	note: null,
} satisfies SessionActionApprovalCardRecord['subject'];

it.each([
	{
		label: 'full access',
		subject: fullAccessSubject,
		approveLabel: 'Approve full access',
		resting: ['bg-warning-tint', 'text-warning'],
		armed: ['bg-warning-solid'],
	},
	{
		label: 'session admission',
		subject: baseRequest.subject,
		approveLabel: 'Approve admission',
		resting: ['bg-positive-tint', 'text-positive'],
		armed: ['bg-positive-solid'],
	},
])(
	'in armed-passkey mode, colors $label approve by risk and Decline as a red outline that arms solid red',
	({ subject, approveLabel, resting, armed }) => {
		render(
			createElement(SessionActionApprovalCard, {
				request: { ...baseRequest, subject },
				stepUpMode: 'armed-passkey',
				armDelayMs: 0,
				onDecide: vi.fn(),
			}),
		);
		const approve = screen.getByRole('button', { name: approveLabel });
		const decline = screen.getByRole('button', { name: 'Decline' });
		expect([...approve.classList]).toEqual(expect.arrayContaining(resting));
		expect(approve.className).not.toContain('destructive');
		expect(screen.queryByText('Decline with your passkey to finish.')).toBeNull();
		expect([...decline.classList]).toEqual(
			expect.arrayContaining([
				'bg-transparent',
				'border-destructive-border',
				'text-destructive-outline-text',
			]),
		);
		expect(decline.classList.contains('bg-destructive-surface')).toBe(false);

		fireEvent.click(approve);
		expect(screen.getByRole('button', { name: 'Confirm with passkey' })).toBe(approve);
		expect([...approve.classList]).toEqual(expect.arrayContaining(armed));
		expect(approve.className).not.toContain('destructive');

		fireEvent.click(decline);
		expect(screen.getByText('Decline with your passkey to finish.')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Decline with passkey' })).toBe(decline);
		expect([...decline.classList]).toEqual(
			expect.arrayContaining(['bg-destructive-solid', 'text-destructive-foreground']),
		);
		expect(decline.classList.contains('bg-transparent')).toBe(false);
	},
);

it.each([
	{ stepUpMode: 'immediate', presses: 1 },
	{ stepUpMode: 'armed-passkey', presses: 2 },
] as const)(
	'in $stepUpMode mode, settles a confirmed Decline in crimson red before the card collapses',
	({ stepUpMode, presses }) => {
		const onDecide = vi.fn();
		const props = { stepUpMode, armDelayMs: 0, onDecide };
		const { container, rerender } = render(
			createElement(SessionActionApprovalCard, { ...props, request: baseRequest }),
		);
		const decline = screen.getByRole('button', { name: 'Decline' });
		for (let press = 0; press < presses; press += 1) fireEvent.click(decline);
		expect(onDecide).toHaveBeenCalledExactlyOnceWith(baseRequest.requestId, 'decline');

		rerender(
			createElement(SessionActionApprovalCard, {
				...props,
				request: { ...baseRequest, status: 'declined', decidedAt: '2026-11-23T12:05:00Z' },
			}),
		);
		const confirmed = container.querySelector('[data-confirm-state="confirmed"]');
		expect(confirmed).toBe(decline);
		expect(confirmed?.textContent).toBe('Declined');
		expect(confirmed?.classList.contains('bg-destructive-surface')).toBe(true);
		expect(confirmed?.classList.contains('bg-transparent')).toBe(false);
	},
);

it('keeps the pane open through expiry and leaves card chrome to standalone cards', () => {
	const props = {
		onDecide: vi.fn(),
		surface: 'pane' as const,
		metaLine: createElement('span', null, 'Requested by Jamie'),
	};
	const { container, rerender } = render(
		createElement(SessionActionApprovalCard, { ...props, request: baseRequest }),
	);
	const pane = container.querySelector('[data-sb-approval-surface="pane"]');
	expect(pane).not.toBeNull();
	expect(container.querySelector('[data-slot="card"]')).toBeNull();
	expect(screen.queryByText('Session admission')).toBeNull();
	expect(screen.queryByText(baseRequest.expiresLabel)).toBeNull();
	expect(screen.getByRole('heading').nextElementSibling?.textContent).toBe('Requested by Jamie');
	rerender(
		createElement(SessionActionApprovalCard, {
			...props,
			request: { ...baseRequest, status: 'expired' },
		}),
	);
	expect(screen.getByText('Expired · no decision')).toBeTruthy();
	expect(screen.getByText('Build Mac').closest('[inert]')).toBeNull();
	expect(screen.queryByRole('button', { name: /Approve|Decline/iu })).toBeNull();
	expect(
		screen
			.queryAllByRole('button')
			.every((button) => button.dataset['slot'] === 'copyable-id-button'),
	).toBe(true);
	expect(props.onDecide).not.toHaveBeenCalled();
});

const terminalStates = [
	['approved', 'Approved'],
	['declined', 'Declined'],
	['expired', 'Expired'],
	['withdrawn', 'Withdrawn'],
	['superseded', 'Superseded'],
] satisfies readonly (readonly [SessionActionApprovalCardRecord['status'], string])[];

it.each([
	['Approve admission', 'approve', 'approved', 'Approved'],
	['Decline', 'decline', 'declined', 'Declined'],
] as const)(
	'confirms %s with the waiting header for 400 ms and then collapses for 300 ms',
	(actionLabel, decision, status, label) => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const onDecide = vi.fn();
			const { container, rerender } = render(
				createElement(SessionActionApprovalCard, { request: baseRequest, onDecide }),
			);
			const grid = container.querySelector('.approval-details-grid');
			const action = screen.getByRole('button', { name: actionLabel });
			const waitingExpiry = screen.getByText(baseRequest.expiresLabel);
			const waitingHeader = waitingExpiry.parentElement;
			const waitingHeaderText = waitingHeader?.textContent;
			fireEvent.click(action);
			expect(onDecide).toHaveBeenCalledExactlyOnceWith(baseRequest.requestId, decision);
			expect(action.getAttribute('data-confirm-state')).toBe('idle');

			rerender(
				createElement(SessionActionApprovalCard, {
					request: {
						...baseRequest,
						status,
						expiresLabel: 'Ended',
						decidedAt: '2026-11-23T12:05:00Z',
					},
					onDecide,
				}),
			);
			expect(screen.getByText(baseRequest.expiresLabel)).toBe(waitingExpiry);
			expect(screen.queryByRole('button', { name: /(?:Details|Hide)/u })).toBeNull();
			expect(action.getAttribute('data-confirm-state')).toBe('confirmed');
			expect(action.textContent).toBe(label);
			expect(
				container.querySelector('[data-confirm-state="sibling"]')?.hasAttribute('disabled'),
			).toBe(true);
			expect(
				container.querySelector('[data-confirm-state="sibling"]')?.getAttribute('aria-hidden'),
			).toBe('true');
			fireEvent.click(action);
			expect(onDecide).toHaveBeenCalledTimes(1);
			act(() => {
				vi.advanceTimersByTime(399);
			});
			expect(screen.getByText(baseRequest.expiresLabel).parentElement).toBe(waitingHeader);
			expect(waitingHeader?.textContent).toBe(waitingHeaderText);
			expect(screen.queryByRole('button', { name: /(?:Details|Hide)/u })).toBeNull();
			expect(grid?.hasAttribute('inert')).toBe(false);
			act(() => {
				vi.advanceTimersByTime(1);
			});
			const details = screen.getByRole('button', {
				name: /Session admission · Claude Code.*Details/u,
			});
			expect(screen.queryByText(baseRequest.expiresLabel)).toBeNull();
			expect(details.textContent).toContain(label);
			expect(details.querySelector('time')?.dateTime).toBe('2026-11-23T12:05:00Z');
			expect(details.getAttribute('aria-expanded')).toBe('false');
			expect(grid?.hasAttribute('inert')).toBe(true);
			expect(grid?.contains(action)).toBe(true);
			act(() => {
				vi.advanceTimersByTime(299);
			});
			expect(details.hasAttribute('disabled')).toBe(true);
			expect(grid?.contains(action)).toBe(true);
			act(() => {
				vi.advanceTimersByTime(1);
			});
			expect(grid?.contains(action)).toBe(false);
			expect(details.hasAttribute('disabled')).toBe(false);
		} finally {
			cleanup();
			vi.useRealTimers();
		}
	},
);

it.each(['already decided', 'reduced motion'])(
	'shows collapsed details immediately for %s',
	(scenario) => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const onDecide = vi.fn();
			const settled: SessionActionApprovalCardRecord = { ...baseRequest, status: 'approved' };
			if (scenario === 'already decided') {
				render(createElement(SessionActionApprovalCard, { request: settled, onDecide }));
			} else {
				vi.stubGlobal('matchMedia', (query: string) => ({
					matches: query === '(prefers-reduced-motion: reduce)',
				}));
				const { rerender } = render(
					createElement(SessionActionApprovalCard, { request: baseRequest, onDecide }),
				);
				fireEvent.click(screen.getByRole('button', { name: 'Approve admission' }));
				rerender(createElement(SessionActionApprovalCard, { request: settled, onDecide }));
			}
			const details = screen.getByRole('button', { name: /Details/u });
			expect(details.getAttribute('aria-expanded')).toBe('false');
			expect(details.hasAttribute('disabled')).toBe(false);
			expect(document.querySelector('[data-confirm-state]')).toBeNull();
		} finally {
			cleanup();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	},
);

it.each(terminalStates)(
	'collapses %s in place and keeps the receipt accessible through Details',
	(status, label) => {
		const onDecide = vi.fn();
		const { container, rerender } = render(
			createElement(SessionActionApprovalCard, {
				request: baseRequest,
				onDecide,
				collapseDelayMs: 0,
			}),
		);
		const grid = container.querySelector('.approval-details-grid');
		const consumedAt = status === 'approved' ? '2026-11-23T12:10:00Z' : null;
		rerender(
			createElement(SessionActionApprovalCard, {
				request: { ...baseRequest, status, decidedAt: '2026-11-23T12:05:00Z', consumedAt },
				onDecide,
				collapseDelayMs: 0,
			}),
		);
		expect(container.querySelector('.approval-details-grid')).toBe(grid);
		const details = screen.getByRole('button', { name: /Details/u });
		expect(details.textContent).toContain(label);
		const badge = within(details).getByText('release-lab').closest('[data-slot="badge"]');
		expect(badge?.classList.contains('bg-primary-tint')).toBe(true);
		expect(badge?.classList.contains('font-mono')).toBe(true);
		expect(details.getAttribute('aria-expanded')).toBe('false');
		expect(grid?.hasAttribute('inert')).toBe(true);
		expect(screen.queryByText(/Expires in/u)).toBeNull();
		expect(screen.queryByRole('button', { name: /Approve|Decline/u })).toBe(
			status === 'approved' || status === 'declined' ? details : null,
		);
		expect(screen.queryByText('Decline')).toBeNull();
		fireEvent.click(details);
		expect(screen.getByRole('button', { name: /Hide/u }).getAttribute('aria-expanded')).toBe(
			'true',
		);
		expect(grid?.hasAttribute('inert')).toBe(false);
		if (consumedAt !== null) {
			expect(
				screen.getByText('Consumed').closest('dt')?.nextElementSibling?.querySelector('time')
					?.dateTime,
			).toBe(consumedAt);
		} else {
			expect(screen.queryByText('Consumed')).toBeNull();
		}
	},
);

it('shows the machine name on the card and retains its full ID in Technical details', (): void => {
	const machineId = '019a3dce-2000-7000-8000-0000000000a1';
	const request = sessionActionApprovalCardRecordSchema.parse({
		...baseRequest,
		machineId,
		machineLabel: 'Build host A',
	});
	render(createElement(SessionActionApprovalCard, { request, onDecide: vi.fn() }));
	const primary = screen.getByText('Machine');
	expect(primary.nextElementSibling?.textContent).toBe('Build host A');
	expect(primary.closest('details')).toBeNull();
	expect(primary.closest('dl')?.textContent).not.toContain(machineId);
	const id = screen.getByText('Machine ID');
	expect(id.closest('details')?.open).toBe(false);
	expect(id.nextElementSibling?.textContent).toBe(machineId);
});

it('keeps UUID machine and session identifiers out of the primary admission rows', (): void => {
	const machineLabel = '019a3dce-2000-7000-8000-0000000000a1';
	const agentSessionId = '019a3dce-2000-7000-8000-0000000000b2';
	const { container } = render(
		createElement(SessionActionApprovalCard, {
			request: {
				...baseRequest,
				machineLabel,
				subject: { ...baseRequest.subject, agentSessionId },
			},
			onDecide: vi.fn(),
		}),
	);
	expect(container.querySelector('dl')?.textContent).toBe('Workspacerelease-labHarnessClaude Code');
	const technical = container.querySelector('details');
	expect(technical?.textContent).toContain('Machine ID');
	fireEvent.click(screen.getByText('Technical details'));
	expect(technical?.open).toBe(true);
	expect(
		Array.from(technical?.querySelectorAll('dd') ?? [], (row: Element): string => row.textContent),
	).toEqual([agentSessionId, machineLabel]);
});

it.each([
	['Approve admission', 'Confirm', 'approve', 'Confirm to finish.'],
	['Decline', 'Confirm decline', 'decline', 'Confirm decline to finish.'],
] as const)(
	'arms %s with honest fresh-confirmation copy',
	(label, armedLabel, decision, caption) => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const onDecide = vi.fn();
			render(
				createElement(SessionActionApprovalCard, {
					request: baseRequest,
					stepUpMode: 'armed-confirm',
					onDecide,
				}),
			);
			fireEvent.click(screen.getByRole('button', { name: label }));
			expect(onDecide).not.toHaveBeenCalled();
			act(() => {
				vi.advanceTimersByTime(180);
			});
			expect(screen.getByText(caption)).toBeTruthy();
			expect(screen.queryByText(/passkey/u)).toBeNull();
			fireEvent.click(screen.getByRole('button', { name: armedLabel }));
			expect(onDecide).toHaveBeenCalledExactlyOnceWith(baseRequest.requestId, decision);
		} finally {
			cleanup();
			vi.useRealTimers();
		}
	},
);

it.each([
	['armed-confirm', 'Approve admission', 'Confirm', 'approve', 'check'],
	['armed-confirm', 'Decline', 'Confirm decline', 'decline', 'x'],
	['armed-passkey', 'Approve admission', 'Confirm with passkey', 'approve', 'key-round'],
	['armed-passkey', 'Decline', 'Decline with passkey', 'decline', 'key-round'],
] as const)(
	'guards %s %s against rapid press and Enter',
	(stepUpMode, label, armed, decision, icon) => {
		const onDecide = vi.fn();
		render(
			createElement(SessionActionApprovalCard, { request: baseRequest, stepUpMode, onDecide }),
		);
		const trigger = screen.getByRole('button', { name: label });
		armWithRapidPresses(trigger);
		expect(trigger.textContent).toBe(armed);
		expect(trigger.querySelector('svg.lucide-' + icon)).not.toBeNull();
		expect(onDecide).not.toHaveBeenCalled();
		fireEvent.click(trigger, { detail: 0 });
		expect(onDecide).toHaveBeenCalledExactlyOnceWith(baseRequest.requestId, decision);
	},
);

it.each([
	['positive', 'Approved', 'text-positive'],
	['destructive', 'Declined', 'text-destructive'],
] as const)(
	'reads %s outcome tone from a StatusBadge when appearance is omitted',
	(tone, outcomeLabel, iconClass): void => {
		const detailsProps = {
			requestId: 'status-badge-outcome',
			surface: 'pane' as const,
			waitingHeader: createElement('div', null, 'Waiting'),
			collapsePhase: 'steady' as const,
			decided: {
				status: createElement(StatusBadge, { tone }, outcomeLabel),
				outcomeLabel,
				summary: 'Summary',
			},
			children: createElement('div', null, 'Details'),
		};
		render(createElement(ApprovalCardDetails, detailsProps));
		const icon = screen.getByRole('status').querySelector('svg');
		expect(icon?.getAttribute('class')).toContain(iconClass);
	},
);
