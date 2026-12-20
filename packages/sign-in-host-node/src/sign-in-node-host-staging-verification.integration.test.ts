import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as sendHttpRequest } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';

import { epochMillisecondsSchema, session, user } from '@agent-collaboration/sign-in-core';
import { stagingVerificationOwnerSessionSchema } from '@agent-collaboration/sign-in-core/better-auth';
import { eq } from 'drizzle-orm';
import { afterAll, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { openNodeSignInDatabase } from '#sign-in-host-node/sign-in-database';
import {
	nodeSignInSettingsSchema,
	startNodeSignInHost,
	type NodeSignInHost,
} from '#sign-in-host-node/sign-in-node-host';
import { fixtureSecrets } from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';
import type { TrustedClientAddress } from '#sign-in-host-node/trusted-client-address';

vi.useFakeTimers({ toFake: ['Date'] });
const now = 2_208_988_800_000;
vi.setSystemTime(now);
afterAll(() => vi.useRealTimers());

const issuer = 'http://localhost:9000';
const ownerEmail = 'owner@example.invalid';
const stagingSecret = 'staging-verification-secret-'.repeat(2);
const entryPath = '/api/staging-verification/owner-session';
const tailnetIssuer = 'https://staging-mac.proof-tailnet.ts.net:8443';
const tailnetAuthority = new URL(tailnetIssuer).host;
const servePolicy = {
	kind: 'trusted-proxy',
	peers: ['127.0.0.1', '::1'],
	header: 'x-forwarded-for',
} satisfies TrustedClientAddress;
const serveHeaders = {
	host: tailnetAuthority,
	'x-forwarded-host': tailnetAuthority,
	'x-forwarded-proto': 'https',
	'x-forwarded-for': '100.64.0.9',
};

/** This suite's Node host settings: a loopback issuer, with the entry and secret as each case asks. */
function stagingHostSettings(props: {
	readonly stateDirectory: string;
	readonly centralSocketPath: string;
	readonly entry: 'enabled' | 'omitted';
	readonly secret?: string;
	readonly hostname?: string;
	/** Replaces the loopback issuer and selects deployed Turnstile. */
	readonly deployedIssuer?: string;
	/** Replaces this suite's loopback issuer, keeping local Turnstile. */
	readonly issuer?: string;
	readonly clientAddress?: TrustedClientAddress;
}): Record<string, unknown> {
	return {
		dbIdentity: '019f0000-0000-7000-8000-000000000001',
		keyWrapKekSlotA: fixtureSecrets.keyWrapKekSlotA,
		stateDirectory: props.stateDirectory,
		centralSocketPath: props.centralSocketPath,
		port: 0,
		...(props.hostname === undefined ? {} : { hostname: props.hostname }),
		...(props.clientAddress === undefined ? {} : { clientAddress: props.clientAddress }),
		configuration: {
			...(props.deployedIssuer === undefined
				? {
						issuer: props.issuer ?? issuer,
						turnstile: { kind: 'local', siteKey: 'fixture-site-key' },
					}
				: {
						issuer: props.deployedIssuer,
						turnstile: { kind: 'deployed', siteKey: 'fixture-site-key' },
					}),
			mode: 'private',
			ownerEmail,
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
			organizationIds: ['11111111-1111-7111-8111-111111111111'],
			ownerCliClientId: 'owner-cli-local',
			ownerCliRedirectUri: 'http://127.0.0.1/callback',
			...(props.entry === 'enabled' ? { stagingVerificationEntry: { kind: 'enabled' } } : {}),
		},
		secret: 'test-only-secret-'.repeat(3),
		...(props.secret === undefined ? {} : { stagingVerificationSecret: props.secret }),
		google: { clientId: 'google-test', clientSecret: 'google-secret' },
		github: { clientId: 'github-test', clientSecret: 'github-secret' },
	};
}

const silentOutput = (): Writable =>
	new Writable({
		write(_chunk, _encoding, callback): void {
			callback();
		},
	});

/** The real Node host, on a fresh state directory, in front of a central that answers 503. */
async function withHost(
	options: Omit<Parameters<typeof stagingHostSettings>[0], 'stateDirectory' | 'centralSocketPath'>,
	act: (host: NodeSignInHost, stateDirectory: string) => Promise<void>,
): Promise<void> {
	const stateDirectory = await mkdtemp(path.join(tmpdir(), '2026-11-sign-in-node-staging-'));
	await chmod(stateDirectory, 0o700);
	const centralSocketPath = path.join(stateDirectory, 'central.sock');
	const central = createServer((_request, response): void => {
		response.writeHead(503).end();
	});
	await new Promise<void>((resolveListen, rejectListen): void => {
		central.once('error', rejectListen);
		central.listen(centralSocketPath, resolveListen);
	});
	const started = await startNodeSignInHost({
		settings: stagingHostSettings({ stateDirectory, centralSocketPath, ...options }),
		clock: { now: () => epochMillisecondsSchema.parse(now) },
		output: silentOutput(),
	});
	if (started.kind !== 'started') throw new Error(`Host setup failed: ${started.reason}`);
	const initialized = await started.host.signingKeyAdmin.initializeEmptyStore({
		opId: '019f0000-0000-7000-8000-000000000003',
	});
	if (initialized.kind !== 'committed') throw new Error('Genesis failed');
	try {
		await act(started.host, stateDirectory);
	} finally {
		await started.host.close();
		await new Promise<void>((resolveClose): void => {
			central.close((): void => resolveClose());
			central.closeAllConnections();
		});
		await rm(stateDirectory, { recursive: true, force: true });
	}
}

/** The issuer's own host: what a client that dials the configured issuer sends as `Host`. */
const issuerHost = new URL(issuer).host;

/**
 * One request through the host's real TCP listener with exactly these header lines, naming the
 * issuer as its `Host` unless a case names another. Node's `fetch`
 * adds `Sec-Fetch-Mode: cors` to every request, which the entry refuses as a browser context, so a
 * staging caller (and this test) uses plain HTTP: `curl`, or `node:http` as here.
 */
function sendExactly(props: {
	readonly host: NodeSignInHost;
	readonly method: 'GET' | 'POST';
	readonly path: string;
	/** A list sends that header once per value, as separate lines. */
	readonly headers: Readonly<Record<string, string | readonly string[]>>;
	readonly body?: string;
}): Promise<Response> {
	return new Promise((resolveAnswer, rejectAnswer): void => {
		const outgoing = sendHttpRequest({
			host: props.host.address.hostname,
			port: Number(props.host.address.port),
			method: props.method,
			path: props.path,
			agent: false,
			headers: Object.fromEntries(
				Object.entries({ host: issuerHost, ...props.headers }).map(([name, value]) => [
					name,
					typeof value === 'string' ? value : [...value],
				]),
			),
		});
		outgoing.once('response', (answer): void => {
			const chunks: Buffer[] = [];
			answer.on('data', (chunk: Buffer): void => {
				chunks.push(chunk);
			});
			answer.once('end', (): void => {
				const headers = new Headers();
				for (const [name, value] of Object.entries(answer.headers))
					for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value])
						headers.append(name, item);
				resolveAnswer(
					new Response(Buffer.concat(chunks), { status: answer.statusCode ?? 0, headers }),
				);
			});
		});
		outgoing.once('error', rejectAnswer);
		outgoing.end(props.body);
	});
}

