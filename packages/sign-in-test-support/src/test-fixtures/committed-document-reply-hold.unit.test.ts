import { expect, it } from 'vitest';

import {
	holdCommittedDocumentReply,
	type HoldSession,
} from '#sign-in-test-support/test-fixtures/committed-document-reply-hold';

interface FakeSession {
	readonly session: HoldSession;
	readonly sent: string[];
	/** The paused responses the hold has let go on, by their pause id, in order. */
	readonly resumed: string[];
	readonly listenerCount: () => number;
	readonly emit: (event: string, payload: object) => void;
}

function fakeSession(
	failing: {
		readonly method?: string;
		/** The browser's answer to letting one paused response go on. */
		readonly answerResume?: (requestId: string) => Promise<unknown>;
	} = {},
): FakeSession {
	const listeners = new Map<string, Set<(payload: never) => void>>();
	const sent: string[] = [];
	const resumed: string[] = [];
	const session: HoldSession = {
		on(event: string, listener: (payload: never) => void): void {
			listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
		},
		off(event: string, listener: (payload: never) => void): void {
			listeners.get(event)?.delete(listener);
		},
		send(method: string, params?: object): Promise<unknown> {
			sent.push(
				method === 'Network.setCacheDisabled' ? `${method}:${JSON.stringify(params)}` : method,
			);
			if (params !== undefined && 'requestId' in params) {
				const requestId = String(params.requestId);
				resumed.push(requestId);
				if (failing.answerResume !== undefined) return failing.answerResume(requestId);
			}
			return method === failing.method
				? Promise.reject(new Error(`${method} failed`))
				: Promise.resolve({});
		},
	};
	return {
		session,
		sent,
		resumed,
		listenerCount: (): number => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
		emit(event, payload): void {
			for (const listener of listeners.get(event) ?? []) listener(payload as never);
		},
	};
}

function fakeProof(session: HoldSession): {
	readonly page: { isClosed: () => boolean; closed: boolean };
	readonly context: { newCDPSession: () => Promise<HoldSession> };
} {
	const page = {
		closed: false,
		isClosed(): boolean {
			return this.closed;
		},
	};
	return { page, context: { newCDPSession: () => Promise.resolve(session) } };
}

