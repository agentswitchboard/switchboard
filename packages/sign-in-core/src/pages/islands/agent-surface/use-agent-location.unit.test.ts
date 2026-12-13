import {
	AgentLocationContextSchema,
	createWorkspaceDeclaration,
	switchboardCardDeclarationRegistry,
	type AgentLocationContext,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	createCardDeclarationRegistry,
	type AgentTask,
} from '@agent-collaboration/switchboard-genui';
import { describe, it, expect, vi } from 'vitest';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';

import {
	buildAgentAskRequest,
	createLiveComposeAskTransport,
	type AgentAskRequest,
} from './agent-ask-transport';
import { dispatchAgentViewAction } from './agent-surface-view-actions';
import { publicAgentLocation } from './use-agent-location';

const turnId = '019f0000-0000-7000-8000-000000000004';
const thread = { itemKind: 'thread', itemId: 'shown', title: 'Deployment' };
const published: AgentLocationContext = {
	page: 'workspaces',
	selection: thread,
	listFilter: { filterId: 'threads', label: 'Inbox' },
	visibleItems: [thread],
	knownThreads: [],
	knownLiveAgents: [],
	availableCardKinds: ['createWorkspace'],
};
const knownThread = {
	workspaceId: 'w',
	threadId: 'other',
	title: 'Other',
	state: 'active',
} as const;
const knownAgent = {
	workspaceId: 'w',
	actorId: 'actor',
	machineId: 'mac',
	displayName: 'Builder',
	liveness: 'idle',
} as const;
const request: AgentAskRequest = {
	turnId,
	organizationId: 'local-only',
	prompt: 'Rename it',
	turns: [],
	draft: null,
};
const options = {
	organizationName: 'Example',
	viewerRole: 'owner',
	location: published,
	declarations: switchboardCardDeclarationRegistry,
} as const;
const root = { type: 'root', mode: 'show', drawerSize: null };
const done = { type: 'done' };
function lines(...frames: unknown[]): string {
	return frames.map((frame) => JSON.stringify(frame)).join('\n') + '\n';
}

