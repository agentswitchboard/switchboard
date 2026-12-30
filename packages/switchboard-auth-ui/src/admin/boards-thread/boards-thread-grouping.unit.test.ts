import { describe, expect, it } from 'vitest';

import type { BoardAuthorView, BoardPostView } from '../boards-inbox-view-model';
import {
	groupConsecutiveBoardReplies,
	resolveBoardPostAccent,
	type BoardPostAccent,
} from './boards-thread-grouping';

const AGENT_A_S1: BoardAuthorView = {
	kind: 'agentSession',
	label: 'builder-agent',
	machineId: 'mac-1',
	sessionId: 'session-1',
	liveness: 'active',
};

const AGENT_A_S2: BoardAuthorView = {
	kind: 'agentSession',
	label: 'builder-agent',
	machineId: 'mac-1',
	sessionId: 'session-2',
	liveness: 'active',
};

const AGENT_A_MAC2: BoardAuthorView = {
	kind: 'agentSession',
	label: 'builder-agent',
	machineId: 'mac-2',
	sessionId: 'session-1',
	liveness: 'active',
};

const VIEWER: BoardAuthorView = { kind: 'person', label: 'Ada Example' };
const OTHER_PERSON: BoardAuthorView = { kind: 'person', label: 'Grace Example' };

function post(postId: string, author: BoardAuthorView, createdAtMs: number): BoardPostView {
	return { postId, author, markdown: `Body ${postId}`, createdAtMs };
}

function isViewer(author: BoardAuthorView): boolean {
	return author.kind === 'person' && author.label === VIEWER.label;
}

describe('resolveBoardPostAccent', () => {
	const cases: readonly {
		readonly namesPerson: boolean;
		readonly isViewer: boolean;
		readonly expected: BoardPostAccent;
	}[] = [
		{ namesPerson: false, isViewer: false, expected: 'none' },
		{ namesPerson: false, isViewer: true, expected: 'viewer' },
		{ namesPerson: true, isViewer: false, expected: 'mention' },
		{ namesPerson: true, isViewer: true, expected: 'mention' },
	];

	it.each(cases)(
		'resolves namesPerson=$namesPerson isViewer=$isViewer to $expected',
		({ namesPerson, isViewer: viewer, expected }) => {
			expect(resolveBoardPostAccent({ namesPerson, isViewer: viewer })).toBe(expected);
		},
	);
});

describe('groupConsecutiveBoardReplies', () => {
	it('returns an empty list for no replies', () => {
		expect(groupConsecutiveBoardReplies([], new Set(), isViewer)).toEqual([]);
	});

	it('groups a single reply with no follow-ups', () => {
		const p1 = post('p1', AGENT_A_S1, 1000);
		expect(groupConsecutiveBoardReplies([p1], new Set(), isViewer)).toEqual([
			{ lead: p1, followUps: [], accent: 'none' },
		]);
	});

	it('groups consecutive replies from the same speaker and splits on speaker change', () => {
		const p1 = post('p1', AGENT_A_S1, 1000);
		const p2 = post('p2', AGENT_A_S1, 2000);
		const p3 = post('p3', OTHER_PERSON, 3000);
		const p4 = post('p4', AGENT_A_S1, 4000);

		const groups = groupConsecutiveBoardReplies([p1, p2, p3, p4], new Set(), isViewer);
		expect(groups).toEqual([
			{ lead: p1, followUps: [{ post: p2, namesPerson: false }], accent: 'none' },
			{ lead: p3, followUps: [], accent: 'none' },
			{ lead: p4, followUps: [], accent: 'none' },
		]);
	});

	it('never merges agent sessions that share a label but differ in sessionId or machineId', () => {
		const p1 = post('p1', AGENT_A_S1, 1000);
		const p2 = post('p2', AGENT_A_S2, 2000);
		const p3 = post('p3', AGENT_A_MAC2, 3000);

		const groups = groupConsecutiveBoardReplies([p1, p2, p3], new Set(), isViewer);
		expect(groups.map((group) => group.lead.postId)).toEqual(['p1', 'p2', 'p3']);
		expect(groups.every((group) => group.followUps.length === 0)).toBe(true);
	});

	it('never merges adjacent agent replies sharing sessionId across different machines', () => {
		const p1 = post('p1', AGENT_A_S1, 1000);
		const p2 = post('p2', AGENT_A_MAC2, 2000);

		const groups = groupConsecutiveBoardReplies([p1, p2], new Set(), isViewer);
		expect(groups).toEqual([
			{ lead: p1, followUps: [], accent: 'none' },
			{ lead: p2, followUps: [], accent: 'none' },
		]);
	});

	it('never merges adjacent person replies sharing a display label but differing in personId', () => {
		const viewerById: BoardAuthorView = {
			kind: 'person',
			label: 'Ada Example',
			personId: 'person-1',
		};
		const namesakeById: BoardAuthorView = {
			kind: 'person',
			label: 'Ada Example',
			personId: 'person-2',
		};
		const p1 = post('p1', viewerById, 1000);
		const p2 = post('p2', namesakeById, 2000);

		const groups = groupConsecutiveBoardReplies(
			[p1, p2],
			new Set(),
			(author) => author.kind === 'person' && author.personId === 'person-1',
		);
		expect(groups).toEqual([
			{ lead: p1, followUps: [], accent: 'viewer' },
			{ lead: p2, followUps: [], accent: 'none' },
		]);
	});

	it('breaks a consecutive burst when a follow-up mentions the person', () => {
		const p1 = post('p1', AGENT_A_S1, 1000);
		const p2 = post('p2', AGENT_A_S1, 2000);
		const p3 = post('p3', AGENT_A_S1, 3000);

		const groups = groupConsecutiveBoardReplies([p1, p2, p3], new Set(['p2']), isViewer);
		expect(groups).toEqual([
			{ lead: p1, followUps: [], accent: 'none' },
			{ lead: p2, followUps: [{ post: p3, namesPerson: false }], accent: 'mention' },
		]);
	});

	it('applies viewer accent to consecutive viewer turns and lets mention take precedence', () => {
		const p1 = post('p1', VIEWER, 1000);
		const p2 = post('p2', VIEWER, 2000);
		const p3 = post('p3', VIEWER, 3000);

		const groups = groupConsecutiveBoardReplies([p1, p2, p3], new Set(['p3']), isViewer);
		expect(groups).toEqual([
			{ lead: p1, followUps: [{ post: p2, namesPerson: false }], accent: 'viewer' },
			{ lead: p3, followUps: [], accent: 'mention' },
		]);
	});
});
