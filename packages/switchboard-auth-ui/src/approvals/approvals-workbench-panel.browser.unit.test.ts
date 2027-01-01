import { createElement, Fragment, useState, type ReactNode, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { ProviderApprovalCard } from './approval-cards';
import type { ApprovalRequestRecord } from './approval-schema';
import { RefreshApprovals } from './approvals-workbench-controls';
import type { ApprovalsViewMode } from './approvals-workbench-model';
import {
	ApprovalsWorkbenchPanel,
	type ApprovalsWorkbenchPanelProps,
} from './approvals-workbench-panel';
import type { PortalArgumentsState } from './portal-approval-schema';
import { personalPortalRecord, sharedPortalRecord } from './portal-approval-test-fixtures';

let root: Root | undefined;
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
function mount(
	topBanner?: ReactNode,
	includeDecisions = true,
	dockOverrideSlot?: ReactNode,
	options: Partial<
		Pick<
			ApprovalsWorkbenchPanelProps,
			| 'requests'
			| 'pendingLogins'
			| 'machineLabels'
			| 'sessionActions'
			| 'portalApprovals'
			| 'waitingCountIncomplete'
			| 'historyCountIncomplete'
			| 'deviceHref'
			| 'phoneControls'
			| 'phoneQueueControls'
			| 'loading'
		>
	> = {},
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
					requests: includeDecisions
						? requests
						: requests.filter(
								(request: ApprovalRequestRecord): boolean => request.status === 'waiting',
							),
					pendingLogins: [{ userCode: 'A+B', machineLabel: 'Laptop' }],
					nextOperationId: () => 'operation',
					onDecide: vi.fn(),
					viewMode,
					historyUnavailable,
					...options,
					topBanner,
					dockOverrideSlot,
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
function SessionJoinQueue({ phone }: { readonly phone: boolean }): ReactElement {
	const [approved, setApproved] = useState(false);
	const first = {
		requestId: 'first',
		status: approved ? 'approved' : 'waiting',
		expiresLabel: 'Expires in 3m',
		harness: 'claude-code',
		sessionId: 'sample-session',
		machineLabel: 'Laptop',
		workspaceName: 'Research',
		workspaceId: 'workspace-1',
	} as const;
	return createElement(ApprovalsWorkbenchPanel, {
		organizationId: 'org',
		organizationName: 'Example',
		requests: [],
		pendingLogins: [],
		nextOperationId: () => 'operation',
		onDecide: vi.fn(),
		viewMode: 'focus',
		sessionJoins: {
			requests: phone
				? [first]
				: [
						first,
						{ ...first, requestId: 'second', status: 'waiting', expiresLabel: 'Expires in 8m' },
					],
			onApprove: (id): void => {
				expect(id).toBe('first');
				setApproved(true);
			},
			onDecline: vi.fn(),
		},
	});
}

function mountSessionJoins(phone: boolean): void {
	const container = document.createElement('div');
	container.className = 'flex h-dvh min-w-0 flex-col';
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
	flushSync(() => mounted.render(createElement(SessionJoinQueue, { phone })));
}

it('keeps the implicit single card through grace but removes its row immediately', async () => {
	await page.viewport(1440, 900);
	mountSessionJoins(false);
	expect(shown()).toEqual(['first', 'second']);
	await expect.element(page.getByRole('button', { name: 'Approve join' })).toBeVisible();
	const card = element('[data-sb-approval-card="first"]');
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	try {
		const approve = page.getByRole('button', { name: 'Approve join' }).element();
		if (!(approve instanceof HTMLButtonElement)) throw new Error('Missing approval action');
		flushSync(() => approve.click());
		expect(shown()).toEqual(['second']);
		expect(shownStatus()).toBe('Status: Waiting 1');
		flushSync(() => vi.advanceTimersByTime(29999));
		expect(element('[data-sb-approval-card="first"]')).toBe(card);
		expect(card.innerText).toContain('Approved');
		expect(document.querySelector('[data-sb-approval-card="second"]')).toBeNull();
		flushSync(() => vi.advanceTimersByTime(1));
		expect(element('[data-sb-approval-card="second"]').dataset['sbApprovalStatus']).toBe('waiting');
		expect(card.isConnected).toBe(false);
	} finally {
		vi.useRealTimers();
	}
});

it('leaves the approved receipt for an empty Waiting queue on phone back', async () => {
	await page.viewport(393, 852);
	mountSessionJoins(true);
	await userEvent.click(page.elementLocator(element('[data-approval-row="first"]')));
	await userEvent.click(page.getByRole('button', { name: 'Approve join' }));
	await expect
		.element(page.elementLocator(element('[data-sb-approval-card="first"]')))
		.toHaveTextContent(/Approved/u);
	await userEvent.click(page.getByRole('button', { name: 'Back to Queue' }));
	await expect.poll(shownStatus).toBe('Status: Waiting 0');
	await expect.element(page.getByText('Nothing is waiting on you.')).toBeVisible();
	expect(shown()).toEqual([]);
	expect(document.querySelector('[data-sb-approval-status="approved"]')).toBeNull();
});

function shownStatus(): string | null {
	return element('[data-filter="Status"] button').getAttribute('aria-label');
}

function typePills(): (string | null)[] {
	return Array.from(document.querySelectorAll('[data-approval-type]'), (pill) =>
		pill.getAttribute('aria-label'),
	);
}

async function chooseStatus(label: string): Promise<void> {
	await userEvent.click(page.elementLocator(element('[data-filter="Status"] button')));
	await userEvent.click(
		page.getByRole('menuitemradio', { name: new RegExp(`^${label}(?: |$)`, 'u') }),
	);
	await expect.poll(shownStatus).toMatch(new RegExp(`^Status: ${label}(?: |$)`, 'u'));
}

async function statusOptions(): Promise<(string | undefined)[]> {
	await userEvent.click(page.elementLocator(element('[data-filter="Status"] button')));
	await expect.poll(() => page.getByRole('menuitemradio').elements().length).toBe(3);
	const labels = page
		.getByRole('menuitemradio')
		.elements()
		.map((option) => option.textContent?.trim());
	await userEvent.keyboard('{Escape}');
	await expect.poll(() => page.getByRole('menuitemradio').elements().length).toBe(0);
	return labels;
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

it('filters a desktop queue and scrolls the framed stack to the selected machine before switching to Focus', async () => {
	await page.viewport(1440, 900);
	const render = mount();
	const context = element('[data-wb-pane="inspector"]');
	expect(document.querySelectorAll('[data-wb-pane]')).toHaveLength(3);
	const header = element('[data-approvals-reader-header]');
	await expect.element(page.elementLocator(header)).toBeVisible();
	expect(header.textContent).toContain('Tool approval');
	expect(header.textContent).toContain('Publish report');
	expect(context.querySelector('h3')?.textContent).toBe('Source');
	expect(context.textContent).toContain('Previous publish');
	expect(context.textContent).toContain('Declined');
	expect(context.textContent).not.toMatch(/online|offline|Nudge|Related thread|undefined/iu);
	checkWidth();
	await chooseStatus('Decided');
	await expect.poll(() => shown()).toEqual(['past']);
	const past = element('[data-sb-approval-card="past"]');
	expect(past.innerText.match(/Declined/gu)).toHaveLength(1);
	expect(past.querySelector('[role="status"]')).toBeNull();
	await chooseStatus('All');
	await expect.poll(() => shown()).toHaveLength(10);
	await chooseStatus('Waiting');
	await expect.poll(() => shown()).toHaveLength(9);
	expect(page.getByRole('searchbox').elements()).toHaveLength(0);
	// Two filters that share nothing: the empty queue offers one way back to the start.
	await userEvent.click(page.elementLocator(element('[data-approval-type="sessions"]')));
	await expect.element(page.getByText('No approvals match.')).toBeVisible();
	await userEvent.click(page.getByRole('button', { name: 'Reset filters' }));
	await expect.poll(shown).toHaveLength(9);
	async function checkFilter(label: string, option: string, count: number): Promise<void> {
		await userEvent.click(page.getByRole('button', { name: label, exact: true }));
		await userEvent.click(page.getByRole('menuitemradio', { name: option, exact: true }));
		await expect.poll(shown).toHaveLength(count);
		await userEvent.click(page.getByRole('button', { name: `Clear ${label} filter` }));
		await expect.poll(shown).toHaveLength(9);
	}
	await checkFilter('Machine', 'Laptop', 1);
	await checkFilter('Workspace', 'Research', 7);
	expect(document.querySelectorAll('[data-approvals-card-item]')).toHaveLength(9);
	await userEvent.click(page.elementLocator(element('[data-approval-row="A+B"]')));
	const stack = element('[data-approvals-stack]');
	const login = element('[data-sb-approval-kind="machineLogin"]');
	await expect
		.poll(() => login.getBoundingClientRect().bottom <= stack.getBoundingClientRect().bottom)
		.toBe(true);
	expect(stack.scrollTop).toBeGreaterThan(0);
	expect(getComputedStyle(stack).scrollbarWidth).toBe('thin');
	const readerScroll = element('[data-wb-pane-scroll="reader"]');
	expect(readerScroll.scrollHeight).toBeLessThanOrEqual(readerScroll.clientHeight + 1);
	expect(login.querySelector('a')?.getAttribute('href')).toBe('/device?user_code=A%2BB');
	expect(context.textContent).toContain('No related decisions found.');
	render('all', true);
	expect(context.textContent).toContain('History unavailable. Refresh to try again.');
	expect(context.textContent).not.toContain('No related decisions found.');
	render('focus');
	expect(document.querySelectorAll('[data-approvals-card-item]')).toHaveLength(1);
	expect(element('[data-approvals-card-selected="true"]').textContent).toContain('A+B');
	render('all');
	expect(document.querySelectorAll('[data-approvals-card-item]')).toHaveLength(9);
});

it('counts the waiting login it shows when only a decided request identifies its Mac', async () => {
	mount(undefined, true, undefined, {
		requests: [{ ...approval('past', 'Previous publish', 'mac-1'), status: 'declined' }],
		machineLabels: new Map([['mac-1', 'Laptop']]),
	});
	await userEvent.click(page.getByRole('button', { name: 'Machine', exact: true }));
	await userEvent.click(page.getByRole('menuitemradio', { name: 'Laptop', exact: true }));
	await expect.poll(shown).toEqual(['A+B']);
	const pills = [...document.querySelectorAll('[data-approval-type]')];
	const expectedPills = ['All 1', 'Portal 0', 'Agent 0', 'Sessions 0', 'Machines 1'];
	expect(pills.map((pill) => pill.textContent)).toEqual(expectedPills);
	const statusTrigger = element('[data-filter="Status"] button');
	expect(statusTrigger.textContent?.replace(/\s+/gu, ' ').trim()).toBe('Waiting 1');
	for (const el of [statusTrigger, ...pills]) {
		const visible = (el.textContent ?? '').replace(/\s+/gu, ' ').trim().toLowerCase();
		expect(el.getAttribute('aria-label')?.toLowerCase()).toContain(visible);
	}
});

it('shows N+ on Status and every type pill while more approvals are available', async () => {
	mount(undefined, true, undefined, { waitingCountIncomplete: true, historyCountIncomplete: true });
	await page.viewport(390, 844);
	expect(shownStatus()).toBe('Status: Waiting 9+');
	expect(typePills()).toEqual(['All 9+', 'Portal', 'Agent 8+', 'Sessions', 'Machines 1+']);
	expect(await statusOptions()).toEqual(['Waiting (9+)', 'Decided (1+)', 'All (10+)']);
	checkFilterRowsFit();
});

it('keeps the decided count when only the waiting count is incomplete', async (): Promise<void> => {
	mount(undefined, true, undefined, { waitingCountIncomplete: true });
	expect(await statusOptions()).toEqual(['Waiting (9+)', 'Decided (1)', 'All (10+)']);
	await chooseStatus('Decided');
	await expect
		.poll(typePills)
		.toEqual(['All 1', 'Portal 0', 'Agent 1', 'Sessions 0', 'Machines 0']);
});

it('routes machine review to the supplied device page with its query intact', (): void => {
	mount(undefined, true, undefined, { deviceHref: 'https://auth.example.test/device?from=queue' });
	expect(element('[data-sb-approval-kind="machineLogin"] a').getAttribute('href')).toBe(
		'https://auth.example.test/device?from=queue&user_code=A%2BB',
	);
});

it('keeps waiting rows and reports unavailable history on Decided', async (): Promise<void> => {
	await page.viewport(1440, 900);
	const render = mount(undefined, false);
	render('all', true);
	expect(shown()).toHaveLength(9);
	expect(await statusOptions()).toEqual(['Waiting (9)', 'Decided', 'All (9+)']);
	await chooseStatus('Decided');
	await expect.poll(() => shown()).toEqual([]);
	expect(document.querySelector('[data-approvals-reader-header]')).toBeNull();
	await expect
		.element(page.getByText('Approval history could not be loaded right now.'))
		.toBeVisible();
	render('all');
	await expect.element(page.getByText('No decided approvals yet.')).toBeVisible();
	render('all', true);
	await userEvent.click(page.elementLocator(element('[data-approval-type="sessions"]')));
	await expect.element(page.getByText('No approvals match.')).toBeVisible();
});

it.each([
	['full', 1440],
	['compact', 1024],
] as const)(
	'keeps the stack in place on a %s desktop when the first approval arrives',
	async (_tier, width): Promise<void> => {
		await page.viewport(width, 900);
		const waiting = {
			requests: [approval('first', 'Publish report')],
			pendingLogins: [],
			loading: false,
		};
		const stackTop = (): number => element('[data-approvals-stack]').getBoundingClientRect().top;
		const readerHeader = (): Element | null =>
			document.querySelector('[data-approvals-reader-header]');
		const options = { requests: [], pendingLogins: [], loading: true };
		const render = mount(undefined, true, undefined, options);
		await document.fonts.ready;
		const loadingTop = stackTop();
		expect(readerHeader()).toBeNull();
		expect(element('[data-wb-pane="reader"]').querySelectorAll('button, a')).toHaveLength(0);

		Object.assign(options, waiting);
		render('all');
		expect(readerHeader()?.textContent).toContain('Publish report');
		expect(Math.abs(stackTop() - loadingTop)).toBeLessThanOrEqual(1);

		Object.assign(options, { requests: [] });
		render('all');
		expect(readerHeader()).toBeNull();
		// Only the pane's own border stays above an empty stack.
		expect(
			stackTop() - element('[data-wb-pane="reader"]').getBoundingClientRect().top,
		).toBeLessThanOrEqual(1);
	},
);

it('shows the first cards together, never one placeholder per card', async (): Promise<void> => {
	await page.viewport(1440, 900);
	// No other test in this file shows this kind, so its card still has to load.
	mount(undefined, true, undefined, {
		requests: [
			approval('first', 'Publish report'),
			{
				kind: 'providerToolRequest',
				requestId: 'tool',
				status: 'waiting',
				expiresLabel: 'Expires in 9m',
				offer: {
					title: 'Run tests',
					tool: null,
					kind: 'execute',
					input: { kind: 'reported', json: '{}' },
					changes: [],
					texts: [],
					attachments: [],
					locations: [],
					options: [{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } }],
				},
			},
		],
		pendingLogins: [],
	});
	const stack = element('[data-approvals-stack]');
	expect(shown()).toEqual(['first', 'tool']);
	expect(stack.querySelectorAll('[role="status"]')).toHaveLength(1);
	expect(stack.textContent).toContain('Loading approvals…');
	expect(stack.querySelector('[data-sb-approval-card]')).toBeNull();
	await vi.waitFor(() => element('[data-sb-approval-card="tool"]'));
	expect(stack.querySelector('[data-sb-approval-card="first"]')).not.toBeNull();
	expect(stack.textContent).not.toContain('Loading approvals…');
});

it('keeps the cards on screen while a new kind of request loads its card', async (): Promise<void> => {
	await page.viewport(1440, 900);
	const first = approval('first', 'Publish report');
	const options: { requests: ApprovalRequestRecord[]; pendingLogins: [] } = {
		requests: [first],
		pendingLogins: [],
	};
	const render = mount(undefined, true, undefined, options);
	const card = await vi.waitFor(() => element('[data-sb-approval-card="first"]'));
	// No other test in this file shows this kind, so its card still has to load.
	options.requests = [
		first,
		{
			kind: 'unknownApproval',
			requestId: 'new-kind',
			status: 'waiting',
			expiresLabel: 'Expires in 9m',
			rawKind: 'futureKind',
		},
	];
	render('all');
	expect(document.querySelector('[data-sb-approval-card="new-kind"]')).toBeNull();
	expect(card.checkVisibility()).toBe(true);
	await vi.waitFor(() => element('[data-sb-approval-card="new-kind"]'));
	expect(element('[data-sb-approval-card="first"]')).toBe(card);
});

it('keeps the selected approval header when a dock replaces Context on wide desktop', async (): Promise<void> => {
	await page.viewport(1440, 900);
	mount(undefined, true, createElement('div', null, 'Agent dock'));
	await expect.element(page.getByText('Agent dock')).toBeVisible();
	const header = page.elementLocator(element('[data-approvals-reader-header]'));
	await expect.element(header).toBeVisible();
	await expect.element(header.getByText('Tool approval', { exact: true })).toBeVisible();
	await expect.element(header.getByText('Publish report', { exact: true })).toBeVisible();
	expect(document.querySelector('[data-wb-inspector-toggle]')).toBeNull();
});

it('keeps meaningful card footers and a bare outcome in a headerless pane', async (): Promise<void> => {
	const container = document.createElement('div');
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
	const request = approval('decided', 'Publish report');
	const props = { onSelectOption: vi.fn(), keepDecidedExpanded: true };
	const decided: typeof request = { ...request, status: 'decided', chosenOptionId: 1 };
	flushSync((): void =>
		mounted.render(
			createElement(
				'div',
				null,
				createElement(ProviderApprovalCard, {
					...props,
					request: decided,
					outcomeDetail: 'Approved by Avery',
				}),
				createElement(ProviderApprovalCard, {
					...props,
					request: { ...request, requestId: 'expired', status: 'expired' },
				}),
				createElement(ProviderApprovalCard, {
					...props,
					surface: 'pane',
					request: { ...decided, requestId: 'pane' },
				}),
			),
		),
	);
	await expect.element(page.getByText('Approved by Avery', { exact: true })).toBeVisible();
	await expect.element(page.getByText('Expired · no decision', { exact: true })).toBeVisible();
	const pane = page.elementLocator(element('[data-sb-approval-surface="pane"]'));
	await expect.element(pane.getByRole('status')).toHaveTextContent('Allowed');
	await expect.element(pane.getByRole('status')).toBeVisible();
});

it.each([
	{ mode: 'override', phoneQueueControls: 'Refresh', expected: 'Refresh' },
	{ mode: 'fallback', phoneQueueControls: undefined, expected: 'Reader controls' },
	{ mode: 'empty', phoneQueueControls: null, expected: null },
])(
	'uses the phone queue $mode and keeps reader controls on the selected card',
	async ({ phoneQueueControls, expected }): Promise<void> => {
		await page.viewport(390, 844);
		mount(undefined, true, undefined, { phoneControls: 'Reader controls', phoneQueueControls });
		const queue = element('[data-wb-pane="list"]');
		expect(queue.innerText.includes('Refresh')).toBe(expected === 'Refresh');
		expect(queue.innerText.includes('Reader controls')).toBe(expected === 'Reader controls');

		await userEvent.click(page.elementLocator(element('[data-approval-row="first"]')));
		const header = element('[data-approvals-reader-header]');
		expect(header.innerText).toContain('Reader controls');
		expect(header.innerText).not.toContain('Refresh');
	},
);

it('drills into a phone card and returns to the queue without horizontal overflow', async () => {
	await page.viewport(390, 844);
	mount();
	expect(document.querySelector('[data-wb-phone-banner]')).toBeNull();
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
	expect(header.textContent).toContain('Question');
	expect(header.textContent).toContain('Continue?');
	expect(row.textContent).not.toContain('No workspace');
	expect(row.textContent).not.toContain('Workspace session');
	expect(element('[data-sb-approval-card="unattributed"]').textContent).not.toContain(
		'Workspace session',
	);
	checkWidth();
});

it.each([false, '', null])(
	'omits the phone banner container for %j',
	async (banner: ReactNode): Promise<void> => {
		await page.viewport(390, 844);
		mount(banner);
		expect(document.querySelector('[data-wb-phone-banner]')).toBeNull();
	},
);

it('reserves no phone banner space for a hidden empty status', async (): Promise<void> => {
	await page.viewport(390, 844);
	mount(createElement(Fragment, null, createElement('div', { className: 'empty:hidden' })));
	const banner = element('[data-sb-workbench-grid] > [data-wb-phone-banner]');
	expect(banner.getBoundingClientRect().height).toBe(0);
});

function StatefulBanner(): ReactElement {
	const [confirmed, setConfirmed] = useState(false);
	return createElement(
		'button',
		{ type: 'button', onClick: (): void => setConfirmed(true) },
		confirmed ? 'Waiting approvals are still shown.' : 'Show waiting approvals',
	);
}

it('fills the phone queue and preserves banner state through reader navigation', async (): Promise<void> => {
	await page.viewport(390, 844);
	mount(createElement(StatefulBanner));
	await userEvent.click(page.getByRole('button', { name: 'Show waiting approvals' }));
	await chooseStatus('All');
	await userEvent.click(page.elementLocator(element('[data-approval-type="agent"]')));
	await expect.poll(() => shown()).toHaveLength(9);
	const list = element('[data-wb-pane="list"]');
	const grid = element('[data-sb-workbench-grid]');
	expect(grid.contains(element('[data-wb-phone-banner]'))).toBe(true);
	expect(Math.round(grid.getBoundingClientRect().top)).toBe(0);
	expect(list.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(
		grid.getBoundingClientRect().bottom - 1,
	);
	const banner = page.getByText('Waiting approvals are still shown.', { exact: true }).element();
	expect(banner.getBoundingClientRect().bottom).toBeLessThan(
		element('[data-approvals-filter-bar]').getBoundingClientRect().top,
	);
	checkWidth();
	await userEvent.click(page.elementLocator(element('[data-approval-row="first"]')));
	expect(element('[data-wb-phone-banner] button')).toBe(banner);
	expect(banner.textContent).toBe('Waiting approvals are still shown.');
	expect(banner.getBoundingClientRect().bottom).toBeLessThanOrEqual(
		element('[data-approvals-reader-header]').getBoundingClientRect().top,
	);
	checkWidth();
	await userEvent.click(page.getByRole('button', { name: 'Back to Queue' }));
	expect(element('[data-wb-phone-banner] button')).toBe(banner);
	expect(banner.textContent).toBe('Waiting approvals are still shown.');
	expect(shown()).toHaveLength(9);
	checkWidth();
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
		await expect.poll(shown).toEqual(['admit', 'join']);
		checkWidth();
		await userEvent.click(page.elementLocator(element('[data-approval-row="join"]')));
		if (width === 390) {
			const header = element('[data-approvals-reader-header]');
			expect(header.textContent).toContain('Refresh');
			expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
		} else {
			const context = element('[data-wb-pane="inspector"]');
			expect(context.querySelector('h3')?.textContent).toBe('Requested by');
			expect(context.textContent).toContain('codex');
			expect(context.querySelector(`[title="${sessionId}"]`)?.textContent).toBe('…000000b2');
			expect(context.querySelector(`[title="${machineLabel}"]`)?.textContent).toBe('…000000a1');
		}
		async function checkTechnicalDetails(id: string): Promise<void> {
			const card = await vi.waitFor(() => element(`[data-sb-approval-card="${id}"]`));
			expect(card.innerText).not.toMatch(/…000000a1|…000000b2|019a3dce/u);
			expect(card.querySelector('details')?.open).toBe(false);
			await userEvent.click(page.elementLocator(card).getByText('Technical details'));
			expect(card.querySelector('details')?.open).toBe(true);
			expect(card.innerText).toContain(sessionId);
			expect(card.innerText).toContain(machineLabel);
			expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
			if (width === 390) {
				const copyButtons = [...card.querySelectorAll('button[data-slot="copyable-id-button"]')];
				expect(copyButtons.length).toBeGreaterThanOrEqual(2);
				for (const button of copyButtons) {
					button.scrollIntoView({ block: 'center' });
					const rect = button.getBoundingClientRect();
					const cx = rect.left + rect.width / 2;
					const cy = rect.top + rect.height / 2;
					for (const dy of [-18, 0, 18]) {
						expect(document.elementFromPoint(cx, cy + dy)?.closest('button')).toBe(button);
					}
				}
			}
		}
		await checkTechnicalDetails('join');
		await checkTechnicalDetails('admit');
		checkWidth();
	},
);

it('offers one named machine for a session admission and a provider approval on the same host', async (): Promise<void> => {
	const machineId = '019a3dce-2000-7000-8000-0000000000a1';
	const machineLabel = 'Build host A';
	mount(undefined, true, undefined, {
		pendingLogins: [],
		machineLabels: new Map([[machineId, machineLabel]]),
		requests: [
			{
				...approval('provider', 'Review build'),
				originKind: 'machine_session',
				workspaceId: 'workspace-1',
				workspace: 'Research',
				machineId,
			},
		],
		sessionActions: {
			requests: [
				{
					kind: 'sessionAction',
					requestId: 'admit',
					machineId,
					machineLabel,
					workspaceId: 'workspace-1',
					workspace: 'Research',
					expiresLabel: '2m',
					status: 'waiting',
					decidedAt: null,
					consumedAt: null,
					subject: {
						kind: 'sessionAdmission',
						harness: 'codex',
						agentSessionId: '019a3dce-2000-7000-8000-0000000000b2',
					},
				},
			],
			busyRequestIds: new Set<string>(),
			onDecide: vi.fn(),
		},
	});
	expect(element('[data-approval-row="admit"]').textContent).toContain(
		'Codex · …000000b2 · Build host A',
	);
	expect(element('[data-approval-row="provider"]').textContent).toContain(machineLabel);
	await userEvent.click(page.getByRole('button', { name: 'Machine', exact: true }));
	const option = page.getByRole('menuitemradio', { name: machineLabel, exact: true });
	await expect.element(option).toBeVisible();
	expect(page.getByRole('menuitemradio').elements()).toHaveLength(2);
	await userEvent.click(option);
	await expect.poll(shown).toEqual(['admit', 'provider']);
});

it.each([
	{ width: 390, height: 844 },
	{ width: 360, height: 800 },
])(
	'fits both filter rows with two-digit counts at $width px',
	async ({ width, height }): Promise<void> => {
		await page.viewport(width, height);
		mount(undefined, true, undefined, {
			waitingCountIncomplete: true,
			requests: Array.from({ length: 60 }, (_, index: number): ApprovalRequestRecord => ({
				...approval(String(index), 'Publish'),
				status: index < 12 ? 'waiting' : 'declined',
			})),
		});
		await document.fonts.ready;
		expect(shownStatus()).toBe('Status: Waiting 13+');
		expect(typePills()).toEqual(['All 13+', 'Portal', 'Agent 12+', 'Sessions', 'Machines 1+']);
		checkFilterRowsFit();
		for (const control of element('[data-approvals-filter-bar]').querySelectorAll('button')) {
			const rect = control.getBoundingClientRect();
			for (const offset of [-18, 18])
				expect(
					control.contains(
						document.elementFromPoint(
							rect.left + rect.width / 2,
							rect.top + rect.height / 2 + offset,
						),
					),
					`${control.getAttribute('aria-label') ?? ''} ${String(offset)}`,
				).toBe(true);
		}

		// Long names shorten inside their chips instead of pushing the row wider.
		await userEvent.click(page.getByRole('button', { name: 'Workspace', exact: true }));
		await userEvent.click(page.getByRole('menuitemradio', { name: 'Research', exact: true }));
		await userEvent.click(page.getByRole('button', { name: 'Machine', exact: true }));
		await userEvent.click(page.getByRole('menuitemradio', { name: 'Lab Mac', exact: true }));
		checkFilterRowsFit();
		expect(page.getByRole('button', { name: 'Clear Status filter' }).elements()).toHaveLength(0);
		await userEvent.click(page.getByRole('button', { name: 'Clear Workspace filter' }));
		await userEvent.click(page.getByRole('button', { name: 'Clear Machine filter' }));
		await expect.poll(shown).toHaveLength(13);
	},
);

it('preserves the short session ID beside a long workspace on a 360px phone', async () => {
	await page.viewport(360, 800);
	mount(undefined, true, undefined, {
		requests: [],
		pendingLogins: [],
		sessionActions: {
			requests: [
				{
					kind: 'sessionAction',
					requestId: 'admit-narrow',
					workspaceId: 'research',
					workspace: 'Enterprise Production Operations Workspace',
					machineLabel: 'Build host with a very long machine label',
					status: 'waiting',
					expiresLabel: 'Expires in 15h',
					decidedAt: null,
					consumedAt: null,
					subject: {
						kind: 'sessionAdmission',
						harness: 'antigravity',
						agentSessionId: '019a3dce-2000-7000-8000-0000000000b2',
					},
				},
			],
			busyRequestIds: new Set<string>(),
			onDecide: vi.fn(),
		},
	});
	await document.fonts.ready;
	const row = element('[data-approval-row="admit-narrow"]');
	const session = page.elementLocator(row).getByText('…000000b2', { exact: true });
	await expect.element(session).toBeVisible();
	const sessionElement = session.element();
	const metadata = sessionElement.parentElement;
	if (!metadata) throw new Error('Missing queue metadata');
	const bounds = sessionElement.getBoundingClientRect();
	const metadataBounds = metadata.getBoundingClientRect();
	expect(bounds.width).toBeGreaterThan(0);
	expect(bounds.left).toBeGreaterThanOrEqual(metadataBounds.left);
	expect(bounds.right).toBeLessThanOrEqual(metadataBounds.right);
	expect(sessionElement.scrollWidth).toBeLessThanOrEqual(sessionElement.clientWidth);
	await expect
		.element(page.elementLocator(row).getByText('15h left', { exact: true }))
		.toBeVisible();
	checkWidth();
});

it.each(['desktop', 'phone'])(
	'keeps the %s refresh treatment and disables it while refreshing',
	async (mode) => {
		const container = document.body.appendChild(document.createElement('div'));
		const mounted = createRoot(container);
		root = mounted;
		const onRefresh = vi.fn();
		const render = (refreshing: boolean): void =>
			flushSync(() =>
				mounted.render(
					createElement(RefreshApprovals, {
						onRefresh,
						refreshing,
						iconOnly: mode === 'phone',
					}),
				),
			);
		render(false);
		const control = page.getByRole('button', { name: 'Refresh' });
		await userEvent.click(control);
		expect(onRefresh).toHaveBeenCalledOnce();
		render(true);
		await expect.element(control).toBeDisabled();
		{
			await expect.element(control).toHaveAttribute('aria-busy', 'true');
			expect(control.element().querySelector('svg.animate-spin')).not.toBeNull();
		}
	},
);

it.each([
	['phone', 390, 844],
	['desktop', 1440, 900],
])(
	'shows Portal calls apart in the queue on a %s, and opens their card',
	async (_name, width, height) => {
		await page.viewport(width, height);
		const onDecide = vi.fn();
		const complete: PortalArgumentsState = { kind: 'complete', rawJson: '{"a":1}', totalBytes: 7 };
		const longCall = {
			...sharedPortalRecord,
			requestId: 'portal-long',
			caller: { label: 'Agent …94c1', detail: 'Build host with a very long machine label' },
			machineLabel: 'Build host with a very long machine label',
			toolName: `create_${'very_long_'.repeat(11)}`,
		};
		mount(undefined, true, undefined, {
			requests: [approval('first', 'Publish report')],
			pendingLogins: [],
			portalApprovals: {
				requests: [personalPortalRecord, sharedPortalRecord, longCall],
				busyRequestIds: new Set(),
				ArgumentsReader: ({ children }) => children(complete, vi.fn()),
				onDecide,
			},
		});
		expect(typePills()).toEqual(['All 4', 'Portal 3', 'Agent 1', 'Sessions 0', 'Machines 0']);
		checkFilterRowsFit();
		const row = element('[data-approval-row="portal-personal"]');
		expect(row.querySelector('[data-sb-portal-flow]')?.getAttribute('title')).toBe(
			'Workspace bot → gmail_personal / send_draft',
		);
		expect(row.textContent).toContain('Portal');
		expect(row.textContent).toContain('Only you');
		expect(row.textContent).toContain('14m left');
		expect(row.textContent).toContain('ops');
		expect(getComputedStyle(row).borderLeftWidth).toBe('1px');
		expect(getComputedStyle(row).borderLeftColor).toBe(getComputedStyle(row).borderTopColor);
		expect(getComputedStyle(row).borderLeftColor).not.toBe('rgb(45, 212, 191)');
		const shared = element('[data-approval-row="portal-shared"]');
		expect(shared.textContent).toContain('Studio Mac');
		expect(shared.textContent).not.toContain('Only you');
		expect(getComputedStyle(shared).borderLeftWidth).toBe('1px');
		expect(getComputedStyle(shared).borderLeftColor).toBe(getComputedStyle(shared).borderTopColor);
		expect(getComputedStyle(shared).borderLeftColor).not.toBe('rgb(45, 212, 191)');
		for (const item of document.querySelectorAll('[data-approval-row]'))
			expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth);
		// The line shortens the call, never the arrow between caller and call.
		const flow = element('[data-approval-row="portal-long"] [data-sb-portal-flow]');
		expect(flow.getBoundingClientRect().height).toBeLessThan(30);

		await userEvent.click(page.elementLocator(element('[data-approval-type="portal"]')));
		await expect.poll(shown).toHaveLength(3);
		await userEvent.click(page.elementLocator(row));
		const card = page.elementLocator(
			await vi.waitFor(() => element('[data-sb-approval-card="portal-personal"]')),
		);
		await userEvent.click(card.getByRole('button', { name: 'Approve once' }));
		expect(onDecide.mock.calls).toEqual([['portal-personal', 'approve']]);
		checkWidth();
	},
);

it('preserves the keyboard focus ring on a selected approval row', async (): Promise<void> => {
	await page.viewport(1440, 900);
	mount();
	const row = element('[data-approval-row="first"]');
	const unfocusedSelectedShadow = getComputedStyle(row).boxShadow;
	await userEvent.click(element('[data-approval-row="row-0"]'));
	await userEvent.tab({ shift: true });
	await userEvent.keyboard('{Enter}');
	expect(row.getAttribute('aria-pressed')).toBe('true');
	expect(row.matches(':focus-visible')).toBe(true);
	const focusedSelectedShadow = getComputedStyle(row).boxShadow;
	expect(focusedSelectedShadow).not.toBe(unfocusedSelectedShadow);
	expect(focusedSelectedShadow).toContain('2px');
});