function postEntry(
	host: NodeSignInHost,
	authorization = `Bearer ${stagingSecret}`,
): Promise<Response> {
	return sendExactly({
		host,
		method: 'POST',
		path: entryPath,
		headers: { authorization, 'content-type': 'application/json' },
		body: '{}',
	});
}

/** The cookie pairs a browser would send back from a response's Set-Cookie lines. */
function cookieFrom(answer: Response): string {
	return answer.headers
		.getSetCookie()
		.map((line) => line.split(';')[0])
		.join('; ');
}

/** Reads this host's store directly, the way an operator inspects it, after the host has closed it. */
async function readStoredOwner(stateDirectory: string): Promise<{
	readonly people: readonly {
		readonly id: string;
		readonly emailVerified: boolean;
		readonly secondFactorSetAt: number | null;
	}[];
	readonly sessions: readonly {
		readonly id: string;
		readonly secondFactorAt: number | null;
		readonly secondFactorMethod: string | null;
	}[];
}> {
	const opened = await openNodeSignInDatabase({ stateDirectory });
	if (opened.kind !== 'available') throw new Error('Store did not reopen');
	try {
		const database = opened.database.openDatabase();
		const people = await database
			.select({
				id: user.id,
				emailVerified: user.emailVerified,
				secondFactorSetAt: user.secondFactorSetAt,
			})
			.from(user)
			.where(eq(user.email, ownerEmail));
		const sessions = await database
			.select({
				id: session.id,
				secondFactorAt: session.secondFactorAt,
				secondFactorMethod: session.secondFactorMethod,
			})
			.from(session);
		return { people, sessions };
	} finally {
		opened.database.close();
	}
}

