import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as sendHttpRequest, type IncomingHttpHeaders } from 'node:http';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';

import type { SignInRequestEdge } from '@agent-collaboration/sign-in-core/better-auth';
import { afterEach, describe, expect, it } from 'vitest';

import {
	startNodeSignInListener,
	type NodeSignInListener,
} from '#sign-in-host-node/sign-in-http-listener';

const organizationId = '019a3dce-2000-7000-8000-0000000000a1';
const admittedCookie = 'session=admitted-person';
const mintedToken = 'minted-person-link-token';
const logging = { log: (): void => {}, close: async (): Promise<void> => {} };

interface CentralArrival {
	readonly method: string | undefined;
	readonly url: string | undefined;
	readonly headers: IncomingHttpHeaders;
}

type CentralAnswer =
	| { readonly kind: 'accept' }
	| { readonly kind: 'refuse'; readonly status: 409 }
	/** An emptied central: the first upgrade gets a bare 503, later ones are accepted. */
	| { readonly kind: 'unavailable-then-accept' }
	/** Central receives the upgrade and never answers it. */
	| { readonly kind: 'hold' };

/** A stand-in for central's private socket: it records each upgrade, then accepts or refuses it. */
interface FakeCentral {
	readonly socketPath: string;
	readonly arrivals: CentralArrival[];
	/** Bytes central received on its accepted links, in order. */
	readonly received: () => string;
	/** Settles when an accepted link's socket closes on central's side. */
	readonly linkClosed: Promise<void>;
	readonly close: () => Promise<void>;
}

