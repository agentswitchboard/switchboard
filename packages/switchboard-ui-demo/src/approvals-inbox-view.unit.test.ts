// @vitest-environment jsdom
import { act, createElement, useState, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { approvalToPrepare, buildApprovalQueue } from './approval-queue';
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

const selectedCard =
	'[data-approvals-card-selected="true"] [data-slot="card"][data-sb-approval-card]';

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

it('jumps only for queue presses, including repeat presses, and syncs card clicks and focus', () => {
	withMountedInbox(inboxProps(createInitialPrototypeState()), (queue, reader): void => {
		const admission = reader.querySelector('[data-sb-approval-kind="sessionAdmission"]');
		const join = reader.querySelector('[data-approvals-card-item="apr-session-join"]');
		if (!(admission instanceof HTMLElement) || !(join instanceof HTMLElement))
			throw new Error('Missing cards');
		const jump = vi.fn();
		join.scrollIntoView = jump;
		const row = findButton(queue, 'CLI session');
		act(() => findButton(join, 'Approve join').focus());
		expect(row.getAttribute('aria-pressed')).toBe('true');
		expect(join.dataset['approvalsCardSelected']).toBe('true');
		expect(jump).not.toHaveBeenCalled();
		act(() => admission.click());
		expect(row.getAttribute('aria-pressed')).toBe('false');
		expect(findButton(queue, 'Admit local').getAttribute('aria-pressed')).toBe('true');
		expect(contextSection('Requested by').textContent).toContain('release-lead');
		act(() => row.click());
		expect(jump).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
		act(() => row.click());
		expect(jump).toHaveBeenCalledTimes(2);
		vi.stubGlobal('matchMedia', (query: string): Pick<MediaQueryList, 'matches'> => ({
			matches: query === '(prefers-reduced-motion: reduce)',
		}));
		act(() => row.click());
		expect(jump).toHaveBeenLastCalledWith({ block: 'start', behavior: 'auto' });
	});
});

it('keeps an inline step-up with its own request even when another card is selected', () => {
	const state = createInitialPrototypeState();
	const request = state.sessionActionApprovals.find(
		(item) => item.subject.kind === 'sessionAdmission',
	);
	if (!request) throw new Error('Missing admission');
	withMountedInbox(
		{
			...inboxProps({ ...state, stepUpStyle: 'inline-card' }),
			sessionStepUpRequestId: request.requestId,
			sessionStepUpOpen: true,
			sessionStepUp: 'Confirm admission',
		},
		(_queue, reader): void => {
			const card = reader.querySelector('[data-sb-approval-kind="sessionAdmission"]');
			expect(reader.querySelectorAll('.sb-step-up-shelf[data-open="true"]')).toHaveLength(1);
			expect(card?.previousElementSibling?.textContent).toBe('Confirm admission');
			expect(card?.textContent).toContain('requested 2m ago');
			expect(reader.querySelector(selectedCard)?.getAttribute('data-sb-approval-kind')).toBe(
				'sessionFullAccess',
			);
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
			const switchRow = (label: string): void => {
				const row = findButton(queue, label);
				act(() => {
					row.dispatchEvent(new Event('pointerdown', { bubbles: true }));
					row.focus();
					row.click();
				});
			};
			expect(reader.textContent).not.toContain('Click to arm');
			expect(reader.textContent).not.toContain('Confirm with your passkey to finish.');
			const approve = findButton(reader, 'Approve full access');
			expect(approve.parentElement?.parentElement?.querySelector('p')).toBeNull();
			act(() => approve.click());
			act(() => {
				vi.advanceTimersByTime(500);
			});
			expect(findButton(reader, 'Confirm with passkey')).toBe(approve);
			expect(approve.dataset['sbConfirmPhase']).toBe('armed');
			expect(reader.textContent).toContain('Confirm with your passkey to finish.');

			switchRow('Admit local chat session');
			expect(findButton(reader, 'Approve admission').dataset['sbConfirmPhase']).toBe('idle');
			expect(reader.textContent).not.toContain('Confirm with passkey');
			const admission = reader.querySelector(selectedCard);
			if (!admission) throw new Error('Expected a selected admission');
			act(() => findButton(admission, 'Decline').click());
			act(() => {
				vi.advanceTimersByTime(500);
			});
			expect(reader.textContent).toContain('Decline with your passkey to finish.');
			switchRow('Elevate running session');
			expect(findButton(reader, 'Approve full access').dataset['sbConfirmPhase']).toBe('idle');
			expect(reader.textContent).not.toContain('Confirm with passkey');
			expect(reader.textContent).not.toContain('Decline with your passkey to finish.');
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
		approvalsView: 'all',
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
	expect(readPrototypeQuery('?route=approvals&tab=boards&view=invalid&selected=%20')).toMatchObject(
		{
			approvalsTab: null,
			approvalsView: 'all',
			approvalsSelected: null,
		},
	);
});

it('round-trips approval search, filters, selection and Decided while preserving the frame parameters', () => {
	const original = '?clean=1&route=approvals&loc=docked&open=1&viewport=desktop&extra=keep';
	const search = buildApprovalsUrlSearch(original, {
		status: 'terminal',
		viewMode: 'single',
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
		approvalsView: 'single',
		approvalsQuery: 'run & build',
		approvalsKind: 'Full access',
		approvalsMachine: 'mac-studio-01',
		approvalsWorkspace: 'ws-prod',
		approvalsSelected: 'req-2',
	});
	expect(
		buildApprovalsUrlSearch(search, {
			status: 'waiting',
			viewMode: 'all',
			filters: { query: '', kind: '', machine: '', workspace: '' },
			selectedId: null,
		}),
	).toBe(original);
});

it.each(['decided', 'all'])(
	'removes the %s approval tab and filters but keeps the demo frame',
	(tab) => {
		const frame = '?clean=1&route=approvals&loc=docked&open=1&viewport=desktop';
		const search = `${frame}&tab=${tab}&view=single&q=release&kind=CLI&machine=mac-studio-01&workspace=ws-default&selected=req-1`;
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
		expect(
			container.querySelector('[data-sb-topbar-title-slot] [aria-label="Workspaces view"]'),
		).not.toBeNull();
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
			'?clean=1&route=approvals&tab=all&view=single&machine=mac-studio-01&workspace=ws-default&q=release&selected=apr-session-join',
		);
		act(() => root.render(createElement(SwitchboardPrototypeApp)));
		const queue = container.querySelector('[data-wb-pane="list"]');
		const input = queue?.querySelector('input[type="search"]');
		if (!queue || !(input instanceof HTMLInputElement)) throw new Error('Missing queue search');
		expect(input.value).toBe('release');
		expect(findButton(container, 'Single').getAttribute('aria-pressed')).toBe('true');
		expect(container.querySelectorAll('[data-approvals-card-item]')).toHaveLength(1);
		expect(findButton(queue, 'All 7').getAttribute('aria-selected')).toBe('true');
		expect(queue.textContent).toContain('Machine: Mac Studio M2 Ultra');
		expect(queue.textContent).toContain('Workspace: default-test');
		expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(2);
		expect(container.querySelector(selectedCard)?.getAttribute('data-sb-approval-kind')).toBe(
			'sessionJoin',
		);
		const slot = container.querySelector('[data-sb-topbar-title-slot]');
		if (!slot) throw new Error('Missing Approvals view switch');
		act(() => findButton(slot, 'View all').click());
		expect(container.querySelectorAll('[data-approvals-card-item]')).toHaveLength(2);
		expect(new URLSearchParams(window.location.search).has('view')).toBe(false);
		const admission = container.querySelector('[data-sb-approval-kind="sessionAdmission"]');
		const target = admission?.closest('[data-approvals-card-item]');
		if (!(admission instanceof HTMLElement) || !(target instanceof HTMLElement))
			throw new Error('Missing admission');
		const jump = vi.fn();
		target.scrollIntoView = jump;
		act(() => admission.click());
		expect(jump).not.toHaveBeenCalled();
		act(() => findButton(slot, 'Single').click());
		expect([...container.querySelectorAll('[data-sb-approval-card]')]).toEqual([admission]);
		expect(new URLSearchParams(window.location.search).get('view')).toBe('single');
		act(() => findButton(slot, 'View all').click());
		expect(jump).toHaveBeenCalledOnce();
		expect(container.querySelector(selectedCard)).toBe(admission);
		act(() => findButton(queue, 'CLI session').click());
		act(() => {
			input.setRangeText('pnpm', 0, input.value.length);
			input.dispatchEvent(new Event('input', { bubbles: true }));
		});
		expect(container.querySelector(selectedCard)?.getAttribute('data-sb-approval-kind')).toBe(
			'providerApproval',
		);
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
		expect(container.querySelector(selectedCard)?.getAttribute('data-sb-approval-kind')).toBe(
			'sessionJoin',
		);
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
		expect(card.previousElementSibling?.textContent).toContain(
			'Prepared by the agent. Press to confirm.',
		);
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
		const retry = dialog?.querySelector('[data-sb-step-up-switch="passkey"]');
		if (!(retry instanceof HTMLButtonElement)) throw new Error('Expected a passkey retry');
		act(() => retry.click());
		act(() => {
			vi.advanceTimersByTime(300);
		});
		expect(card.getAttribute('data-sb-approval-status')).toBe('approved');
		act(() => {
			vi.advanceTimersByTime(400);
		});
		act(() => {
			vi.advanceTimersByTime(300);
		});
		expect(card.querySelector('[role="status"]')?.textContent).toBe('Approved · passkey');
		expect(card.querySelector('[data-confirm-state]')).toBeNull();
		expect(card.textContent).not.toContain('Decision receipt');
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
			'machineLogin',
		];
		expect(rows).toHaveLength(kinds.length);
		expect(
			[...reader.querySelectorAll('[data-approvals-card-item]')].map(
				(item: Element): string | null => item.getAttribute('data-approvals-card-item'),
			),
		).toEqual(rows.map((row: Element): string | null => row.getAttribute('data-approval-row')));
		for (const [index, kind] of kinds.entries()) {
			const row = rows[index];
			if (!(row instanceof HTMLButtonElement)) throw new Error(`Missing row for ${kind}`);
			act(() => row.click());
			const cards = reader.querySelectorAll(selectedCard);
			expect(cards).toHaveLength(1);
			expect(cards[0]?.getAttribute('data-sb-approval-kind')).toBe(kind);
			expect(cards[0]?.getAttribute('data-slot')).toBe('card');
			expect(cards[0]?.textContent).toMatch(/requested \d+m ago/u);
			if (kind !== 'machineLogin') expect(cards[0]?.textContent).toContain('Expires in');
			expect(cards[0]?.getAttribute('data-sb-approval-card')).toBe(row.dataset['approvalRow']);
		}
		const loginRow = findButton(queue, 'Machine login');
		act(() => loginRow.click());
		const header = reader.querySelector('[data-approvals-reader-header]');
		const login = reader.querySelector('[data-sb-approval-kind="machineLogin"]');
		if (!header || !login) throw new Error('Missing machine login header or pane');
		expect(loginRow.textContent).toContain('MacBook Pro M4');
		for (const surface of [loginRow, header]) {
			expect(surface.textContent).not.toContain('—');
			expect(surface.querySelector('span.font-mono:empty')).toBeNull();
		}
		expect(login.querySelector('h2')?.nextElementSibling?.textContent).toContain(
			'Machine login · CLI · MacBook Pro · requested 2m ago',
		);
		expect(login.textContent).not.toContain(
			`${props.state.deviceApproval.machineLabel} · ${props.state.organizationName}`,
		);
		expect(reader.textContent).toContain(props.state.deviceApproval.userCode);
		expect(login.textContent).not.toContain(
			'Confirm with passkey or authenticator app if prompted.',
		);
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
		const header = container.querySelector('[data-approvals-reader-header]');
		if (!header) throw new Error('Missing reader header');
		expect(header.querySelector('[data-slot="badge"], [aria-label^="Filter"]')).toBeNull();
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

it('confirms a session join in the expanded card and keeps the receipt in the reader for 30s while updating the queue immediately', () => {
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
		const header = container.querySelector('[data-approvals-reader-header]');
		expect(header?.textContent).toBe('');
		expect(card.textContent).toContain('Expires in 12m');
		const metadata = card.querySelector('dl');
		act(() => {
			findButton(card, 'Approve join').click();
		});
		expect(waitingTab.textContent).toBe('Waiting 5');
		expect(findButton(container, 'Decided 2')).toBeTruthy();
		expect(container.querySelectorAll('[data-approval-row]')).toHaveLength(5);
		expect(
			container.querySelector(`[data-approval-row="${state.sessionJoinApproval.requestId}"]`),
		).toBeNull();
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
		expect(card.querySelector('button[aria-expanded]')).toBeNull();
		expect(panel?.getAttribute('aria-hidden')).toBe('false');
		act(() => {
			vi.advanceTimersByTime(29_599);
		});
		expect(card.textContent).not.toMatch(/Expires in|Approve join|Decline|Decision receipt/u);
		expect(card.textContent).toContain('Allow direct CLI session to join workspace?');
		expect(card.textContent).toContain('Approved');
		expect(card.querySelector('time')?.dateTime).toBe('2026-12-07T12:12:00.000Z');
		expect(card.querySelector('dl')).toBe(metadata);
		expect(panel?.querySelectorAll('dt')).toHaveLength(4);
		expect(container.querySelector(cardSelector)).toBe(card);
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
});

it('keeps the workspace filter, requester metadata and mode in the card', () => {
	withMountedInbox(inboxProps(createInitialPrototypeState()), (queue, reader): void => {
		const header = reader.querySelector('[data-approvals-reader-header]');
		const pane = reader.querySelector(selectedCard);
		const context = document.querySelector('[data-wb-pane="inspector"]');
		if (!header || !pane || !context) throw new Error('Missing approval pane or context');
		expect(header.textContent).toBe('');
		expect(pane.textContent).toContain('Expires in 6m');
		expect(pane.querySelector('h2')?.nextElementSibling?.textContent).toContain(
			'ops-runner · Claude Code · Mac Studio · requested 4m ago',
		);
		expect(pane.textContent).toContain('Full access (bypass permissions)');
		expect(pane.textContent).not.toContain('bypassPermissions');
		expect(context.textContent).toContain('Claude Code · Mac Studio · Active');
		expect(context.textContent).toContain('Mac Studio M2 Ultra');
		expect(context.textContent).toContain('You can approve here');
		const filter = 'Filter by workspace: production-ops';
		expect(header.querySelector('button[aria-label^="Filter by workspace"]')).toBeNull();
		for (const section of [queue, pane, context]) {
			const badge = [...section.querySelectorAll('.bg-primary-tint.font-mono')].find(
				(element) => element.textContent === 'production-ops',
			);
			expect(badge?.classList.contains('text-primary-text')).toBe(true);
		}
		act(() => findButton(pane, filter).click());
		expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(1);
	});
});

it('places the phone workspace filter in the card and keeps the selection on filtering', () => {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		const state = createInitialPrototypeState();
		act(() =>
			root.render(
				createElement(ApprovalsInboxView, {
					...inboxProps(state),
					forcedTier: 'phone',
					initialSelectedId: state.sessionJoinApproval.requestId,
				}),
			),
		);
		const header = container.querySelector('[data-approvals-reader-header]');
		const pane = container.querySelector(selectedCard);
		if (!header || !pane) throw new Error('Missing phone reader');
		expect(pane.textContent).toContain('Expires in 12m');
		expect(header.textContent).not.toContain('default-test');
		expect(findButton(header, 'Context')).toBeTruthy();
		const filter = findButton(pane, 'Filter by workspace: default-test');
		expect(filter.matches('.bg-primary-tint.font-mono')).toBe(true);
		expect(pane.querySelectorAll('button[aria-label^="Filter by workspace:"]')).toHaveLength(1);
		act(() => filter.click());
		expect(container.querySelector(selectedCard)).toBe(pane);
		act(() => findButton(header, 'Back to Queue').click());
		expect(container.textContent).toContain('Workspace: default-test');
		expect(container.textContent).not.toContain('production-ops');
	} finally {
		act(() => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
	}
});

function contextSection(title: string): HTMLElement {
	const sections = document.querySelectorAll('[data-wb-pane="inspector"] section');
	const section = [...sections].find(
		(candidate: Element): boolean => candidate.querySelector('h3')?.textContent === title,
	);
	if (!(section instanceof HTMLElement)) throw new Error(`Missing context section: ${title}`);
	return section;
}

it('shows the expired outcome in the queue and reader without an actionable context', () => {
	withMountedInbox(
		{ ...inboxProps(createInitialPrototypeState()), initialStatus: 'terminal' },
		(queue, reader): void => {
			const row = findButton(queue, 'Restart staging preview worker');
			act(() => row.click());
			const pane = reader.querySelector(selectedCard);
			const context = document.querySelector('[data-wb-pane="inspector"]');
			expect(row.textContent).toContain('Expired');
			const header = pane?.firstElementChild;
			expect(header?.querySelector('[data-slot="badge"]')?.textContent).toBe('Expired');
			expect(header?.textContent.match(/Expired/gu)).toHaveLength(1);
			expect(pane?.querySelector('[role="status"]')?.textContent).toBe('Expired · no decision');
			expect(pane?.textContent).toContain('Restart the staging Cloudflare worker');
			expect(pane?.textContent).not.toContain('Decision receipt');
			expect(
				pane?.querySelector('[inert], button[aria-expanded], [data-confirm-state]'),
			).toBeNull();
			const requester = contextSection('Requested by');
			expect(requester.textContent).toContain('Provider · MacBook Pro · Expired');
			expect(requester.textContent).not.toContain('Active');
			expect(requester.textContent).not.toContain('Nudge');
			expect(requester.querySelector('.bg-faint-foreground')).not.toBeNull();
			expect(contextSection('Machine').textContent).toContain('online');
			expect(context?.textContent).not.toContain('You can approve here');
			act(() => findButton(queue, 'Waiting 6').click());
			act(() => findButton(queue, 'Machine login').click());
			const waitingRequester = contextSection('Requested by');
			expect(waitingRequester.textContent).toContain('CLI · MacBook Pro · Active');
			expect(findButton(waitingRequester, 'Nudge').disabled).toBe(false);
			expect(context?.textContent).toContain('Restart staging preview worker · Expired');
		},
	);
});

it('distinguishes the chosen option and withheld answers from successful submissions', () => {
	const state = createInitialPrototypeState();
	const [approval, question] = state.approvalRequests;
	if (approval?.kind !== 'providerApproval' || question?.kind !== 'providerQuestion') {
		throw new Error('Missing provider fixtures');
	}
	const queue = buildApprovalQueue({
		...state,
		approvalRequests: [
			{ ...approval, status: 'decided', chosenOptionId: 4 },
			{ ...question, status: 'decided', answerWithheld: true },
			{ ...question, requestId: 'another-question', status: 'decided' },
		],
	});
	expect(queue.find((item) => item.requestId === approval.requestId)?.outcomeLabel).toBe(
		'Declined',
	);
	expect(queue.find((item) => item.requestId === question.requestId)?.outcomeLabel).toBe('Decided');
	expect(queue.find((item) => item.requestId === 'another-question')?.outcomeLabel).toBe(
		'Answered',
	);
});

it('keeps terminal machine, question and code-confirmed session details read-only', () => {
	const state = createInitialPrototypeState();
	const props = inboxProps({
		...state,
		deviceApproval: { ...state.deviceApproval, status: 'denied' },
		approvalRequests: state.approvalRequests.map((request) =>
			request.kind === 'providerQuestion' ? { ...request, status: 'decided' } : request,
		),
		sessionActionApprovals: state.sessionActionApprovals.map((request) => ({
			...request,
			status: 'approved',
			confirmedMethod: 'app code',
		})),
	});
	withMountedInbox({ ...props, initialStatus: 'terminal' }, (queue, reader): void => {
		for (const [row, outcome, tone] of [
			['Machine login', 'Denied', 'text-destructive'],
			['Provider question', 'Answered', 'text-positive'],
			['Full access', 'Approved · app code', 'text-positive'],
		] as const) {
			const queueRow = findButton(queue, row);
			act(() => queueRow.click());
			if (row === 'Machine login') {
				expect(queueRow.textContent).toContain('Denied');
				expect(reader.querySelector(selectedCard)?.querySelector('h2')?.textContent).toBe(
					'Machine login',
				);
				expect(reader.querySelector(selectedCard)?.textContent).toContain(
					'Machine login · CLI · MacBook Pro',
				);
			}
			const pane = reader.querySelector(selectedCard);
			if (!pane) throw new Error(`Missing pane for ${row}`);
			const footer = pane.querySelector('[role="status"]');
			expect(footer?.textContent).toBe(outcome);
			expect(footer?.querySelector('svg')?.classList.contains(tone)).toBe(true);
			expect(pane.querySelector('[data-confirm-state], button:enabled, input:enabled')).toBeNull();
			expect(pane.textContent).not.toContain('Decision receipt');
		}
	});
});