it.each([
	['no staging secret', undefined],
	['a staging secret under 32 characters', 'a'.repeat(31)],
	['the auth secret as the staging secret', 'test-only-secret-'.repeat(3)],
])(
	'is not offered with %s: the generic 404, no person and no session',
	async (_case, secret): Promise<void> => {
		await withHost(
			{ entry: 'enabled', ...(secret === undefined ? {} : { secret }) },
			async (host, stateDirectory): Promise<void> => {
				// Act
				const answer = await postEntry(host, `Bearer ${secret ?? stagingSecret}`);

				// Assert
				expect(answer.status).toBe(404);
				expect(await answer.text()).toBe('{"error":"not-found"}');
				expect(answer.headers.getSetCookie()).toEqual([]);
				await host.close();
				expect(await readStoredOwner(stateDirectory)).toEqual({ people: [], sessions: [] });
			},
		);
	},
);

it('refuses to start a loopback staging issuer on a non-loopback bind', async (): Promise<void> => {
	// Arrange
	const stateDirectory = await mkdtemp(path.join(tmpdir(), '2026-11-sign-in-node-staging-bind-'));
	try {
		const settings = (hostname: string): Record<string, unknown> =>
			stagingHostSettings({
				stateDirectory,
				centralSocketPath: path.join(stateDirectory, 'central.sock'),
				entry: 'enabled',
				secret: stagingSecret,
				hostname,
			});

		// Act: the settings parse is the start's first step, before any database or listener.
		const started = await startNodeSignInHost({
			settings: settings('0.0.0.0'),
			output: silentOutput(),
		});

		// Assert
		expect(started).toEqual({ kind: 'unavailable', reason: 'invalid-configuration' });
		for (const hostname of ['127.0.0.1', '::1', 'localhost'])
			expect(nodeSignInSettingsSchema.safeParse(settings(hostname)).success).toBe(true);
		for (const hostname of ['0.0.0.0', '::', '192.0.2.10'])
			expect(nodeSignInSettingsSchema.safeParse(settings(hostname)).success).toBe(false);
	} finally {
		await rm(stateDirectory, { recursive: true, force: true });
	}
});

it('refuses to start the entry for an https loopback issuer: the Node listener speaks plain HTTP', (): void => {
	const settings = stagingHostSettings({
		stateDirectory: '/state',
		centralSocketPath: '/state/central.sock',
		entry: 'enabled',
		secret: stagingSecret,
		issuer: 'https://localhost:9000',
	});
	expect(nodeSignInSettingsSchema.safeParse(settings).error?.issues).toContainEqual(
		expect.objectContaining({ path: ['configuration', 'stagingVerificationEntry'] }),
	);
});

