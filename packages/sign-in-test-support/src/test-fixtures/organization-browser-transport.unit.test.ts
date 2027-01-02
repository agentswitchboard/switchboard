import { expect, it } from 'vitest';

import {
	OrganizationBrowserResponses,
	type OrganizationBrowserResponsesPage,
	type PausedOrganizationResponse,
} from '#sign-in-test-support/test-fixtures/organization-browser-transport';

const origin = 'http://127.0.0.1:4321';

interface FakeOrganizationPage {
	readonly page: OrganizationBrowserResponsesPage;
	readonly abort: (reason: Error) => void;
	readonly setClosed: (closed: boolean) => void;
	readonly sent: string[];
	readonly listenerCount: () => number;
	readonly emitPaused: (reply: PausedOrganizationResponse) => void;
}

function createFakePage(
	options: {
		readonly onContinue?: (requestId: string) => Promise<unknown>;
		readonly onDisable?: () => Promise<unknown>;
	} = {},
): FakeOrganizationPage {
	const controller = new AbortController();
	let closed = false;
	const sent: string[] = [];
	const pausedListeners = new Set<(event: PausedOrganizationResponse) => void>();

	const page: OrganizationBrowserResponsesPage = {
		signal: controller.signal,
		page: {
			isClosed(): boolean {
				return closed;
			},
		},
		protocol: {
			on(
				_event: 'Fetch.requestPaused',
				listener: (event: PausedOrganizationResponse) => void,
			): void {
				pausedListeners.add(listener);
			},
			off(
				_event: 'Fetch.requestPaused',
				listener: (event: PausedOrganizationResponse) => void,
			): void {
				pausedListeners.delete(listener);
			},
			send(
				method: 'Fetch.enable' | 'Fetch.disable' | 'Fetch.continueRequest' | 'Fetch.failRequest',
				params?:
					| { patterns: { urlPattern: string; requestStage: 'Response' }[] }
					| { requestId: string }
					| { requestId: string; errorReason: 'ConnectionClosed' },
			): Promise<unknown> {
				if (params !== undefined && 'requestId' in params) {
					sent.push(`${method}:${params.requestId}`);
					if (method === 'Fetch.continueRequest' && options.onContinue !== undefined)
						return options.onContinue(params.requestId);
					return Promise.resolve({});
				}
				sent.push(method);
				if (method === 'Fetch.disable' && options.onDisable !== undefined)
					return options.onDisable();
				return Promise.resolve({});
			},
		},
		network: {
			waitForNetworkTerminal(): { readonly completed: Promise<string>; cancel(): void } {
				return { completed: Promise.resolve('Network.loadingFinished'), cancel(): void {} };
			},
		},
	};

	return {
		page,
		abort(reason: Error): void {
			controller.abort(reason);
		},
		setClosed(nextClosed: boolean): void {
			closed = nextClosed;
		},
		sent,
		listenerCount(): number {
			return pausedListeners.size;
		},
		emitPaused(reply: PausedOrganizationResponse): void {
			for (const listener of pausedListeners) listener(reply);
		},
	};
}

function invalidInterceptionIdError(): Promise<unknown> {
	return Promise.reject(
		new Error('cdpSession.send: Protocol error (Fetch.continueRequest): Invalid InterceptionId.'),
	);
}

function pausedReply(
	overrides: Partial<PausedOrganizationResponse> & { readonly requestId: string },
): PausedOrganizationResponse {
	return {
		networkId: `network-${overrides.requestId}`,
		responseStatusCode: 200,
		request: { url: `${origin}/api/auth/organization/people?offset=0` },
		...overrides,
	};
}

it('closes cleanly when an unheld passthrough Fetch.continueRequest rejects with Invalid InterceptionId', async (): Promise<void> => {
	const fake = createFakePage({
		onContinue: (): Promise<unknown> => invalidInterceptionIdError(),
	});
	const responses = new OrganizationBrowserResponses(fake.page);
	await responses.enable(origin);

	fake.emitPaused(pausedReply({ requestId: 'paused-1' }));

	await responses.close();
	expect(fake.sent).toEqual(['Fetch.enable', 'Fetch.continueRequest:paused-1', 'Fetch.disable']);
	expect(fake.listenerCount()).toBe(0);
});

