import type { HeldBrowserReply } from '#sign-in-test-support/test-fixtures/sign-in-navigation-layout';

interface PausedResponse {
	readonly requestId: string;
	readonly networkId?: string;
	readonly responseStatusCode?: number;
	readonly request: { readonly url: string };
}
interface HoldListeners {
	readonly requestIssued: (event: { requestId: string; loaderId: string }) => void;
	readonly mainFrameCommitted: (event: { frame: { parentId?: string; loaderId: string } }) => void;
	readonly paused: (event: PausedResponse) => void;
}
/** The part of a page-target protocol session this fixture drives, so its cleanup can be exercised without a browser. */
export interface HoldSession {
	on(event: 'Network.requestWillBeSent', listener: HoldListeners['requestIssued']): unknown;
	on(event: 'Page.frameNavigated', listener: HoldListeners['mainFrameCommitted']): unknown;
	on(event: 'Fetch.requestPaused', listener: HoldListeners['paused']): unknown;
	off(event: 'Network.requestWillBeSent', listener: HoldListeners['requestIssued']): unknown;
	off(event: 'Page.frameNavigated', listener: HoldListeners['mainFrameCommitted']): unknown;
	off(event: 'Fetch.requestPaused', listener: HoldListeners['paused']): unknown;
	send(
		method: 'Network.enable' | 'Network.disable' | 'Page.enable' | 'Page.disable' | 'Fetch.disable',
	): Promise<unknown>;
	send(method: 'Network.setCacheDisabled', params: { cacheDisabled: boolean }): Promise<unknown>;
	send(method: 'Fetch.continueResponse', params: { requestId: string }): Promise<unknown>;
	send(
		method: 'Fetch.enable',
		params: { patterns: { urlPattern: string; requestStage: 'Response' }[] },
	): Promise<unknown>;
}
/** The part of the proof page this fixture drives. */
export interface HoldableProof<TPage extends { isClosed(): boolean }> {
	readonly page: TPage;
	readonly context: { newCDPSession(page: NoInfer<TPage>): Promise<HoldSession> };
}

/**
 * How many holds on a page need the browser cache off. A cached response is never requested, so
 * it could not be held; Playwright turns the cache off the same way while it intercepts.
 */
const holdsNeedingNoCache = new WeakMap<object, number>();

async function acquireNoCache(session: HoldSession, page: object): Promise<void> {
	const count = (holdsNeedingNoCache.get(page) ?? 0) + 1;
	holdsNeedingNoCache.set(page, count);
	if (count === 1) await session.send('Network.setCacheDisabled', { cacheDisabled: true });
}

/** Counts the hold out even when the page is gone, and restores the cache when it was the last. */
async function releaseNoCache(
	session: HoldSession,
	page: object & { isClosed(): boolean },
): Promise<void> {
	const count = (holdsNeedingNoCache.get(page) ?? 1) - 1;
	holdsNeedingNoCache.set(page, count);
	if (count === 0 && !page.isClosed())
		await session.send('Network.setCacheDisabled', { cacheDisabled: false });
}

/**
 * Chromium's answer about a paused request that no longer exists, as when a navigation cancelled it.
 * There is nothing left to let go, so it is no failure of a hold that was not holding it.
 */
function isRequestGone(error: unknown): boolean {
	return error instanceof Error && error.message.includes('Invalid InterceptionId');
}

/**
 * Holds, once its headers have arrived, the first response to a request that the *committed*
 * main-frame document issued, and passes every other matching response through.
 *
 * The document is the first main-frame commit after the hold is created, told apart by the loader
 * id Chromium gives each committed document. A request of the document left behind, or one issued
 * before the commit, is not held whatever its URL. It pauses responses on a protocol session of its
 * own rather than a Playwright route, because a route cannot say which document issued a request.
 *
 * Chromium sends the pause, the request and the commit from different processes, so a pause can
 * arrive before either event that says whose request it is. Such a response stays paused, in
 * arrival order, until both have arrived, another response is held, or the hold ends.
 *
 * `close()` runs every cleanup step even when an earlier one fails, restores the cache last of all,
 * then reports the first failure. It stops pausing only after every response it let go has gone, so
 * the two never race. The session stays attached: detaching it breaks the page's later
 * WebAuthn registration. Its events stop and its listeners and request map go.
 */
