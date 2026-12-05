import { Buffer } from 'node:buffer';
import { connect } from 'node:net';

import { describe, expect, it, vi, afterAll } from 'vitest';

import { startNodeSignInListener } from '#sign-in-host-node/sign-in-http-listener';
import type { NodeSignInLogEvent, NodeSignInLogging } from '#sign-in-host-node/sign-in-logging';
import type { TrustedClientAddress } from '#sign-in-host-node/trusted-client-address';

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(2_208_988_800_000);
afterAll(() => vi.useRealTimers());

const logging = { log: (): void => {}, close: async (): Promise<void> => {} };

describe('Node sign-in HTTP transport', () => {
	it('preserves request bytes, logical issuer, redirects and separate cookies over TCP', async () => {
		const opened = await startNodeSignInListener({
			hostname: '127.0.0.1',
			port: 0,
			issuer: 'https://sign-in.invalid',
			clientAddress: { kind: 'socket-peer' },
			logging,
			handle: async (request) => {
				expect(request.url).toBe('https://sign-in.invalid/api/auth/callback/google?code=canary');
				expect([...new Uint8Array(await request.arrayBuffer())]).toEqual([0, 128, 255]);
				const headers = new Headers({ location: '/owner-ready' });
				headers.append('set-cookie', 'first=value; HttpOnly');
				headers.append('set-cookie', 'second=value; HttpOnly');
				return new Response(new Uint8Array([255, 128, 0]), { status: 302, headers });
			},
		});
		if (opened.kind !== 'started') throw new Error('Listener setup failed');
		try {
			const response = await fetch(
				new URL('/api/auth/callback/google?code=canary', opened.listener.address),
				{ method: 'POST', body: Buffer.from([0, 128, 255]), redirect: 'manual' },
			);
			expect(response.status).toBe(302);
			expect(response.headers.get('location')).toBe('/owner-ready');
			expect(response.headers.getSetCookie()).toEqual([
				'first=value; HttpOnly',
				'second=value; HttpOnly',
			]);
			expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([255, 128, 0]);
		} finally {
			await opened.listener.close();
		}
	});

	it.each([
		{ policy: { kind: 'socket-peer' }, expected: '127.0.0.1' },
		{
			policy: { kind: 'trusted-proxy', peers: ['192.0.2.20'], header: 'x-forwarded-for' },
			expected: '127.0.0.1',
		},
		{
			policy: {
				kind: 'trusted-proxy',
				peers: ['127.0.0.1', '192.0.2.20'],
				header: 'x-forwarded-for',
			},
			expected: '192.0.2.10',
		},
		{
			policy: { kind: 'trusted-proxy', peers: ['127.0.0.1'], header: 'x-real-ip' },
			expected: '2001:0db8:0001:0002:0000:0000:0000:0000',
		},
	] satisfies readonly { readonly policy: TrustedClientAddress; readonly expected: string }[])(
		'sets the trusted address through the listener for $policy.kind ($expected)',
		async ({ policy, expected }) => {
			const opened = await startNodeSignInListener({
				hostname: '127.0.0.1',
				port: 0,
				issuer: 'https://sign-in.invalid',
				clientAddress: policy,
				logging,
				handle: async (request) =>
					Response.json({ address: request.headers.get('x-sign-in-client-address') }),
			});
			if (opened.kind !== 'started') throw new Error('Listener setup failed');
			try {
				const response = await fetch(opened.listener.address, {
					headers: {
						'x-sign-in-client-address': '192.0.2.99',
						'x-forwarded-for': '192.0.2.99, 192.0.2.10, 192.0.2.20',
						'x-real-ip': '2001:DB8:1:2:abcd:1234:5678:ffff',
					},
				});
				expect(response.status).toBe(200);
				expect(await response.json()).toEqual({ address: expected });
			} finally {
				await opened.listener.close();
			}
		},
	);

	it.each([
		'/api/fleet/person-link/11111111-1111-7111-8111-111111111111',
		'/api/fleet/link/11111111-1111-7111-8111-111111111111',
		'/api/fleet/organizations/11111111-1111-7111-8111-111111111111/ws/web-token',
	])('hands a WebSocket upgrade of %s to the handler as a plain request: no 101', async (path) => {
		// Arrange: a handler that records what reached it and refuses it.
		const handled: { readonly method: string; readonly upgrade: string | null }[] = [];
		const opened = await startNodeSignInListener({
			hostname: '127.0.0.1',
			port: 0,
			issuer: 'https://sign-in.invalid',
			clientAddress: { kind: 'socket-peer' },
			logging,
			handle: async (request) => {
				handled.push({ method: request.method, upgrade: request.headers.get('upgrade') });
				return Response.json({ error: 'not-found' }, { status: 404 });
			},
		});
		if (opened.kind !== 'started') throw new Error('Listener setup failed');
		try {
			// Act: a raw upgrade handshake, read until the server answers or closes.
			const reply = await new Promise<string>((resolveReply, rejectReply): void => {
				const socket = connect(Number(opened.listener.address.port), '127.0.0.1');
				let received = '';
				socket.setEncoding('utf8');
				socket.on('data', (chunk: string): void => {
					received += chunk;
					if (received.includes('\r\n\r\n')) socket.end();
				});
				socket.once('close', (): void => resolveReply(received));
				socket.once('error', rejectReply);
				socket.write(
					[
						`GET ${path} HTTP/1.1`,
						'Host: sign-in.invalid',
						'Connection: Upgrade',
						'Upgrade: websocket',
						'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
						'Sec-WebSocket-Version: 13',
						'',
						'',
					].join('\r\n'),
				);
			});

			// Assert: the handler's own HTTP answer, never a switch of protocols.
			expect(reply.startsWith('HTTP/1.1 404 Not Found\r\n')).toBe(true);
			expect(reply).not.toMatch(/^HTTP\/1\.1 101/mu);
			expect(handled).toEqual([{ method: 'GET', upgrade: 'websocket' }]);
		} finally {
			await opened.listener.close();
		}
	});
});

