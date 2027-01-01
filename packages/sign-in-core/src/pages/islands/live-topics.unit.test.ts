import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { InfiniteQueryObserver, QueryObserver } from '@tanstack/react-query';
import { it, expect } from 'vitest';

import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import { createLiveTopics, isLiveTopicCall } from './live-topics';
import { createSignedInQueryClient, centralQueryKey } from './person-link-query-factories';

const scope = {
	sessionGeneration: 1,
	organizationId: organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1'),
};
const queryKey = centralQueryKey(1, scope.organizationId, 'listPersonApprovals', {
	filter: 'waiting',
});
const events = ['notice', 'reconnect', 'hide', 'show', 'success', 'failure', 'sign-out'] as const;
type Step = (typeof events)[number];

function scenario(
	now?: () => number,
	isOpen = () => true,
): {
	readonly queryClient: ReturnType<typeof createSignedInQueryClient>;
	readonly step: (event: Step) => void;
	readonly reads: readonly PromiseWithResolvers<number>[];
	readonly aborted: readonly number[];
	readonly close: () => void;
} {
	const queryClient = createSignedInQueryClient();
	let visible = true,
		active = true;
	const controller = createLiveTopics({
		queryClient,
		scope,
		isVisible: () => visible,
		isOpen,
		isActive: () => active,
	});
	const reads: PromiseWithResolvers<number>[] = [];
	const aborted: number[] = [];
	const observer = new QueryObserver(queryClient, {
		queryKey,
		initialData: 0,
		staleTime: Infinity,
		gcTime: Infinity,
		queryFn: ({ signal }): Promise<number> => {
			const read = Promise.withResolvers<number>();
			const index = reads.push(read);
			const snapshotAt = now?.() ?? index;
			signal.addEventListener('abort', () => aborted.push(index));
			return read.promise.then(() => snapshotAt);
		},
	});
	const stop = observer.subscribe(() => {});
	function close(): void {
		active = false;
		controller.close();
		stop();
		queryClient.clear();
	}
	function step(event: Step): void {
		switch (event) {
			case 'hide':
				visible = false;
				break;
			case 'show':
				if (!visible) {
					visible = true;
					controller.onVisible();
				}
				break;
			case 'notice':
				controller.markChanged(['approvals']);
				break;
			case 'reconnect':
				controller.markChanged(['approvals', 'machines']);
				break;
			case 'success':
				reads.at(-1)?.resolve(reads.length);
				break;
			case 'failure':
				reads.at(-1)?.reject(new Error('Unavailable'));
				break;
			case 'sign-out':
				close();
				break;
			default:
				event satisfies never;
		}
	}
	return { step, reads, aborted, queryClient, close };
}

function drain(): Promise<void> {
	return new Promise<void>((resolve) => setImmediate(resolve));
}

it('runs one additional refresh for twenty notices while the first refresh is held', async () => {
	const test = scenario();
	try {
		test.step('notice');
		for (let index = 0; index < 20; index++) test.step('notice');
		expect(test.reads).toHaveLength(1);
		test.step('success');
		await drain();
		expect(test.reads).toHaveLength(2);
		test.step('success');
		await drain();
		expect(test.queryClient.getQueryData(queryKey)).toBe(2);
		expect(test.reads).toHaveLength(2);
		expect(test.aborted).toEqual([]);
	} finally {
		test.close();
	}
});

it('joins an initial read and coalesces twenty mid-read notices into one follow-up, including on error', async () => {
	const test = scenario();
	try {
		const initial = test.queryClient.invalidateQueries({ queryKey });
		for (let index = 0; index < 20; index++) test.step('notice');
		expect(test.reads).toHaveLength(1);
		test.step('failure');
		await initial;
		await drain();
		expect(test.reads).toHaveLength(2);
		test.step('success');
		await drain();
		expect(test.queryClient.getQueryData(queryKey)).toBe(2);
		expect(test.aborted).toEqual([]);
	} finally {
		test.close();
	}
});

