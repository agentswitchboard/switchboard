import { createServer, type IncomingHttpHeaders } from 'node:http';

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