/** Writes raw request bytes and reads everything the listener answers until it closes the socket. */
function rawExchange(address: URL, parts: readonly (string | Buffer)[]): Promise<string> {
	return new Promise<string>((resolveReply): void => {
		const socket = connect(Number(address.port), '127.0.0.1');
		let received = '';
		socket.setEncoding('utf8');
		socket.on('data', (chunk: string): void => {
			received += chunk;
		});
		// A listener that refuses mid-body may reset the socket; what it answered first is the result.
		socket.on('error', (): void => undefined);
		socket.once('close', (): void => resolveReply(received));
		for (const part of parts) socket.write(part);
	});
}

/** A listener whose handler records each request's method, path and body size, and answers 200. */
async function recordingListener(): Promise<{
	readonly address: URL;
	readonly handled: { readonly method: string; readonly path: string; readonly bytes: number }[];
	readonly close: () => Promise<void>;
}> {
	const handled: { readonly method: string; readonly path: string; readonly bytes: number }[] = [];
	const opened = await startNodeSignInListener({
		hostname: '127.0.0.1',
		port: 0,
		issuer: 'https://sign-in.invalid',
		clientAddress: { kind: 'socket-peer' },
		logging,
		handle: async (request) => {
			handled.push({
				method: request.method,
				path: new URL(request.url).pathname,
				bytes: (await request.arrayBuffer()).byteLength,
			});
			return Response.json({ handled: true });
		},
	});
	if (opened.kind !== 'started') throw new Error('Listener setup failed');
	return { address: opened.listener.address, handled, close: opened.listener.close };
}

const mintPath = '/api/fleet/organizations/11111111-1111-7111-8111-111111111111/ws/cli-token';