it('marks only the current organization and session stale while hidden, and stops at sign-out', async () => {
	const test = scenario();
	const { queryClient } = test;
	const other = [
		centralQueryKey(2, scope.organizationId, 'listPersonApprovals', {}),
		centralQueryKey(
			1,
			organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000b2'),
			'listPersonApprovals',
			{},
		),
		centralQueryKey(1, scope.organizationId, 'listOrganizationMachines', {}),
		['sign-in', 1, 'pending-machine-logins', {}],
	];
	for (const key of other) queryClient.setQueryData(key, 1);
	test.step('hide');
	for (let index = 0; index < 50; index++) test.step('notice');
	expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
	for (const key of other) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
	expect(test.reads).toHaveLength(0);
	test.step('show');
	expect(test.reads).toHaveLength(1);
	test.step('notice');
	test.step('sign-out');
	test.step('success');
	await drain();
	expect(test.reads).toHaveLength(1);
	expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
});

it.each([false, true])(
	'negative control: bare invalidation loses a change or aborts the read (cancel %s)',
	async (cancelRefetch) => {
		const test = scenario();
		const invalidate = (): Promise<void> =>
			test.queryClient.invalidateQueries({ queryKey }, { cancelRefetch });
		const first = invalidate();
		const second = invalidate();
		test.step('success');
		await Promise.all([first, second]);
		expect(test.aborted).toEqual(cancelRefetch ? [1] : []);
		expect(test.reads).toHaveLength(cancelRefetch ? 2 : 1);
		expect(test.queryClient.getQueryData(queryKey)).toBe(cancelRefetch ? 2 : 1);
		test.close();
	},
);

it('matches the version visible at each read across 1000 generated histories', async () => {
	let histories = 0;
	const reached = new Set<Step>();
	const branches = new Set<string>();
	await hegel.testAsync(
		async (testCase): Promise<void> => {
			const history = testCase.draw(
				generators.arrays(generators.sampledFrom(events), { minSize: 1, maxSize: 40 }),
			);
			// The oracle advances a logical clock per event. Each read covers changes up to its start.
			let clock = 0,
				lastChange = 0,
				lastStart = 0,
				started = 0;
			const test = scenario(() => clock);
			let published = 0;
			let visible = true,
				active = true,
				reading = false;
			try {
				for (const event of history) {
					clock++;
					const duringRead = active && reading;
					const hidden = active && !visible;
					if (active) {
						if (event === 'notice' || event === 'reconnect') lastChange = clock;
						if (event === 'show' || event === 'hide') visible = event === 'show';
						if (event === 'success' && reading) published = lastStart;
						if (event === 'success' || event === 'failure') reading = false;
						if (event === 'sign-out') active = false;
						if (active && visible && !reading && lastChange > lastStart) {
							started++;
							lastStart = clock;
							reading = true;
						}
					}
					test.step(event);
					if (event === 'failure' || event === 'success' || event === 'sign-out') await drain();
					expect(test.reads.length, history.join(',')).toBe(started);
					if (active) {
						expect(test.aborted).toHaveLength(0);
						expect(test.queryClient.getQueryData(queryKey)).toBe(published);
					} else expect(test.queryClient.getQueryData(queryKey)).toBeUndefined();
					reached.add(event);
					if (duringRead && (event === 'notice' || event === 'failure' || event === 'sign-out'))
						branches.add(event + '-during-read');
					if (hidden && event === 'notice') branches.add('notice-while-hidden');
				}
				histories++;
			} finally {
				test.close();
			}
		},
		{ testCases: 1000, derandomize: true, database: hegel.Database.disabled },
	);
	expect(histories).toBe(1000);
	expect(reached).toEqual(new Set(events));
	expect(branches).toEqual(
		new Set([
			'notice-during-read',
			'failure-during-read',
			'sign-out-during-read',
			'notice-while-hidden',
		]),
	);
}, 30000);

