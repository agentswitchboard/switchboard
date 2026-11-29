import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { connect, createServer as createTcpServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import { openCentralPersonLinkHop } from '#sign-in-host-node/central-person-link-hop';

const organizationId = '019a3dce-2000-7000-8000-0000000000a1';

type CentralAnswer =
	/** Central answers 409 with a body it announces and never finishes, and keeps its socket. */
	| { readonly kind: 'refuse-unfinished' }
	/** Central switches protocols. */
	| { readonly kind: 'accept' };

/** A stand-in for central's private socket: it counts upgrades and says when each one closes. */
interface FakeCentral {
	readonly socketPath: string;
	readonly upgrades: () => number;
	/** Settles when the first upgrade's socket closes on central's side. */
	readonly upgradeClosed: Promise<void>;
	readonly close: () => Promise<void>;
}

async function startFakeCentral(answer: CentralAnswer): Promise<FakeCentral> {
	const directory = await mkdtemp(join(tmpdir(), '2026-11-person-link-hop-'));
	await chmod(directory, 0o700);
	const socketPath = join(directory, 'central.sock');
	let upgrades = 0;
	const upgradeClosed = Promise.withResolvers<void>();
	// An upgraded socket is no longer the HTTP server's to close; cleanup ends each one.
	const upgradedSockets = new Set<Duplex>();
	const central = createHttpServer((_request, response): void => {
		response.writeHead(404).end();
	});
	central.on('upgrade', (_request, socket: Duplex): void => {
		upgrades += 1;
		upgradedSockets.add(socket);
		socket.on('error', (): void => {});
		// Like central, its side ends once sign-in's side of the socket has ended.
		socket.once('end', (): void => {
			socket.destroy();
		});
		socket.once('close', (): void => upgradeClosed.resolve());
		socket.write(
			answer.kind === 'accept'
				? 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
				: 'HTTP/1.1 409 Conflict\r\ncontent-type: text/plain\r\ncontent-length: 100\r\n\r\npartial',
		);
	});
	await new Promise<void>((resolveListen, rejectListen): void => {
		central.once('error', rejectListen);
		central.listen(socketPath, resolveListen);
	});
	return {
		socketPath,
		upgrades: (): number => upgrades,
		upgradeClosed: upgradeClosed.promise,
		async close(): Promise<void> {
			await new Promise<void>((resolveClose): void => {
				central.close((): void => resolveClose());
				central.closeAllConnections();
				for (const socket of upgradedSockets) socket.destroy();
			});
			await rm(directory, { recursive: true, force: true });
		},
	};
}

/**
 * A real accepted TCP socket, as the listener hands one to the hop, and the peer that opened it.
 * `closed` settles once the accepted side has closed.
 */
async function acceptedClientSocket(): Promise<{
	readonly accepted: Socket;
	readonly peer: Socket;
	readonly closed: Promise<void>;
	readonly close: () => Promise<void>;
}> {
	const accepted = Promise.withResolvers<Socket>();
	const server = createTcpServer((socket): void => {
		socket.on('error', (): void => {});
		accepted.resolve(socket);
	});
	await new Promise<void>((resolveListen): void => {
		server.listen(0, '127.0.0.1', resolveListen);
	});
	const address = server.address();
	if (address === null || typeof address === 'string') throw new Error('Missing TCP listener');
	const peer = connect(address.port, '127.0.0.1');
	peer.on('error', (): void => {});
	const socket = await accepted.promise;
	const closed = new Promise<void>((resolveClosed): void => {
		socket.once('close', (): void => resolveClosed());
	});
	return {
		accepted: socket,
		peer,
		closed,
		async close(): Promise<void> {
			peer.destroy();
			socket.destroy();
			await new Promise<void>((resolveClose): void => {
				server.close((): void => resolveClose());
			});
		},
	};
}

function upstreamUpgrade(signal?: AbortSignal): Request {
	return new Request(`http://central.invalid/v1/organizations/${organizationId}/person-link`, {
		headers: { connection: 'Upgrade', upgrade: 'websocket', authorization: 'Bearer minted' },
		...(signal === undefined ? {} : { signal }),
	});
}

/** Lets every callback Node already queued run, so an unhandled `error` would surface here. */
async function drainQueuedCallbacks(): Promise<void> {
	await new Promise<void>((resolve): void => {
		setImmediate(resolve);
	});
	await new Promise<void>((resolve): void => {
		setImmediate(resolve);
	});
}

describe('central person-link hop', () => {
	const cleanups: (() => Promise<void>)[] = [];
	afterEach(async (): Promise<void> => {
		await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
	});

	it('settles an upgrade whose signal already aborted, with no uncaught error and nothing sent to central', async (): Promise<void> => {
		// Arrange: the run's deadline fired before the retry reached the hop.
		const central = await startFakeCentral({ kind: 'accept' });
		cleanups.push(central.close);
		const client = await acceptedClientSocket();
		cleanups.push(client.close);
		const deadline = new AbortController();
		deadline.abort(new DOMException('Deadline', 'TimeoutError'));
		const uncaught: unknown[] = [];
		const recordUncaught = (error: unknown): void => {
			uncaught.push(error);
		};
		process.on('uncaughtException', recordUncaught);

		// Act
		try {
			await expect(
				openCentralPersonLinkHop({
					socketPath: central.socketPath,
					upstream: upstreamUpgrade(deadline.signal),
					client: client.accepted,
					clientHead: Buffer.alloc(0),
				}),
			).rejects.toThrow('Deadline');
			await drainQueuedCallbacks();
		} finally {
			process.off('uncaughtException', recordUncaught);
		}

		// Assert
		expect(uncaught).toEqual([]);
		expect(central.upgrades()).toBe(0);
	});

	it('starts no upstream request for a client that closed while sign-in was still deciding', async (): Promise<void> => {
		// Arrange: the client leaves while the guard holds the upgrade; the guard then lets it go.
		const central = await startFakeCentral({ kind: 'accept' });
		cleanups.push(central.close);
		const client = await acceptedClientSocket();
		cleanups.push(client.close);
		client.peer.destroy();
		await client.closed;

		// Act
		const hop = openCentralPersonLinkHop({
			socketPath: central.socketPath,
			upstream: upstreamUpgrade(),
			client: client.accepted,
			clientHead: Buffer.alloc(0),
		});

		// Assert
		await expect(hop).rejects.toThrow();
		await drainQueuedCallbacks();
		expect(central.upgrades()).toBe(0);
	});

	// The test's own deadline bounds the wait for central's side to close.
	it(
		'ends central’s socket after a refusal whose body never finishes',
		{ timeout: 10_000 },
		async (): Promise<void> => {
			// Arrange
			const central = await startFakeCentral({ kind: 'refuse-unfinished' });
			cleanups.push(central.close);
			const client = await acceptedClientSocket();
			cleanups.push(client.close);

			// Act
			const hop = await openCentralPersonLinkHop({
				socketPath: central.socketPath,
				upstream: upstreamUpgrade(),
				client: client.accepted,
				clientHead: Buffer.alloc(0),
			});

			// Assert: the status alone came back, and the hop let go of central's socket.
			expect(hop).toEqual({ kind: 'refused', status: 409 });
			await central.upgradeClosed;
			expect(central.upgrades()).toBe(1);
		},
	);
});