export async function holdCommittedDocumentReply<TPage extends { isClosed(): boolean }>(
	proof: HoldableProof<TPage>,
	props: {
		/** CDP wildcard that narrows what the browser pauses. */
		readonly urlPattern: string;
		readonly matches: RegExp;
		readonly signal: AbortSignal;
	},
): Promise<HeldBrowserReply> {
	const { signal } = props;
	const session = await proof.context.newCDPSession(proof.page);
	const requested = Promise.withResolvers<number>();
	const release = Promise.withResolvers<void>();
	const ended = Promise.withResolvers<void>();
	void requested.promise.catch(() => undefined);
	void ended.promise.catch(() => undefined);
	const loaderOfRequest = new Map<string, string>();
	/** Matching responses whose document is not known yet, in arrival order. */
	const pendingPaused: PausedResponse[] = [];
	/** Every response being held or let go, until the browser has taken it. */
	const unsettledResponses = new Set<Promise<void>>();
	/** Why responses could not be let go before the hold closed; `close()` reports them. */
	const backgroundFailures: unknown[] = [];
	let committedLoaderId: string | null = null;
	let entered = false;
	let matchedRequests = 0;
	let closing: Promise<void> | undefined;
	async function resume(requestId: string): Promise<void> {
		try {
			await session.send('Fetch.continueResponse', { requestId });
		} catch (error) {
			if (!proof.page.isClosed()) throw error;
		}
	}
	async function letGo(event: PausedResponse): Promise<void> {
		try {
			await resume(event.requestId);
		} catch (error) {
			if (!isRequestGone(error)) throw error;
		}
	}
	async function holdUntilReleased(event: PausedResponse): Promise<void> {
		entered = true;
		requested.resolve(event.responseStatusCode ?? 0);
		await release.promise;
		await resume(event.requestId);
		ended.resolve();
	}
	function trackUntilSettled(
		response: Promise<void>,
		recordFailure: (error: unknown) => void,
	): void {
		const settled = response
			.catch((error: unknown): void => {
				requested.reject(error);
				recordFailure(error);
			})
			.finally((): void => {
				unsettledResponses.delete(settled);
			});
		unsettledResponses.add(settled);
	}
	function trackHeld(event: PausedResponse): void {
		trackUntilSettled(holdUntilReleased(event), (error): void => ended.reject(error));
	}
	function trackLetGo(event: PausedResponse): void {
		trackUntilSettled(letGo(event), (error): void => {
			backgroundFailures.push(error);
		});
	}
	async function awaitUnsettledResponses(): Promise<void> {
		if (unsettledResponses.size === 0) return;
		await Promise.all(unsettledResponses);
		await awaitUnsettledResponses();
	}
	function letPendingGo(): void {
		for (const event of pendingPaused.splice(0)) trackLetGo(event);
	}
	function loaderOf(event: PausedResponse): string | undefined {
		return event.networkId === undefined ? undefined : loaderOfRequest.get(event.networkId);
	}
	/** Holds or lets go every pending response whose document is known by now. */
	function reconcilePending(): void {
		if (closing !== undefined || signal.aborted || entered) {
			letPendingGo();
			return;
		}
		if (committedLoaderId === null) return;
		for (const event of pendingPaused.splice(0)) {
			const loaderId = loaderOf(event);
			if (loaderId === undefined) pendingPaused.push(event);
			else if (loaderId === committedLoaderId && !entered) trackHeld(event);
			else trackLetGo(event);
		}
		// Only one response is ever held, so nothing still undecided has a reason to wait.
		if (entered) letPendingGo();
	}
	function abort(): void {
		requested.reject(signal.reason);
		release.resolve();
		letPendingGo();
	}
	if (signal.aborted) abort();
	else signal.addEventListener('abort', abort, { once: true });
	const requestIssued: HoldListeners['requestIssued'] = (event): void => {
		loaderOfRequest.set(event.requestId, event.loaderId);
		reconcilePending();
	};
	const mainFrameCommitted: HoldListeners['mainFrameCommitted'] = (event): void => {
		if (event.frame.parentId !== undefined || committedLoaderId !== null) return;
		committedLoaderId = event.frame.loaderId;
		reconcilePending();
	};
	const paused: HoldListeners['paused'] = (event): void => {
		const matches = props.matches.test(event.request.url);
		if (matches) matchedRequests += 1;
		if (!matches || event.networkId === undefined) {
			trackLetGo(event);
			return;
		}
		pendingPaused.push(event);
		reconcilePending();
	};
	session.on('Network.requestWillBeSent', requestIssued);
	session.on('Page.frameNavigated', mainFrameCommitted);
	session.on('Fetch.requestPaused', paused);
	let cacheHeld = false;
	function close(): Promise<void> {
		closing ??= (async (): Promise<void> => {
			signal.removeEventListener('abort', abort);
			release.resolve();
			const failures: unknown[] = [];
			async function attempt(step: () => Promise<unknown>): Promise<void> {
				try {
					await step();
				} catch (error) {
					failures.push(error);
				}
			}
			const undecided = pendingPaused.splice(0);
			if (!proof.page.isClosed()) {
				await Promise.all(undecided.map((event) => attempt(() => letGo(event))));
				await awaitUnsettledResponses();
				failures.push(...backgroundFailures);
				if (entered) await attempt(() => ended.promise);
				await attempt(() => session.send('Fetch.disable'));
				await attempt(() => session.send('Network.disable'));
				await attempt(() => session.send('Page.disable'));
			}
			session.off('Network.requestWillBeSent', requestIssued);
			session.off('Page.frameNavigated', mainFrameCommitted);
			session.off('Fetch.requestPaused', paused);
			loaderOfRequest.clear();
			if (cacheHeld) await attempt(() => releaseNoCache(session, proof.page));
			cacheHeld = false;
			const [first, ...rest] = failures;
			if (rest.length > 0) throw new AggregateError(failures, 'Hold cleanup failed');
			if (failures.length > 0) throw first;
		})();
		return closing;
	}
	try {
		await session.send('Network.enable');
		cacheHeld = true;
		await acquireNoCache(session, proof.page);
		await session.send('Page.enable');
		await session.send('Fetch.enable', {
			patterns: [{ urlPattern: props.urlPattern, requestStage: 'Response' }],
		});
	} catch (error) {
		await close().catch(() => undefined);
		throw error;
	}
	return {
		status: requested.promise,
		matchedRequests: () => matchedRequests,
		release: () => release.resolve(),
		close,
	};
}