it('refuses to start the entry for a workers.dev issuer, which only a Cloudflare Worker serves', (): void => {
	// Arrange: a configuration the shared schema accepts on its own.
	const settings = stagingHostSettings({
		stateDirectory: '/state',
		centralSocketPath: '/state/central.sock',
		entry: 'enabled',
		secret: stagingSecret,
		deployedIssuer: 'https://staging-auth.agentswitchboard-staging.workers.dev',
	});

	// Act
	const parsed = nodeSignInSettingsSchema.safeParse(settings);

	// Assert
	expect(parsed.error?.issues).toContainEqual(
		expect.objectContaining({ path: ['configuration', 'stagingVerificationEntry'] }),
	);
	expect(
		nodeSignInSettingsSchema.safeParse({
			...settings,
			configuration: { ...Object(settings['configuration']), stagingVerificationEntry: undefined },
		}).success,
	).toBe(true);
});

it('requires a loopback bind and the Serve client-address policy for tailnet entry', (): void => {
	const settings = stagingHostSettings({
		stateDirectory: '/state',
		centralSocketPath: '/state/central.sock',
		entry: 'enabled',
		secret: stagingSecret,
		deployedIssuer: tailnetIssuer,
		clientAddress: servePolicy,
	});

	expect(nodeSignInSettingsSchema.safeParse(settings).success).toBe(true);
	expect(
		nodeSignInSettingsSchema.safeParse({ ...settings, hostname: '0.0.0.0' }).error?.issues,
	).toContainEqual(expect.objectContaining({ path: ['hostname'] }));
	for (const clientAddress of [
		{ kind: 'socket-peer' },
		{ ...servePolicy, header: 'x-real-ip' },
		{ ...servePolicy, peers: ['192.0.2.9'] },
	]) {
		expect(
			nodeSignInSettingsSchema.safeParse({ ...settings, clientAddress }).error?.issues,
		).toContainEqual(expect.objectContaining({ path: ['clientAddress'] }));
	}
});

const tailnetHostOptions = {
	entry: 'enabled',
	secret: stagingSecret,
	deployedIssuer: tailnetIssuer,
	clientAddress: servePolicy,
} as const;

it.each([
	[tailnetIssuer, '100.64.0.9'],
	['https://staging-mac.proof-tailnet.ts.net', 'fd7a:115c:a1e0::9'],
])(
	'issues a native owner session at %s through the real listener for Serve client %s',
	async (configuredIssuer, client): Promise<void> => {
		const authority = new URL(configuredIssuer).host;
		await withHost(
			{ ...tailnetHostOptions, deployedIssuer: configuredIssuer },
			async (host, stateDirectory): Promise<void> => {
				const answer = await sendExactly({
					host,
					method: 'POST',
					path: entryPath,
					headers: {
						...serveHeaders,
						host: authority,
						'x-forwarded-host': authority,
						'x-forwarded-for': client,
						authorization: `Bearer ${stagingSecret}`,
						'content-type': 'application/json',
					},
					body: '{}',
				});

				expect(answer.status).toBe(200);
				expect(answer.headers.getSetCookie()).toHaveLength(1);
				const issued = stagingVerificationOwnerSessionSchema.parse(await answer.json());
				await host.close();
				const stored = await readStoredOwner(stateDirectory);
				expect(stored.people).toEqual([
					{ id: issued.userId, emailVerified: true, secondFactorSetAt: null },
				]);
				expect(stored.sessions).toEqual([
					expect.objectContaining({ secondFactorAt: now, secondFactorMethod: 'app' }),
				]);
			},
		);
	},
);