const hold = { urlPattern: '*/api/*', matches: /\/api\//u, signal: new AbortController().signal };

it('removes its listeners and restores the cache on a clean close', async () => {
	const fake = fakeSession();
	const held = await holdCommittedDocumentReply(fakeProof(fake.session), hold);
	expect(fake.listenerCount()).toBe(3);
	await held.close();
	expect(fake.listenerCount()).toBe(0);
	expect(fake.sent.filter((sent) => sent.startsWith('Network.setCacheDisabled'))).toEqual([
		'Network.setCacheDisabled:{"cacheDisabled":true}',
		'Network.setCacheDisabled:{"cacheDisabled":false}',
	]);
});

it('restores the cache and removes its listeners when Fetch.disable fails, then reports the failure', async () => {
	const fake = fakeSession({ method: 'Fetch.disable' });
	const held = await holdCommittedDocumentReply(fakeProof(fake.session), hold);
	await expect(held.close()).rejects.toThrow('Fetch.disable failed');
	expect(fake.listenerCount()).toBe(0);
	expect(fake.sent.at(-1)).toBe('Network.setCacheDisabled:{"cacheDisabled":false}');
});

it('restores the cache when the held response cannot be resumed', async () => {
	const fake = fakeSession({ method: 'Fetch.continueResponse' });
	const held = await holdCommittedDocumentReply(fakeProof(fake.session), hold);
	fake.emit('Network.requestWillBeSent', { requestId: 'network-1', loaderId: 'document' });
	fake.emit('Page.frameNavigated', { frame: { loaderId: 'document' } });
	fake.emit('Fetch.requestPaused', {
		requestId: 'paused-1',
		networkId: 'network-1',
		responseStatusCode: 200,
		request: { url: 'http://localhost/api/list' },
	});
	expect(await held.status).toBe(200);
	await expect(held.close()).rejects.toThrow('Fetch.continueResponse failed');
	expect(fake.listenerCount()).toBe(0);
	expect(fake.sent.at(-1)).toBe('Network.setCacheDisabled:{"cacheDisabled":false}');
});

it('counts a hold out when the page is already gone, so the next hold disables the cache again', async () => {
	const fake = fakeSession();
	const proof = fakeProof(fake.session);
	const first = await holdCommittedDocumentReply(proof, hold);
	proof.page.closed = true;
	await first.close();
	proof.page.closed = false;
	const second = await holdCommittedDocumentReply(proof, hold);
	await second.close();
	expect(
		fake.sent.filter((sent) => sent === 'Network.setCacheDisabled:{"cacheDisabled":true}'),
	).toHaveLength(2);
});

it('restores the cache only after the last of two holds on one page closes', async () => {
	const fake = fakeSession();
	const proof = fakeProof(fake.session);
	const first = await holdCommittedDocumentReply(proof, hold);
	const second = await holdCommittedDocumentReply(proof, hold);
	await second.close();
	expect(fake.sent).not.toContain('Network.setCacheDisabled:{"cacheDisabled":false}');
	await first.close();
	expect(fake.sent.at(-1)).toBe('Network.setCacheDisabled:{"cacheDisabled":false}');
});

function issue(fake: FakeSession, networkId: string, loaderId: string): void {
	fake.emit('Network.requestWillBeSent', { requestId: networkId, loaderId });
}
function commit(fake: FakeSession, loaderId: string): void {
	fake.emit('Page.frameNavigated', { frame: { loaderId } });
}
function pause(fake: FakeSession, requestId: string, networkId: string, status = 200): void {
	fake.emit('Fetch.requestPaused', {
		requestId,
		networkId,
		responseStatusCode: status,
		request: { url: 'http://localhost/api/list' },
	});
}

/** What Chromium answers for a paused request that a navigation has already cancelled. */
function answerRequestGone(): Promise<unknown> {
	return Promise.reject(
		new Error('cdpSession.send: Protocol error (Fetch.continueResponse): Invalid InterceptionId.'),
	);
}

const eventOrders: readonly (readonly [string, (fake: FakeSession) => void])[] = [
	[
		'the commit',
		(fake): void => {
			issue(fake, 'network-1', 'document');
			pause(fake, 'paused-1', 'network-1');
			commit(fake, 'document');
		},
	],
	[
		'the request event',
		(fake): void => {
			commit(fake, 'document');
			pause(fake, 'paused-1', 'network-1');
			issue(fake, 'network-1', 'document');
		},
	],
	[
		'both the request event and the commit',
		(fake): void => {
			pause(fake, 'paused-1', 'network-1');
			issue(fake, 'network-1', 'document');
			commit(fake, 'document');
		},
	],
];
it.each(eventOrders)(
	"holds the committed document's response when its pause arrives before %s",
	async (_order, deliver) => {
		const fake = fakeSession();
		const held = await holdCommittedDocumentReply(fakeProof(fake.session), hold);
		deliver(fake);
		expect(fake.resumed).toEqual([]);
		expect(await held.status).toBe(200);
		expect(held.matchedRequests()).toBe(1);
		held.release();
		await held.close();
		expect(fake.resumed).toEqual(['paused-1']);
	},
);

it.each([
	['still waits', (): Promise<unknown> => Promise.resolve({})],
	[
		'is already gone',
		(requestId: string): Promise<unknown> =>
			requestId === 'paused-old' ? answerRequestGone() : Promise.resolve({}),
	],
] as const)(
	"lets the old document's response go at the commit and holds the new one's, when the old request %s",
	async (_request, answerResume) => {
		const fake = fakeSession({ answerResume });
		const held = await holdCommittedDocumentReply(fakeProof(fake.session), hold);
		issue(fake, 'network-old', 'old-document');
		pause(fake, 'paused-old', 'network-old', 299);
		commit(fake, 'document');
		expect(fake.resumed).toEqual(['paused-old']);
		issue(fake, 'network-new', 'document');
		pause(fake, 'paused-new', 'network-new');
		expect(await held.status).toBe(200);
		expect(fake.resumed).toEqual(['paused-old']);
		await held.close();
		expect(fake.resumed).toEqual(['paused-old', 'paused-new']);
	},
);

it('lets a response whose request was never announced go once the committed document is held', async () => {
	const fake = fakeSession();
	const held = await holdCommittedDocumentReply(fakeProof(fake.session), hold);
	pause(fake, 'paused-unannounced', 'network-before-enable', 299);
	commit(fake, 'document');
	issue(fake, 'network-1', 'document');
	pause(fake, 'paused-1', 'network-1');
	expect(await held.status).toBe(200);
	expect(fake.resumed).toEqual(['paused-unannounced']);
	await held.close();
	expect(fake.resumed).toEqual(['paused-unannounced', 'paused-1']);
});

it.each(['close', 'abort'] as const)(
	'lets an undecided response go on %s, and stops pausing only after the browser has taken it',
	async (ending) => {
		const cancellation = new AbortController();
		const resumeAsked = Promise.withResolvers<void>();
		const resumeAnswered = Promise.withResolvers<unknown>();
		const fake = fakeSession({
			answerResume: (): Promise<unknown> => {
				resumeAsked.resolve();
				return resumeAnswered.promise;
			},
		});
		const held = await holdCommittedDocumentReply(fakeProof(fake.session), {
			...hold,
			signal: cancellation.signal,
		});
		pause(fake, 'paused-unannounced', 'network-before-enable');
		commit(fake, 'document');
		if (ending === 'abort') {
			cancellation.abort(new Error('scenario ended'));
			await expect(held.status).rejects.toThrow('scenario ended');
			expect(fake.resumed).toEqual(['paused-unannounced']);
		}
		const closed = held.close();
		await resumeAsked.promise;
		expect(fake.sent).not.toContain('Fetch.disable');
		resumeAnswered.resolve({});
		await closed;
		expect(fake.resumed).toEqual(['paused-unannounced']);
		expect(fake.sent.slice(-4)).toEqual([
			'Fetch.disable',
			'Network.disable',
			'Page.disable',
			'Network.setCacheDisabled:{"cacheDisabled":false}',
		]);
	},
);

it('restores the cache when an undecided response cannot be resumed on close, then reports the failure', async () => {
	const fake = fakeSession({ method: 'Fetch.continueResponse' });
	const held = await holdCommittedDocumentReply(fakeProof(fake.session), hold);
	pause(fake, 'paused-unannounced', 'network-before-enable');
	await expect(held.close()).rejects.toThrow('Fetch.continueResponse failed');
	expect(fake.listenerCount()).toBe(0);
	expect(fake.sent.at(-1)).toBe('Network.setCacheDisabled:{"cacheDisabled":false}');
});

it('reports a held response that is already gone on close, and still restores the cache', async () => {
	const fake = fakeSession({ answerResume: answerRequestGone });
	const held = await holdCommittedDocumentReply(fakeProof(fake.session), hold);
	commit(fake, 'document');
	issue(fake, 'network-1', 'document');
	pause(fake, 'paused-1', 'network-1');
	expect(await held.status).toBe(200);
	await expect(held.close()).rejects.toThrow('Invalid InterceptionId');
	expect(fake.listenerCount()).toBe(0);
	expect(fake.sent.at(-1)).toBe('Network.setCacheDisabled:{"cacheDisabled":false}');
});

it('reports on close an undecided response that could not be resumed on abort, and still restores the cache', async () => {
	const cancellation = new AbortController();
	const fake = fakeSession({ method: 'Fetch.continueResponse' });
	const held = await holdCommittedDocumentReply(fakeProof(fake.session), {
		...hold,
		signal: cancellation.signal,
	});
	pause(fake, 'paused-unannounced', 'network-before-enable');
	cancellation.abort(new Error('scenario ended'));
	await expect(held.status).rejects.toThrow('scenario ended');
	await expect(held.close()).rejects.toThrow('Fetch.continueResponse failed');
	expect(fake.listenerCount()).toBe(0);
	expect(fake.sent.at(-1)).toBe('Network.setCacheDisabled:{"cacheDisabled":false}');
});

it('closes cleanly when an undecided response was already gone on abort', async () => {
	const cancellation = new AbortController();
	const fake = fakeSession({ answerResume: answerRequestGone });
	const held = await holdCommittedDocumentReply(fakeProof(fake.session), {
		...hold,
		signal: cancellation.signal,
	});
	pause(fake, 'paused-unannounced', 'network-before-enable');
	cancellation.abort(new Error('scenario ended'));
	expect(fake.resumed).toEqual(['paused-unannounced']);
	await held.close();
	expect(fake.listenerCount()).toBe(0);
	expect(fake.sent.at(-1)).toBe('Network.setCacheDisabled:{"cacheDisabled":false}');
});
