// @vitest-environment jsdom
import { act, createElement, useState, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { approvalToPrepare } from './approval-queue';
import { ApprovalsInboxView, type ApprovalsInboxViewProps } from './approvals-inbox-view';
import { SwitchboardPrototypeApp } from './prototype-app';
import {
	buildApprovalsUrlSearch,
	buildNonApprovalsUrlSearch,
	readPrototypeQuery,
} from './prototype-query';
import { createInitialPrototypeState } from './prototype-state';

function findButton(element: ParentNode, label: string): HTMLButtonElement {
	const button = [...element.querySelectorAll('button')].find(
		(candidate) =>
			candidate.getAttribute('aria-label') === label || candidate.textContent?.includes(label),
	);
	if (button === undefined) throw new Error(`Expected button with label ${label}`);
	return button;
}

function inboxProps(state: ApprovalsInboxViewProps['state']): ApprovalsInboxViewProps {
	return {
		state,
		paneSlot: null,
		preparedApprovalId: null,
		onClearPreparation: vi.fn(),
		onOpenBoardThread: vi.fn(),
		onOpenFactorSetup: vi.fn(),
		onSelectApprovalOption: vi.fn(),
		onSubmitQuestion: vi.fn(),
		onDeclineQuestion: vi.fn(),
		onAbortQuestion: vi.fn(),
		onDecideSessionAction: vi.fn(),
		onSettleSessionAction: vi.fn(),
		onDecideSessionJoin: vi.fn(),
		onToggleDeviceWorkspace: vi.fn(),
		onDecideDevice: vi.fn(),
	};
}

function PreparationOwner(props: ApprovalsInboxViewProps): ReactElement {
	const [preparedApprovalId, setPreparedApprovalId] = useState(props.preparedApprovalId);
	return createElement(ApprovalsInboxView, {
		...props,
		preparedApprovalId,
		onClearPreparation: (): void => {
			props.onClearPreparation();
			setPreparedApprovalId(null);
		},
	});
}

function withMountedInbox(
	props: ApprovalsInboxViewProps,
	check: (queue: Element, reader: Element) => void,
): void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		act(() => root.render(createElement(PreparationOwner, props)));
		const queue = container.querySelector('[data-wb-pane="list"]');
		const reader = container.querySelector('[data-wb-pane="reader"]');
		if (!queue || !reader) throw new Error('Missing approval queue or reader');
		check(queue, reader);
	} finally {
		act(() => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
	}
}

function searchApprovals(queue: Element, query: string): HTMLInputElement {
	const input = queue.querySelector('input[type="search"]');
	if (!(input instanceof HTMLInputElement)) throw new Error('Missing approval search');
	act(() => {
		input.setRangeText(query, 0, input.value.length);
		input.dispatchEvent(new Event('input', { bubbles: true }));
	});
	return input;
}

it.each([
	{ tab: 'Waiting 6', count: 6 },
	{ tab: 'Decided 1', count: 1 },
])('explains an unmatched search in $tab and clears it from the reader', ({ tab, count }) => {
	withMountedInbox(
		inboxProps(createInitialPrototypeState()),
		(queue: Element, reader: Element): void => {
			const status = findButton(queue, tab);
			act(() => status.click());
			expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(count);
			const input = searchApprovals(queue, 'no such request');
			expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(0);
			expect(queue.textContent).toContain('No approvals match.');
			expect(findButton(queue, 'Clear search and filters')).toBeTruthy();
			expect(reader.textContent).not.toContain('Nothing is waiting on you.');
			expect(reader.textContent).toContain('No approvals match your current filters.');
			act(() => findButton(reader, 'Clear search and filters').click());
			expect(input.value).toBe('');
			expect(status.getAttribute('aria-selected')).toBe('true');
			expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(count);
			expect(reader.querySelector('[data-sb-approval-card]')).not.toBeNull();
		},
	);
});

it('shows no clear action in either pane when nothing is waiting', () => {
	const state = createInitialPrototypeState();
	const props = inboxProps({
		...state,
		approvalRequests: [],
		sessionActionApprovals: [],
		sessionJoinApproval: { ...state.sessionJoinApproval, status: 'approved' },
		deviceApproval: { ...state.deviceApproval, status: 'denied' },
	});
	withMountedInbox(props, (queue: Element, reader: Element): void => {
		expect(queue.textContent).toContain('Waiting 0');
		for (const pane of [queue, reader]) {
			expect(pane.textContent).toContain('Nothing is waiting on you.');
			expect(pane.textContent).not.toContain('Clear search and filters');
		}
	});
});

