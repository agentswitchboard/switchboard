import { createHash } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { Duplex } from 'node:stream';

import { afterEach, expect, it } from 'vitest';

import { postJsonWithNodeHttp } from '#sign-in-owner-cli/fleet/node-json-post';
import { openNodePersonLink } from '#sign-in-owner-cli/fleet/person-link-connection';

/** A real loopback listener that records each request's and upgrade's headers, then refuses upgrades. */
async function recordingListener(): Promise<{
	readonly origin: string;
	readonly requests: { readonly headers: IncomingHttpHeaders; readonly body: string }[];
	readonly upgrades: { readonly url: string; readonly headers: IncomingHttpHeaders }[];
	readonly close: () => Promise<void>;
}> {
	const requests: { readonly headers: IncomingHttpHeaders; readonly body: string }[] = [];
	const upgrades: { readonly url: string; readonly headers: IncomingHttpHeaders }[] = [];
	const server = createServer((incoming, outgoing): void => {
		let body = '';
		incoming.on('data', (chunk: Buffer): void => {
			body += chunk.toString('utf8');
		});
		incoming.on('end', (): void => {
			requests.push({ headers: incoming.headers, body });
			outgoing.writeHead(200, { 'content-type': 'application/json' });
			outgoing.end('{"token":"t","url":"ws://127.0.0.1:9/v1/organizations/o/ws/cli"}');
		});
	});
	server.on('upgrade', (incoming, socket): void => {
		upgrades.push({ url: incoming.url ?? '', headers: incoming.headers });
		socket.end('HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\n\r\n');
	});
	await new Promise<void>((resolve): void => {
		server.listen(0, '127.0.0.1', resolve);
	});
	const address = server.address();
	if (address === null || typeof address === 'string') throw new Error('No TCP listener');
	const { port } = address;
	return {
		origin: `127.0.0.1:${String(port)}`,
		requests,
		upgrades,
		close: async (): Promise<void> => {
			server.closeAllConnections();
			await new Promise<void>((resolve): void => {
				server.close((): void => resolve());
			});
		},
	};
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const close of closers.splice(0)) await close();
});

it('the mint POST carries exactly the caller headers: no Origin, cookie or Sec-Fetch-*', async () => {
	// Arrange
	const listener = await recordingListener();
	closers.push(listener.close);

	// Act
	const answer = await postJsonWithNodeHttp(`http://${listener.origin}/api/fleet/mint`, {
		headers: { authorization: 'DPoP access', dpop: 'proof', 'content-type': 'application/json' },
		body: '{}',
	});

	// Assert
	expect(answer).toEqual({
		status: 200,
		body: { token: 't', url: 'ws://127.0.0.1:9/v1/organizations/o/ws/cli' },
	});
	const [request] = listener.requests;
	expect(request?.body).toBe('{}');
	expect(Object.keys(request?.headers ?? {}).sort()).toEqual([
		'authorization',
		'connection',
		'content-length',
		'content-type',
		'dpop',
		'host',
	]);
});

it('the CLI dials central offering only the two subprotocols, with no Origin, credential or query', async () => {
	// Arrange
	const listener = await recordingListener();
	closers.push(listener.close);

	// Act
	const connection = await openNodePersonLink({
		url: `ws://${listener.origin}/v1/organizations/o/ws/cli`,
		protocols: ['switchboard.v1', 'bearer.header.claims.signature'],
	});

	// Assert: central's refusal is not a link, and the upgrade named nothing but the bearer entry.
	expect(connection).toEqual({ kind: 'not-opened' });
	const [upgrade] = listener.upgrades;
	expect(upgrade?.url).toBe('/v1/organizations/o/ws/cli');
	expect(upgrade?.headers['sec-websocket-protocol']).toBe(
		'switchboard.v1, bearer.header.claims.signature',
	);
	expect(upgrade?.headers).not.toHaveProperty('origin');
	expect(upgrade?.headers).not.toHaveProperty('authorization');
	expect(upgrade?.headers).not.toHaveProperty('dpop');
	expect(upgrade?.headers).not.toHaveProperty('cookie');
});

/** A real loopback central that accepts the upgrade and closes 4104 in the same write as its 101. */
async function closingRightAfterUpgrade(): Promise<{
	readonly origin: string;
	readonly close: () => Promise<void>;
}> {
	const server = createServer((_incoming, outgoing): void => {
		outgoing.writeHead(404).end();
	});
	// Upgraded sockets leave the server's own tracking, so the fixture destroys them itself.
	const upgraded = new Set<Duplex>();
	server.on('upgrade', (incoming, socket): void => {
		upgraded.add(socket);
		const accept = createHash('sha1')
			.update(
				`${String(incoming.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
			)
			.digest('base64');
		const closeFrame = Buffer.from([0x88, 0x02, 0x10, 0x08]);
		socket.end(
			Buffer.concat([
				Buffer.from(
					'HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n' +
						`sec-websocket-accept: ${accept}\r\nsec-websocket-protocol: switchboard.v1\r\n\r\n`,
				),
				closeFrame,
			]),
		);
	});
	await new Promise<void>((resolve): void => {
		server.listen(0, '127.0.0.1', resolve);
	});
	const address = server.address();
	if (address === null || typeof address === 'string') throw new Error('No TCP listener');
	return {
		origin: `127.0.0.1:${String(address.port)}`,
		close: async (): Promise<void> => {
			for (const socket of upgraded) socket.destroy();
			server.closeAllConnections();
			await new Promise<void>((resolve): void => {
				server.close((): void => resolve());
			});
		},
	};
}

it('a link central closes 4104 right after its 101 delivers the close to every read, never hanging', async () => {
	// Arrange
	const central = await closingRightAfterUpgrade();
	closers.push(central.close);

	// Act
	const connection = await openNodePersonLink({
		url: `ws://${central.origin}/v1/organizations/o/ws/cli`,
		protocols: ['switchboard.v1', 'bearer.header.claims.signature'],
	});
	if (connection.kind !== 'open') throw new Error('The link did not open');
	const reads = [await connection.socket.next(), await connection.socket.next()];

	// Assert
	expect(reads).toEqual([
		{ kind: 'closed', code: 4104 },
		{ kind: 'closed', code: 4104 },
	]);
});

it.each([
	{ case: 'a fragment', url: 'ws://127.0.0.1:9/v1/organizations/o/ws/cli#fragment' },
	{ case: 'an ftp scheme', url: 'ftp://127.0.0.1:9/v1/organizations/o/ws/cli' },
	{ case: 'no URL at all', url: 'not a url' },
])('a WebSocket the runtime refuses to construct ($case) is not opened', async ({ url }) => {
	// Act
	const connection = await openNodePersonLink({
		url,
		protocols: ['switchboard.v1', 'bearer.header.claims.signature'],
	});

	// Assert
	expect(connection).toEqual({ kind: 'not-opened' });
});