function postRawTailnetEntry(
	host: NodeSignInHost,
	headerLines: readonly string[],
	target = entryPath,
): Promise<string> {
	return new Promise((resolveReply, rejectReply): void => {
		const socket = connect(Number(host.address.port), host.address.hostname);
		let reply = '';
		socket.setEncoding('utf8');
		socket.on('data', (chunk: string): void => {
			reply += chunk;
		});
		socket.once('error', rejectReply);
		socket.once('close', (): void => resolveReply(reply));
		// HTTP/1.0 lets a missing Host reach the route instead of Node's HTTP/1.1 parser guard.
		socket.end(
			[
				`POST ${target} HTTP/1.0`,
				...headerLines,
				`Authorization: Bearer ${stagingSecret}`,
				'Content-Type: application/json',
				'Content-Length: 2',
				'Connection: close',
				'',
				'{}',
			].join('\r\n'),
		);
	});
}

it('refuses absent, duplicated and conflicting Serve ingress evidence with zero session effects', async (): Promise<void> => {
	await withHost(tailnetHostOptions, async (host, stateDirectory): Promise<void> => {
		const hostLine = `Host: ${tailnetAuthority}`;
		const forwardedHost = `X-Forwarded-Host: ${tailnetAuthority}`;
		const proto = 'X-Forwarded-Proto: https';
		const client = 'X-Forwarded-For: 100.64.0.9';
		const validHeaders = [hostLine, forwardedHost, proto, client];
		const withoutOne = validHeaders.map((missing) =>
			validHeaders.filter((line) => line !== missing),
		);
		const repeated = validHeaders.map((line) => [...validHeaders, line]);

		const deniedHeaders = [
			...withoutOne,
			...repeated,
			[hostLine],
			['Host: auth.getagentswitchboard.com', forwardedHost, proto, client],
			['Host: staging-mac.proof-tailnet.ts.net', forwardedHost, proto, client],
			['Host: STAGING-mac.proof-tailnet.ts.net:8443', forwardedHost, proto, client],
			[hostLine, 'X-Forwarded-Host: staging-mac.proof-tailnet.ts.net', proto, client],
			[hostLine, `X-Forwarded-Host: ${tailnetAuthority}, ${tailnetAuthority}`, proto, client],
			[hostLine, forwardedHost, 'X-Forwarded-Proto: http', client],
			[hostLine, forwardedHost, 'X-Forwarded-Proto: https, https', client],
			[hostLine, forwardedHost, 'X-Forwarded-Proto: HTTPS', client],
			[hostLine, forwardedHost, proto, 'X-Forwarded-For: missing-address'],
			[hostLine, forwardedHost, proto, 'X-Forwarded-For: 100.64.0.9, 100.64.0.8'],
			[...validHeaders, 'Forwarded: host=auth.getagentswitchboard.com;proto=http'],
			[...validHeaders, 'Via: 1.1 unrelated-proxy.example.invalid'],
			[...validHeaders, 'X-Forwarded-Port: 443'],
		];
		const deniedReplies = await Promise.all(
			deniedHeaders.map((headers) => postRawTailnetEntry(host, headers)),
		);
		for (const [index, reply] of deniedReplies.entries()) {
			expect(reply.split('\r\n')[0], `ingress case ${index}`).toMatch(
				/^HTTP\/1\.[01] 404 Not Found$/u,
			);
			expect(reply).toContain('{"error":"not-found"}');
			expect(reply.toLowerCase()).not.toContain('set-cookie');
		}
		const queryReplies = await Promise.all(
			['?', '?extra=1'].map((query) =>
				postRawTailnetEntry(host, validHeaders, `${entryPath}${query}`),
			),
		);
		for (const reply of queryReplies) {
			expect(reply.split('\r\n')[0]).toMatch(/^HTTP\/1\.[01] 400 Bad Request$/u);
			expect(reply).toContain('{"error":"invalid-request"}');
			expect(reply.toLowerCase()).not.toContain('set-cookie');
		}
		await host.close();
		expect(await readStoredOwner(stateDirectory)).toEqual({ people: [], sessions: [] });
	});
});