it('distinguishes an empty Decided tab from a filtered result', () => {
	const state = createInitialPrototypeState();
	const props = inboxProps({
		...state,
		approvalRequests: state.approvalRequests.filter((request) => request.status === 'waiting'),
	});
	withMountedInbox(
		{ ...props, initialStatus: 'terminal' },
		(queue: Element, reader: Element): void => {
			expect(queue.textContent).toContain('Decided 0');
			for (const pane of [queue, reader]) {
				expect(pane.textContent).toContain('No decided approvals yet.');
				expect(pane.textContent).not.toContain('Clear search and filters');
			}
			searchApprovals(queue, 'no such request');
			expect(reader.textContent).toBe('No decided approvals yet.');
			expect(reader.querySelector('button')).toBeNull();
		},
	);
});

it('disarms the previous session action when switching rows and keeps the new row idle', () => {
	const props = inboxProps(createInitialPrototypeState());
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	try {
		withMountedInbox(props, (queue: Element, reader: Element): void => {
			const approve = findButton(reader, 'Approve full access');
			act(() => approve.click());
			act(() => {
				vi.advanceTimersByTime(500);
			});
			expect(findButton(reader, 'Confirm with passkey')).toBe(approve);
			expect(approve.dataset['sbConfirmPhase']).toBe('armed');

			act(() => findButton(queue, 'Admit local chat session').click());
			expect(findButton(reader, 'Approve admission').dataset['sbConfirmPhase']).toBe('idle');
			expect(reader.textContent).not.toContain('Confirm with passkey');
			act(() => findButton(queue, 'Elevate running session').click());
			expect(findButton(reader, 'Approve full access').dataset['sbConfirmPhase']).toBe('idle');
			expect(reader.textContent).not.toContain('Confirm with passkey');
			expect(props.onDecideSessionAction).not.toHaveBeenCalled();
			expect(props.onSettleSessionAction).not.toHaveBeenCalled();
		});
	} finally {
		vi.useRealTimers();
	}
});

it.each(['row', 'status', 'search', 'filter'] as const)(
	'clears agent preparation on a %s change',
	(change) => {
		const state = createInitialPrototypeState();
		const fullAccess = state.sessionActionApprovals.find(
			(request) => request.subject.kind === 'sessionFullAccess',
		);
		if (!fullAccess) throw new Error('Missing full access request');
		const props = { ...inboxProps(state), preparedApprovalId: fullAccess.requestId };
		withMountedInbox(props, (queue: Element, reader: Element): void => {
			const banner = 'Prepared by the agent. Press to confirm.';
			expect(reader.textContent).toContain(banner);
			expect(props.onClearPreparation).not.toHaveBeenCalled();
			switch (change) {
				case 'row':
					act(() => findButton(queue, 'Admit local chat session').click());
					expect(reader.textContent).toContain('Approve admission');
					break;
				case 'status':
					act(() => findButton(queue, 'All 7').click());
					expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(7);
					break;
				case 'search':
					searchApprovals(queue, 'ops-runner');
					expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(1);
					break;
				case 'filter':
					act(() => findButton(reader, 'Filter by workspace: production-ops').click());
					expect(queue.textContent).toContain('Workspace: production-ops');
					expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(1);
					break;
			}
			expect(props.onClearPreparation).toHaveBeenCalledTimes(1);
			expect(reader.textContent).not.toContain(banner);
			if (change === 'row') {
				act(() => findButton(queue, 'Elevate running session').click());
				expect(reader.textContent).not.toContain(banner);
			}
		});
	},
);