it('closes cleanly when an unheld passthrough Fetch.continueRequest fails after the page is closed', async (): Promise<void> => {
	const fake = createFakePage({
		onContinue: (): Promise<unknown> =>
			Promise.reject(new Error('Target page, context or browser has been closed')),
	});
	const responses = new OrganizationBrowserResponses(fake.page);
	await responses.enable(origin);

	fake.setClosed(true);
	fake.emitPaused(pausedReply({ requestId: 'paused-closed' }));

	await responses.close();
	expect(fake.sent).toEqual(['Fetch.enable', 'Fetch.continueRequest:paused-closed']);
	expect(fake.listenerCount()).toBe(0);
});

it('still disables Fetch, removes listeners, and rejects close() on an unexpected passthrough protocol error', async (): Promise<void> => {
	const fake = createFakePage({
		onContinue: (): Promise<unknown> => Promise.reject(new Error('Fetch.continueRequest failed')),
	});
	const responses = new OrganizationBrowserResponses(fake.page);
	await responses.enable(origin);

	fake.emitPaused(pausedReply({ requestId: 'paused-err' }));

	await expect(responses.close()).rejects.toThrow('Fetch.continueRequest failed');
	expect(fake.sent).toEqual(['Fetch.enable', 'Fetch.continueRequest:paused-err', 'Fetch.disable']);
	expect(fake.listenerCount()).toBe(0);
});

it('waits for an in-flight unheld Fetch.continueRequest before sending Fetch.disable, and drains a late pause before detach', async (): Promise<void> => {
	const firstAsked = Promise.withResolvers<void>();
	const firstAnswered = Promise.withResolvers<unknown>();
	const lateAsked = Promise.withResolvers<void>();
	const lateAnswered = Promise.withResolvers<unknown>();
	const disableAsked = Promise.withResolvers<void>();
	const disableAnswered = Promise.withResolvers<unknown>();

	const fake = createFakePage({
		onContinue: (requestId: string): Promise<unknown> => {
			if (requestId === 'paused-1') {
				firstAsked.resolve();
				return firstAnswered.promise;
			}
			lateAsked.resolve();
			return lateAnswered.promise;
		},
		onDisable: (): Promise<unknown> => {
			disableAsked.resolve();
			return disableAnswered.promise;
		},
	});
	const responses = new OrganizationBrowserResponses(fake.page);
	await responses.enable(origin);

	fake.emitPaused(pausedReply({ requestId: 'paused-1' }));
	await firstAsked.promise;

	const closing = responses.close();
	await Promise.resolve();
	await Promise.resolve();
	expect(fake.sent).not.toContain('Fetch.disable');
	expect(fake.listenerCount()).toBe(1);

	firstAnswered.resolve({});
	await disableAsked.promise;
	expect(fake.sent).toEqual(['Fetch.enable', 'Fetch.continueRequest:paused-1', 'Fetch.disable']);
	expect(fake.listenerCount()).toBe(1);

	// A pause delivered while Fetch.disable is in flight is still drained in finally after detach.
	fake.emitPaused(pausedReply({ requestId: 'paused-late' }));
	await lateAsked.promise;
	disableAnswered.resolve({});
	await Promise.resolve();
	await Promise.resolve();
	expect(fake.listenerCount()).toBe(0);

	lateAnswered.resolve({});
	await closing;
	expect(fake.sent).toEqual([
		'Fetch.enable',
		'Fetch.continueRequest:paused-1',
		'Fetch.disable',
		'Fetch.continueRequest:paused-late',
	]);
	expect(fake.listenerCount()).toBe(0);
});