// Forwarding the socket peer's own address matches the address fallback. Only peer membership
// then distinguishes this request from trusted Serve ingress.
it.each([serveHeaders['x-forwarded-for'], '127.0.0.1'])(
	'refuses Serve headers from an unlisted loopback socket peer forwarding %s',
	async (forwardedAddress): Promise<void> => {
		await withHost(
			{
				...tailnetHostOptions,
				hostname: '127.0.0.1',
				clientAddress: { ...servePolicy, peers: ['::1'] },
			},
			async (host, stateDirectory): Promise<void> => {
				const answer = await sendExactly({
					host,
					method: 'POST',
					path: entryPath,
					headers: {
						...serveHeaders,
						'x-forwarded-for': forwardedAddress,
						authorization: `Bearer ${stagingSecret}`,
						'content-type': 'application/json',
					},
					body: '{}',
				});
				expect(answer.status).toBe(404);
				expect(await answer.json()).toEqual({ error: 'not-found' });
				expect(answer.headers.has('set-cookie')).toBe(false);
				await host.close();
				expect(await readStoredOwner(stateDirectory)).toEqual({ people: [], sessions: [] });
			},
		);
	},
);

it.each([
	['a Host naming another domain', { host: 'auth.example.com' }],
	['a Host naming the issuer on another port', { host: 'localhost:9443' }],
	['X-Forwarded-Host', { 'x-forwarded-host': 'auth.example.com' }],
	['X-Forwarded-For', { 'x-forwarded-for': '203.0.113.7' }],
	['X-Forwarded-Proto', { 'x-forwarded-proto': 'https' }],
	['X-Forwarded-Port', { 'x-forwarded-port': '443' }],
	['Via', { via: '1.1 edge.example.com' }],
	['X-Real-IP', { 'x-real-ip': '203.0.113.7' }],
	['Forwarded', { forwarded: 'for=203.0.113.7;host=auth.example.com;proto=https' }],
] as const)(
	'answers the generic 404 to a request that did not come straight to loopback: %s',
	async (_case, extra): Promise<void> => {
		await withHost({ entry: 'enabled', secret: stagingSecret }, async (host, stateDirectory) => {
			// Act: an otherwise admitted request, with one proxy or ingress trace.
			const answer = await sendExactly({
				host,
				method: 'POST',
				path: entryPath,
				headers: {
					authorization: `Bearer ${stagingSecret}`,
					'content-type': 'application/json',
					...extra,
				},
				body: '{}',
			});
			const direct = await postEntry(host);

			// Assert: the unoffered answer and no session; the same request sent directly is admitted.
			expect(answer.status).toBe(404);
			expect(await answer.text()).toBe('{"error":"not-found"}');
			expect(answer.headers.getSetCookie()).toEqual([]);
			expect(direct.status).toBe(200);
			await host.close();
			expect((await readStoredOwner(stateDirectory)).sessions).toHaveLength(1);
		});
	},
);

it('answers the generic 404 to a request with two Host lines, sent as raw bytes', async (): Promise<void> => {
	await withHost({ entry: 'enabled', secret: stagingSecret }, async (host): Promise<void> => {
		// Act: Node's own client refuses to send two Host lines, so these bytes go out by hand.
		const reply = await new Promise<string>((resolveReply): void => {
			const socket = connect(Number(host.address.port), host.address.hostname);
			let received = '';
			socket.setEncoding('utf8');
			socket.on('data', (chunk: string): void => {
				received += chunk;
			});
			socket.on('error', (): void => undefined);
			socket.once('close', (): void => resolveReply(received));
			socket.end(
				[
					`POST ${entryPath} HTTP/1.1`,
					`Host: ${host.address.host}`,
					`Host: ${host.address.host}`,
					`Authorization: Bearer ${stagingSecret}`,
					'Content-Type: application/json',
					'Content-Length: 2',
					'Connection: close',
					'',
					'{}',
				].join('\r\n'),
			);
		});

		// Assert: the generic 404 (Node itself accepts the two lines), and never a session.
		expect(reply.split('\r\n')[0]).toBe('HTTP/1.1 404 Not Found');
		expect(reply).toContain('{"error":"not-found"}');
		expect(reply.toLowerCase()).not.toContain('set-cookie');
	});
});

