import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import type { ApprovalRequestRecord } from './approval-schema';
import { RefreshApprovals } from './approvals-workbench-controls';
import type { ApprovalsViewMode } from './approvals-workbench-model';
import { ApprovalsWorkbenchPanel } from './approvals-workbench-panel';

let root: Root | undefined;
function approval(requestId: string, title: string): ApprovalRequestRecord {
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
		machineId: 'Lab Mac',
	};
}
function mount(
	topBanner?: string,
): (mode: ApprovalsViewMode, historyUnavailable?: boolean) => void {
	const container = document.createElement('div');
	container.className = 'flex h-dvh min-w-0 flex-col';
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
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
	const render = (viewMode: ApprovalsViewMode, historyUnavailable = false): void =>
		flushSync(() =>
			mounted.render(
				createElement(ApprovalsWorkbenchPanel, {
					organizationId: 'org',
					organizationName: 'Example',
					requests,
					pendingLogins: [{ userCode: 'A+B', machineLabel: 'Laptop' }],
					nextOperationId: () => 'operation',
					onDecide: vi.fn(),
					viewMode,
					historyUnavailable,
					topBanner,
				}),
			),
		);
	render('all');
	return render;
}

afterEach(async () => {
	root?.unmount();
	document.body.replaceChildren();
	await page.viewport(1280, 800);
});

function element(selector: string): HTMLElement {
	const found = document.querySelector<HTMLElement>(selector);
	if (!found) throw new Error(`Missing ${selector}`);
	return found;
}

function shown(): string[] {
	return [...document.querySelectorAll('[data-approval-row]')].map(
		(row) => row.getAttribute('data-approval-row') ?? '',
	);
}
function checkWidth(): void {
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
	for (const pane of document.querySelectorAll('[data-wb-pane], [data-approvals-stack]'))
		expect(pane.scrollWidth).toBeLessThanOrEqual(pane.clientWidth);
}

it('filters a desktop queue and scrolls the framed stack to the selected machine before switching to Focus', async () => {
	await page.viewport(1440, 900);
	const render = mount();
	const context = element('[data-wb-pane="inspector"]');
	expect(document.querySelectorAll('[data-wb-pane]')).toHaveLength(3);
	expect(context.textContent).toContain('Previous publish · Declined');
	expect(context.textContent).not.toMatch(/online|offline|Nudge|Related thread|undefined/iu);
	checkWidth();
	await userEvent.click(page.getByRole('tab', { name: 'Decided 1' }));
	expect(shown()).toEqual(['past']);
	await userEvent.click(page.getByRole('tab', { name: 'All 10' }));
	expect(shown()).toHaveLength(10);
	await userEvent.click(page.getByRole('tab', { name: 'Waiting 9' }));
	const search = page.getByRole('searchbox', { name: 'Search approvals' });
	await userEvent.fill(search, 'Batch 3');
	expect(shown()).toEqual(['row-3']);
	await userEvent.fill(search, 'nothing here');
	await userEvent.click(page.getByRole('button', { name: 'Clear search and filters' }));
	async function checkFilter(label: string, option: string, count: number): Promise<void> {
		await userEvent.click(page.getByRole('button', { name: label, exact: true }));
		await userEvent.click(page.getByRole('menuitemradio', { name: option, exact: true }));
		expect(shown()).toHaveLength(count);
		await userEvent.click(page.getByRole('button', { name: `Clear ${label} filter` }));
		expect(shown()).toHaveLength(9);
	}
	await checkFilter('Kind', 'Provider question', 1);
	await checkFilter('Machine', 'Laptop', 1);
	await checkFilter('Workspace', 'Research (8)', 7);
	expect(document.querySelectorAll('[data-approvals-card-item]')).toHaveLength(9);
	await userEvent.click(page.elementLocator(element('[data-approval-row="A+B"]')));
	const stack = element('[data-approvals-stack]');
	const login = element('[data-sb-approval-kind="machineLogin"]');
	await expect
		.poll(() => login.getBoundingClientRect().bottom <= stack.getBoundingClientRect().bottom)
		.toBe(true);
	expect(stack.scrollTop).toBeGreaterThan(0);
	expect(login.querySelector('a')?.getAttribute('href')).toBe('/device?user_code=A%2BB');
	expect(context.textContent).toContain('No related decisions found.');
	render('all', true);
	expect(context.textContent).toContain('History unavailable.');
	expect(context.textContent).not.toContain('No related decisions found.');
	render('focus');
	expect(document.querySelectorAll('[data-approvals-card-item]')).toHaveLength(1);
	expect(element('[data-approvals-card-selected="true"]').textContent).toContain('A+B');
	render('all');
	expect(document.querySelectorAll('[data-approvals-card-item]')).toHaveLength(9);
});

it('drills into a phone card and returns to the queue without horizontal overflow', async () => {
	await page.viewport(390, 844);
	mount();
	expect(document.querySelector('[data-wb-pane="reader"]')).toBeNull();
	checkWidth();
	await userEvent.click(page.elementLocator(element('[data-approval-row="first"]')));
	expect(document.querySelector('[data-wb-pane="list"]')).toBeNull();
	expect(element('[data-approvals-card-selected="true"]').textContent).toContain('Publish report');
	checkWidth();
	await userEvent.click(page.getByRole('button', { name: 'Back to Queue' }));
	expect(shown()).toHaveLength(9);
});

