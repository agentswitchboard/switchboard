import { describe, expect, it } from 'vitest';

import {
	allBoardsFilter,
	boardMacsFromSeatedAgents,
	boardMacsFromCentralMachines,
	connectedMachineIdSet,
	type BoardCentralMachineState,
	boardMachineLabel,
	boardThreadsInScope,
	boardThreadStatus,
	distinctNudgeButtonLabel,
	groupBoardThreadsByWorkspace,
	filterBoardInbox,
	filterBoardThreads,
	nudgeButtonAccessibleName,
	nudgeButtonLabels,
	seatedAgentsOf,
	seatedMachineIds,
	stripMarkdownPreview,
	type BoardInboxItemView,
	type BoardSeatedActorView,
	type BoardSeatedAgentView,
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
	it('keeps historical actors visible without letting them supply a Mac or a Nudge target', () => {
		const historical: BoardSeatedActorView = {
			kind: 'unknown',
			actorId: 'historical',
			displayName: 'Past contributor',
		};
		const builder = agentOn(studioMac, 'builder');
		const alone = thread('history', 'ws-a', [historical]);
		const mixed = thread('mixed', 'ws-a', [historical, builder]);
		const mention: BoardInboxItemView = {
			...inboxItem('post', 'history', 'ws-a', null),
			author: { kind: 'unknown', label: historical.displayName },
		};
		const filter = { ...allBoardsFilter, machineId: studioMac };

		expect(seatedAgentsOf(alone)).toEqual([]);
		expect(seatedAgentsOf(mixed)).toEqual([builder]);
		expect(boardMacsFromSeatedAgents([alone])).toEqual([]);
		expect(filterBoardThreads([alone, mixed], filter)).toEqual([mixed]);
		expect(filterBoardInbox([mention], [alone], filter)).toEqual([]);
		expect(filterBoardInbox([mention], [alone], allBoardsFilter)).toEqual([mention]);
	});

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

function agentWithLiveness(
	machineId: string,
	actorId: string,
	liveness: BoardSeatedAgentView['liveness'],
): BoardSeatedAgentView {
	return {
		kind: 'agentSession',
		actorId,
		displayName: actorId,
		machineId,
		sessionId: `session-${actorId}`,
		liveness,
	};
}

describe('Boards list and inspector derivations', () => {
	it('groups threads under their workspace, keeping first-seen order for groups and threads', () => {
		const groups = groupBoardThreadsByWorkspace(threads);

		expect(
			groups.map((group) => [group.workspaceId, group.threads.map((item) => item.threadId)]),
		).toEqual([
			['ws-a', ['release', 'deploy']],
			['ws-b', ['notes', 'mixed']],
		]);
	});

	it('keeps archived threads out of the Inbox slice and in the All slice', () => {
		const archived: BoardThreadView = { ...thread('old', 'ws-a', []), state: 'archived' };
		const listed = [...threads, archived];

		expect(boardThreadsInScope(listed, 'inbox').map((item) => item.threadId)).not.toContain('old');
		expect(boardThreadsInScope(listed, 'all').map((item) => item.threadId)).toContain('old');
	});

	it.each([
		{
			label: 'archived beats everything',
			state: 'archived',
			attention: true,
			liveness: 'active',
			status: 'archived',
		},
		{
			label: 'a post for the person',
			state: 'active',
			attention: true,
			liveness: 'active',
			status: 'for-you',
		},
		{
			label: 'an active seated agent',
			state: 'active',
			attention: false,
			liveness: 'active',
			status: 'working',
		},
		{
			label: 'only idle agents',
			state: 'active',
			attention: false,
			liveness: 'idle',
			status: 'waiting',
		},
	] as const)('labels a thread’s status: $label', ({ state, attention, liveness, status }) => {
		const item: BoardThreadView = {
			...thread('t', 'ws-a', [agentWithLiveness(studioMac, 'agent', liveness)]),
			state,
		};

		expect(boardThreadStatus(item, attention, new Set([studioMac]))).toBe(status);
	});

	it('never infers Working without a connected Mac', () => {
		const item = thread('t', 'ws-a', [agentWithLiveness(studioMac, 'agent', 'active')]);
		expect(boardThreadStatus(item, false)).toBe('waiting');
		expect(boardThreadStatus(item, false, new Set())).toBe('waiting');
		expect(boardThreadStatus(item, false, new Set([laptopMac]))).toBe('waiting');
		expect(boardMacsFromSeatedAgents([item])[0]).toMatchObject({
			online: false,
			presence: 'unknown',
		});
	});
	it('prefers connected active enrollments and preserves last seen only for offline Macs', () => {
		const ids = [studioMac, laptopMac, 'revoked', 'unknown', 'missing'];
		const items = ids.map((id) => thread(id, 'ws-a', [agentWithLiveness(id, id, 'active')]));
		const studio: BoardCentralMachineState = {
			machineId: studioMac,
			label: ' Studio ',
			state: 'active',
			presence: { kind: 'connected', connectedSinceMillis: 10 },
		};
		const laptop: BoardCentralMachineState = {
			...studio,
			machineId: laptopMac,
			label: 'Laptop',
			presence: { kind: 'offline', lastSeenAtMillis: 8 },
		};
		const macs = boardMacsFromCentralMachines(items, [
			laptop,
			{ ...laptop, machineId: studioMac },
			studio,
			{ ...studio, state: 'revoked', label: 'Retired' },
			{ ...studio, machineId: 'revoked', state: 'revoked' },
			{ ...studio, machineId: 'unknown', label: ' ', presence: { kind: 'unknown' } },
		]);
		expect(macs.map((m) => [m.id, m.label, m.online, m.presence, m.lastSeenAtMs])).toEqual([
			[studioMac, 'Studio', true, 'connected', null],
			[laptopMac, 'Laptop', false, 'offline', 8],
			['revoked', 'Studio', false, 'offline', null],
			['unknown', 'Machine unknown', false, 'unknown', null],
			['missing', 'Machine missing', false, 'unknown', null],
		]);
		const connected = connectedMachineIdSet(macs);
		expect(items.map((item) => boardThreadStatus(item, false, connected))).toEqual([
			'working',
			'waiting',
			'waiting',
			'waiting',
			'waiting',
		]);
	});
	it('lists each seating Mac once with unknown presence', () => {
		const macs = boardMacsFromSeatedAgents([
			thread('one', 'ws-a', [agentWithLiveness(studioMac, 'idle-agent', 'idle'), person]),
			thread('two', 'ws-a', [agentWithLiveness(laptopMac, 'offline-agent', 'offline')]),
		]);

		expect(macs.map((mac) => [mac.id, mac.online, mac.presence])).toEqual([
			[studioMac, false, 'unknown'],
			[laptopMac, false, 'unknown'],
		]);
		expect(macs[0]?.label).toBe('Machine mac-studio');
		expect(boardMachineLabel('019a3dce-5000-7000-8000-0000000000a1')).toBe('Machine …000000a1');
	});
});

describe('stripMarkdownPreview', () => {
	it.each([
		{ label: 'headings', markdown: '## Release status', plain: 'Release status' },
		{
			label: 'bold',
			markdown: 'Ready for **review** and __merge__',
			plain: 'Ready for review and merge',
		},
		{ label: 'italic', markdown: 'Looks *fine* to _me_', plain: 'Looks fine to me' },
		{ label: 'inline code', markdown: 'Run `pnpm check` first', plain: 'Run pnpm check first' },
		{
			label: 'links and images',
			markdown: 'See [the plan](https://example.invalid/plan) ![diagram](d.png)',
			plain: 'See the plan diagram',
		},
		{ label: 'blockquotes', markdown: '> quoted\n> > nested', plain: 'quoted nested' },
		{
			label: 'lists and task boxes',
			markdown: '- [x] build\n- [ ] deploy\n* notes\n1. first',
			plain: 'build deploy notes first',
		},
		{
			label: 'fences and rules',
			markdown: '```ts\nconst a = 1;\n```\n---\nDone',
			plain: 'const a = 1; Done',
		},
		{
			label: 'an entity-spaced line cut inside bold',
			markdown: '**STEP 2 LIVE GREEN&nbsp;&nbsp;on staging &amp; prod',
			plain: 'STEP 2 LIVE GREEN on staging & prod',
		},
		{
			label: 'a closing marker whose opener was cut',
			markdown: 'all done** next',
			plain: 'all done next',
		},
		{ label: 'an opener at the very cut', markdown: 'Next step: **', plain: 'Next step:' },
		{ label: 'a cut italic', markdown: 'Looks _almost', plain: 'Looks almost' },
		{ label: 'a cut bold inside a list', markdown: '- **First point', plain: 'First point' },
		{
			label: 'entities',
			markdown: '&lt;main&gt; says &quot;it&#39;s up&quot;',
			plain: `<main> says "it's up"`,
		},
		{ label: 'an escaped entity once', markdown: 'Type &amp;lt; here', plain: 'Type &lt; here' },
		{ label: 'collapsed whitespace', markdown: '  one\n\n\ttwo   three  ', plain: 'one two three' },
	])('strips $label', ({ markdown, plain }) => {
		expect(stripMarkdownPreview(markdown)).toBe(plain);
	});

	it('keeps code span text verbatim and leaves snake_case names intact', () => {
		expect(stripMarkdownPreview('Set `**raw**` in snake_case_name')).toBe(
			'Set **raw** in snake_case_name',
		);
		expect(stripMarkdownPreview('Use `&nbsp;` and `**` in code')).toBe('Use &nbsp; and ** in code');
		expect(stripMarkdownPreview('Compute 2 * 3 and a_b, not \\*bold')).toBe(
			'Compute 2 * 3 and a_b, not *bold',
		);
	});
});

function seatedAgent(
	actorId: string,
	displayName: string,
	sessionId: string,
): BoardSeatedAgentView {
	return {
		kind: 'agentSession',
		actorId,
		displayName,
		machineId: studioMac,
		sessionId,
		liveness: 'active',
	};
}

describe('Nudge button labels', () => {
	it('keeps the full name when no other agent shares a long prefix', () => {
		const builder = seatedAgent('a1', 'builder-agent', 'session-builder');
		const deployer = seatedAgent('a2', 'deploy-agent', 'session-deployer');

		expect(distinctNudgeButtonLabel(builder, [builder, deployer])).toBe('Nudge builder-agent');
		expect(distinctNudgeButtonLabel(builder, [builder])).toBe('Nudge builder-agent');
	});

	it('shows each agent’s distinguishing tail when names share a long prefix', () => {
		const lead = seatedAgent('a1', 'staging-v012-lead', 'session-lead');
		const verifier = seatedAgent('a2', 'staging-v012-verifier', 'session-verifier');
		const agents = [lead, verifier];

		const labels = agents.map((agent) => distinctNudgeButtonLabel(agent, agents));

		expect(labels).toEqual(['Nudge …lead', 'Nudge …verifier']);
	});

	it('tells identical names apart by their short session IDs, visibly and to assistive tech', () => {
		const first = seatedAgent('a1', 'staging-v012-lead', '019a3dce-6000-7000-8000-0000000001a2');
		const second = seatedAgent('a2', 'staging-v012-lead', '019a3dce-6000-7000-8000-0000000003b4');
		const agents = [first, second];

		expect(agents.map((agent) => distinctNudgeButtonLabel(agent, agents))).toEqual([
			'Nudge …000001a2',
			'Nudge …000003b4',
		]);
		expect(agents.map((agent) => nudgeButtonAccessibleName(agent, agents))).toEqual([
			'Nudge staging-v012-lead (…000001a2)',
			'Nudge staging-v012-lead (…000003b4)',
		]);
	});

	it('names a uniquely named agent exactly “Nudge <name>” for assistive tech', () => {
		const lead = seatedAgent('a1', 'staging-v012-lead', 'session-lead');
		const verifier = seatedAgent('a2', 'staging-v012-verifier', 'session-verifier');

		expect(nudgeButtonAccessibleName(lead, [lead, verifier])).toBe('Nudge staging-v012-lead');
	});

	it('keeps more of each name when shortened tails collide across prefix groups', () => {
		const agents = [
			seatedAgent('a1', 'staging-v012-lead', 'session-1'),
			seatedAgent('a2', 'staging-v012-verifier', 'session-2'),
			seatedAgent('a3', 'staging-v013-lead', 'session-3'),
			seatedAgent('a4', 'staging-v013-verifier', 'session-4'),
		];

		const labels = agents.map((agent) => distinctNudgeButtonLabel(agent, agents));

		expect(labels).toEqual([
			'Nudge …v012-lead',
			'Nudge …v012-verifier',
			'Nudge …v013-lead',
			'Nudge …v013-verifier',
		]);
		expect(new Set(labels).size).toBe(4);
	});

	it('shows full names when colliding tails share no separator to back off to', () => {
		const agents = [
			seatedAgent('a1', 'stagingv012lead', 'session-1'),
			seatedAgent('a2', 'stagingv012verifier', 'session-2'),
			seatedAgent('a3', 'stagingv013lead', 'session-3'),
			seatedAgent('a4', 'stagingv013verifier', 'session-4'),
		];

		const labels = agents.map((agent) => distinctNudgeButtonLabel(agent, agents));

		expect(labels).toEqual([
			'Nudge stagingv012lead',
			'Nudge stagingv012verifier',
			'Nudge stagingv013lead',
			'Nudge stagingv013verifier',
		]);
		expect(new Set(labels).size).toBe(4);
	});

	it('gives every agent a different label when twins, prefix groups and plain names mix', () => {
		const agents = [
			seatedAgent('a1', 'staging-v012-lead', '019a3dce-6000-7000-8000-0000000001a2'),
			seatedAgent('a2', 'staging-v012-lead', '019a3dce-6000-7000-8000-0000000003b4'),
			seatedAgent('a3', 'staging-v013-lead', 'session-3'),
			seatedAgent('a4', 'staging-v012-verifier', 'session-4'),
			seatedAgent('a5', 'builder-agent', 'session-5'),
		];

		const labels = nudgeButtonLabels(agents);

		expect(new Set(labels.values()).size).toBe(agents.length);
		expect(labels.get('a1')).toBe('Nudge …000001a2');
		expect(labels.get('a2')).toBe('Nudge …000003b4');
		expect(labels.get('a5')).toBe('Nudge builder-agent');
	});
});