it('parses approval filters and keeps the Workspaces tab independent', () => {
	const query = readPrototypeQuery(
		'?clean=1&route=approvals&tab=all&q=macbook&machine=mac-studio-01&selected=req-1',
	);
	expect(query).toMatchObject({
		clean: true,
		route: 'approvals',
		workspacesTab: null,
		approvalsTab: 'all',
		approvalsQuery: 'macbook',
		approvalsMachine: 'mac-studio-01',
		approvalsSelected: 'req-1',
		approvalsKind: '',
		approvalsWorkspace: '',
	});
	expect(readPrototypeQuery('?route=workspaces&tab=manage')).toMatchObject({
		workspacesTab: 'manage',
		approvalsTab: null,
	});
	expect(readPrototypeQuery('?route=approvals&tab=boards&selected=%20')).toMatchObject({
		approvalsTab: null,
		approvalsSelected: null,
	});
});

it('round-trips approval search, filters, selection and Decided while preserving the frame parameters', () => {
	const original = '?clean=1&route=approvals&loc=docked&open=1&viewport=desktop&extra=keep';
	const search = buildApprovalsUrlSearch(original, {
		status: 'terminal',
		filters: {
			query: 'run & build',
			kind: 'Full access',
			machine: 'mac-studio-01',
			workspace: 'ws-prod',
		},
		selectedId: 'req-2',
	});
	expect(readPrototypeQuery(search)).toMatchObject({
		approvalsTab: 'decided',
		approvalsQuery: 'run & build',
		approvalsKind: 'Full access',
		approvalsMachine: 'mac-studio-01',
		approvalsWorkspace: 'ws-prod',
		approvalsSelected: 'req-2',
	});
	expect(
		buildApprovalsUrlSearch(search, {
			status: 'waiting',
			filters: { query: '', kind: '', machine: '', workspace: '' },
			selectedId: null,
		}),
	).toBe(original);
});

it.each(['decided', 'all'])(
	'removes the %s approval tab and filters but keeps the demo frame',
	(tab) => {
		const frame = '?clean=1&route=approvals&loc=docked&open=1&viewport=desktop';
		const search = `${frame}&tab=${tab}&q=release&kind=CLI&machine=mac-studio-01&workspace=ws-default&selected=req-1`;
		expect(buildNonApprovalsUrlSearch(search, 'workspaces')).toBe(
			'?clean=1&route=workspaces&loc=docked&open=1&viewport=desktop',
		);
		expect(buildNonApprovalsUrlSearch('?route=workspaces&tab=manage&q=old', 'workspaces')).toBe(
			'?route=workspaces&tab=manage',
		);
	},
);

it('replaces the Approvals URL when opening Workspaces without adding history', () => {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	const originalUrl = window.location.href;
	const historyLength = window.history.length;
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		window.history.replaceState(
			null,
			'',
			'?clean=1&route=approvals&loc=pane&viewport=desktop&tab=all&q=release&kind=CLI+session&machine=mac-studio-01&workspace=ws-default&selected=apr-session-join#demo',
		);
		act(() => root.render(createElement(SwitchboardPrototypeApp)));
		expect(container.querySelector('[data-sb-approval-kind="sessionJoin"]')).not.toBeNull();
		act(() => findButton(container, 'Workspaces').click());
		expect(container.querySelector('[data-sb-view="boards-inbox"]')).not.toBeNull();
		expect(window.location.search).toBe('?clean=1&route=workspaces&loc=pane&viewport=desktop');
		expect(window.location.hash).toBe('#demo');
		expect(window.history.length).toBe(historyLength);
	} finally {
		act(() => root.unmount());
		container.remove();
		window.history.replaceState(null, '', originalUrl);
		vi.unstubAllGlobals();
	}
});

it('restores a shared URL on mount and replaces a stale selection with the visible request', () => {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	const originalUrl = window.location.href;
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		window.history.replaceState(
			null,
			'',
			'?clean=1&route=approvals&tab=all&machine=mac-studio-01&workspace=ws-default&q=release&selected=apr-session-join',
		);
		act(() => root.render(createElement(SwitchboardPrototypeApp)));
		const queue = container.querySelector('[data-wb-pane="list"]');
		const input = queue?.querySelector('input[type="search"]');
		if (!queue || !(input instanceof HTMLInputElement)) throw new Error('Missing queue search');
		expect(input.value).toBe('release');
		expect(findButton(queue, 'All 7').getAttribute('aria-selected')).toBe('true');
		expect(queue.textContent).toContain('Machine: Mac Studio M2 Ultra');
		expect(queue.textContent).toContain('Workspace: default-test');
		expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(2);
		expect(
			container.querySelector('[data-sb-approval-card]')?.getAttribute('data-sb-approval-kind'),
		).toBe('sessionJoin');
		act(() => {
			input.setRangeText('pnpm', 0, input.value.length);
			input.dispatchEvent(new Event('input', { bubbles: true }));
		});
		expect(
			container.querySelector('[data-sb-approval-card]')?.getAttribute('data-sb-approval-kind'),
		).toBe('providerApproval');
		expect(readPrototypeQuery(window.location.search)).toMatchObject({
			approvalsSelected: 'apr-01a22c',
			approvalsQuery: 'pnpm',
		});
	} finally {
		act(() => root.unmount());
		container.remove();
		window.history.replaceState(null, '', originalUrl);
		vi.unstubAllGlobals();
	}
});

