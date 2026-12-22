import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
	computeCanonicalIntentDigest,
	type CanonicalIntent,
} from '#tool-vault-core/canonical-intent-digest';
import { decodeUtf8 } from '#tool-vault-core/vault-byte-encoding';
import {
	createVaultOutboundGuard,
	type GuardedMcpDispatch,
	type OutboundFetch,
	type ResolveHostAddresses,
	type VaultOutboundGuardOptions,
} from '#tool-vault-core/vault-outbound-guard';
import { syntheticUuidV7 } from '#tool-vault-core/vault-store-test-fixture';

/** Contract literals (spec E9 / program design §5), pinned independently of production constants. */
const contractTimeoutMs = 45_000;
const contractMaxResponseBytes = 262_144;

interface RecordedRequest {
	readonly path: string;
	readonly authorization: string | undefined;
	readonly protocolVersion: string | undefined;
	readonly body: string;
}

const pinnedOrigin = 'https://mcp.linear.app';
const pinnedHost = 'mcp.linear.app';
const publicAddress = '93.184.216.34';
let server: Server;
let localOrigin: string;
const recorded: RecordedRequest[] = [];
const heldResponses: ServerResponse[] = [];
let announceHeldRequest: () => void = () => undefined;

async function readRequestBody(request: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
	}
	return Buffer.concat(chunks).toString('utf8');
}

function handleUpstream(request: IncomingMessage, response: ServerResponse, body: string): void {
	const path = request.url ?? '/';
	recorded.push({
		path,
		authorization: request.headers.authorization,
		protocolVersion: request.headers['mcp-protocol-version']?.toString(),
		body,
	});
	switch (path) {
		case '/mcp':
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(
				'{"jsonrpc":"2.0","id":"dispatch-1","result":{"content":[{"type":"text","text":"created"}]}}',
			);
			return;
		case '/redirect':
			response.writeHead(302, { location: '/steal' });
			response.end();
			return;
		case '/oversized':
			response.writeHead(200, { 'content-type': 'application/json' });
			response.write(Buffer.alloc(contractMaxResponseBytes, 0x61));
			response.end(Buffer.from('b'));
			return;
		case '/exact-limit':
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(Buffer.alloc(contractMaxResponseBytes, 0x61));
			return;
		case '/hang':
			heldResponses.push(response);
			response.writeHead(200, { 'content-type': 'application/json' });
			response.flushHeaders();
			announceHeldRequest();
			return;
		default:
			response.writeHead(404);
			response.end();
	}
}

interface CountingFetch {
	readonly fetch: OutboundFetch;
	readonly resolvedAddressesSeen: (readonly string[])[];
}

/** Real fetch to the loopback listener; records how often Vault let a request out. */
function countingLoopbackFetch(): CountingFetch {
	const resolvedAddressesSeen: (readonly string[])[] = [];
	return {
		resolvedAddressesSeen,
		fetch: async (url, init) => {
			resolvedAddressesSeen.push(init.resolvedAddresses);
			return await fetch(url.replace(pinnedOrigin, localOrigin), {
				method: init.method,
				headers: { ...init.headers },
				body: init.body,
				redirect: init.redirect,
				signal: init.signal,
			});
		},
	};
}

const resolvesTo =
	(addresses: readonly string[]): ResolveHostAddresses =>
	async () =>
		await Promise.resolve(addresses);

function guardWith(
	overrides: Partial<VaultOutboundGuardOptions> = {},
): ReturnType<typeof createVaultOutboundGuard> {
	return createVaultOutboundGuard({
		fetch: countingLoopbackFetch().fetch,
		resolveHostAddresses: resolvesTo([publicAddress]),
		...overrides,
	});
}

function intentFor(connectorUrl: string, title = 'Bug'): CanonicalIntent {
	return {
		workspaceId: syntheticUuidV7(0x5a),
		attachmentId: syntheticUuidV7(0xa7),
		accountId: syntheticUuidV7(0xacc),
		accountGeneration: 2,
		connectorUrl,
		toolName: 'create_issue',
		canonicalArguments: { title },
		backendKind: 'remote_mcp',
	};
}