it("answers the generic 404 when Host names the connection's own loopback address, not the issuer", async (): Promise<void> => {
	await withHost({ entry: 'enabled', secret: stagingSecret }, async (host): Promise<void> => {
		// Act: the address this connection reached, which is not the configured issuer's host.
		const answer = await sendExactly({
			host,
			method: 'POST',
			path: entryPath,
			headers: {
				host: host.address.host,
				authorization: `Bearer ${stagingSecret}`,
				'content-type': 'application/json',
			},
			body: '{}',
		});

		// Assert: never promoted to the issuer.
		expect(host.address.host).not.toBe(issuerHost);
		expect(answer.status).toBe(404);
		expect(await answer.text()).toBe('{"error":"not-found"}');
	});
});

it.each([
	['a scheme-relative target', `//localhost:9000${entryPath}`],
	['an absolute-form target', `http://localhost:9000${entryPath}`],
])(
	"refuses %s before any route, with the listener's own invalid-request answer",
	async (_case, target): Promise<void> => {
		await withHost({ entry: 'enabled', secret: stagingSecret }, async (host): Promise<void> => {
			// Act: raw bytes, so the target reaches the listener exactly as written.
			const reply = await new Promise<string>((resolveReply): void => {
				const socket = connect(Number(host.address.port), host.address.hostname);
				let received = '';
				socket.setEncoding('utf8');
				socket.on('data', (chunk: string): void => {
					received += chunk;
				});
				socket.on('error', (): void => undefined);
				socket.once('close', (): void => resolveReply(received));
				socket.end(
					[
						`POST ${target} HTTP/1.1`,
						'Host: untrusted.example.com',
						`Authorization: Bearer ${stagingSecret}`,
						'Content-Type: application/json',
						'X-Forwarded-Port: 443',
						'Content-Length: 2',
						'Connection: close',
						'',
						'{}',
					].join('\r\n'),
				);
			});

			// Assert: the listener's path guard refuses it as it refuses any such target.
			expect(reply.split('\r\n')[0]).toBe('HTTP/1.1 400 Bad Request');
			expect(reply).toContain('{"error":"invalid-request"}');
			expect(reply.toLowerCase()).not.toContain('set-cookie');
		});
	},
);

it('admits a request whose Host names the configured issuer, as a direct client sends it', async (): Promise<void> => {
	await withHost({ entry: 'enabled', secret: stagingSecret }, async (host): Promise<void> => {
		const answer = await sendExactly({
			host,
			method: 'POST',
			path: entryPath,
			headers: {
				host: 'localhost:9000',
				authorization: `Bearer ${stagingSecret}`,
				'content-type': 'application/json',
			},
			body: '{}',
		});
		expect(answer.status).toBe(200);
	});
});

it('refuses repeated Authorization or Content-Type lines, which Node would otherwise reduce to one', async (): Promise<void> => {
	await withHost({ entry: 'enabled', secret: stagingSecret }, async (host, stateDirectory) => {
		// Act: each header twice, both copies valid on their own.
		const twoCredentials = await sendExactly({
			host,
			method: 'POST',
			path: entryPath,
			headers: {
				authorization: [`Bearer ${stagingSecret}`, `Bearer ${stagingSecret}`],
				'content-type': 'application/json',
			},
			body: '{}',
		});
		const twoTypes = await sendExactly({
			host,
			method: 'POST',
			path: entryPath,
			headers: {
				authorization: `Bearer ${stagingSecret}`,
				'content-type': ['application/json', 'application/json'],
			},
			body: '{}',
		});

		// Assert: refused by the shared decision, and nothing was issued.
		expect(twoCredentials.status).toBe(401);
		expect(await twoCredentials.json()).toEqual({ error: 'credential-refused' });
		expect(twoTypes.status).toBe(415);
		expect(await twoTypes.json()).toEqual({ error: 'content-type-refused' });
		await host.close();
		expect(await readStoredOwner(stateDirectory)).toEqual({ people: [], sessions: [] });
	});
});

