import { createElement, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { ProviderApprovalCard } from '../approval-cards';
import type {
	ApprovalRequestRecord,
	ApprovalLeaseRecord,
	ApprovalLeaseDurationPreset,
	ApprovalLeaseTarget,
} from '../approval-schema';
import { RefreshApprovals, TimedPassesButton } from '../approvals-workbench-controls';
import { ApprovalsWorkbenchPanel } from '../approvals-workbench-panel';
import { PortalApprovalCard } from '../portal-approval-card';
import { sharedPortalRecord } from '../portal-approval-test-fixtures';
import { ProviderQuestionCard } from '../provider-question-card';
import { ProviderToolRequestCard } from '../provider-tool-request-card';
import { toolRequest, toolRequestOptions } from '../tool-request-test-fixtures';
import {
	TimedApprovalPassesDrawer,
	type TimedApprovalPassesDrawerProps,
} from './timed-approval-passes-drawer';

const workspaceId = '019a3dce-2000-7000-8000-000000000001';
const sessionId = '019a3dce-2000-7000-8000-000000000002';
const approvalGrantLeaseId = '019a3dce-2000-7000-8000-00000000abcd';
const workspaceName = 'Research ' + 'Long workspace '.repeat(20);
const active: ApprovalLeaseRecord = {
	approvalGrantLeaseId,
	workspaceName,
	target: { kind: 'workspaceRoot', workspaceId },
	state: 'active',
	endedReason: null,
	remaining: '58m left',
	durationPreset: '1h',
};
let root: Root | undefined;
let container: HTMLDivElement;
function mount(content: ReactElement, className = ''): void {
	container = document.createElement('div');
	container.className = className;
	document.body.append(container);
	root = createRoot(container);
	flushSync(() => root?.render(content));
}
afterEach(() => {
	root?.unmount();
	container.remove();
});
function drawer(
	overrides: Partial<TimedApprovalPassesDrawerProps> = {},
): TimedApprovalPassesDrawerProps {
	return {
		open: true,
		onOpenChange: vi.fn(),
		passes: { kind: 'loaded', leases: [], hasMore: false },
		workspaces: [{ workspaceId, workspaceName }],
		sessionIds: [sessionId],
		selectedDuration: '1h',
		onSelectDuration: vi.fn(),
		notice: null,
		pending: null,
		onGrant: vi.fn(),
		onRevoke: vi.fn(),
		onRefresh: vi.fn(),
		...overrides,
	};
}
const button = (name: string): ReturnType<typeof page.getByRole> =>
	page.getByRole('button', { name, exact: true });
it.each(['loading', 'unavailable', 'not-permitted'] as const)(
	'keeps %s distinct from no passes',
	async (kind) => {
		const props = drawer({ passes: { kind } });
		mount(createElement(TimedApprovalPassesDrawer, props));
		await expect.element(button('Start timed pass')).toBeDisabled();
		expect(document.body.textContent).not.toContain('No active timed passes.');
		if (kind === 'loading')
			await expect.element(page.getByRole('status')).toHaveAttribute('aria-busy', 'true');
		else {
			await expect
				.element(page.getByRole('alert'))
				.toHaveTextContent(kind === 'unavailable' ? 'unavailable' : 'permission');
			await button('Refresh').click();
			expect(props.onRefresh).toHaveBeenCalledOnce();
		}
	},
);
it.each([
	[1280, 800],
	[390, 844],
] as const)('offers only the three presets for both scopes at %i px', async (width, height) => {
	await page.viewport(width, height);
	const submit =
		vi.fn<(target: ApprovalLeaseTarget, duration: ApprovalLeaseDurationPreset) => void>();
	function Form(): ReactElement {
		const [duration, setDuration] = useState<ApprovalLeaseDurationPreset>('1h');
		return createElement(
			TimedApprovalPassesDrawer,
			drawer({
				selectedDuration: duration,
				onSelectDuration: setDuration,
				onGrant: (target: ApprovalLeaseTarget) => submit(target, duration),
			}),
		);
	}
	mount(createElement(Form));
	await expect.element(page.getByText('No active timed passes.')).toBeVisible();
	const scopeWarning = page.getByRole('note');
	await expect.element(scopeWarning).toBeVisible();
	expect(document.querySelector('[data-sb-workspace-scope-warning]')).toBe(scopeWarning.element());
	await expect
		.element(scopeWarning)
		.toHaveTextContent(
			'Covers every agent session on every Mac allowed in this workspace for the selected duration. Choose Session to limit auto-approval to one top-level session and its delegates.',
		);
	const body = document.querySelector('[data-slot="drawer-body"]');
	expect(body).not.toBeNull();
	expect(body?.scrollWidth).toBeLessThanOrEqual(body?.clientWidth ?? 0);
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
		document.documentElement.clientWidth,
	);
	await expect.element(button('Start timed pass')).toBeDisabled();
	expect(document.querySelectorAll('input,textarea')).toHaveLength(0);
	expect(document.querySelector('[aria-label="Duration"]')?.textContent).toBe('1h8h24h');
	expect(document.body.textContent).not.toMatch(/renew pass|extend pass|reason/iu);
	await page.getByRole('combobox', { name: 'Workspace' }).selectOptions(workspaceId);
	async function grant(
		target: ApprovalLeaseTarget,
		preset: ApprovalLeaseDurationPreset,
	): Promise<void> {
		await button(preset).click();
		await button('Start timed pass').click();
		expect(submit).toHaveBeenLastCalledWith(target, preset);
	}
	const workspace = { kind: 'workspaceRoot', workspaceId } as const;
	await grant(workspace, '1h');
	await grant(workspace, '8h');
	await grant(workspace, '24h');
	await button('Session').click();
	expect(document.querySelector('[data-sb-workspace-scope-warning]')).toBeNull();
	await expect
		.element(
			page.getByText('Includes prompts this session escalates from delegates and sub-agents.'),
		)
		.toBeVisible();
	await page.getByRole('combobox', { name: 'Top-level session' }).selectOptions(sessionId);
	const session = { kind: 'topSession', workspaceId, sessionId } as const;
	await grant(session, '1h');
	await grant(session, '8h');
	await grant(session, '24h');
	expect(submit).toHaveBeenCalledTimes(6);
	await page.getByRole('combobox', { name: 'Top-level session' }).selectOptions('other');
	await page.getByPlaceholder('Session UUIDv7').fill('invalid');
	await expect.element(button('Start timed pass')).toBeDisabled();
	await page.getByPlaceholder('Session UUIDv7').fill(sessionId);
	await expect.element(button('Start timed pass')).toBeEnabled();
	await button('Workspace').click();
	await expect.element(scopeWarning).toBeVisible();
	expect(document.querySelector('[data-sb-workspace-scope-warning]')).toBe(scopeWarning.element());
});
it.each([
	[1280, 800],
	[390, 844],
] as const)('reports arming, countdown and all ended reasons at %i px', async (width, height) => {
	await page.viewport(width, height);
	const reasons = [
		['hardExpiry', 'expired', 'Expired'],
		['routerExpired', 'expired', 'Expired on Router'],
		['revokedByPerson', 'revoked', 'Revoked by person'],
		['authorityStandingChanged', 'revoked', 'Revoked on authority change'],
		['targetSessionEnded', 'targetEnded', 'Session ended'],
		['routerRunRetired', 'targetEnded', 'Router restarted'],
	] as const;
	const ended = reasons.map(([endedReason, state], index) => ({
		...active,
		approvalGrantLeaseId: approvalGrantLeaseId.slice(0, -1) + String(index),
		endedReason,
		state,
	}));
	mount(
		createElement(
			TimedApprovalPassesDrawer,
			drawer({
				passes: {
					kind: 'loaded',
					hasMore: false,
					leases: [
						active,
						{
							...active,
							state: 'pendingActivation',
							approvalGrantLeaseId: sessionId,
							target: { kind: 'topSession', sessionId, workspaceId },
						},
						...ended,
					],
				},
			}),
		),
	);
	await expect.element(page.getByText('Arming…')).toBeVisible();
	expect(document.body.textContent).toContain('58m left');
	await page.getByText('Show ended (6)').click();
	const rows = document.querySelectorAll('[data-sb-approval-lease-row]');
	expect(rows).toHaveLength(8);
	for (const [index, [, , reason]] of reasons.entries()) {
		expect(rows[index + 2]?.textContent).toContain(reason);
		expect(rows[index + 2]?.querySelector('button')).toBeNull();
	}
	const name = rows[0]?.querySelector('span.truncate');
	expect(name?.scrollWidth).toBeGreaterThan(name?.clientWidth ?? 0);
	const body = document.querySelector('[data-slot="drawer-body"]');
	expect(body?.scrollWidth).toBe(body?.clientWidth);
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
});
it('guards against Enter and double activation before and during revoke confirmation', async () => {
	const props = drawer({ passes: { kind: 'loaded', hasMore: false, leases: [active] } });
	mount(createElement(TimedApprovalPassesDrawer, props));
	await button('Revoke').click();
	await userEvent.keyboard('{Enter}');
	expect(props.onRevoke).not.toHaveBeenCalled();
	if (!document.querySelector('[role="alertdialog"]')) await button('Confirm revoke').click();
	const dialog = page.getByRole('alertdialog');
	await expect.element(dialog).toHaveTextContent('Workspace pass · Research');
	await expect.element(dialog).toHaveTextContent('…0000abcd');
	await expect.element(dialog).toHaveTextContent('stop immediately');
	await expect.element(dialog).toHaveTextContent('cannot be resumed');
	await expect.element(button('Cancel')).toHaveFocus();
	expect(props.onRevoke).not.toHaveBeenCalled();
	await expect.element(button('Revoke pass')).toBeEnabled();
	const confirm = button('Revoke pass').element();
	if (!(confirm instanceof HTMLButtonElement)) throw new Error('Missing confirm button');
	confirm.click();
	confirm.click();
	expect(props.onRevoke).toHaveBeenCalledExactlyOnceWith(approvalGrantLeaseId);
});
it('shows attribution for provider cards only and leaves portal calls and questions manual', () => {
	const decidedByLease = {
		approvalGrantLeaseId,
		targetKind: 'topSession',
		issuerPersonId: 'person',
	} as const;
	mount(
		createElement(
			'div',
			null,
			createElement(ProviderApprovalCard, {
				request: {
					kind: 'providerApproval',
					requestId: 'approval',
					status: 'decided',
					expiresLabel: 'Ended',
					offer: { title: 'Run', options: [...toolRequestOptions] },
					decidedByLease,
				},
				keepDecidedExpanded: true,
				onSelectOption: vi.fn(),
			}),
			createElement(ProviderToolRequestCard, {
				request: {
					...toolRequest(),
					status: 'decided',
					decidedByLease: { ...decidedByLease, targetKind: 'workspaceRoot' },
				},
				keepDecidedExpanded: true,
				onSelectOption: vi.fn(),
			}),
			createElement(PortalApprovalCard, {
				request: sharedPortalRecord,
				argumentsState: { kind: 'loading' },
				onRetryArguments: vi.fn(),
				onDecide: vi.fn(),
			}),
			createElement(ProviderQuestionCard, {
				request: {
					kind: 'providerQuestion',
					requestId: 'question',
					expiresLabel: '2m',
					status: 'waiting',
					offer: { prompt: 'Proceed?', fields: [] },
				},
				onSubmit: vi.fn(),
				onDecline: vi.fn(),
			}),
		),
	);
	for (const [kind, scope] of [
		['providerApproval', 'Session pass'],
		['providerToolRequest', 'Workspace pass'],
	] as const) {
		const card = container.querySelector('[data-sb-approval-kind="' + kind + '"]');
		expect(card?.querySelector('[title="' + approvalGrantLeaseId + '"]')?.textContent).toContain(
			scope,
		);
		expect(card?.textContent).toContain('Auto-approved by pass · ' + scope + ' · …0000abcd');
	}
	for (const kind of ['providerQuestion', 'portalToolApproval']) {
		const card = container.querySelector('[data-sb-approval-kind="' + kind + '"]');
		expect(card).not.toBeNull();
		expect(card?.textContent).not.toMatch(/timed pass|by pass|start pass/iu);
		expect(
			card?.querySelector('[data-sb-timed-passes-trigger],[data-sb-grant-lease-form]'),
		).toBeNull();
	}
});

