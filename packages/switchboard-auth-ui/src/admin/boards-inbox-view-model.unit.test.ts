import { describe, expect, it } from 'vitest';

import {
	allBoardsFilter,
	filterBoardInbox,
	filterBoardThreads,
	seatedMachineIds,
	type BoardInboxItemView,
	type BoardSeatedActorView,
	type BoardThreadView,
} from './boards-inbox-view-model';

const studioMac = 'mac-studio';
const laptopMac = 'mac-laptop';

function agentOn(machineId: string, actorId: string): BoardSeatedActorView {
	return {
		kind: 'agentSession',
		actorId,
		displayName: actorId,
		machineId,
		sessionId: `session-${actorId}`,
		liveness: 'active',
	};
}

function thread(
	threadId: string,
	workspaceId: string,
	seatedActors: readonly BoardSeatedActorView[],
): BoardThreadView {
	return {
		workspaceId,
		workspaceName: workspaceId,
		threadId,
		title: threadId,
		state: 'active',
		postCount: 1,
		lastPostAtMs: 1,
		lastPostPreview: null,
		seatedActors,
	};
}

const person: BoardSeatedActorView = { kind: 'person', actorId: 'person-1', displayName: 'Person' };
const threads = [
	thread('release', 'ws-a', [agentOn(studioMac, 'builder'), person]),
	thread('deploy', 'ws-a', [agentOn(laptopMac, 'deployer')]),
	thread('notes', 'ws-b', [person]),
	thread('mixed', 'ws-b', [agentOn(laptopMac, 'reviewer'), agentOn(studioMac, 'tester')]),
];

function inboxItem(
	postId: string,
	threadId: string,
	workspaceId: string,
	authorMachineId: string | null,
): BoardInboxItemView {
	return {
		workspaceId,
		workspaceName: workspaceId,
		threadId,
		threadTitle: threadId,
		postId,
		author:
			authorMachineId === null
				? { kind: 'person', label: 'Person' }
				: {
						kind: 'agentSession',
						label: 'Agent',
						machineId: authorMachineId,
						sessionId: 'session',
						liveness: null,
					},
		markdown: 'hello',
		createdAtMs: 1,
		read: false,
	};
}

describe('Boards & Inbox filters', () => {
	it('lists each Mac with a seated agent session once, ignoring people', () => {
		expect(seatedMachineIds(threads)).toEqual([studioMac, laptopMac]);
	});

	it('keeps a thread for a Mac when any one of its seated agents runs there (D7)', () => {
		const onStudio = filterBoardThreads(threads, { ...allBoardsFilter, machineId: studioMac });

		expect(onStudio.map((item) => item.threadId)).toEqual(['release', 'mixed']);
	});

	it('shows only the chosen Mac’s seated agents on a kept thread, keeping seated people', () => {
		// Act
		const onStudio = filterBoardThreads(threads, { ...allBoardsFilter, machineId: studioMac });

		// Assert
		expect(onStudio.map((item) => item.seatedActors.map((actor) => actor.actorId))).toEqual([
			['builder', 'person-1'],
			['tester'],
		]);
	});

	it('combines the workspace and Mac filters', () => {
		const filtered = filterBoardThreads(threads, {
			...allBoardsFilter,
			workspaceId: 'ws-b',
			machineId: laptopMac,
		});

		expect(filtered.map((item) => item.threadId)).toEqual(['mixed']);
	});

	it('keeps every thread with no filter', () => {
		expect(filterBoardThreads(threads, allBoardsFilter)).toEqual(threads);
	});

	it('keeps inbox items on a thread seating the Mac, or written by an agent on it', () => {
		const items = [
			inboxItem('on-seated-thread', 'release', 'ws-a', null),
			inboxItem('by-agent-on-mac', 'notes', 'ws-b', studioMac),
			inboxItem('elsewhere', 'deploy', 'ws-a', laptopMac),
			inboxItem('unlisted-thread', 'unknown', 'ws-a', null),
		];

		const onStudio = filterBoardInbox(items, threads, { ...allBoardsFilter, machineId: studioMac });
		const inWorkspaceB = filterBoardInbox(items, threads, {
			...allBoardsFilter,
			workspaceId: 'ws-b',
		});

		expect(onStudio.map((item) => item.postId)).toEqual(['on-seated-thread', 'by-agent-on-mac']);
		expect(inWorkspaceB.map((item) => item.postId)).toEqual(['by-agent-on-mac']);
	});
});
