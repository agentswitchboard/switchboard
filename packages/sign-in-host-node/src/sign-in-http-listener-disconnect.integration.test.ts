import { connect, Socket } from 'node:net';

import { describe, expect, it, vi, afterAll, onTestFinished } from 'vitest';

import { createSocketCloseRegistry } from '#sign-in-host-node/client-disconnect-watch';
import {
	startNodeSignInListener,
	type NodeSignInListener,
} from '#sign-in-host-node/sign-in-http-listener';
import type { NodeSignInLogEvent, NodeSignInLogging } from '#sign-in-host-node/sign-in-logging';

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(2_208_988_800_000);
afterAll(() => vi.useRealTimers());

/**
 * Records every listener event. `requestSettled` settles on the first request logged as completed
 * or failed; `requestsSettled(count)` once `count` requests have been.
 */
function recordingLogging(): {
	readonly logging: NodeSignInLogging;
	readonly events: readonly NodeSignInLogEvent[];
	readonly requestSettled: Promise<NodeSignInLogEvent>;
	readonly requestsSettled: (count: number) => Promise<readonly NodeSignInLogEvent[]>;
} {
	const events: NodeSignInLogEvent[] = [];
	const settledEvents: NodeSignInLogEvent[] = [];
	const requestSettled = Promise.withResolvers<NodeSignInLogEvent>();
	const settledWaiters: {
		readonly count: number;
		readonly resolve: (settled: readonly NodeSignInLogEvent[]) => void;
	}[] = [];
	return {
		events,
		requestSettled: requestSettled.promise,
		requestsSettled: (count): Promise<readonly NodeSignInLogEvent[]> => {
			if (settledEvents.length >= count) return Promise.resolve([...settledEvents]);
			const waiter = Promise.withResolvers<readonly NodeSignInLogEvent[]>();
			settledWaiters.push({ count, resolve: waiter.resolve });
			return waiter.promise;
		},
		logging: {
			log: (event): void => {
				events.push(event);
				if (event.kind !== 'request-completed' && event.kind !== 'request-failed') return;
				settledEvents.push(event);
				requestSettled.resolve(event);
				for (const waiter of settledWaiters)
					if (settledEvents.length >= waiter.count) waiter.resolve([...settledEvents]);
			},
			close: async (): Promise<void> => {},
		},
	};
}

/** Resolves `aborted` once `signal` aborts. */
function resolveOnAbort(signal: AbortSignal, aborted: PromiseWithResolvers<void>): void {
	if (signal.aborted) aborted.resolve();
	else signal.addEventListener('abort', (): void => aborted.resolve(), { once: true });
}

/** A handler barrier, also released when the test finishes so a red run never blocks teardown. */
function heldBarrier(): PromiseWithResolvers<void> {
	const barrier = Promise.withResolvers<void>();
	onTestFinished((): void => barrier.resolve());
	return barrier;
}

/** A recorded listener, closed when the test finishes even if it timed out. */
async function startDisconnectListener(handle: (request: Request) => Promise<Response>): Promise<{
	readonly listener: NodeSignInListener;
	readonly recorder: ReturnType<typeof recordingLogging>;
}> {
	const recorder = recordingLogging();
	const opened = await startNodeSignInListener({
		hostname: '127.0.0.1',
		port: 0,
		issuer: 'https://sign-in.invalid',
		clientAddress: { kind: 'socket-peer' },
		logging: recorder.logging,
		handle,
	});
	if (opened.kind !== 'started') throw new Error('Listener setup failed');
	onTestFinished(async (): Promise<void> => {
		await opened.listener.close();
	});
	return { listener: opened.listener, recorder };
}

/** A raw TCP client recording every byte it receives, destroyed when the test finishes. */
function openRawClient(
	address: URL,
	requestBytes: string,
): {
	readonly socket: Socket;
	readonly received: () => string;
	readonly receivedIncluding: (marker: string) => Promise<string>;
} {
	const socket = connect(Number(address.port), '127.0.0.1');
	onTestFinished((): void => {
		socket.destroy();
	});
	let received = '';
	const waiters: { readonly marker: string; readonly resolve: (text: string) => void }[] = [];
	socket.setEncoding('utf8');
	socket.on('data', (chunk: string): void => {
		received += chunk;
		for (const waiter of waiters) if (received.includes(waiter.marker)) waiter.resolve(received);
	});
	socket.on('error', (): void => undefined);
	socket.write(requestBytes);
	return {
		socket,
		received: (): string => received,
		receivedIncluding: (marker): Promise<string> => {
			if (received.includes(marker)) return Promise.resolve(received);
			const waiter = Promise.withResolvers<string>();
			waiters.push({ marker, resolve: waiter.resolve });
			return waiter.promise;
		},
	};
}