async function armedDispatch(
	connectorUrl: string,
	allowedHosts: readonly string[] = [pinnedHost],
): Promise<GuardedMcpDispatch> {
	const intent = intentFor(connectorUrl);
	return {
		intent,
		expectedIntentDigest: await computeCanonicalIntentDigest(intent),
		allowedHosts,
		authorization: 'Bearer linear-secret-token',
		requestId: 'dispatch-1',
	};
}

beforeAll(async () => {
	server = createServer((request, response) => {
		void readRequestBody(request).then((body) => {
			handleUpstream(request, response, body);
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve);
	});
	const address: AddressInfo | string | null = server.address();
	if (address === null || typeof address === 'string') {
		throw new Error('loopback upstream did not bind a TCP port');
	}
	localOrigin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
	for (const response of heldResponses) {
		response.destroy();
	}
	server.closeAllConnections();
	await new Promise<void>((resolve) => {
		server.close(() => {
			resolve();
		});
	});
});

beforeEach(() => {
	recorded.length = 0;
});

it.each(['before', 'during'])(
	'cancels a signal-ignoring body when aborted %s reading',
	async (phase) => {
		const deadline = new AbortController();
		const reading = Promise.withResolvers<void>();
		let cancelled = false;
		const stream = new ReadableStream<Uint8Array>(
			{
				pull() {
					reading.resolve();
				},
				cancel() {
					cancelled = true;
				},
			},
			{ highWaterMark: 0 },
		);
		const guard = guardWith({
			createDeadlineSignal: () => deadline.signal,
			fetch: async () => {
				if (phase === 'before') deadline.abort();
				return new Response(stream);
			},
		});

		const pending = guard.dispatchMcpToolCall(await armedDispatch(`${pinnedOrigin}/mcp`));
		if (phase === 'during') {
			await reading.promise;
			deadline.abort();
		}
		expect(await pending).toEqual({ outcome: 'timeout', targetHost: pinnedHost });
		expect(cancelled).toBe(true);
		expect(stream.locked).toBe(false);
	},
);

describe('vault outbound guard over real HTTP', () => {
	it('dispatches the exact canonical tools/call with the credential to a pinned HTTPS host', async () => {
		// Arrange
		const outbound = countingLoopbackFetch();
		const resolvedHostnames: string[] = [];
		const guard = guardWith({
			fetch: outbound.fetch,
			resolveHostAddresses: async (hostname) => {
				resolvedHostnames.push(hostname);
				return await Promise.resolve([publicAddress]);
			},
		});

		// Act
		const result = await guard.dispatchMcpToolCall(await armedDispatch(`${pinnedOrigin}/mcp`));

		// Assert
		expect(result.outcome).toBe('dispatched');
		expect(result.outcome === 'dispatched' && decodeUtf8(result.body)).toContain('"created"');
		expect(resolvedHostnames).toEqual([pinnedHost]);
		expect(outbound.resolvedAddressesSeen).toEqual([[publicAddress]]);
		expect(recorded).toEqual([
			{
				path: '/mcp',
				authorization: 'Bearer linear-secret-token',
				protocolVersion: '2026-07-28',
				body: '{"id":"dispatch-1","jsonrpc":"2.0","method":"tools/call","params":{"arguments":{"title":"Bug"},"name":"create_issue"}}',
			},
		]);
	});

	it('refuses a 302 without following it, so the credential reaches only the pinned path once', async () => {
		// Arrange
		const guard = guardWith();

		// Act
		const result = await guard.dispatchMcpToolCall(await armedDispatch(`${pinnedOrigin}/redirect`));

		// Assert
		expect(result).toEqual({ outcome: 'blocked_redirect', targetHost: pinnedHost, status: 302 });
		expect(recorded.map((request) => request.path)).toEqual(['/redirect']);
	});

	it('refuses an armed payload whose canonical intent differs by one byte, before any request', async () => {
		// Arrange
		const outbound = countingLoopbackFetch();
		const guard = guardWith({ fetch: outbound.fetch });
		const dispatch = await armedDispatch(`${pinnedOrigin}/mcp`);

		// Act
		const result = await guard.dispatchMcpToolCall({
			...dispatch,
			intent: intentFor(`${pinnedOrigin}/mcp`, 'Bum'),
		});

		// Assert
		expect(result).toEqual({ outcome: 'refused', reason: 'intent_digest_mismatch' });
		expect(outbound.resolvedAddressesSeen).toHaveLength(0);
		expect(recorded).toEqual([]);
	});

	it('refuses an intent whose workspace id is not a canonical lowercase UUIDv7, before any request', async () => {
		// Arrange
		const outbound = countingLoopbackFetch();
		const guard = guardWith({ fetch: outbound.fetch });
		const intent = {
			...intentFor(`${pinnedOrigin}/mcp`),
			workspaceId: syntheticUuidV7(0x5a).toUpperCase(),
		};

		// Act
		const result = await guard.dispatchMcpToolCall({
			intent,
			expectedIntentDigest: await computeCanonicalIntentDigest(intent),
			allowedHosts: [pinnedHost],
			authorization: 'Bearer linear-secret-token',
			requestId: 'dispatch-1',
		});

		// Assert
		expect(result).toEqual({ outcome: 'refused', reason: 'invalid_identifier' });
		expect(outbound.resolvedAddressesSeen).toHaveLength(0);
	});

	it.each([
		['plain HTTP', 'http://mcp.linear.app/mcp', [pinnedHost], 'blocked_scheme'],
		['an unpinned host', 'https://other.example.test/mcp', [pinnedHost], 'blocked_host'],
		['private IPv4', 'https://10.0.0.7/mcp', ['10.0.0.7'], 'blocked_private_address'],
		['IPv4 loopback', 'https://127.0.0.1/mcp', ['127.0.0.1'], 'blocked_private_address'],
		['IPv6 loopback', 'https://[::1]/mcp', ['[::1]'], 'blocked_private_address'],
		[
			'IPv4-mapped IPv6 loopback',
			'https://[::ffff:127.0.0.1]/mcp',
			['[::ffff:7f00:1]'],
			'blocked_private_address',
		],
	] as const)(
		'refuses %s before any request leaves Vault',
		async (_label, url, allowedHosts, reason) => {
			// Arrange
			const outbound = countingLoopbackFetch();
			const guard = guardWith({ fetch: outbound.fetch });

			// Act
			const result = await guard.dispatchMcpToolCall(await armedDispatch(url, allowedHosts));

			// Assert
			expect(result).toEqual({ outcome: 'refused', reason });
			expect(outbound.resolvedAddressesSeen).toHaveLength(0);
			expect(recorded).toEqual([]);
		},
	);

	it('rejects a response body of 262,145 bytes and accepts one of exactly 262,144 bytes', async () => {
		// Arrange
		const guard = guardWith();

		// Act
		const oversized = await guard.dispatchMcpToolCall(
			await armedDispatch(`${pinnedOrigin}/oversized`),
		);
		const exact = await guard.dispatchMcpToolCall(
			await armedDispatch(`${pinnedOrigin}/exact-limit`),
		);

		// Assert
		expect(oversized).toEqual({
			outcome: 'response_too_large',
			targetHost: pinnedHost,
			status: 200,
		});
		expect(exact.outcome === 'dispatched' && exact.body.byteLength).toBe(262_144);
	});

	it('aborts a hung upstream at its 45,000 ms default deadline and reports timeout', async () => {
		// Arrange
		const deadline = new AbortController();
		const requestedTimeouts: number[] = [];
		const heldRequestArrived = new Promise<void>((resolve) => {
			announceHeldRequest = resolve;
		});
		const guard = guardWith({
			createDeadlineSignal: (timeoutMs) => {
				requestedTimeouts.push(timeoutMs);
				return deadline.signal;
			},
		});

		// Act
		const pending = guard.dispatchMcpToolCall(await armedDispatch(`${pinnedOrigin}/hang`));
		await heldRequestArrived;
		deadline.abort();
		const result = await pending;

		// Assert
		expect(requestedTimeouts).toEqual([contractTimeoutMs]);
		expect(result).toEqual({ outcome: 'timeout', targetHost: pinnedHost });
	});
});

describe('vault outbound guard resolved-address check for a pinned hostname', () => {
	it.each([
		['loopback IPv4', ['127.0.0.1'], 'private_resolved_address'],
		['RFC 1918 IPv4', ['10.0.0.5'], 'private_resolved_address'],
		['cloud metadata link-local', ['169.254.169.254'], 'private_resolved_address'],
		['IPv6 loopback', ['::1'], 'private_resolved_address'],
		['IPv4-mapped private IPv6', ['::ffff:10.0.0.1'], 'private_resolved_address'],
		['one private among public', [publicAddress, '10.0.0.5'], 'private_resolved_address'],
		['a malformed address', ['not-an-address'], 'private_resolved_address'],
		['no addresses', [], 'dns_resolution_failed'],
	] as const)(
		'refuses %s with zero fetch calls and no credential sent',
		async (_label, addresses, reason) => {
			// Arrange
			const outbound = countingLoopbackFetch();
			const guard = guardWith({
				fetch: outbound.fetch,
				resolveHostAddresses: resolvesTo(addresses),
			});

			// Act
			const result = await guard.dispatchMcpToolCall(await armedDispatch(`${pinnedOrigin}/mcp`));

			// Assert
			expect(result).toEqual({ outcome: 'refused', reason });
			expect(outbound.resolvedAddressesSeen).toHaveLength(0);
			expect(recorded).toEqual([]);
		},
	);

	it('refuses fail-closed when resolution throws', async () => {
		// Arrange
		const outbound = countingLoopbackFetch();
		const guard = guardWith({
			fetch: outbound.fetch,
			resolveHostAddresses: async () => await Promise.reject(new Error('SERVFAIL')),
		});

		// Act
		const result = await guard.dispatchMcpToolCall(await armedDispatch(`${pinnedOrigin}/mcp`));

		// Assert
		expect(result).toEqual({ outcome: 'refused', reason: 'dns_resolution_failed' });
		expect(outbound.resolvedAddressesSeen).toHaveLength(0);
	});

	it('reports timeout when the deadline aborts a hung resolution', async () => {
		// Arrange
		const outbound = countingLoopbackFetch();
		const deadline = new AbortController();
		const guard = guardWith({
			fetch: outbound.fetch,
			createDeadlineSignal: () => deadline.signal,
			resolveHostAddresses: async (_hostname, signal) =>
				await new Promise<readonly string[]>((_resolve, reject) => {
					signal.addEventListener('abort', () => {
						reject(new Error('resolution aborted'));
					});
					deadline.abort();
				}),
		});

		// Act
		const result = await guard.dispatchMcpToolCall(await armedDispatch(`${pinnedOrigin}/mcp`));

		// Assert
		expect(result).toEqual({ outcome: 'timeout', targetHost: pinnedHost });
		expect(outbound.resolvedAddressesSeen).toHaveLength(0);
	});

	it.each([['93.184.216.34'], ['1.1.1.1']])(
		'dispatches when the pinned host resolves only to public %s',
		async (address) => {
			// Arrange
			const outbound = countingLoopbackFetch();
			const guard = guardWith({
				fetch: outbound.fetch,
				resolveHostAddresses: resolvesTo([address]),
			});

			// Act
			const result = await guard.dispatchMcpToolCall(await armedDispatch(`${pinnedOrigin}/mcp`));

			// Assert
			expect(result.outcome).toBe('dispatched');
			expect(outbound.resolvedAddressesSeen).toEqual([[address]]);
			expect(recorded.map((request) => request.authorization)).toEqual([
				'Bearer linear-secret-token',
			]);
		},
	);
});

it.each(['hangs', 'rejects'])('blocks a redirect even when body cancellation %s', async (mode) => {
	let cancelled = false;
	const stream = new ReadableStream<Uint8Array>({
		cancel() {
			cancelled = true;
			return mode === 'hangs'
				? Promise.withResolvers<void>().promise
				: Promise.reject(new Error('cancel failed'));
		},
	});
	const guard = guardWith({ fetch: async () => new Response(stream, { status: 302 }) });
	const result = await guard.dispatchMcpToolCall(await armedDispatch(pinnedOrigin + '/redirect'));
	expect(cancelled).toBe(true);
	expect(result).toEqual({ outcome: 'blocked_redirect', targetHost: pinnedHost, status: 302 });
});