it.each([390, 1440])(
	'matches Refresh height without clipping the pass label at %i px',
	async (width) => {
		const compact = width === 390;
		await page.viewport(width, 900);
		mount(
			createElement(
				'div',
				null,
				createElement(TimedPassesButton, { compact, onOpen: vi.fn() }),
				createElement(RefreshApprovals, {
					iconOnly: compact,
					refreshing: false,
					onRefresh: vi.fn(),
				}),
			),
		);
		const trigger = button(compact ? 'Passes' : 'Timed passes').element();
		const refresh = button('Refresh').element();
		expect(trigger.getBoundingClientRect().height).toBe(refresh.getBoundingClientRect().height);
		expect(trigger.scrollWidth).toBeLessThanOrEqual(trigger.clientWidth);
		if (compact) {
			expect(trigger.getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
			expect(
				Number.parseFloat(getComputedStyle(trigger, '::after').minHeight),
			).toBeGreaterThanOrEqual(44);
		}
	},
);

function approval(
	requestId: string,
	title: string,
	machineId = 'Lab Mac',
): Extract<ApprovalRequestRecord, { kind: 'providerApproval' }> {
	return {
		kind: 'providerApproval',
		requestId,
		status: 'waiting',
		expiresLabel: 'Expires in 3m',
		offer: {
			title,
			options: [{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } }],
		},
		originKind: 'machine_session',
		workspaceId: 'workspace-1',
		workspace: 'Research',
		machineId,
	};
}
function mountQueue(): void {
	const requests: ApprovalRequestRecord[] = [
		approval('first', 'Publish report'),
		...Array.from({ length: 6 }, (_, index) =>
			approval(`row-${String(index)}`, `Run batch ${String(index)}`),
		),
		{ ...approval('past', 'Previous publish'), status: 'declined' },
		{
			kind: 'providerQuestion',
			requestId: 'unattributed',
			expiresLabel: '2h',
			status: 'waiting',
			offer: {
				prompt: 'Continue?',
				fields: [{ kind: 'boolean', label: 'Proceed', required: true, fieldId: 1 }],
			},
		},
	];

	mount(
		createElement(ApprovalsWorkbenchPanel, {
			organizationId: 'org',
			organizationName: 'Example',
			requests,
			pendingLogins: [{ userCode: 'A+B', machineLabel: 'Laptop' }],
			nextOperationId: () => 'operation',
			onDecide: vi.fn(),
			viewMode: 'all',
		}),
		'flex h-dvh min-w-0 flex-col',
	);
}
function element(selector: string): HTMLElement {
	const found = document.querySelector<HTMLElement>(selector);
	if (!found) throw new Error(`Missing ${selector}`);
	return found;
}