describe('The live task request and location boundary', () => {
	it('projects only bounded, unique Board summaries and strips all local data', () => {
		const title = 'x'.repeat(121);
		const privateThread = {
			...knownThread,
			title,
			body: 'private',
			markdown: 'private',
			lastPostPreview: 'private',
			seatedActors: [],
		};
		const privateAgent = {
			...knownAgent,
			displayName: title,
			sessionId: 'private',
			secret: 'private',
			token: 'private',
		};
		const ids = Array.from({ length: 51 }, (_, index) => String(index));
		const invalidId = 'x'.repeat(129);
		const input = {
			...published,
			knownThreads: [
				{ ...knownThread, threadId: invalidId },
				{ ...knownThread, title: '' },
				{ ...knownThread, workspaceId: ' ' },
				privateThread,
				knownThread,
				...ids.map((threadId) => ({ ...knownThread, threadId })),
			],
			knownLiveAgents: [
				{ ...knownAgent, actorId: '' },
				{ ...knownAgent, machineId: invalidId },
				{ ...knownAgent, displayName: '' },
				privateAgent,
				knownAgent,
				...ids.map((actorId) => ({ ...knownAgent, actorId })),
			],
			liveAgents: [privateAgent],
			boardThreads: [privateThread],
			unreadThreadIds: new Set(['t']),
			onReplyOnBoard: vi.fn(),
			onSelectBoardThread: vi.fn(),
			onNudgeAgent: vi.fn(),
			onViewAction: vi.fn(),
		};
		expect(publicAgentLocation(input)).toStrictEqual({
			...published,
			knownThreads: [
				{ ...knownThread, title: 'x'.repeat(120) },
				...ids.slice(0, 49).map((threadId) => ({ ...knownThread, threadId })),
			],
			knownLiveAgents: [
				{ ...knownAgent, displayName: 'x'.repeat(120) },
				...ids.slice(0, 49).map((actorId) => ({ ...knownAgent, actorId })),
			],
		});
		const { knownThreads: _threads, knownLiveAgents: _agents, ...otherPage } = published;
		expect(publicAgentLocation(otherPage)).toEqual(published);
	});

	it('keeps published context inside the catalog bounds without shortening item IDs', () => {
		const oversized = { ...thread, itemId: 'x'.repeat(201) };
		const projected = publicAgentLocation({
			...published,
			selection: oversized,
			listFilter: { filterId: '  ' + 'a'.repeat(61), label: '  ' + 'b'.repeat(121) },
			visibleItems: [
				oversized,
				...Array.from({ length: 51 }, (_, index) => ({
					...thread,
					itemId: String(index),
					title: 'c'.repeat(121),
				})),
			],
			availableCardKinds: ['createWorkspace', 'createWorkspace', 'approvalDecision'],
		});
		expect(AgentLocationContextSchema.parse(projected)).toEqual(projected);
		expect(projected.selection).toBeNull();
		expect(projected.listFilter).toEqual({ filterId: 'a'.repeat(40), label: 'b'.repeat(120) });
		expect(projected.visibleItems).toHaveLength(50);
		expect(projected.visibleItems[0]).toEqual({
			itemKind: 'thread',
			itemId: '0',
			title: 'c'.repeat(120),
		});
		expect(projected.availableCardKinds).toEqual(['createWorkspace', 'approvalDecision']);
	});

	it('projects only published display data and omits the declared secret, unfinished exchange and unknown fields from the actual POST', async () => {
		const raw = { ...thread, unpublished: 'private page data', token: 'not for the model' };
		const location = {
			...published,
			selection: raw,
			visibleItems: [raw],
			listFilter: { filterId: 'threads', label: 'Inbox', privateKey: 'hidden' },
			cookie: 'not sent',
		};
		expect(publicAgentLocation(location)).toEqual(published);
		const declarations = createCardDeclarationRegistry([
			{
				...createWorkspaceDeclaration,
				fields: createWorkspaceDeclaration.fields.map((field) => ({
					...field,
					secret: field.fieldId === 'description',
				})),
			},
		]);
		const task: AgentTask = {
			taskId: '019f0000-0000-7000-8000-000000000001',
			personId: 'person',
			organizationId: 'organization',
			revision: 2,
			state: { kind: 'working', turnId },
			viewHandoff: null,
			turns: [
				{
					turnId: '019f0000-0000-7000-8000-000000000002',
					ask: 'New workspace',
					reply: { state: 'complete', text: 'Ready' },
				},
				{
					turnId: '019f0000-0000-7000-8000-000000000003',
					ask: 'Stopped turn',
					reply: { state: 'incomplete', text: 'partial' },
				},
				{ turnId, ask: 'Rename it', reply: null },
			],
			draft: {
				cardKind: 'createWorkspace',
				fields: {
					name: { value: 'person edit', filledBy: 'person' },
					description: { value: 'secret field', filledBy: 'person' },
					hidden: { value: 'unpublished', filledBy: 'person' },
				},
				phase: 'ready',
				targetRef: null,
				commitAttempt: null,
				preparedActionId: null,
				lastCommitError: null,
			},
		};
		const ask = buildAgentAskRequest(task, turnId);
		if (!ask) throw new Error('No current turn');
		const fetchImpl = vi.fn<typeof fetch>(
			async () => new Response(lines(root, { type: 'reply', textDelta: 'Yes' }, done)),
		);
		const signal = new AbortController().signal;
		const send = createLiveComposeAskTransport({ ...options, location, declarations, fetchImpl });
		const result = await send(ask, signal, () => {});
		expect(result).toMatchObject({ kind: 'complete', answer: { replyText: 'Yes' } });
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const [url, init] = fetchImpl.mock.calls[0] ?? [];
		expect(url).toBe('/api/ui/compose');
		expect(init?.method).toBe('POST');
		expect(init?.credentials).toBe('same-origin');
		expect(init?.headers).toEqual({
			'content-type': 'application/json',
			accept: 'application/x-ndjson',
		});
		expect(init?.signal).toBe(signal);
		if (typeof init?.body !== 'string') throw new Error('Missing request body');
		expect(JSON.parse(init.body)).toEqual({
			submissionId: turnId,
			prompt: 'Rename it',
			organizationName: 'Example',
			viewerRole: 'owner',
			location: published,
			task: {
				turns: [{ ask: 'New workspace', replyText: 'Ready' }],
				draft: { cardKind: 'createWorkspace', fields: [{ fieldId: 'name', value: 'person edit' }] },
			},
		});
	});

	it.each(['select-item', 'open-detail'] as const)(
		'dispatches %s only for matching published kinds and ids',
		(kind) => {
			const organization = {
				organizationId: '019f0000-0000-7000-8000-000000000001',
				organizationName: 'Example',
				role: 'member',
			};
			const navigation = signedInNavigationStateSchema.parse({
				page: '/approvals',
				activeOrganization: organization,
				choices: [organization],
				showOrganizationAdmin: false,
				destinations: ['/approvals', '/me'],
			});
			const onViewAction = vi.fn();
			const scope = {
				location: {
					...published,
					knownThreads: [knownThread],
					knownLiveAgents: [knownAgent],
					onViewAction,
				},
				navigate: vi.fn(),
				navigation,
			};
			const action = { kind, itemId: 'shown', itemKind: 'thread' };
			expect(dispatchAgentViewAction({ ...action, itemId: 'hidden' }, scope)).toBe('unpublished');
			expect(dispatchAgentViewAction({ ...action, itemKind: 'passkey' }, scope)).toBe(
				'unpublished',
			);
			expect(
				dispatchAgentViewAction({ kind: 'set-filter', filterId: 'unknown', value: 'all' }, scope),
			).toBe('unpublished');
			expect(dispatchAgentViewAction({ kind: 'go-to-page', page: 'workspaces' }, scope)).toBe(
				'unavailable',
			);
			expect(scope.navigate).not.toHaveBeenCalled();
			expect(onViewAction).not.toHaveBeenCalled();
			expect(dispatchAgentViewAction(action, scope)).toBe('applied');
			expect(onViewAction).toHaveBeenCalledExactlyOnceWith(action);
			for (const [itemKind, itemId, wrongId] of [
				['thread', 'other', 'actor'],
				['live-agent', 'actor', 'other'],
			] as const) {
				onViewAction.mockClear();
				const target = { kind, itemKind, itemId };
				expect(dispatchAgentViewAction({ ...target, itemId: wrongId }, scope)).toBe('unpublished');
				expect(dispatchAgentViewAction({ ...target, itemId: 'missing' }, scope)).toBe(
					'unpublished',
				);
				expect(dispatchAgentViewAction(target, scope)).toBe('applied');
				expect(onViewAction).toHaveBeenCalledExactlyOnceWith(target);
			}
		},
	);
	it.each([
		[401, '23', 'Sign in to ask Switchboard.'],
		[429, '23', 'Too many requests. Try again in 23 seconds.'],
		[429, '1', 'Too many requests. Try again in 1 second.'],
		[429, 'invalid', 'Too many requests. Try again shortly.'],
		[400, '', 'Switchboard couldn’t process this request.'],
		[415, '', 'Switchboard couldn’t process this request.'],
		[502, '', 'The agent is unavailable right now. Try again later.'],
		[503, '', 'The agent is unavailable right now. Try again later.'],
		[504, '', 'The agent is unavailable right now. Try again later.'],
	] as const)(
		'maps HTTP %i with Retry-After "%s" without displaying upstream diagnostics',
		async (status, wait, message) => {
			const send = createLiveComposeAskTransport({
				...options,
				fetchImpl: async () =>
					Response.json(
						{ message: 'internal upstream failure details' },
						{ status, headers: { 'retry-after': wait } },
					),
			});
			const progress = vi.fn();
			expect(await send(request, new AbortController().signal, progress)).toEqual({
				kind: 'interrupted',
				reason: status === 429 ? 'rate-limited' : 'refused',
				message,
				partialReplyText: '',
			});
			expect(progress).not.toHaveBeenCalled();
		},
	);
	it('stops after the first real preview and ignores trailing bytes', async () => {
		const controller = new AbortController();
		const send = createLiveComposeAskTransport({
			...options,
			fetchImpl: async () => new Response(lines(root, { type: 'reply', textDelta: 'late' }, done)),
		});
		const progress = vi.fn(() => controller.abort());
		expect(await send(request, controller.signal, progress)).toEqual({ kind: 'aborted' });
		expect(progress).toHaveBeenCalledTimes(1);
	});
	it('reports a transport refusal and refuses a commit frame or a fill without a draft', async () => {
		const empty = createLiveComposeAskTransport({
			...options,
			fetchImpl: async () => new Response(null),
		});
		expect(await empty(request, new AbortController().signal, () => {})).toMatchObject({
			kind: 'interrupted',
			message: 'Switchboard couldn’t get a reply. Try again.',
		});
		const offline = createLiveComposeAskTransport({
			...options,
			fetchImpl: async () => {
				throw new Error('offline');
			},
		});
		expect(await offline(request, new AbortController().signal, () => {})).toMatchObject({
			kind: 'interrupted',
			reason: 'refused',
			message: 'The agent is unavailable right now. Try again later.',
		});
		for (const frame of [{ type: 'commit' }, { type: 'fill', fieldId: 'name', value: 'lab' }]) {
			const send = createLiveComposeAskTransport({
				...options,
				fetchImpl: async () => new Response(lines(root, frame, done)),
			});
			expect(await send(request, new AbortController().signal, () => {})).toMatchObject({
				kind: 'interrupted',
				reason: 'cut-off',
				message: 'The reply was interrupted. Try again.',
			});
		}
	});
});