it('rereads page one once when a reconnect spans a multi-page refresh', async () => {
	const queryClient = createSignedInQueryClient();
	const topics = createLiveTopics({
		queryClient,
		scope,
		isActive: () => true,
		isVisible: () => true,
	});
	const second = Promise.withResolvers<string>();
	const calls: number[] = [];
	const observer = new InfiniteQueryObserver(queryClient, {
		queryKey,
		initialPageParam: 1,
		initialData: { pages: ['first', 'second'], pageParams: [1, 2] },
		staleTime: Infinity,
		getNextPageParam: (_, pages) => (pages.length === 1 ? 2 : undefined),
		queryFn: async ({ pageParam }) => {
			calls.push(pageParam);
			if (calls.length === 2) return second.promise;
			return calls.length === 1 ? 'before' : 'after';
		},
	});
	const stop = observer.subscribe(() => {});
	try {
		const refresh = observer.refetch();
		await drain();
		expect(calls).toEqual([1, 2]);
		topics.markChanged(['approvals']);
		second.resolve('after');
		await refresh;
		await drain();
		expect(calls).toEqual([1, 2, 1, 2]);
		expect(observer.getCurrentResult().data?.pages).toEqual(['after', 'after']);
	} finally {
		stop();
		topics.close();
		queryClient.clear();
	}
});