it('is not offered when the configuration omits it, even with the secret configured', async (): Promise<void> => {
	await withHost({ entry: 'omitted', secret: stagingSecret }, async (host): Promise<void> => {
		const answer = await postEntry(host);
		expect(answer.status).toBe(404);
		expect(await answer.text()).toBe('{"error":"not-found"}');
	});
});

it('issues the configured owner a real native session with a fresh app confirmation, idempotently', async (): Promise<void> => {
	await withHost({ entry: 'enabled', secret: stagingSecret }, async (host, stateDirectory) => {
		// Act: a refused secret, then two admitted calls.
		const refused = await postEntry(host, `Bearer ${'x'.repeat(stagingSecret.length)}`);
		const first = await postEntry(host);
		const second = await postEntry(host);

		// Assert: the refusal leaves nothing; each admitted call answers the same owner.
		expect(refused.status).toBe(401);
		expect(await refused.json()).toEqual({ error: 'credential-refused' });
		expect(first.status).toBe(200);
		expect(first.headers.get('cache-control')).toBe('no-store');
		expect(first.headers.get('x-content-type-options')).toBe('nosniff');
		const firstBody = stagingVerificationOwnerSessionSchema.parse(await first.json());
		const secondBody = stagingVerificationOwnerSessionSchema.parse(await second.json());
		expect(firstBody.organizationId).toBeNull();
		expect(secondBody.userId).toBe(firstBody.userId);
		const cookie = cookieFrom(first);
		expect(cookie).toMatch(/better-auth\.session_token=/u);
		expect(cookieFrom(second)).not.toBe(cookie);

		// The cookie is a live native session for the owner, read through the public session route.
		const current = await sendExactly({
			host,
			method: 'GET',
			path: '/api/auth/get-session',
			headers: { cookie },
		});
		expect(current.status).toBe(200);
		const read = z
			.object({
				user: z.object({ id: z.string(), email: z.string(), emailVerified: z.boolean() }),
				session: z.object({ token: z.string().optional() }),
			})
			.parse(await current.json());
		expect(read.user).toEqual({ id: firstBody.userId, email: ownerEmail, emailVerified: true });

		// Assert the stored facts: one verified owner, two sessions, each confirmed as 'app' now.
		await host.close();
		const stored = await readStoredOwner(stateDirectory);
		// The owner has no factor, so the entry never marks a first enrollment.
		expect(stored.people).toEqual([
			{ id: firstBody.userId, emailVerified: true, secondFactorSetAt: null },
		]);
		expect(stored.sessions).toHaveLength(2);
		for (const row of stored.sessions)
			expect(row).toMatchObject({ secondFactorAt: now, secondFactorMethod: 'app' });
	});
});

it('lets the issued session create the organization natively, then answers that organization', async (): Promise<void> => {
	await withHost({ entry: 'enabled', secret: stagingSecret }, async (host, stateDirectory) => {
		// Arrange
		const cookie = cookieFrom(await postEntry(host));

		// Act: native organization creation, which requires a second factor within 15 minutes.
		const created = await sendExactly({
			host,
			method: 'POST',
			path: '/api/auth/organization/create',
			headers: { cookie, origin: issuer, 'content-type': 'application/json' },
			body: JSON.stringify({ name: 'Staging Verification', slug: 'staging-verification' }),
		});
		const again = await postEntry(host);

		// Assert: the step-up passed; the owner's only membership is the next session's active one.
		expect(created.status).toBe(200);
		const organization = z.object({ id: z.uuidv7() }).parse(await created.json());
		expect(stagingVerificationOwnerSessionSchema.parse(await again.json()).organizationId).toBe(
			organization.id,
		);
		// The step-up passed on the session's confirmation alone: the owner is still never-enrolled.
		await host.close();
		expect((await readStoredOwner(stateDirectory)).people).toEqual([
			expect.objectContaining({ secondFactorSetAt: null }),
		]);
	});
});
