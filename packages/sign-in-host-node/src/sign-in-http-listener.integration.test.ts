import { Buffer } from 'node:buffer';
import { connect } from 'node:net';

import { describe, expect, it, vi, afterAll } from 'vitest';

import { startNodeSignInListener } from '#sign-in-host-node/sign-in-http-listener';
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
const organizationPath = '/api/fleet/organizations/11111111-1111-7111-8111-111111111111';
const additionalMints = [
	{ name: 'TUI gateway', path: `${organizationPath}/ws/tui-gateway-token` },
	{
		name: 'MCP caller token',
		path: `${organizationPath}/workspaces/22222222-2222-7222-8222-222222222222/mcp-token`,
	},
	{ name: 'MCP connect grant', path: `${organizationPath}/mcp-connect-grant` },
	{
		name: 'MCP session token',
		path: `${organizationPath}/workspaces/22222222-2222-7222-8222-222222222222/mcp-session-token`,
	},
] as const;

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
		...additionalMints.map((mint) => ({ ...mint, declared: 1025 })),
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
		{ name: 'web', path: `${organizationPath}/ws/web-token`, second: 'Content-Type: text/plain' },
		{ name: 'cli', path: mintPath, second: 'content-type: application/x-www-form-urlencoded' },
		...additionalMints.map((mint) => ({ ...mint, second: 'content-type: application/json' })),
	])(
		'answers a $name mint sending two Content-Type headers 415 and closes, before any handler',
		async ({ path, second }) => {
			// Arrange
			const listener = await recordingListener();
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

	it.each(additionalMints)(
		'$name passes exactly 1024 bytes and refuses byte 1025 before the handler',
		async ({ path }) => {
			const listener = await recordingListener();
			try {
				const head = `POST ${path} HTTP/1.1\r\nHost: sign-in.invalid\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n`;
				const firstChunk = `400\r\n${' '.repeat(1024)}\r\n`;
				const accepted = await rawExchange(listener.address, [head, firstChunk, '0\r\n\r\n']);
				const rejected = await rawExchange(listener.address, [
					head,
					firstChunk,
					'1\r\n \r\n0\r\n\r\n',
				]);

				expect(accepted.split('\r\n')[0]).toBe('HTTP/1.1 200 OK');
				expect(rejected.split('\r\n')[0]).toBe('HTTP/1.1 413 Payload Too Large');
				expect(rejected).toContain('{"error":"request-too-large"}');
				expect(listener.handled).toEqual([{ method: 'POST', path, bytes: 1024 }]);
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

	it('hands every Authorization line of a machine session mint on, comma-joined as a Worker sees them', async () => {
		// Arrange
		const authorizations: (string | null)[] = [];
		const opened = await startNodeSignInListener({
			hostname: '127.0.0.1',
			port: 0,
			issuer: 'https://sign-in.invalid',
			clientAddress: { kind: 'socket-peer' },
			logging,
			handle: async (request) => {
				authorizations.push(request.headers.get('authorization'));
				return Response.json({ handled: true });
			},
		});
		if (opened.kind !== 'started') throw new Error('Listener setup failed');
		const send = (lines: string): Promise<string> =>
			rawExchange(opened.listener.address, [
				`POST ${organizationPath}/workspaces/22222222-2222-7222-8222-222222222222/mcp-session-token HTTP/1.1\r\nHost: sign-in.invalid\r\n${lines}Content-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
			]);
		try {
			// Act: Node keeps only the first line in `headers`; the second must still count.
			await send('Authorization: Bearer first\r\nAuthorization: Bearer second\r\n');
			await send('Authorization: Bearer only\r\n');

			// Assert
			expect(authorizations).toEqual(['Bearer first, Bearer second', 'Bearer only']);
		} finally {
			await opened.listener.close();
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