it('opens a machine slug as a clearable filter and only applies a link once per version', () => {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	const originalUrl = window.location.href;
	const historyLength = window.history.length;
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		window.history.replaceState(null, '', '?route=approvals&clean=1#demo');
		const state = createInitialPrototypeState();
		const props = { ...inboxProps(state), syncUrl: true };
		const link = { version: 1, machine: 'mac-studio-01' };
		act(() => root.render(createElement(ApprovalsInboxView, { ...props, deepLinkRequest: link })));
		const queue = container.querySelector('[data-wb-pane="list"]');
		if (!queue) throw new Error('Missing queue');
		expect(queue.textContent).toContain('Machine: Mac Studio M2 Ultra');
		expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(4);
		expect(queue.textContent).toContain('Admit local chat session');
		expect(queue.textContent).toContain('Run pnpm build');
		expect(queue.textContent).not.toContain('Machine login');
		expect(readPrototypeQuery(window.location.search).approvalsMachine).toBe(link.machine);
		act(() => findButton(queue, 'Clear Machine filter').click());
		act(() =>
			root.render(createElement(ApprovalsInboxView, { ...props, deepLinkRequest: { ...link } })),
		);
		expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(6);
		expect(new URLSearchParams(window.location.search).has('machine')).toBe(false);
		act(() =>
			root.render(
				createElement(ApprovalsInboxView, {
					...props,
					deepLinkRequest: { version: 2, selectedId: state.sessionJoinApproval.requestId },
				}),
			),
		);
		expect(
			container.querySelector('[data-sb-approval-card]')?.getAttribute('data-sb-approval-kind'),
		).toBe('sessionJoin');
		expect(readPrototypeQuery(window.location.search).approvalsSelected).toBe(
			state.sessionJoinApproval.requestId,
		);
		expect(window.location.hash).toBe('#demo');
		expect(window.history.length).toBe(historyLength);
	} finally {
		act(() => root.unmount());
		container.remove();
		window.history.replaceState(null, '', originalUrl);
		vi.unstubAllGlobals();
	}
});

it('prepares a waiting session from another route without arming or deciding, then opens the real fallback dialog after two presses', () => {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	const originalUrl = window.location.href;
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	try {
		window.history.replaceState(null, '', '?clean=1&route=people&open=1');
		act(() => root.render(createElement(SwitchboardPrototypeApp)));
		const input = container.querySelector('[data-agent-surface-autofocus]');
		if (!(input instanceof HTMLInputElement)) throw new Error('Missing agent composer');
		act(() => {
			input.setRangeText('approve the default-test admission');
			input.dispatchEvent(new Event('input', { bubbles: true }));
		});
		act(() => findButton(container, 'Send').click());
		const card = container.querySelector('[data-sb-approval-kind="sessionAdmission"]');
		if (card === null) throw new Error('Expected the agent to select session admission');
		expect(container.textContent).toContain('Prepared by the agent. Press to confirm.');
		expect(readPrototypeQuery(window.location.search)).toMatchObject({
			route: 'approvals',
			approvalsSelected: card.getAttribute('data-sb-approval-card'),
		});
		expect(container.querySelectorAll('[data-approval-row]')).toHaveLength(6);
		const approve = findButton(card, 'Approve admission');
		expect(approve.getAttribute('data-sb-confirm-phase')).toBe('idle');
		expect(card.getAttribute('data-sb-approval-status')).toBe('waiting');
		act(() => approve.click());
		act(() => {
			vi.advanceTimersByTime(500);
		});
		expect(findButton(card, 'Confirm with passkey')).toBe(approve);
		expect(document.querySelector('[data-sb-step-up-dialog]')).toBeNull();
		act(() => approve.click());
		act(() => {
			vi.advanceTimersByTime(300);
		});
		const dialog = document.querySelector('[data-sb-step-up-dialog]');
		expect(dialog?.textContent).toContain('Confirm approving session admission in default-test');
		expect(card.getAttribute('data-sb-approval-status')).toBe('waiting');
	} finally {
		act(() => root.unmount());
		container.remove();
		window.history.replaceState(null, '', originalUrl);
		vi.useRealTimers();
		vi.unstubAllGlobals();
	}
});