/** Raw HTTP/1.1 GET heads for `paths`, written back-to-back so they pipeline on one socket. */
function pipelinedGets(paths: readonly string[]): string {
	return paths.map((path) => `GET ${path} HTTP/1.1\r\nHost: sign-in.invalid\r\n\r\n`).join('');
}

const transportFailure = { kind: 'request-failed', reason: 'transport-error' } as const;
const completed200 = { kind: 'request-completed', status: 200 } as const;

/** A handler for `/held` that waits at `barrier`; any other path is answered by `answerOther`. */
function heldThenOther(props: {
	readonly heldEntered: PromiseWithResolvers<void>;
	readonly heldAborted: PromiseWithResolvers<void>;
	readonly barrier: PromiseWithResolvers<void>;
	readonly answerOther: (request: Request) => Response;
}): (request: Request) => Promise<Response> {
	return async (request): Promise<Response> => {
		if (new URL(request.url).pathname !== '/held') return props.answerOther(request);
		resolveOnAbort(request.signal, props.heldAborted);
		props.heldEntered.resolve();
		await props.barrier.promise;
		return Response.json({ answered: 'too-late' });
	};
}

describe('Node sign-in HTTP transport propagates a client disconnect to the handler', () => {
	it('cancels the open response stream and aborts request.signal when the client disconnects mid-stream', async () => {
		// Arrange: a 200 stream that sends one chunk and then stays open until cancelled.
		const upstreamCancelled = Promise.withResolvers<void>();
		const requestAborted = Promise.withResolvers<void>();
		let upstreamOpen = true;
		const { listener, recorder } = await startDisconnectListener(async (request) => {
			resolveOnAbort(request.signal, requestAborted);
			return new Response(
				new ReadableStream<Uint8Array>({
					start(controller): void {
						controller.enqueue(new TextEncoder().encode('chunk-1\n'));
					},
					cancel(): void {
						upstreamOpen = false;
						upstreamCancelled.resolve();
					},
				}),
				{ status: 200, headers: { 'content-type': 'application/x-ndjson' } },
			);
		});

		// Act: read chunk 1 over real TCP, then drop the connection while the stream is open.
		const client = openRawClient(listener.address, pipelinedGets(['/api/ui/compose']));
		const firstReply = await client.receivedIncluding('chunk-1');
		const upstreamOpenAtDisconnect = upstreamOpen;
		client.socket.destroy();
		await Promise.all([upstreamCancelled.promise, requestAborted.promise]);
		const settled = await recorder.requestSettled;

		// Assert: both the producer and the handler's signal saw the disconnect; no 503 or failure.
		expect(firstReply.startsWith('HTTP/1.1 200 OK\r\n')).toBe(true);
		expect(upstreamOpenAtDisconnect).toBe(true);
		expect(settled).toEqual(completed200);
		expect(recorder.events).not.toContainEqual(transportFailure);
		await expect(listener.close()).resolves.toBeUndefined();
	});

	it('aborts request.signal when the client disconnects before the response head', async () => {
		// Arrange: a handler held at a barrier before it answers.
		const heldEntered = Promise.withResolvers<void>();
		const heldAborted = Promise.withResolvers<void>();
		const barrier = heldBarrier();
		const { listener, recorder } = await startDisconnectListener(
			heldThenOther({ heldEntered, heldAborted, barrier, answerOther: () => Response.json({}) }),
		);

		// Act: send the head, wait until the handler holds it, then drop the connection.
		const client = openRawClient(listener.address, pipelinedGets(['/held']));
		await heldEntered.promise;
		client.socket.destroy();
		await heldAborted.promise;
		barrier.resolve();
		const settled = await recorder.requestSettled;

		// Assert: the handler saw the abort, nothing reached the client, and no 503 or failure.
		expect(client.received()).toBe('');
		expect(settled).toEqual(completed200);
		expect(recorder.events).not.toContainEqual(transportFailure);
		await expect(listener.close()).resolves.toBeUndefined();
	});

	it('aborts a queued pipelined request.signal and cancels its open stream when the client disconnects during an earlier request', async () => {
		// Arrange: `/held` waits at a barrier; pipelined `/queued` answers with an open stream, so
		// Node queues its response without a socket behind the held one.
		const heldEntered = Promise.withResolvers<void>();
		const heldAborted = Promise.withResolvers<void>();
		const barrier = heldBarrier();
		const queuedEntered = Promise.withResolvers<void>();
		const queuedAborted = Promise.withResolvers<void>();
		const queuedStreamCancelled = Promise.withResolvers<void>();
		const { listener, recorder } = await startDisconnectListener(
			heldThenOther({
				heldEntered,
				heldAborted,
				barrier,
				answerOther: (request) => {
					resolveOnAbort(request.signal, queuedAborted);
					queuedEntered.resolve();
					return new Response(
						new ReadableStream<Uint8Array>({
							start(controller): void {
								controller.enqueue(new TextEncoder().encode('queued-chunk\n'));
							},
							cancel(): void {
								queuedStreamCancelled.resolve();
							},
						}),
						{ status: 200, headers: { 'content-type': 'application/x-ndjson' } },
					);
				},
			}),
		);

		// Act: both requests on one socket; once both handlers have them, drop the connection
		// while the first is still held.
		const client = openRawClient(listener.address, pipelinedGets(['/held', '/queued']));
		await Promise.all([heldEntered.promise, queuedEntered.promise]);
		client.socket.destroy();
		await Promise.all([heldAborted.promise, queuedAborted.promise, queuedStreamCancelled.promise]);
		const settledWhileHeld = recorder.events.filter((event) => event.kind === 'request-completed');
		barrier.resolve();
		const settled = await recorder.requestsSettled(2);

		// Assert: both signals aborted while the first request was held; nothing reached the client.
		expect(settledWhileHeld.length).toBeLessThan(2);
		expect(client.received()).toBe('');
		expect(settled).toEqual([completed200, completed200]);
		expect(recorder.events).not.toContainEqual(transportFailure);
		await expect(listener.close()).resolves.toBeUndefined();
	});

	it('wakes a queued pipelined response parked on backpressure drain when the client disconnects', async () => {
		// Arrange: `/held` waits at a barrier; pipelined `/queued` writes a chunk larger than Node's
		// 16 KiB ServerResponse high-water mark so `outgoing.write()` returns `false` and parks
		// `writeResponseBody` inside `waitUntilWritableOrClosed` with no socket attached to drain it.
		const heldEntered = Promise.withResolvers<void>();
		const heldAborted = Promise.withResolvers<void>();
		const barrier = heldBarrier();
		const queuedEntered = Promise.withResolvers<void>();
		const queuedFirstPullCompleted = Promise.withResolvers<void>();
		const queuedAborted = Promise.withResolvers<void>();
		const queuedStreamCancelled = Promise.withResolvers<void>();
		let pullCount = 0;
		const oversizedChunk = new Uint8Array(64 * 1024).fill(0x61);
		const { listener, recorder } = await startDisconnectListener(
			heldThenOther({
				heldEntered,
				heldAborted,
				barrier,
				answerOther: (request) => {
					resolveOnAbort(request.signal, queuedAborted);
					queuedEntered.resolve();
					return new Response(
						new ReadableStream<Uint8Array>(
							{
								pull(controller): void {
									pullCount += 1;
									controller.enqueue(oversizedChunk);
									if (pullCount === 1) queuedFirstPullCompleted.resolve();
								},
								cancel(): void {
									queuedStreamCancelled.resolve();
								},
							},
							{ highWaterMark: 0 },
						),
						{ status: 200, headers: { 'content-type': 'application/octet-stream' } },
					);
				},
			}),
		);

		// Act: send both requests, wait until `/queued` has delivered its oversized chunk into
		// `outgoing.write()` (parking on backpressure without requesting a second pull), then drop
		// the socket without a `drain`.
		const client = openRawClient(listener.address, pipelinedGets(['/held', '/queued']));
		await Promise.all([
			heldEntered.promise,
			queuedEntered.promise,
			queuedFirstPullCompleted.promise,
		]);
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		client.socket.destroy();
		await Promise.all([heldAborted.promise, queuedAborted.promise, queuedStreamCancelled.promise]);
		barrier.resolve();
		const settled = await recorder.requestsSettled(2);

		// Assert: the backpressure wait woke on abort without a `drain`, settled cleanly, and closed.
		expect(pullCount).toBe(1);
		expect(client.received()).toBe('');
		expect(settled).toEqual([completed200, completed200]);
		expect(recorder.events).not.toContainEqual(transportFailure);
		await expect(listener.close()).resolves.toBeUndefined();
	});

	it('still aborts a queued request.signal when the client disconnects after its finite response ended but before it was flushed', async () => {
		// Arrange: `/held` waits at a barrier; pipelined `/queued` answers a finite JSON body at
		// once, so its response is ended but still buffered behind the held one, not finished.
		const heldEntered = Promise.withResolvers<void>();
		const heldAborted = Promise.withResolvers<void>();
		const barrier = heldBarrier();
		const queuedAborted = Promise.withResolvers<void>();
		const queued: { signal: AbortSignal | null } = { signal: null };
		const { listener, recorder } = await startDisconnectListener(
			heldThenOther({
				heldEntered,
				heldAborted,
				barrier,
				answerOther: (request) => {
					queued.signal = request.signal;
					resolveOnAbort(request.signal, queuedAborted);
					return Response.json({ queued: true });
				},
			}),
		);

		// Act: wait until `/queued` is logged complete while `/held` is still held, then drop the
		// connection while `/held` is still held.
		const client = openRawClient(listener.address, pipelinedGets(['/held', '/queued']));
		await heldEntered.promise;
		const queuedSettled = await recorder.requestSettled;
		const queuedAbortedBeforeDisconnect = queued.signal?.aborted;
		client.socket.destroy();
		await Promise.all([heldAborted.promise, queuedAborted.promise]);
		const settledWhileHeld = recorder.events.filter((event) => event.kind === 'request-completed');
		barrier.resolve();
		const settled = await recorder.requestsSettled(2);

		// Assert: the ended-but-unflushed response still saw the disconnect on its signal.
		expect(queuedSettled).toEqual(completed200);
		expect(queuedAbortedBeforeDisconnect).toBe(false);
		expect(settledWhileHeld).toEqual([completed200]);
		expect(client.received()).toBe('');
		expect(settled).toEqual([completed200, completed200]);
		expect(recorder.events).not.toContainEqual(transportFailure);
		await expect(listener.close()).resolves.toBeUndefined();
	});

	it('keeps one socket close listener however deep the pipeline, then reuses the keep-alive socket cleanly', async () => {
		// Arrange: a per-request socket listener would pass Node's limit of 10 and warn.
		const emitWarning = vi.spyOn(process, 'emitWarning');
		onTestFinished((): void => {
			emitWarning.mockRestore();
		});
		const { listener, recorder } = await startDisconnectListener(async (request) =>
			Response.json({ path: new URL(request.url).pathname }),
		);
		const paths = Array.from({ length: 12 }, (_, index) => `/pipelined-${String(index + 1)}`);

		// Act: twelve requests in flight at once on one socket, then one more reusing it.
		const client = openRawClient(listener.address, pipelinedGets(paths));
		await client.receivedIncluding('"path":"/pipelined-12"');
		client.socket.write(pipelinedGets(['/keep-alive-reuse']));
		await client.receivedIncluding('"path":"/keep-alive-reuse"');
		const settled = await recorder.requestsSettled(13);

		// Assert
		expect(settled).toEqual(Array.from({ length: 13 }, () => completed200));
		expect(client.received().match(/HTTP\/1\.1 200 OK\r\n/gu)).toHaveLength(13);
		expect(
			emitWarning.mock.calls.filter(
				([warning]) => warning instanceof Error && warning.name === 'MaxListenersExceededWarning',
			),
		).toEqual([]);
		await expect(listener.close()).resolves.toBeUndefined();
	});

	it('adds at most one close listener per socket and drops back to baseline once every request releases', async () => {
		// Arrange
		const registerSocketClose = createSocketCloseRegistry();
		const socket = new Socket();
		onTestFinished((): void => {
			socket.destroy();
		});
		const baseline = socket.listenerCount('close');
		const firedAfterRelease: number[] = [];

		// Act + Assert: twelve concurrent (pipelined) registrations share one listener.
		const releases = Array.from({ length: 12 }, (_, index) =>
			registerSocketClose(socket, (): void => {
				firedAfterRelease.push(index);
			}),
		);
		expect(socket.listenerCount('close')).toBe(baseline + 1);
		for (const release of releases) release();
		expect(socket.listenerCount('close')).toBe(baseline);

		// Keep-alive reuse: each sequential request adds one listener and leaves none behind.
		for (let request = 0; request < 12; request += 1) {
			const release = registerSocketClose(socket, (): void => undefined);
			expect(socket.listenerCount('close')).toBe(baseline + 1);
			release();
			expect(socket.listenerCount('close')).toBe(baseline);
		}

		// A close reaches every request still registered and none already released.
		const firstClosed = Promise.withResolvers<void>();
		const secondClosed = Promise.withResolvers<void>();
		registerSocketClose(socket, (): void => firstClosed.resolve());
		registerSocketClose(socket, (): void => secondClosed.resolve());
		socket.destroy();
		await Promise.all([firstClosed.promise, secondClosed.promise]);
		expect(firedAfterRelease).toEqual([]);

		// A socket already destroyed reports the disconnect at once.
		let reportedAtOnce = false;
		const releaseDestroyed = registerSocketClose(socket, (): void => {
			reportedAtOnce = true;
		});
		releaseDestroyed();
		expect(reportedAtOnce).toBe(true);
	});
});
