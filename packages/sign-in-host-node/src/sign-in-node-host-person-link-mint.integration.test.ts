import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as sendHttpRequest } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';

import { epochMillisecondsSchema } from '@agent-collaboration/sign-in-core';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { startNodeSignInHost, type NodeSignInHost } from '#sign-in-host-node/sign-in-node-host';

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(2_208_988_800_000);
afterAll(() => vi.useRealTimers());

const issuer = 'http://localhost:9000';
const organizationId = '11111111-1111-7111-8111-111111111111';
const webTokenPath = `/api/fleet/organizations/${organizationId}/ws/web-token`;

interface HostAnswer {
	readonly status: number;
	readonly body: string;
	readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

/** One request through the host's real TCP listener; a 101 fails the test. */
function sendThroughHost(props: {
	readonly address: URL;
	readonly method: string;
	readonly path: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body?: string;
}): Promise<HostAnswer> {
	return new Promise((resolveAnswer, rejectAnswer): void => {
		const outgoing = sendHttpRequest({
			host: props.address.hostname,
			port: Number(props.address.port),
			method: props.method,
			path: props.path,
			agent: false,
			headers: props.headers,
		});
		outgoing.once('upgrade', (): void => rejectAnswer(new Error('Expected a refusal, got 101')));
		outgoing.once('response', (answer): void => {
			let body = '';
			answer.setEncoding('utf8');
			answer.on('data', (chunk: string): void => {
				body += chunk;
			});
			answer.once('end', (): void =>
				resolveAnswer({ status: answer.statusCode ?? 0, body, headers: answer.headers }),
			);
		});
		outgoing.once('error', rejectAnswer);
		outgoing.end(props.body);
	});
}

/** Raw request bytes through the host's TCP listener, and everything it answers until it closes. */
function rawExchange(address: URL, parts: readonly string[]): Promise<string> {
	return new Promise<string>((resolveReply): void => {
		const socket = connect(Number(address.port), address.hostname);
		let received = '';
		socket.setEncoding('utf8');
		socket.on('data', (chunk: string): void => {
			received += chunk;
		});
		// A host that refuses mid-body may reset the socket; what it answered first is the result.
		socket.on('error', (): void => undefined);
		socket.once('close', (): void => resolveReply(received));
		for (const part of parts) socket.write(part);
	});
}

/** The head of a raw web mint POST with a session cookie, ending with `headers`. */
function webMintHead(headers: string): string {
	return `POST ${webTokenPath} HTTP/1.1\r\nHost: localhost:9000\r\nContent-Type: application/json\r\nCookie: better-auth.session_token=x\r\n${headers}\r\n`;
}

const websocketUpgrade = {
	connection: 'Upgrade',
	upgrade: 'websocket',
	'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
	'sec-websocket-version': '13',
} as const;

const machineLogin = {
	routerClientId: '33333333-3333-7333-8333-333333333333',
	machineAudience: 'https://central.example.invalid/machine',
	linkUrlTemplate: 'https://central.example.invalid/v1/organizations/{organization_id}/link',
} as const;

/** The real Node host in front of a central socket that counts every request reaching it. */
async function withHost(
	act: (host: NodeSignInHost, centralRequests: readonly string[]) => Promise<void>,
	machineLoginOffering: 'offered' | 'not-offered' = 'not-offered',
): Promise<void> {
	// Keep the absolute socket path short enough for a worktree-local TMPDIR on macOS.
	const stateDirectory = await mkdtemp(`${tmpdir()}${path.sep}`);
	await chmod(stateDirectory, 0o700);
	const centralSocketPath = path.join(stateDirectory, 'c');
	const centralRequests: string[] = [];
	const central = createServer((request, response): void => {
		centralRequests.push(request.url ?? '');
		response.writeHead(503).end();
	});
	central.on('upgrade', (request, socket): void => {
		centralRequests.push(`upgrade ${request.url ?? ''}`);
		socket.destroy();
	});
	await new Promise<void>((resolveListen, rejectListen): void => {
		central.once('error', rejectListen);
		central.listen(centralSocketPath, resolveListen);
	});
	const started = await startNodeSignInHost({
		settings: {
			stateDirectory,
			centralSocketPath,
			port: 0,
			configuration: {
				issuer,
				turnstile: { kind: 'local', siteKey: 'fixture-site-key' },
				mode: 'private',
				ownerEmail: 'owner@example.invalid',
				toolPortalOrigin: 'https://portal.invalid',
				managementAudience: 'https://portal.invalid/management',
				centralIdentityAudience: 'https://central.example.invalid/identity',
				centralAdminAudience: 'https://central.example.invalid/admin',
				centralWebLinkAudience: 'https://central.example.invalid/ws-web',
				centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
				centralWebSocketOrigin: 'wss://central.example.invalid',
				centralPublicOrigin: 'https://central.example.invalid',
				adminPageClientId: 'admin-page-local',
				ownerFleetCliClientId: 'owner-fleet-cli-local',
				organizationStatementLifetimeSeconds: 10_368_000,
				organizationIds: [organizationId],
				ownerCliClientId: 'owner-cli-local',
				ownerCliRedirectUri: 'http://127.0.0.1/callback',
				...(machineLoginOffering === 'offered' ? { machineLogin } : {}),
			},
			secret: 'test-only-secret-'.repeat(3),
			google: { clientId: 'google-test', clientSecret: 'google-secret' },
			github: { clientId: 'github-test', clientSecret: 'github-secret' },
		},
		clock: { now: () => epochMillisecondsSchema.parse(2_208_988_800_000) },
		output: new Writable({
			write(_chunk, _encoding, callback): void {
				callback();
			},
		}),
	});
	if (started.kind !== 'started') throw new Error(`Host setup failed: ${started.reason}`);
	try {
		await act(started.host, centralRequests);
	} finally {
		await started.host.close();
		await new Promise<void>((resolveClose): void => {
			central.close((): void => resolveClose());
			central.closeAllConnections();
		});
		await rm(stateDirectory, { recursive: true, force: true });
	}
}

describe('the real Node host serves no WebSocket and mints only through the guard', () => {
	it.each([
		`/api/fleet/organizations/${organizationId}/workspaces/22222222-2222-7222-8222-222222222222/mcp-token`,
		`/api/fleet/organizations/${organizationId}/mcp-connect-grant`,
	])('preserves the listener and route refusals for %s', async (mintPath) => {
		await withHost(async (host, centralRequests) => {
			const oversized = await sendThroughHost({
				address: host.address,
				path: mintPath,
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: issuer },
				body: ' '.repeat(1025),
			});
			const repeatedType = (method: string, extraHeader = ''): Promise<string> =>
				rawExchange(host.address, [
					`${method} ${mintPath} HTTP/1.1\r\nHost: localhost:9000\r\n${extraHeader}Content-Type: application/json\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
				]);
			const duplicate = await repeatedType('POST');
			const wrongMethod = await repeatedType('PUT');
			const upgrade = await repeatedType('POST', 'Upgrade: websocket\r\n');

			expect(oversized).toMatchObject({ status: 413, body: '{"error":"request-too-large"}' });
			expect(duplicate).toMatch(/^HTTP\/1\.1 415 /u);
			expect(duplicate).toContain('{"error":"content-type-refused"}');
			expect(wrongMethod).toMatch(/^HTTP\/1\.1 405 /u);
			expect(wrongMethod).toMatch(/^allow: POST\r?$/imu);
			expect(wrongMethod).toContain('{"error":"method-not-allowed"}');
			expect(upgrade).toMatch(/^HTTP\/1\.1 403 /u);
			expect(upgrade).toContain('{"error":"upgrade-refused"}');
			expect(centralRequests).toEqual([]);
		});
	});

	it('refuses a machine session mint at the listener and the route, before central', async () => {
		await withHost(async (host, centralRequests) => {
			const mintPath = `/api/fleet/organizations/${organizationId}/workspaces/22222222-2222-7222-8222-222222222222/mcp-session-token`;
			const body = JSON.stringify({
				centralSessionId: '44444444-4444-7444-8444-444444444444',
				routerRunId: '55555555-5555-7555-8555-555555555555',
			});
			const send = (method: string, headers: string): Promise<string> =>
				rawExchange(host.address, [
					`${method} ${mintPath} HTTP/1.1\r\nHost: localhost:9000\r\n${headers}Content-Length: ${String(body.length)}\r\nConnection: close\r\n\r\n${body}`,
				]);
			const json = 'Content-Type: application/json\r\n';
			const bearer = 'Authorization: Bearer not-a-machine-token\r\n';
			const refusals = [
				{ status: 401, error: 'machine-token-invalid', head: `${bearer}${bearer}${json}` },
				{ status: 401, error: 'machine-token-invalid', head: json },
				{ status: 415, error: 'content-type-refused', head: `${bearer}${json}${json}` },
				{ status: 403, error: 'upgrade-refused', head: `${bearer}${json}Upgrade: websocket\r\n` },
			];
			const replies = await Promise.all(
				refusals.map(async (refusal) => ({ ...refusal, reply: await send('POST', refusal.head) })),
			);
			for (const { status, error, head, reply } of replies) {
				expect(reply.split(' ')[1], head).toBe(String(status));
				expect(reply).toContain(JSON.stringify({ error }));
				expect(reply.toLowerCase()).toContain('cache-control: no-store');
				expect(reply.toLowerCase()).toContain('x-content-type-options: nosniff');
			}
			const wrongMethod = await send('PUT', `${bearer}${json}`);
			expect(wrongMethod).toMatch(/^HTTP\/1\.1 405 /u);
			expect(wrongMethod).toMatch(/^allow: POST\r?$/imu);
			const chunked = await rawExchange(host.address, [
				`POST ${mintPath} HTTP/1.1\r\nHost: localhost:9000\r\n${bearer}${json}Transfer-Encoding: chunked\r\n\r\n`,
				`800\r\n${' '.repeat(2048)}\r\n`,
			]);
			expect(chunked).toMatch(/^HTTP\/1\.1 413 /u);
			expect(chunked).toContain('{"error":"request-too-large"}');
			expect(centralRequests).toEqual([]);
		}, 'offered');
	});

	it('does not offer the machine session mint without machine login', async () => {
		await withHost(async (host, centralRequests) => {
			const answer = await sendThroughHost({
				address: host.address,
				method: 'POST',
				path: `/api/fleet/organizations/${organizationId}/workspaces/22222222-2222-7222-8222-222222222222/mcp-session-token`,
				headers: { 'content-type': 'application/json', authorization: 'Bearer any' },
				body: '{}',
			});
			expect(answer).toMatchObject({ status: 404, body: '{"error":"not-found"}' });
			expect(answer.headers['cache-control']).toBe('no-store');
			expect(answer.headers['x-content-type-options']).toBe('nosniff');
			expect(centralRequests).toEqual([]);
		});
	});

	it('answers every upgrade with plain HTTP, and central sees none of them', async (): Promise<void> => {
		await withHost(async (host, centralRequests): Promise<void> => {
			// Act: the retired person link, the retired machine link via sign-in, and a mint path.
			const personLink = await sendThroughHost({
				address: host.address,
				method: 'GET',
				path: `/api/fleet/person-link/${organizationId}`,
				headers: { ...websocketUpgrade, cookie: 'better-auth.session_token=x', origin: issuer },
			});
			const machineLink = await sendThroughHost({
				address: host.address,
				method: 'GET',
				path: `/api/fleet/link/${organizationId}`,
				headers: { ...websocketUpgrade, authorization: 'Bearer machine-token' },
			});
			const mintUpgrade = await sendThroughHost({
				address: host.address,
				method: 'GET',
				path: webTokenPath,
				headers: { ...websocketUpgrade, cookie: 'better-auth.session_token=x', origin: issuer },
			});

			// Assert: unoffered routes are 404; the mint refuses a GET; nothing reached central.
			expect(personLink).toMatchObject({ status: 404, body: '{"error":"not-found"}' });
			expect(machineLink).toMatchObject({ status: 404, body: '{"error":"not-found"}' });
			expect(mintUpgrade).toMatchObject({ status: 405, body: '{"error":"method-not-allowed"}' });
			expect(mintUpgrade.headers['allow']).toBe('POST');
			expect(centralRequests).toEqual([]);
		});
	});

	it('refuses web mints the shared decision refuses, before any guard call to central', async (): Promise<void> => {
		await withHost(async (host, centralRequests): Promise<void> => {
			const json = { 'content-type': 'application/json' };
			// Act: a session that does not exist, no cookie, another Origin, and a POST that asks to upgrade.
			const unknownSession = await sendThroughHost({
				address: host.address,
				method: 'POST',
				path: webTokenPath,
				headers: { ...json, cookie: 'better-auth.session_token=not-a-session', origin: issuer },
				body: '{}',
			});
			const noCookie = await sendThroughHost({
				address: host.address,
				method: 'POST',
				path: webTokenPath,
				headers: { ...json, origin: issuer },
				body: '{}',
			});
			const otherOrigin = await sendThroughHost({
				address: host.address,
				method: 'POST',
				path: webTokenPath,
				headers: { ...json, cookie: 'better-auth.session_token=x', origin: 'https://evil.example' },
				body: '{}',
			});
			const upgradePost = await sendThroughHost({
				address: host.address,
				method: 'POST',
				path: webTokenPath,
				headers: {
					...json,
					upgrade: 'websocket',
					cookie: 'better-auth.session_token=x',
					origin: issuer,
				},
				body: '{}',
			});

			// Assert: each refusal is the decision's own, private to its caller; central saw nothing.
			expect(unknownSession).toMatchObject({ status: 401, body: '{"error":"session-required"}' });
			expect(noCookie).toMatchObject({ status: 401, body: '{"error":"credential-missing"}' });
			expect(otherOrigin).toMatchObject({ status: 403, body: '{"error":"origin-refused"}' });
			expect(upgradePost).toMatchObject({ status: 403, body: '{"error":"upgrade-refused"}' });
			for (const answer of [unknownSession, noCookie, otherOrigin, upgradePost]) {
				expect(answer.headers['cache-control']).toBe('no-store');
				expect(answer.headers['x-content-type-options']).toBe('nosniff');
				expect(
					Object.keys(answer.headers).filter((name) => name.startsWith('access-control-')),
				).toEqual([]);
			}
			expect(centralRequests).toEqual([]);
		});
	});

	it('refuses huge mint bodies 413 at the listener, from any Origin, before admission, the decision or central', async (): Promise<void> => {
		await withHost(async (host, centralRequests): Promise<void> => {
			// Act: a declared 10 MB body from another Origin, and a chunked body that never ends.
			const declared = await rawExchange(host.address, [
				webMintHead('Origin: https://evil.example\r\nContent-Length: 10000000\r\n'),
			]);
			const chunked = await rawExchange(host.address, [
				webMintHead(`Origin: ${issuer}\r\nTransfer-Encoding: chunked\r\n`),
				`800\r\n${'{'.repeat(2048)}\r\n`,
			]);

			// Assert: the listener's own 413, private to its caller; central saw nothing.
			for (const reply of [declared, chunked]) {
				expect(reply.startsWith('HTTP/1.1 413 Payload Too Large\r\n')).toBe(true);
				expect(reply.toLowerCase()).toContain('cache-control: no-store');
				expect(reply.toLowerCase()).toContain('x-content-type-options: nosniff');
			}
			expect(centralRequests).toEqual([]);
		});
	});
});