it('defers pending and new notices after a drop until the keeper reopens', async () => {
	let open = true;
	const test = scenario(undefined, () => open);
	try {
		const initial = test.queryClient.invalidateQueries({ queryKey });
		test.step('notice');
		open = false;
		test.step('failure');
		await initial;
		await drain();
		expect(test.reads).toHaveLength(1);
		test.step('notice');
		expect(test.reads).toHaveLength(1);
		expect(test.queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
		open = true;
		test.step('reconnect');
		expect(test.reads).toHaveLength(2);
		test.step('success');
		await drain();
		expect(test.queryClient.getQueryData(queryKey)).toBe(2);
		expect(test.reads).toHaveLength(2);
		expect(test.aborted).toEqual([]);
	} finally {
		test.close();
	}
});

it('invalidates and refreshes pending machine logins on machines notices, deferred while hidden, and never on approvals notices', async () => {
	const queryClient = createSignedInQueryClient();
	let visible = true;
	const topics = createLiveTopics({
		queryClient,
		scope,
		isActive: () => true,
		isVisible: () => visible,
	});
	const loginsKey = ['sign-in', scope.sessionGeneration, 'pending-machine-logins', {}] as const;
	const otherGenerationKey = [
		'sign-in',
		scope.sessionGeneration + 1,
		'pending-machine-logins',
		{},
	] as const;
	queryClient.setQueryData(otherGenerationKey, ['stale-other']);
	let count = 0;
	const observer = new QueryObserver(queryClient, {
		queryKey: loginsKey,
		initialData: ['initial'],
		staleTime: Infinity,
		queryFn: async () => [`read-${++count}`],
	});
	const stop = observer.subscribe(() => {});
	try {
		// Approvals notices must not touch pending machine logins.
		topics.markChanged(['approvals']);
		await drain();
		expect(count).toBe(0);
		expect(queryClient.getQueryState(loginsKey)?.isInvalidated).toBe(false);

		// Hidden machines notices mark stale without fetching until visible again.
		visible = false;
		topics.markChanged(['machines']);
		await drain();
		expect(count).toBe(0);
		expect(queryClient.getQueryState(loginsKey)?.isInvalidated).toBe(true);
		expect(queryClient.getQueryState(otherGenerationKey)?.isInvalidated).toBe(false);

		visible = true;
		topics.onVisible();
		await drain();
		expect(count).toBe(1);
		expect(observer.getCurrentResult().data).toEqual(['read-1']);

		// Visible machines notices refresh immediately.
		topics.markChanged(['machines']);
		await drain();
		expect(count).toBe(2);
		expect(observer.getCurrentResult().data).toEqual(['read-2']);
	} finally {
		stop();
		topics.close();
		queryClient.clear();
	}
});

it('routes all five live topics with strict cross-topic isolation and accurate isLiveTopicCall classification', async () => {
	const topicCalls = {
		approvals: ['listPersonApprovals', 'readPersonApproval', 'personSessionApproval', 'mcpPerson'],
		machines: ['listOrganizationMachines'],
		boards: ['listWorkspaceThreads', 'listThreadPosts'],
		inbox: ['fetchPersonInbox'],
		workspaces: [
			'listOrganizationWorkspaces',
			'lookupOrganizationWorkspace',
			'readOrganizationChangeRecords',
			'workspaceMembership',
			'workspaceJoinRequest',
		],
	} as const;
	const allTopics = ['approvals', 'machines', 'boards', 'inbox', 'workspaces'] as const;

	for (const topic of allTopics) {
		for (const call of topicCalls[topic]) {
			expect(isLiveTopicCall(call), call).toBe(true);
		}
	}
	for (const nonLive of [
		'organizationTicketSigningKeys',
		'createOrganizationWorkspace',
		'postToThread',
		'unknownCall',
		null,
		42,
	]) {
		expect(isLiveTopicCall(nonLive), String(nonLive)).toBe(false);
	}

	const queryClient = createSignedInQueryClient();
	const topics = createLiveTopics({
		queryClient,
		scope,
		isActive: () => true,
		isVisible: () => true,
	});
	const counts = new Map<string, number>();
	const stops: (() => void)[] = [];
	try {
		for (const topic of allTopics) {
			for (const call of topicCalls[topic]) {
				counts.set(call, 0);
				const observer = new QueryObserver(queryClient, {
					queryKey: centralQueryKey(scope.sessionGeneration, scope.organizationId, call, {
						topic,
					}),
					initialData: 'initial',
					staleTime: Infinity,
					queryFn: async () => {
						const next = (counts.get(call) ?? 0) + 1;
						counts.set(call, next);
						return `read-${next}`;
					},
				});
				stops.push(observer.subscribe(() => {}));
			}
		}

		for (const activeTopic of allTopics) {
			const before = new Map(counts);
			topics.markChanged([activeTopic]);
			await drain();
			for (const topic of allTopics) {
				for (const call of topicCalls[topic]) {
					const expected = (before.get(call) ?? 0) + (topic === activeTopic ? 1 : 0);
					expect(counts.get(call), `${activeTopic} -> ${call}`).toBe(expected);
				}
			}
		}
	} finally {
		for (const stop of stops) stop();
		topics.close();
		queryClient.clear();
	}
});

it('defers boards, inbox, and workspaces notices while hidden and runs one read per active list when visible (V2/R5)', async () => {
	const queryClient = createSignedInQueryClient();
	let visible = false;
	const topics = createLiveTopics({
		queryClient,
		scope,
		isActive: () => true,
		isVisible: () => visible,
	});
	const activeCalls = [
		'listWorkspaceThreads',
		'listThreadPosts',
		'fetchPersonInbox',
		'listOrganizationWorkspaces',
		'readOrganizationChangeRecords',
		'workspaceMembership',
		'workspaceJoinRequest',
	] as const;
	const counts = new Map<string, number>();
	const stops = activeCalls.map((call) => {
		counts.set(call, 0);
		const observer = new QueryObserver(queryClient, {
			queryKey: centralQueryKey(scope.sessionGeneration, scope.organizationId, call, {
				hiddenTest: true,
			}),
			initialData: 'initial',
			staleTime: Infinity,
			queryFn: async () => {
				counts.set(call, (counts.get(call) ?? 0) + 1);
				return 'fresh';
			},
		});
		return observer.subscribe(() => undefined);
	});
	try {
		for (let i = 0; i < 10; i += 1) {
			topics.markChanged(['boards', 'inbox', 'workspaces']);
		}
		await drain();
		for (const call of activeCalls) {
			expect(counts.get(call), `${call} while hidden`).toBe(0);
		}
		visible = true;
		topics.onVisible();
		await drain();
		for (const call of activeCalls) {
			expect(counts.get(call), `${call} after visible`).toBe(1);
		}
	} finally {
		for (const stop of stops) stop();
		topics.close();
		queryClient.clear();
	}
});