it('only prepares an unambiguous waiting session action', () => {
	const state = createInitialPrototypeState();
	const fullAccess = state.sessionActionApprovals.find(
		(item) => item.subject.kind === 'sessionFullAccess',
	);
	if (!fullAccess) throw new Error('Missing full access fixture');
	expect(approvalToPrepare(state, 'approve full access')).toBe(fullAccess.requestId);
	expect(approvalToPrepare(state, 'approve the Mac Studio session')).toBeNull();
	expect(approvalToPrepare(state, 'approve the default-test full access')).toBeNull();
	expect(approvalToPrepare(state, 'approve the CLI session')).toBeNull();
	expect(
		approvalToPrepare(
			{
				...state,
				sessionActionApprovals: [{ ...fullAccess, status: 'approved' }],
			},
			'approve full access',
		),
	).toBeNull();
});

it('orders the queue by expiry and opens the corresponding card without dispatching a decision', () => {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	const props = inboxProps(createInitialPrototypeState());
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		act(() => root.render(createElement(ApprovalsInboxView, props)));
		const queue = container.querySelector('[data-wb-pane="list"]');
		const reader = container.querySelector('[data-wb-pane="reader"]');
		if (!queue || !reader) throw new Error('Missing approval queue or reader');
		const rows = [...queue.querySelectorAll('button[data-approval-row]')];
		const kinds = [
			'sessionFullAccess',
			'sessionAdmission',
			'sessionJoin',
			'providerQuestion',
			'providerApproval',
		];
		expect(rows).toHaveLength(kinds.length + 1);
		for (const [index, kind] of kinds.entries()) {
			const row = rows[index];
			if (!(row instanceof HTMLButtonElement)) throw new Error(`Missing row for ${kind}`);
			act(() => row.click());
			const cards = reader.querySelectorAll('[data-sb-approval-card]');
			expect(cards).toHaveLength(1);
			expect(cards[0]?.getAttribute('data-sb-approval-kind')).toBe(kind);
			expect(cards[0]?.getAttribute('data-sb-approval-card')).toBe(row.dataset['approvalRow']);
		}
		act(() => findButton(queue, 'Machine login').click());
		expect(reader.textContent).toContain(props.state.deviceApproval.userCode);
		expect(reader.querySelectorAll('[data-sb-approval-card]')).toHaveLength(0);
		expect(props.onSettleSessionAction).not.toHaveBeenCalled();
		expect(props.onDecideSessionJoin).not.toHaveBeenCalled();
		expect(props.onSubmitQuestion).not.toHaveBeenCalled();
		expect(props.onSelectApprovalOption).not.toHaveBeenCalled();
		expect(props.onDecideDevice).not.toHaveBeenCalled();
	} finally {
		act(() => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
	}
});

it('counts session actions in the picker and filters by a full-access card workspace', () => {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		act(() =>
			root.render(createElement(ApprovalsInboxView, inboxProps(createInitialPrototypeState()))),
		);
		expect(container.textContent).not.toContain('Connect a Mac');
		const queue = container.querySelector('[data-wb-pane="list"]');
		if (queue === null) throw new Error('Expected the approval queue');
		expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(6);
		act(() => findButton(queue, 'Workspace').click());
		const picker = document.querySelector('[role="menu"]');
		if (picker === null) throw new Error('Expected the workspace picker');
		// This workspace has one waiting full-access request and one expired tool request.
		expect(picker.textContent).toContain('production-ops (2)');
		expect(container.contains(picker)).toBe(false);
		act(() => findButton(queue, 'Workspace').click());
		const fullAccessCard = container.querySelector('[data-sb-approval-kind="sessionFullAccess"]');
		if (fullAccessCard === null) throw new Error('Expected the full-access card');
		act(() => findButton(fullAccessCard, 'Filter by workspace: production-ops').click());
		expect(queue.textContent).toContain('Workspace: production-ops');
		expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(1);
		expect([...container.querySelectorAll('[data-sb-approval-card]')]).toEqual([fullAccessCard]);
		act(() => findButton(queue, 'Clear Workspace filter').click());
		expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(6);
	} finally {
		act(() => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
	}
});