describe('Node sign-in HTTP transport bounds every body before the handler', () => {
	it('never waits for or buffers a GET body: the handler answers while the body is still owed', async () => {
		// Arrange
		const listener = await recordingListener();
		try {
			// Act: a GET that declares a megabyte and sends ten bytes of it.
			const reply = await rawExchange(listener.address, [
				'GET /sign-in HTTP/1.1\r\nHost: sign-in.invalid\r\nContent-Length: 1000000\r\nConnection: close\r\n\r\n',
				'0123456789',
			]);

			// Assert
			expect(reply.startsWith('HTTP/1.1 200 OK\r\n')).toBe(true);
			expect(listener.handled).toEqual([{ method: 'GET', path: '/sign-in', bytes: 0 }]);
		} finally {
			await listener.close();
		}
	});

	it.each([
		{ name: 'a mint', path: mintPath, declared: 1025 },
		{ name: 'any route', path: '/api/auth/sign-in/social', declared: 1_048_577 },
	])(
		'answers $name declaring more than its cap 413 and closes, before any handler',
		async ({ path, declared }) => {
			// Arrange
			const listener = await recordingListener();
			try {
				// Act: the head alone; the declared body is never sent.
				const reply = await rawExchange(listener.address, [
					`POST ${path} HTTP/1.1\r\nHost: sign-in.invalid\r\nContent-Type: application/json\r\nContent-Length: ${String(declared)}\r\n\r\n`,
				]);

				// Assert
				expect(reply.startsWith('HTTP/1.1 413 Payload Too Large\r\n')).toBe(true);
				expect(reply.toLowerCase()).toContain('cache-control: no-store');
				expect(reply.toLowerCase()).toContain('x-content-type-options: nosniff');
				expect(reply).toContain('{"error":"request-too-large"}');
				expect(listener.handled).toEqual([]);
			} finally {
				await listener.close();
			}
		},
	);

	it('answers a chunked mint body that streams past 1024 bytes 413 and closes, before any handler', async () => {
		// Arrange
		const listener = await recordingListener();
		try {
			// Act: one 2 KiB chunk, and no final chunk: the body never ends on its own.
			const reply = await rawExchange(listener.address, [
				`POST ${mintPath} HTTP/1.1\r\nHost: sign-in.invalid\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n`,
				`800\r\n${' '.repeat(2048)}\r\n`,
			]);

			// Assert
			expect(reply.startsWith('HTTP/1.1 413 Payload Too Large\r\n')).toBe(true);
			expect(listener.handled).toEqual([]);
		} finally {
			await listener.close();
		}
	});

	it.each([
		{ client: 'web', second: 'Content-Type: text/plain' },
		{ client: 'cli', second: 'content-type: application/x-www-form-urlencoded' },
	])(
		'answers a $client mint sending two Content-Type headers 415 and closes, before any handler',
		async ({ client, second }) => {
			// Arrange
			const listener = await recordingListener();
			const path = `/api/fleet/organizations/11111111-1111-7111-8111-111111111111/ws/${client}-token`;
			try {
				// Act: Node keeps only the first Content-Type in `headers`; the second line must still count.
				const reply = await rawExchange(listener.address, [
					`POST ${path} HTTP/1.1\r\nHost: sign-in.invalid\r\nContent-Type: application/json\r\n${second}\r\nContent-Length: 2\r\n\r\n{}`,
				]);

				// Assert
				expect(reply.split('\r\n')[0]).toBe('HTTP/1.1 415 Unsupported Media Type');
				expect(reply.toLowerCase()).toContain('cache-control: no-store');
				expect(reply.toLowerCase()).toContain('x-content-type-options: nosniff');
				expect(reply.toLowerCase()).toContain('content-type: application/json');
				expect(reply.toLowerCase()).toContain('connection: close');
				expect(reply).toContain('{"error":"content-type-refused"}');
				expect(listener.handled).toEqual([]);
			} finally {
				await listener.close();
			}
		},
	);

	it('leaves a mint carrying Upgrade and two Content-Type headers to the handler, whose Upgrade refusal comes first', async () => {
		// Arrange
		const listener = await recordingListener();
		try {
			// Act: the shared route answers an Upgrade 403 before it reads Content-Type at all.
			const reply = await rawExchange(listener.address, [
				`POST ${mintPath} HTTP/1.1\r\nHost: sign-in.invalid\r\nUpgrade: websocket\r\nContent-Type: application/json\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
			]);

			// Assert
			expect(reply.split('\r\n')[0]).toBe('HTTP/1.1 200 OK');
			expect(listener.handled).toEqual([{ method: 'POST', path: mintPath, bytes: 2 }]);
		} finally {
			await listener.close();
		}
	});

	it('passes a mint with one Content-Type: application/json to the handler', async () => {
		// Arrange
		const listener = await recordingListener();
		try {
			// Act
			const reply = await rawExchange(listener.address, [
				`POST ${mintPath} HTTP/1.1\r\nHost: sign-in.invalid\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
			]);

			// Assert
			expect(reply.startsWith('HTTP/1.1 200 OK\r\n')).toBe(true);
			expect(listener.handled).toEqual([{ method: 'POST', path: mintPath, bytes: 2 }]);
		} finally {
			await listener.close();
		}
	});

	it('passes a chunked body within the cap to the handler whole', async () => {
		// Arrange
		const listener = await recordingListener();
		try {
			// Act: 4 KiB on a non-mint route, in two chunks.
			const reply = await rawExchange(listener.address, [
				'POST /api/auth/sign-in/social HTTP/1.1\r\nHost: sign-in.invalid\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n',
				`800\r\n${' '.repeat(2048)}\r\n`,
				`800\r\n${' '.repeat(2048)}\r\n0\r\n\r\n`,
			]);

			// Assert
			expect(reply.startsWith('HTTP/1.1 200 OK\r\n')).toBe(true);
			expect(listener.handled).toEqual([
				{ method: 'POST', path: '/api/auth/sign-in/social', bytes: 4096 },
			]);
		} finally {
			await listener.close();
		}
	});
});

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

