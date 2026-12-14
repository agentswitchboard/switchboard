// @vitest-environment jsdom

import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { BoardsInboxInspectorPane } from '../admin/boards-inbox-inspector-pane';
import type { BoardThreadView } from '../admin/boards-inbox-view-model';
import { SwitchboardSectionRenderer, type ComposerLiveAgentItem } from './switchboard-registry';

afterEach(cleanup);
const thread: BoardThreadView = {
	workspaceId: 'w',
	workspaceName: 'Release',
	threadId: 't',
	title: 'Launch',
	state: 'active',
	postCount: 0,
	lastPostAtMs: null,
	lastPostPreview: null,
	seatedActors: [],
};
const agent: ComposerLiveAgentItem = {
	workspaceId: 'w',
	workspaceName: 'Release',
	machineId: 'studio',
	machineLabel: 'Mac Studio',
	actorId: 'a',
	displayName: 'Builder',
	sessionId: 'private',
	liveness: 'active',
	sourceThreadId: 't',
	sourceThreadTitle: 'Launch',
};

it('uses the thread-specific empty inspector copy', () => {
	render(createElement(BoardsInboxInspectorPane, { thread, macs: [], linkedApprovals: [] }));
	expect(screen.getByText('No agents on this thread.')).toBeTruthy();
	expect(screen.getByText('No Macs on this thread.')).toBeTruthy();
});

it.each([
	{ workspaceId: 'w', knownId: 'w', deduplicate: true },
	{ workspaceId: null, knownId: 'w', deduplicate: false },
	{ workspaceId: 'w', knownId: 'other', deduplicate: false },
	{ workspaceId: 'w', knownId: null, deduplicate: false },
])(
	'shows row workspaces unless the header resolves $workspaceId via $knownId',
	({
		workspaceId,
		knownId,
		deduplicate,
	}: {
		workspaceId: string | null;
		knownId: string | null;
		deduplicate: boolean;
	}): void => {
		const callbacks = {
			onClarify: vi.fn(),
			boardThreads: [thread],
			liveAgents: [agent],
			...(knownId === null ? {} : { knownWorkspaces: [{ id: knownId, name: 'Release' }] }),
		};
		const { rerender } = render(
			createElement(SwitchboardSectionRenderer, {
				section: { kind: 'boardInboxList', filter: 'all', workspaceId },
				callbacks,
			}),
		);
		expect(screen.getByRole('listitem').textContent.includes('Release')).toBe(!deduplicate);
		expect(screen.getAllByText(/Release/u)).toHaveLength(1);
		rerender(
			createElement(SwitchboardSectionRenderer, {
				section: { kind: 'liveAgentsList', liveness: 'all', workspaceId, machineId: null },
				callbacks,
			}),
		);
		expect(
			screen.getByText(deduplicate ? 'Mac Studio · Active' : 'Mac Studio · Release · Active'),
		).toBeTruthy();
		expect(screen.getAllByText(/Release/u)).toHaveLength(1);
	},
);

it('filters the inbox and only offers replies on active threads', () => {
	const onSelectBoardThread = vi.fn();
	const onReplyOnBoard = vi.fn();
	const callbacks = {
		onClarify: vi.fn(),
		onSelectBoardThread,
		onReplyOnBoard,
		knownWorkspaces: [{ id: 'w', name: 'Release' }],
		boardThreads: [
			thread,
			{ ...thread, threadId: 'old', title: 'Archive', state: 'archived' as const },
			{ ...thread, threadId: 'read', title: 'Follow-up' },
			{ ...thread, threadId: 'other', workspaceId: 'v', title: 'Other' },
		],
		unreadThreadIds: new Set(['t', 'old', 'other']),
	};
	const inbox = (
		filter: 'all' | 'active' | 'needs-you',
		workspaceId: string | null,
	): ReactElement =>
		createElement(SwitchboardSectionRenderer, {
			section: { kind: 'boardInboxList', filter, workspaceId },
			callbacks,
		});
	const { container, rerender } = render(inbox('all', null));
	expect(screen.getByText('4 threads')).toBeTruthy();
	expect(screen.getAllByRole('button', { name: 'Reply' })).toHaveLength(3);
	expect(container.querySelector('[data-sb-board-thread-row="old"]')?.textContent).toContain(
		'Archived',
	);
	rerender(inbox('active', 'w'));
	expect(screen.getByText('2 threads')).toBeTruthy();
	expect(screen.getByText('Waiting')).toBeTruthy();
	rerender(inbox('needs-you', 'w'));
	expect(screen.getByText('1 thread')).toBeTruthy();
	expect(screen.getByText('For you')).toBeTruthy();
	expect(onSelectBoardThread).not.toHaveBeenCalled();
	expect(onReplyOnBoard).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole('button', { name: 'Open' }));
	expect(onSelectBoardThread).toHaveBeenCalledExactlyOnceWith('t');
	fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
	expect(onReplyOnBoard).toHaveBeenCalledExactlyOnceWith({
		workspaceId: 'w',
		workspaceName: 'Release',
		threadId: 't',
		threadTitle: 'Launch',
	});
	rerender(inbox('all', 'missing'));
	expect(screen.getByText('No matching threads.')).toBeTruthy();
});

it('combines workspace, Mac and liveness filters and picks the local session only on click', () => {
	const onNudgeAgent = vi.fn();
	const callbacks = {
		onClarify: vi.fn(),
		onNudgeAgent,
		liveAgents: [
			agent,
			{ ...agent, actorId: 'b', liveness: 'offline' as const, machineId: 'laptop' },
			{ ...agent, actorId: 'c', workspaceId: 'v', liveness: 'idle' as const },
		],
	};
	const agents = (
		liveness: 'all' | 'active' | 'idle' | 'offline',
		workspaceId: string | null = null,
		machineId: string | null = null,
	): ReactElement =>
		createElement(SwitchboardSectionRenderer, {
			section: { kind: 'liveAgentsList', liveness, workspaceId, machineId },
			callbacks,
		});
	const { container, rerender } = render(agents('all'));
	expect(screen.getByText('3 agents')).toBeTruthy();
	for (const state of ['idle', 'offline', 'active'] as const) {
		rerender(agents(state));
		expect(screen.getByText('1 agent')).toBeTruthy();
		expect(container.querySelector('[data-liveness-dot]')?.getAttribute('data-liveness-dot')).toBe(
			state,
		);
	}
	rerender(agents('all', 'w', 'studio'));
	expect(screen.getByText('Mac Studio · Release · Active')).toBeTruthy();
	expect(onNudgeAgent).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole('button', { name: 'Nudge Builder' }));
	expect(onNudgeAgent).toHaveBeenCalledExactlyOnceWith({
		workspaceId: 'w',
		workspaceName: 'Release',
		machineId: 'studio',
		sessionId: 'private',
		recipientLabel: 'Builder',
		liveness: 'active',
		sourceThreadId: 't',
		sourceThreadTitle: 'Launch',
	});
	rerender(agents('offline', 'w', 'studio'));
	expect(screen.getByText('No matching agents.')).toBeTruthy();
});
