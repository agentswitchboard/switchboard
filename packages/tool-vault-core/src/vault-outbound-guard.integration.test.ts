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
	vaultOutboundDefaultTimeoutMs,
	vaultOutboundMaxResponseBytes,
	type OutboundFetch,
} from '#tool-vault-core/vault-outbound-guard';

interface RecordedRequest {
	readonly path: string;
	readonly authorization: string | undefined;
	readonly protocolVersion: string | undefined;
	readonly body: string;
}

const pinnedOrigin = 'https://upstream.example.test';
const pinnedHost = 'upstream.example.test';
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
			response.write(Buffer.alloc(vaultOutboundMaxResponseBytes, 0x61));
			response.end(Buffer.from('b'));
			return;
		case '/exact-limit':
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(Buffer.alloc(vaultOutboundMaxResponseBytes, 0x61));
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

/** Real fetch to the loopback listener, standing in for DNS resolution of the pinned host. */
const loopbackFetch: OutboundFetch = async (url, init) =>
	await fetch(url.replace(pinnedOrigin, localOrigin), {
		method: init.method,
		headers: { ...init.headers },
		body: init.body,
		redirect: init.redirect,
		signal: init.signal,
	});

function intentFor(connectorUrl: string, title = 'Bug'): CanonicalIntent {
	return {
		workspaceId: 'ws-1',
		attachmentId: 'att-1',
		accountId: 'acc-1',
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
): Promise<Parameters<ReturnType<typeof createVaultOutboundGuard>['dispatchMcpToolCall']>[0]> {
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

describe('vault outbound guard over real HTTP', () => {
	it('dispatches the exact canonical tools/call with the credential to a pinned HTTPS host', async () => {
		// Arrange
		const guard = createVaultOutboundGuard({ fetch: loopbackFetch });

		// Act
		const result = await guard.dispatchMcpToolCall(await armedDispatch(`${pinnedOrigin}/mcp`));

		// Assert
		expect(result.outcome).toBe('dispatched');
		expect(result.outcome === 'dispatched' && decodeUtf8(result.body)).toContain('"created"');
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
		const guard = createVaultOutboundGuard({ fetch: loopbackFetch });

		// Act
		const result = await guard.dispatchMcpToolCall(await armedDispatch(`${pinnedOrigin}/redirect`));

		// Assert
		expect(result).toEqual({ outcome: 'blocked_redirect', targetHost: pinnedHost, status: 302 });
		expect(recorded.map((request) => request.path)).toEqual(['/redirect']);
	});

	it('refuses an armed payload whose canonical intent differs by one byte, before any request', async () => {
		// Arrange
		const guard = createVaultOutboundGuard({ fetch: loopbackFetch });
		const dispatch = await armedDispatch(`${pinnedOrigin}/mcp`);

		// Act
		const result = await guard.dispatchMcpToolCall({
			...dispatch,
			intent: intentFor(`${pinnedOrigin}/mcp`, 'Bum'),
		});

		// Assert
		expect(result).toEqual({ outcome: 'refused', reason: 'intent_digest_mismatch' });
		expect(recorded).toEqual([]);
	});

	it.each([
		['plain HTTP', 'http://upstream.example.test/mcp', [pinnedHost], 'blocked_scheme'],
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
			const guard = createVaultOutboundGuard({ fetch: loopbackFetch });

			// Act
			const result = await guard.dispatchMcpToolCall(await armedDispatch(url, allowedHosts));

			// Assert
			expect(result).toEqual({ outcome: 'refused', reason });
			expect(recorded).toEqual([]);
		},
	);

	it('rejects a response body one byte over 256 KB and accepts one at exactly 256 KB', async () => {
		// Arrange
		const guard = createVaultOutboundGuard({ fetch: loopbackFetch });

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
		expect(exact.outcome === 'dispatched' && exact.body.byteLength).toBe(
			vaultOutboundMaxResponseBytes,
		);
	});

	it('aborts a hung upstream at its deadline (45s by default) and reports timeout', async () => {
		// Arrange
		const deadline = new AbortController();
		const requestedTimeouts: number[] = [];
		const heldRequestArrived = new Promise<void>((resolve) => {
			announceHeldRequest = resolve;
		});
		const guard = createVaultOutboundGuard({
			fetch: loopbackFetch,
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
		expect(requestedTimeouts).toEqual([vaultOutboundDefaultTimeoutMs]);
		expect(vaultOutboundDefaultTimeoutMs).toBeLessThan(60_000);
		expect(result).toEqual({ outcome: 'timeout', targetHost: pinnedHost });
	});
});