it('preserves both a background passthrough error and a Fetch.disable error as an AggregateError while removing listeners', async (): Promise<void> => {
	const fake = createFakePage({
		onContinue: (): Promise<unknown> => Promise.reject(new Error('Fetch.continueRequest failed')),
		onDisable: (): Promise<unknown> => Promise.reject(new Error('Fetch.disable failed')),
	});
	const responses = new OrganizationBrowserResponses(fake.page);
	await responses.enable(origin);

	fake.emitPaused(pausedReply({ requestId: 'paused-both' }));

	let caught: unknown;
	try {
		await responses.close();
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(AggregateError);
	if (caught instanceof AggregateError) {
		expect(caught.message).toBe('Organization browser response cleanup failed');
		expect(
			caught.errors.map((entry: unknown) =>
				entry instanceof Error ? entry.message : String(entry),
			),
		).toEqual(['Fetch.continueRequest failed', 'Fetch.disable failed']);
	}
	expect(fake.listenerCount()).toBe(0);
});

it('clears recorded background failures on close() so a subsequent enable()/close() cycle does not replay them', async (): Promise<void> => {
	let shouldFail = true;
	const fake = createFakePage({
		onContinue: (): Promise<unknown> =>
			shouldFail ? Promise.reject(new Error('Fetch.continueRequest failed')) : Promise.resolve({}),
	});
	const responses = new OrganizationBrowserResponses(fake.page);

	await responses.enable(origin);
	fake.emitPaused(pausedReply({ requestId: 'cycle-1' }));
	await expect(responses.close()).rejects.toThrow('Fetch.continueRequest failed');
	expect(fake.listenerCount()).toBe(0);

	shouldFail = false;
	await responses.enable(origin);
	fake.emitPaused(pausedReply({ requestId: 'cycle-2' }));
	await responses.close();
	expect(fake.listenerCount()).toBe(0);
});

it('keeps Invalid InterceptionId fatal when releasing an armed held response via releaseForNavigation', async (): Promise<void> => {
	const fake = createFakePage({
		onContinue: (): Promise<unknown> => invalidInterceptionIdError(),
	});
	const responses = new OrganizationBrowserResponses(fake.page);
	await responses.enable(origin);

	const armed = responses.arm((url) => url.pathname === '/api/auth/organization/set-active');
	fake.emitPaused(
		pausedReply({
			requestId: 'held-1',
			request: { url: `${origin}/api/auth/organization/set-active` },
		}),
	);
	const held = await armed;

	await expect(responses.releaseForNavigation(held)).rejects.toThrow('Invalid InterceptionId');
	await responses.close();
	expect(fake.listenerCount()).toBe(0);
});

it('rejects arm() on a response with responseErrorReason while ignoring Invalid InterceptionId on its passthrough continue', async (): Promise<void> => {
	const fake = createFakePage({
		onContinue: (): Promise<unknown> => invalidInterceptionIdError(),
	});
	const responses = new OrganizationBrowserResponses(fake.page);
	await responses.enable(origin);

	const armed = responses.arm((url) => url.pathname === '/api/auth/organization/set-active');
	fake.emitPaused(
		pausedReply({
			requestId: 'held-errored',
			responseErrorReason: 'Aborted',
			request: { url: `${origin}/api/auth/organization/set-active` },
		}),
	);

	await expect(armed).rejects.toThrow('Held response failed or lacks a Network request identity');
	await responses.close();
	expect(fake.listenerCount()).toBe(0);
});

it('does not hang on an unresolved passthrough during close() when signal is aborted, still disables Fetch and detaches listeners, and suppresses background errors', async (): Promise<void> => {
	const neverSettling = new Promise<unknown>(() => {});
	const fake = createFakePage({
		onContinue: (requestId: string): Promise<unknown> =>
			requestId === 'paused-err'
				? Promise.reject(new Error('Fetch.continueRequest failed'))
				: neverSettling,
	});
	const responses = new OrganizationBrowserResponses(fake.page);
	await responses.enable(origin);

	fake.emitPaused(pausedReply({ requestId: 'paused-err' }));
	fake.emitPaused(pausedReply({ requestId: 'paused-stuck' }));
	await Promise.resolve();

	fake.abort(new Error('scenario ended'));
	await responses.close();

	expect(fake.sent).toEqual([
		'Fetch.enable',
		'Fetch.continueRequest:paused-err',
		'Fetch.continueRequest:paused-stuck',
		'Fetch.disable',
	]);
	expect(fake.listenerCount()).toBe(0);
});