const streamingRequestHead = 'GET /api/ui/compose HTTP/1.1\r\nHost: sign-in.invalid\r\n\r\n';

describe('Node sign-in HTTP transport propagates a client disconnect to the handler', () => {
	it('cancels the open response stream and aborts request.signal when the client disconnects mid-stream', async () => {
		// Arrange: a 200 stream that sends one chunk and then stays open until cancelled.
		const upstreamCancelled = Promise.withResolvers<void>();
		const requestAborted = Promise.withResolvers<void>();
		let upstreamCancelledBeforeDisconnect = false;
		let upstreamOpen = true;
		const recorder = recordingLogging();
		const opened = await startNodeSignInListener({
			hostname: '127.0.0.1',
			port: 0,
			issuer: 'https://sign-in.invalid',
			clientAddress: { kind: 'socket-peer' },
			logging: recorder.logging,
			handle: async (request) => {
				request.signal.addEventListener('abort', (): void => requestAborted.resolve(), {
					once: true,
				});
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
			},
		});
		if (opened.kind !== 'started') throw new Error('Listener setup failed');
		try {
			// Act: read chunk 1 over real TCP, then drop the connection while the stream is open.
			const firstReply = await new Promise<string>((resolveReply, rejectReply): void => {
				const socket = connect(Number(opened.listener.address.port), '127.0.0.1');
				let received = '';
				socket.setEncoding('utf8');
				socket.on('data', (chunk: string): void => {
					received += chunk;
					if (!received.includes('chunk-1')) return;
					upstreamCancelledBeforeDisconnect = !upstreamOpen;
					socket.destroy();
					resolveReply(received);
				});
				socket.once('error', rejectReply);
				socket.write(streamingRequestHead);
			});
			await Promise.all([upstreamCancelled.promise, requestAborted.promise]);
			const settled = await recorder.requestSettled;

			// Assert: both the producer and the handler's signal saw the disconnect; no 503 or failure.
			expect(firstReply.startsWith('HTTP/1.1 200 OK\r\n')).toBe(true);
			expect(firstReply).toContain('chunk-1');
			expect(upstreamCancelledBeforeDisconnect).toBe(false);
			expect(settled).toEqual({ kind: 'request-completed', status: 200 });
			expect(recorder.events).not.toContainEqual({
				kind: 'request-failed',
				reason: 'transport-error',
			});
			await expect(opened.listener.close()).resolves.toBeUndefined();
		} finally {
			await opened.listener.close();
		}
	});

	it('aborts request.signal when the client disconnects before the response head', async () => {
		// Arrange: a handler held at a barrier before it answers.
		const handlerEntered = Promise.withResolvers<void>();
		const answerBarrier = Promise.withResolvers<void>();
		const requestAborted = Promise.withResolvers<void>();
		const recorder = recordingLogging();
		const opened = await startNodeSignInListener({
			hostname: '127.0.0.1',
			port: 0,
			issuer: 'https://sign-in.invalid',
			clientAddress: { kind: 'socket-peer' },
			logging: recorder.logging,
			handle: async (request) => {
				request.signal.addEventListener('abort', (): void => requestAborted.resolve(), {
					once: true,
				});
				handlerEntered.resolve();
				await answerBarrier.promise;
				return Response.json({ answered: 'too-late' });
			},
		});
		if (opened.kind !== 'started') throw new Error('Listener setup failed');
		try {
			// Act: send the head, wait until the handler holds it, then drop the connection.
			const socket = connect(Number(opened.listener.address.port), '127.0.0.1');
			let received = '';
			socket.setEncoding('utf8');
			socket.on('data', (chunk: string): void => {
				received += chunk;
			});
			socket.on('error', (): void => undefined);
			socket.write(streamingRequestHead);
			await handlerEntered.promise;
			socket.destroy();
			await requestAborted.promise;
			answerBarrier.resolve();
			const settled = await recorder.requestSettled;

			// Assert: the handler saw the abort, nothing reached the client, and no 503 or failure.
			expect(received).toBe('');
			expect(settled).toEqual({ kind: 'request-completed', status: 200 });
			expect(recorder.events).not.toContainEqual({
				kind: 'request-failed',
				reason: 'transport-error',
			});
			await expect(opened.listener.close()).resolves.toBeUndefined();
		} finally {
			answerBarrier.resolve();
			await opened.listener.close();
		}
	});

	it('aborts a queued pipelined request.signal and cancels its open stream when the client disconnects during an earlier request', async () => {
		// Arrange: request 1 is held at a barrier; pipelined request 2 answers with an open stream,
		// so Node queues request 2's response without a socket behind request 1.
		const firstEntered = Promise.withResolvers<void>();
		const firstBarrier = Promise.withResolvers<void>();
		const firstAborted = Promise.withResolvers<void>();
		const secondEntered = Promise.withResolvers<void>();
		const secondAborted = Promise.withResolvers<void>();
		const secondStreamCancelled = Promise.withResolvers<void>();
		const recorder = recordingLogging();
		const opened = await startNodeSignInListener({
			hostname: '127.0.0.1',
			port: 0,
			issuer: 'https://sign-in.invalid',
			clientAddress: { kind: 'socket-peer' },
			logging: recorder.logging,
			handle: async (request) => {
				if (new URL(request.url).pathname === '/api/ui/compose-1') {
					request.signal.addEventListener('abort', (): void => firstAborted.resolve(), {
						once: true,
					});
					firstEntered.resolve();
					await firstBarrier.promise;
					return Response.json({ answered: 'too-late' });
				}
				request.signal.addEventListener('abort', (): void => secondAborted.resolve(), {
					once: true,
				});
				secondEntered.resolve();
				return new Response(
					new ReadableStream<Uint8Array>({
						start(controller): void {
							controller.enqueue(new TextEncoder().encode('queued-chunk\n'));
						},
						cancel(): void {
							secondStreamCancelled.resolve();
						},
					}),
					{ status: 200, headers: { 'content-type': 'application/x-ndjson' } },
				);
			},
		});
		if (opened.kind !== 'started') throw new Error('Listener setup failed');
		try {
			// Act: two requests back-to-back on one TCP socket; once both handlers hold them, drop
			// the connection while request 1 is still held.
			const socket = connect(Number(opened.listener.address.port), '127.0.0.1');
			let received = '';
			socket.setEncoding('utf8');
			socket.on('data', (chunk: string): void => {
				received += chunk;
			});
			socket.on('error', (): void => undefined);
			socket.write(
				'GET /api/ui/compose-1 HTTP/1.1\r\nHost: sign-in.invalid\r\n\r\n' +
					'GET /api/ui/compose-2 HTTP/1.1\r\nHost: sign-in.invalid\r\n\r\n',
			);
			await Promise.all([firstEntered.promise, secondEntered.promise]);
			socket.destroy();
			await Promise.all([
				firstAborted.promise,
				secondAborted.promise,
				secondStreamCancelled.promise,
			]);
			// Request 1 is still held here, so at most request 2 can have settled yet.
			const settledWhileFirstHeld = recorder.events.filter(
				(event) => event.kind === 'request-completed' || event.kind === 'request-failed',
			).length;
			firstBarrier.resolve();
			const settled = await recorder.requestsSettled(2);

			// Assert: both signals aborted while request 1 was held, nothing reached the client,
			// and neither request was logged as a transport failure.
			expect(settledWhileFirstHeld).toBeLessThan(2);
			expect(received).toBe('');
			expect(settled).toEqual([
				{ kind: 'request-completed', status: 200 },
				{ kind: 'request-completed', status: 200 },
			]);
			expect(recorder.events).not.toContainEqual({
				kind: 'request-failed',
				reason: 'transport-error',
			});
			await expect(opened.listener.close()).resolves.toBeUndefined();
		} finally {
			firstBarrier.resolve();
			await opened.listener.close();
		}
	});
});