it('shows the selected kind and title at medium width and omits absent workspace labels', async () => {
	await page.viewport(1024, 768);
	mount();
	const header = element('[data-approvals-reader-header]');
	expect(header.textContent).toContain('Publish report');
	const row = element('[data-approval-row="unattributed"]');
	await userEvent.click(page.elementLocator(row));
	expect(header.textContent).toContain('Provider question');
	expect(header.textContent).toContain('Continue?');
	expect(row.textContent).not.toContain('No workspace');
	expect(row.textContent).not.toContain('Workspace session');
	expect(element('[data-sb-approval-card="unattributed"]').textContent).not.toContain(
		'Workspace session',
	);
	expect(element('input[type="search"]').getAttribute('placeholder')).toBe('Search requests…');
	checkWidth();
});

it('fills the phone queue with two results and separates the banner from the tabs', async () => {
	await page.viewport(390, 844);
	mount('Waiting approvals are still shown.');
	await userEvent.click(page.getByRole('tab', { name: 'All 10' }));
	await userEvent.fill(page.getByRole('searchbox', { name: 'Search approvals' }), 'publish');
	expect(shown()).toEqual(['first', 'past']);
	const list = element('[data-wb-pane="list"]');
	const grid = element('[data-sb-workbench-grid]');
	expect(list.getBoundingClientRect().height).toBeGreaterThanOrEqual(grid.clientHeight);
	const banner = page.getByText('Waiting approvals are still shown.', { exact: true }).element();
	expect(banner.getBoundingClientRect().bottom).toBeLessThan(
		element('[role="tablist"]').getBoundingClientRect().top,
	);
});

it.each([
	{ width: 390, height: 844 },
	{ width: 1440, height: 900 },
])(
	'keeps full filter keys behind compact queue and context labels at $width px',
	async ({ width, height }: { width: number; height: number }): Promise<void> => {
		await page.viewport(width, height);
		const machineLabel = '019a3dce-2000-7000-8000-0000000000a1';
		const sessionId = '019a3dce-2000-7000-8000-0000000000b2';
		const shared = { machineLabel, workspaceId: 'ws-test', expiresLabel: 'Expires in 2m' };
		const container = document.createElement('div');
		container.className = 'flex h-dvh min-w-0 flex-col';
		document.body.append(container);
		const mounted = createRoot(container);
		root = mounted;
		flushSync((): void =>
			mounted.render(
				createElement(ApprovalsWorkbenchPanel, {
					organizationId: 'org',
					organizationName: 'Example',
					pendingLogins: [],
					requests: [approval('other', 'Other machine')],
					nextOperationId: (): string => 'operation',
					onDecide: vi.fn(),
					phoneControls: createElement(RefreshApprovals, { refreshing: false, onRefresh: vi.fn() }),
					sessionActions: {
						requests: [
							{
								...shared,
								kind: 'sessionAction',
								requestId: 'admit',
								workspace: 'Switchboard',
								status: 'waiting',
								consumedAt: null,
								decidedAt: null,
								subject: {
									kind: 'sessionAdmission',
									harness: 'antigravity',
									agentSessionId: sessionId,
								},
							},
						],
						busyRequestIds: new Set<string>(),
						onDecide: vi.fn(),
					},
					sessionJoins: {
						requests: [
							{
								...shared,
								requestId: 'join',
								workspaceName: 'Switchboard',
								status: 'waiting',
								harness: 'codex',
								sessionId,
							},
						],
						onApprove: vi.fn(),
						onDecline: vi.fn(),
					},
				}),
			),
		);
		expect(element('[data-approval-row="admit"]').textContent).toContain(
			'Antigravity · …000000b2 · …000000a1',
		);
		expect(element('[data-approval-row="join"]').textContent).toContain(
			'codex · …000000b2 · …000000a1',
		);
		await userEvent.click(page.getByRole('button', { name: 'Machine', exact: true }));
		await userEvent.click(page.getByRole('menuitemradio', { name: '…000000a1', exact: true }));
		expect(shown()).toEqual(['admit', 'join']);
		checkWidth();
		await userEvent.click(page.elementLocator(element('[data-approval-row="join"]')));
		if (width === 390) {
			const header = element('[data-approvals-reader-header]');
			expect(header.textContent).toContain('Refresh');
			expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
		} else {
			const context = element('[data-wb-pane="inspector"]');
			expect(context.textContent).toContain('codex · …000000a1');
			expect(context.querySelector(`[title="${sessionId}"]`)?.textContent).toBe('…000000b2');
			expect(context.querySelector(`[title="${machineLabel}"]`)?.textContent).toBe('…000000a1');
		}
		for (const id of ['join', 'admit']) {
			const card = element(`[data-sb-approval-card="${id}"]`);
			expect(card.innerText).not.toMatch(/…000000a1|…000000b2|019a3dce/u);
			expect(card.querySelector('details')?.open).toBe(false);
			expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
		}
		checkWidth();
	},
);