async function startFakeCentral(answer: CentralAnswer): Promise<FakeCentral> {
	const directory = await mkdtemp(join(tmpdir(), '2026-11-person-link-central-'));
	await chmod(directory, 0o700);
	const socketPath = join(directory, 'central.sock');
	const arrivals: CentralArrival[] = [];
	let received = '';
	const linkClosed = Promise.withResolvers<void>();
	const central = createServer((_request, response): void => {
		response.writeHead(404).end();
	});
	central.on('upgrade', (request, socket: Duplex, head: Buffer): void => {
		arrivals.push({ method: request.method, url: request.url, headers: request.headers });
		if (answer.kind === 'hold') {
			socket.on('error', (): void => {});
			socket.once('end', (): void => {
				socket.destroy();
			});
			socket.once('close', (): void => linkClosed.resolve());
			return;
		}
		if (answer.kind === 'unavailable-then-accept' && arrivals.length === 1) {
			socket.end(
				'HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\nconnection: close\r\n\r\n',
			);
			return;
		}
		if (answer.kind === 'refuse') {
			const body = 'central-internal-detail';
			socket.end(
				`HTTP/1.1 ${answer.status} Conflict\r\ncontent-type: text/plain\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
			);
			return;
		}
		// Like central, the link ends here once sign-in's side of the socket has ended.
		socket.once('end', (): void => {
			socket.destroy();
		});
		socket.once('close', (): void => linkClosed.resolve());
		socket.on('error', (): void => {});
		socket.write(
			'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: fixture-accept\r\n\r\ncentral-opened;',
		);
		const echo = (bytes: Buffer): void => {
			received += bytes.toString('utf8');
			socket.write(`echo:${bytes.toString('utf8')};`);
		};
		if (head.length > 0) echo(head);
		socket.on('data', echo);
	});
	await new Promise<void>((resolveListen, rejectListen): void => {
		central.once('error', rejectListen);
		central.listen(socketPath, resolveListen);
	});
	return {
		socketPath,
		arrivals,
		received: (): string => received,
		linkClosed: linkClosed.promise,
		async close(): Promise<void> {
			await new Promise<void>((resolveClose): void => {
				central.close((): void => resolveClose());
				central.closeAllConnections();
			});
			await rm(directory, { recursive: true, force: true });
		},
	};
}

/**
 * The person-link decision stubbed at the listener's handler seam: the shared core needs a
 * signed-in person to admit, which no fixture in this package provides. It admits only the
 * admitted cookie and forwards the upgrade the way `respondToPersonLink` builds it (central's
 * person route, Upgrade, the minted Bearer and the WebSocket handshake headers), and turns a
 * forwarder failure into the core's 503.
 */
/** The signals the stub’s first send and its retry carry, as the guard run sets them. */
const stubRetryDeadline: { first: AbortSignal | null; retry: AbortSignal | null } = {
	first: null,
	retry: null,
};

async function decidePersonLinkStub(request: Request, edge?: SignInRequestEdge): Promise<Response> {
	if (request.headers.get('cookie') !== admittedCookie)
		return Response.json(
			{ error: 'session-required' },
			{ status: 401, headers: { 'cache-control': 'no-store' } },
		);
	if (edge?.forwardPersonLink === undefined)
		return Response.json({ error: 'central-link-unavailable' }, { status: 503 });
	const headers = new Headers({
		connection: 'Upgrade',
		upgrade: 'websocket',
		authorization: `Bearer ${mintedToken}`,
	});
	for (const name of ['sec-websocket-key', 'sec-websocket-version']) {
		const value = request.headers.get(name);
		if (value !== null) headers.set(name, value);
	}
	const forward = edge.forwardPersonLink;
	const send = async (signal: AbortSignal | null): Promise<Response> =>
		forward(
			new Request(`http://central.invalid/v1/organizations/${organizationId}/person-link`, {
				headers,
				redirect: 'manual',
				...(signal === null ? {} : { signal }),
			}),
		);
	try {
		const first = await send(stubRetryDeadline.first);
		// The fleet-call guard run sends once more after central's own 503, with its deadline.
		return first.status === 503 ? await send(stubRetryDeadline.retry) : first;
	} catch {
		return Response.json({ error: 'central-link-unavailable' }, { status: 503 });
	}
}

async function startListener(centralSocketPath: string): Promise<{
	readonly listener: NodeSignInListener;
	readonly handled: string[];
}> {
	const handled: string[] = [];
	const opened = await startNodeSignInListener({
		hostname: '127.0.0.1',
		port: 0,
		issuer: 'https://sign-in.invalid',
		clientAddress: { kind: 'socket-peer' },
		centralSocketPath,
		logging,
		handle: async (request, edge) => {
			handled.push(new URL(request.url).pathname);
			return decidePersonLinkStub(request, edge);
		},
	});
	if (opened.kind !== 'started') throw new Error('Listener setup failed');
	return { listener: opened.listener, handled };
}

/** A raw TCP client: everything the listener writes, and when the socket closes. */
interface RawClient {
	readonly socket: Socket;
	readonly until: (text: string) => Promise<string>;
	readonly closed: Promise<string>;
}

function openRawUpgrade(props: {
	readonly address: URL;
	readonly path: string;
	readonly cookie?: string;
	readonly earlyBytes?: string;
	/** More request header lines, as written. */
	readonly extraHeaders?: readonly string[];
}): RawClient {
	const socket = connect(Number(props.address.port), props.address.hostname);
	let bytes = '';
	const waiters: { readonly text: string; readonly resolve: (all: string) => void }[] = [];
	const closed = Promise.withResolvers<string>();
	socket.on('data', (chunk: Buffer): void => {
		bytes += chunk.toString('latin1');
		for (const waiter of waiters.filter((candidate) => bytes.includes(candidate.text))) {
			waiters.splice(waiters.indexOf(waiter), 1);
			waiter.resolve(bytes);
		}
	});
	socket.on('error', (): void => {});
	socket.once('close', (): void => {
		closed.resolve(bytes);
		for (const waiter of waiters.splice(0)) waiter.resolve(bytes);
	});
	socket.write(
		[
			`GET ${props.path} HTTP/1.1`,
			`host: ${props.address.host}`,
			'connection: Upgrade',
			'upgrade: websocket',
			'sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==',
			'sec-websocket-version: 13',
			...(props.cookie === undefined ? [] : [`cookie: ${props.cookie}`]),
			...(props.extraHeaders ?? []),
			'',
			'',
		].join('\r\n') + (props.earlyBytes ?? ''),
	);
	return {
		socket,
		until: (text: string): Promise<string> =>
			bytes.includes(text)
				? Promise.resolve(bytes)
				: new Promise<string>((resolve): void => {
						waiters.push({ text, resolve });
					}),
		closed: closed.promise,
	};
}

/** An upgrade through Node's own HTTP client, so a refusal is read by a real HTTP/1.1 parser. */
function requestRefusedUpgrade(props: {
	readonly address: URL;
	readonly path: string;
	readonly cookie?: string;
}): Promise<{
	readonly status: number;
	readonly headers: IncomingHttpHeaders;
	readonly body: string;
}> {
	return new Promise((resolveAnswer, rejectAnswer): void => {
		const outgoing = sendHttpRequest({
			host: props.address.hostname,
			port: Number(props.address.port),
			path: props.path,
			agent: false,
			headers: {
				connection: 'Upgrade',
				upgrade: 'websocket',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
				...(props.cookie === undefined ? {} : { cookie: props.cookie }),
			},
		});
		outgoing.once('upgrade', (): void => rejectAnswer(new Error('Expected a refusal, got 101')));
		outgoing.once('response', (answer): void => {
			let body = '';
			answer.setEncoding('utf8');
			answer.on('data', (chunk: string): void => {
				body += chunk;
			});
			answer.once('end', (): void =>
				resolveAnswer({ status: answer.statusCode ?? 0, headers: answer.headers, body }),
			);
		});
		outgoing.once('error', rejectAnswer);
		outgoing.end();
	});
}

describe('Node person-link upgrade', () => {
	const cleanups: (() => Promise<void>)[] = [];
	afterEach(async (): Promise<void> => {
		stubRetryDeadline.first = null;
		stubRetryDeadline.retry = null;
		// Each cleanup closes its own server; a link either side holds closes when the other side goes.
		await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
	});

	it('carries an admitted upgrade to central with the minted token on its person route, and bytes flow both ways', async (): Promise<void> => {
		// Arrange
		const central = await startFakeCentral({ kind: 'accept' });
		cleanups.push(central.close);
		const { listener } = await startListener(central.socketPath);
		cleanups.push(listener.close);

		// Act: the request and its first bytes leave in one write, so they arrive as the head.
		const client = openRawUpgrade({
			address: listener.address,
			path: `/api/fleet/person-link/${organizationId}`,
			cookie: admittedCookie,
			earlyBytes: 'client-early;',
		});
		const opened = await client.until('echo:client-early;;');
		client.socket.write('client-ping;');
		const echoed = await client.until('echo:client-ping;;');

		// Assert: central's 101 and its own bytes reach the client; the client's bytes reach central.
		expect(opened.startsWith('HTTP/1.1 101 Switching Protocols\r\n')).toBe(true);
		expect(opened).toContain('Sec-WebSocket-Accept: fixture-accept\r\n');
		expect(opened).toContain('\r\n\r\ncentral-opened;');
		expect(echoed).toContain('echo:client-ping;');
		expect(central.received()).toBe('client-early;client-ping;');
		expect(central.arrivals).toHaveLength(1);
		const [arrival] = central.arrivals;
		expect(arrival?.method).toBe('GET');
		expect(arrival?.url).toBe(`/v1/organizations/${organizationId}/person-link`);
		expect(arrival?.headers.authorization).toBe(`Bearer ${mintedToken}`);
		expect(arrival?.headers.upgrade).toBe('websocket');
		expect(arrival?.headers['sec-websocket-key']).toBe('dGhlIHNhbXBsZSBub25jZQ==');
		expect(arrival?.headers.cookie).toBeUndefined();
		client.socket.destroy();
	});

	it('writes a refused upgrade to the raw socket as HTTP/1.1 and central sees nothing', async (): Promise<void> => {
		// Arrange
		const central = await startFakeCentral({ kind: 'accept' });
		cleanups.push(central.close);
		const { listener, handled } = await startListener(central.socketPath);
		cleanups.push(listener.close);

		// Act
		const answer = await requestRefusedUpgrade({
			address: listener.address,
			path: `/api/fleet/person-link/${organizationId}`,
			cookie: 'session=someone-else',
		});

		// Assert
		expect(handled).toEqual([`/api/fleet/person-link/${organizationId}`]);
		expect(answer.status).toBe(401);
		expect(answer.headers['cache-control']).toBe('no-store');
		expect(JSON.parse(answer.body)).toEqual({ error: 'session-required' });
		expect(central.arrivals).toEqual([]);
	});

	it('gives the client central’s status, without central’s body, when central refuses the upgrade', async (): Promise<void> => {
		// Arrange
		const central = await startFakeCentral({ kind: 'refuse', status: 409 });
		cleanups.push(central.close);
		const { listener } = await startListener(central.socketPath);
		cleanups.push(listener.close);

		// Act
		const answer = await requestRefusedUpgrade({
			address: listener.address,
			path: `/api/fleet/person-link/${organizationId}`,
			cookie: admittedCookie,
		});

		// Assert
		expect(central.arrivals).toHaveLength(1);
		expect(answer.status).toBe(409);
		expect(JSON.parse(answer.body)).toEqual({ error: 'central-link-refused' });
		expect(answer.body).not.toContain('central-internal-detail');
	});

	it('answers 503 when central’s socket cannot be reached', async (): Promise<void> => {
		// Arrange: a private directory with no socket in it.
		const directory = await mkdtemp(join(tmpdir(), '2026-11-person-link-no-central-'));
		cleanups.push(() => rm(directory, { recursive: true, force: true }));
		const { listener } = await startListener(join(directory, 'central.sock'));
		cleanups.push(listener.close);

		// Act
		const answer = await requestRefusedUpgrade({
			address: listener.address,
			path: `/api/fleet/person-link/${organizationId}`,
			cookie: admittedCookie,
		});

		// Assert
		expect(answer.status).toBe(503);
		expect(JSON.parse(answer.body)).toEqual({ error: 'central-link-unavailable' });
	});

	// The test's own deadline bounds the wait: a listener that reads a body never answers.
	it(
		'answers an upgrade that announces a body it never sends at once, without reading one',
		{ timeout: 10_000 },
		async (): Promise<void> => {
			// Arrange
			const central = await startFakeCentral({ kind: 'accept' });
			cleanups.push(central.close);
			const { listener, handled } = await startListener(central.socketPath);
			cleanups.push(listener.close);

			// Act: Content-Length 100, and no body bytes ever follow the head.
			const client = openRawUpgrade({
				address: listener.address,
				path: `/api/fleet/person-link/${organizationId}`,
				extraHeaders: ['content-length: 100'],
			});
			const answered = await client.until('\r\n\r\n');

			// Assert: the handler refused it, and nothing reached central.
			expect(answered.startsWith('HTTP/1.1 401 ')).toBe(true);
			expect(answered).toContain('connection: close');
			expect(handled).toEqual([`/api/fleet/person-link/${organizationId}`]);
			expect(central.arrivals).toEqual([]);
			await client.closed;
		},
	);

	it('drops any other upgrade without an answer and without running the handler', async (): Promise<void> => {
		// Arrange
		const central = await startFakeCentral({ kind: 'accept' });
		cleanups.push(central.close);
		const { listener, handled } = await startListener(central.socketPath);
		cleanups.push(listener.close);

		// Act
		const client = openRawUpgrade({
			address: listener.address,
			path: '/api/auth/session',
			cookie: admittedCookie,
		});

		// Assert: the first thing the client sees is its socket closing, with no answer bytes.
		expect(await client.until('HTTP/1.1')).toBe('');
		await client.closed;
		expect(handled).toEqual([]);
		expect(central.arrivals).toEqual([]);
	});

	it(
		'closing the listener closes a piped link on both sides',
		{ timeout: 20_000 },
		async (): Promise<void> => {
			// Arrange: a link that is open and carrying bytes.
			const central = await startFakeCentral({ kind: 'accept' });
			cleanups.push(central.close);
			const { listener } = await startListener(central.socketPath);
			const client = openRawUpgrade({
				address: listener.address,
				path: `/api/fleet/person-link/${organizationId}`,
				cookie: admittedCookie,
			});
			await client.until('central-opened;');

			// Act
			await listener.close();

			// Assert: the client's socket and central's socket both close.
			await client.closed;
			await central.linkClosed;
			expect(client.socket.destroyed).toBe(true);
		},
	);

	it('forwards a refused upgrade once more, as the guard run’s retry after central’s own 503 does, and pipes the second', async (): Promise<void> => {
		// Arrange: central answers the first upgrade 503 and accepts the next.
		const central = await startFakeCentral({ kind: 'unavailable-then-accept' });
		cleanups.push(central.close);
		const { listener } = await startListener(central.socketPath);
		cleanups.push(listener.close);
		stubRetryDeadline.retry = new AbortController().signal;

		// Act
		const client = openRawUpgrade({
			address: listener.address,
			path: `/api/fleet/person-link/${organizationId}`,
			cookie: admittedCookie,
		});
		const opened = await client.until('central-opened;');

		// Assert: the client sees only the second answer, central’s 101.
		expect(central.arrivals).toHaveLength(2);
		expect(opened.startsWith('HTTP/1.1 101 Switching Protocols\r\n')).toBe(true);
		expect(opened).not.toContain('503');
		client.socket.destroy();
	});

	it('ends a hop whose signal aborts before central answers, closing it at central, and answers 503', async (): Promise<void> => {
		// Arrange: central holds the upgrade; the send carries a deadline that then fires.
		const central = await startFakeCentral({ kind: 'hold' });
		cleanups.push(central.close);
		const { listener } = await startListener(central.socketPath);
		cleanups.push(listener.close);
		const deadline = new AbortController();
		stubRetryDeadline.first = deadline.signal;

		// Act
		const answer = requestRefusedUpgrade({
			address: listener.address,
			path: `/api/fleet/person-link/${organizationId}`,
			cookie: admittedCookie,
		});
		while (central.arrivals.length === 0)
			await new Promise<void>((resolve) => setImmediate(resolve));
		deadline.abort(new DOMException('Deadline', 'TimeoutError'));

		// Assert: the held hop is closed at central and the client gets the core’s 503.
		await central.linkClosed;
		expect((await answer).status).toBe(503);
		expect(JSON.parse((await answer).body)).toEqual({ error: 'central-link-unavailable' });
	});
});