it.each([false, true])(
	'confirms a session approval and keeps its 30s Waiting grace period (pausing: %s)',
	(pause) => {
		const container = document.createElement('div');
		document.body.append(container);
		const root = createRoot(container);
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		try {
			const state = createInitialPrototypeState();
			const props: ApprovalsInboxViewProps = {
				...inboxProps(state),
				onDecideSessionJoin: vi.fn((requestId, status): void => {
					expect(requestId).toBe(state.sessionJoinApproval.requestId);
					root.render(
						createElement(ApprovalsInboxView, {
							...props,
							state: {
								...state,
								sessionJoinApproval: { ...state.sessionJoinApproval, status },
								sessionJoinDecidedAt: '2026-12-07T12:12:00.000Z',
							},
						}),
					);
				}),
			};
			act(() => {
				root.render(createElement(ApprovalsInboxView, props));
			});
			act(() => findButton(container, 'CLI session').click());
			const cardSelector = '[data-sb-approval-kind="sessionJoin"]';
			const card = container.querySelector(cardSelector);
			if (card === null) throw new Error('Expected the waiting session approval');
			const waitingTab = findButton(container, 'Waiting 6');
			expect(waitingTab.getAttribute('aria-selected')).toBe('true');
			expect(card.textContent).toContain('Expires in 12m');
			const metadata = card.querySelector('dl');
			act(() => {
				findButton(card, 'Approve join').click();
			});
			expect(container.querySelector(cardSelector)).toBe(card);
			expect(card.querySelector('dl')).toBe(metadata);
			expect(card.querySelector('[data-confirm-state="confirmed"]')?.textContent).toBe('Approved');
			expect(card.textContent).toContain('Expires in 12m');
			expect(card.querySelector('button[aria-expanded]')).toBeNull();
			const panel = card.querySelector('.approval-details-grid');
			expect(panel?.getAttribute('aria-hidden')).toBe('false');
			act(() => {
				vi.advanceTimersByTime(400);
			});
			const details = findButton(card, 'Details');
			expect(details.textContent).toContain('Approved');
			expect(card.querySelector('time')?.dateTime).toBe('2026-12-07T12:12:00.000Z');
			expect(details.getAttribute('aria-expanded')).toBe('false');
			expect(panel?.getAttribute('aria-hidden')).toBe('true');
			act(() => {
				vi.advanceTimersByTime(29_599);
			});
			expect(card.textContent).not.toMatch(/Expires in|Approve join|Decline/u);
			expect(container.querySelector(cardSelector)).toBe(card);
			if (pause) {
				act(() => {
					details.click();
				});
				expect(details.getAttribute('aria-expanded')).toBe('true');
				expect(panel?.getAttribute('aria-hidden')).toBe('false');
				expect(panel?.textContent).toContain('Decision receipt');
				expect(panel?.querySelectorAll('dt')).toHaveLength(4);
				act(() => {
					vi.advanceTimersByTime(30_000);
				});
				expect(container.querySelector(cardSelector)).toBe(card);
				act(() => {
					findButton(card, 'Hide').click();
				});
				expect(details.getAttribute('aria-expanded')).toBe('false');
				expect(container.querySelector(cardSelector)).toBe(card);
			}
			act(() => {
				vi.advanceTimersByTime(1);
			});
			expect(container.querySelector(cardSelector)).toBeNull();
			expect(waitingTab.textContent).toBe('Waiting 5');
			act(() => {
				findButton(container, 'Decided 2').click();
			});
			expect(container.querySelector(cardSelector)?.getAttribute('data-sb-approval-status')).toBe(
				'approved',
			);
		} finally {
			act(() => {
				root.unmount();
			});
			container.remove();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	},
);