function checkFilterRowsFit(): void {
	const bar = element('[data-approvals-filter-bar]');
	for (const row of [bar, ...bar.children]) {
		expect(row.scrollWidth).toBe(row.clientWidth);
		for (const control of row.querySelectorAll('button'))
			expect(control.getBoundingClientRect().right).toBeLessThanOrEqual(
				row.getBoundingClientRect().right + 0.5,
			);
	}
}

function checkWidth(): void {
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
	for (const pane of document.querySelectorAll('[data-wb-pane], [data-approvals-stack]'))
		expect(pane.scrollWidth).toBeLessThanOrEqual(pane.clientWidth);
}

it.each([360, 390])('shows complete Workspace and Machine labels at %i px', async (width) => {
	await page.viewport(width, 844);
	mountQueue();
	checkWidth();
	checkFilterRowsFit();
	expect(
		document.querySelector('[data-approvals-filter-bar] [data-sb-timed-passes-trigger]'),
	).toBeNull();
	for (const name of ['Workspace', 'Machine']) {
		const label = element('[data-filter="' + name + '"] button span');
		expect(label.textContent).toBe(name);
		expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
	}
});
it('keeps the filter icons inside their buttons in a narrow desktop queue', async () => {
	await page.viewport(1440, 900);
	mountQueue();
	const bar = element('[data-approvals-filter-bar]');
	bar.style.width = '248px';
	checkFilterRowsFit();
	expect(bar.querySelector('[data-sb-timed-passes-trigger]')).toBeNull();
	for (const name of ['Workspace', 'Machine']) {
		const filter = element('[data-filter="' + name + '"] button');
		const bounds = filter.getBoundingClientRect();
		const icon = filter.querySelector('svg')?.getBoundingClientRect();
		expect(icon?.right).toBeLessThanOrEqual(bounds.right);
		expect(icon?.left).toBeGreaterThanOrEqual(bounds.left);
		expect(bounds.width).toBeGreaterThan(24);
	}
});
