import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
	signInSchema,
	session,
	member,
	user,
	personLinkCalls,
} from '@agent-collaboration/sign-in-core';
import { getCookies } from 'better-auth/cookies';
import { makeSignature } from 'better-auth/crypto';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
	Miniflare,
	Response as WorkerResponse,
	type WorkerOptions,
	type MiniflareOptions,
} from 'miniflare';
import { z } from 'zod';

import { createControlledCentralProvisioning } from '#sign-in-test-support/test-fixtures/controlled-central-provisioning';
import {
	controlledSignInClock,
	controlledWorkerDateScript,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { textBindings } from '#sign-in-test-support/test-fixtures/local-auth-configuration';
import {
	relayUpgrade,
	receivedUpgradeHead,
} from '#sign-in-test-support/test-fixtures/person-link-upgrade-relay';
import {
	bundleProductionWorker,
	bundleProofApplication,
} from '#sign-in-test-support/test-fixtures/proof-bundle-artifacts';
import { loadProofRateLimitBindings } from '#sign-in-test-support/test-fixtures/proof-rate-limit-bindings';
import {
	signingBindings,
	recoveryCaller,
	initializeWorkerKeys,
} from '#sign-in-test-support/test-fixtures/signing-key-fixture';
import { createSplitOriginCertificate } from '#sign-in-test-support/test-fixtures/split-origin-certificate';
import { splitOriginRouterSource } from '#sign-in-test-support/test-fixtures/split-origin-router';
import { createSplitOriginTlsClient } from '#sign-in-test-support/test-fixtures/split-origin-tls-client';
import { startStandInCentralApprovals } from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

const sid = '019f0000-0000-7000-8000-00000000d240';
const sub = '019f0000-0000-7000-8000-00000000d241';
const authSecret = 'synthetic-split-origin-auth-secret-'.repeat(2);
const clientSecret = 'synthetic-split-origin-client-secret-'.repeat(2);
const oldKey = { keyId: 'old', key: Buffer.alloc(32, 1).toString('base64url') };
const newKey = { keyId: 'new', key: Buffer.alloc(32, 2).toString('base64url') };

function workerManifest(contents: string): NonNullable<WorkerOptions['config']['manifest']> {
	return { mainModule: 'worker.mjs', modules: { 'worker.mjs': { type: 'esm', contents } } };
}

/** Real workerd/D1 and production host bytes. Central peers replace remote Central authority, not auth. */
export async function startSplitOriginAppRuntime(props: {
	readonly sessionAge: 'fresh' | 'day-old';
}): Promise<{
	readonly now: () => number;
	readonly clientSecret: string;
	readonly appOrigin: string;
	readonly authOrigin: string;
	readonly centralOrigin: string;
	readonly cookie: { readonly name: string; readonly value: string };
	readonly otherSession: { readonly cookie: string; readonly sid: string };
	readonly certificate: string;
	readonly spkiSha256: string;
	readonly organizationId: string;
	readonly sid: string;
	readonly sub: string;
	readonly central: Awaited<ReturnType<typeof startStandInCentralApprovals>>;
	readonly mutations: readonly {
		readonly path: string;
		readonly origin: string | undefined;
		readonly site: string | undefined;
		readonly cookiePresent: boolean;
		readonly status: number;
	}[];
	readonly composeCalls: () => number;
	readonly waitForCreates: (count: number) => Promise<void>;
	readonly dispatch: (url: string, init?: RequestInit) => Promise<Response>;
	readonly httpsRequest: ReturnType<typeof createSplitOriginTlsClient>;
	readonly rotateKeys: () => Promise<void>;
	readonly staleFactor: () => Promise<void>;
	readonly confirmFactor: (method: 'app' | 'passkey') => Promise<void>;
	readonly demote: (role: 'owner' | 'member') => Promise<void>;
	readonly revoke: (appCookie: string) => Promise<Response>;
	readonly currentKeys: () => readonly { readonly keyId: string; readonly key: string }[];
	readonly close: () => Promise<void>;
}> {
	const root = fileURLToPath(new URL('../../../../', import.meta.url));
	const directory = await mkdtemp(path.join(tmpdir(), 'split-origin-app-proof-'));
	const clock = controlledSignInClock;
	const tls = createSplitOriginCertificate();
	let challengedCreate = false;
	let createCount = 0;
	const createWaiters: { readonly count: number; readonly resolve: () => void }[] = [];
	const readReplies = {
		readOrganizationChangeRecords: personLinkCalls.readOrganizationChangeRecords.answer.parse({
			result: 'records',
			records: [],
			next: null,
		}),
		listOrganizationWorkspaces: personLinkCalls.listOrganizationWorkspaces.answer.parse({
			workspaces: [],
			next: null,
		}),
		listWorkspaceThreads: personLinkCalls.listWorkspaceThreads.answer.parse({
			threads: [],
			next: null,
		}),
		fetchPersonInbox: personLinkCalls.fetchPersonInbox.answer.parse({ items: [], next: null }),
	};
	const signing = personLinkCalls.organizationTicketSigningKeys;
	let stagedAtMs: number | null = null;
	const central = await startStandInCentralApprovals({
		views: [],
		endedAt: new Date(clock.now()).toISOString(),
		onCall: ({ call, body }) => {
			if (call === 'organizationTicketSigningKeys') {
				const request = signing.body.parse(body);
				const nowMs = clock.now();
				if (request.operation === 'stage' && stagedAtMs === null) stagedAtMs = nowMs;
				else if (request.operation !== 'list') throw new Error('Unexpected signing-key mutation');
				const key =
					stagedAtMs === null
						? null
						: {
								kid: '019f0000-0000-7000-8000-0000000000aa',
								algorithm: 'ML-DSA-65',
								lifecycle: 'staged',
								lifecycleGeneration: 0,
								stagedAtMs,
								earliestActivateAtMs: stagedAtMs + 600000,
								activatedAtMs: null,
								gracedAtMs: null,
								lastIssuedExpiresAtMs: null,
								earliestRetireAtMs: null,
								retiredAtMs: null,
								revokedAtMs: null,
							};
				return {
					kind: 'handled',
					body: signing.answer.parse(
						request.operation === 'list'
							? {
									result: 'listed',
									nowMs,
									stageIntervalMs: 600000,
									retireSkewMs: 0,
									keys: key ? [key] : [],
								}
							: { result: 'staged', key },
					),
				};
			}
			if (
				call === 'readOrganizationChangeRecords' ||
				call === 'listOrganizationWorkspaces' ||
				call === 'listWorkspaceThreads' ||
				call === 'fetchPersonInbox'
			)
				return { kind: 'handled', body: readReplies[call] };
			if (call === 'createOrganizationWorkspace') {
				createCount += 1;
				for (const waiter of createWaiters.filter((waiter) => createCount >= waiter.count))
					waiter.resolve();
				const request = z.object({ operationId: z.string(), name: z.string() }).parse(body);
				if (!challengedCreate) {
					challengedCreate = true;
					return {
						kind: 'handled',
						body: {
							result: 'refused',
							reason: { kind: 'secondFactorRequired', withinSeconds: 300 },
						},
					};
				}
				return {
					kind: 'handled',
					body: {
						result: 'created',
						workspace: {
							workspaceId: request.operationId,
							name: request.name,
							description: '',
							state: 'active',
						},
					},
				};
			}
			return { kind: 'fallthrough' };
		},
	});
	const centralPeer = createControlledCentralProvisioning();
	centralPeer.replyWith('provisioned');
	let miniflare: Miniflare | undefined;
	let composeCalls = 0;
	const mutations: {
		path: string;
		origin: string | undefined;
		site: string | undefined;
		cookiePresent: boolean;
		status: number;
	}[] = [];
	const upgrades = new Set<Duplex>();
	const server = createServer(
		{ key: tls.privateKey, cert: tls.certificate },
		(incoming, outgoing) => {
			void (async (): Promise<void> => {
				const runtime = miniflare;
				if (runtime === undefined) {
					outgoing.writeHead(503).end();
					return;
				}
				const host = incoming.headers.host;
				if (host === undefined) {
					outgoing.writeHead(400).end();
					return;
				}
				const url = new URL(incoming.url ?? '/', 'https://' + host);
				const body: Buffer[] = [];
				await new Promise<void>((resolve, reject) => {
					incoming.on('data', (chunk: Buffer) => body.push(chunk));
					incoming.once('end', resolve);
					incoming.once('error', reject);
				});
				const headers = Object.fromEntries(
					Object.entries(incoming.headers).flatMap(([name, value]) =>
						value === undefined ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]],
					),
				);
				headers['cf-connecting-ip'] = '192.0.2.41';
				if (headers['sec-fetch-mode'] !== undefined)
					headers['MF-Sec-Fetch-Mode'] = headers['sec-fetch-mode'];
				const result = await runtime.dispatchFetch(url.href, {
					redirect: 'manual',
					method: incoming.method ?? 'GET',
					headers,
					...(['GET', 'HEAD'].includes(incoming.method ?? 'GET')
						? {}
						: { body: Buffer.concat(body) }),
				});
				if (url.hostname === 'app.switchboard.test' && incoming.method === 'POST')
					mutations.push({
						path: url.pathname,
						origin:
							typeof incoming.headers.origin === 'string' ? incoming.headers.origin : undefined,
						site:
							typeof incoming.headers['sec-fetch-site'] === 'string'
								? incoming.headers['sec-fetch-site']
								: undefined,
						cookiePresent: (incoming.headers.cookie ?? '').includes('__Host-sb_app_session='),
						status: result.status,
					});
				outgoing.writeHead(result.status, {
					...Object.fromEntries(result.headers),
					'set-cookie': result.headers.getSetCookie(),
				});
				outgoing.end(Buffer.from(await result.arrayBuffer()));
			})().catch(() => {
				if (!outgoing.headersSent) outgoing.writeHead(503);
				outgoing.end();
			});
		},
	);
	server.on('upgrade', (incoming, client, head) => {
		if (!incoming.headers.host?.startsWith('central.switchboard.test:')) {
			client.destroy();
			return;
		}
		relayUpgrade({
			target: {
				kind: 'origin',
				origin: new URL(central.webSocketOrigin.replace(/^ws:/u, 'http:')),
			},
			requestHead: receivedUpgradeHead(incoming),
			client,
			head,
			open: upgrades,
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	const address = server.address();
	if (address === null || typeof address === 'string')
		throw new Error('Missing TLS fixture address');
	const appOrigin = `https://app.switchboard.test:${String(address.port)}`;
	const authOrigin = `https://auth.switchboard.test:${String(address.port)}`;
	const centralOrigin = `wss://central.switchboard.test:${String(address.port)}`;
	const cookieName = getCookies({ baseURL: authOrigin }).sessionToken.name;
	const cookieValue = encodeURIComponent(
		`split-origin-owner-session.${await makeSignature('split-origin-owner-session', authSecret)}`,
	);
	let keys = [oldKey];
	const [authBundle, appBundle, rateLimits] = await Promise.all([
		bundleProductionWorker(root, 'auth'),
		bundleProofApplication(root, 'packages/app-host-cloudflare/dist/index.js'),
		loadProofRateLimitBindings(root),
	]).catch(async (error: unknown) => {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await central.close();
		await rm(directory, { recursive: true, force: true });
		throw error;
	});
	const configuration = {
		issuer: authOrigin,
		appOrigin,
		mode: 'private',
		ownerEmail: 'owner@example.invalid',
		toolPortalOrigin: 'https://portal.example.invalid',
		managementAudience: 'https://portal.example.invalid/management',
		centralIdentityAudience: 'https://central.example.invalid/identity',
		centralAdminAudience: 'https://central.example.invalid/admin',
		centralWebLinkAudience: 'central-ws-web',
		centralCliLinkAudience: 'central-ws-cli',
		centralWebSocketOrigin: centralOrigin,
		centralPublicOrigin: 'https://central.example.invalid',
		adminPageClientId: 'fixture-admin-page',
		ownerFleetCliClientId: 'fixture-fleet-cli',
		ownerCliClientId: 'fixture-owner-cli',
		ownerCliRedirectUri: 'http://127.0.0.1/callback',
		organizationStatementLifetimeSeconds: 10_368_000,
		organizationIds: ['019f0000-0000-7000-8000-00000000d242'],
		turnstile: { kind: 'deployed', siteKey: '1x00000000000000000000AA' },
		firstPartyWebClients: [
			{
				clientId: 'app-web',
				origin: appOrigin,
				audience: appOrigin,
				callbackPath: '/auth/callback',
				postLogoutRedirectPath: '/signed-out',
				tokenEndpointAuthMethod: 'client_secret_basic',
				allowedAcrValues: ['urn:switchboard:2fa:any', 'urn:switchboard:2fa:passkey'],
			},
		],
	};
	function options(): MiniflareOptions {
		return {
			resourcePersistencePath: directory,
			telemetry: { enabled: false },
			logRequests: false,
			workers: [
				{
					config: {
						name: 'split-origin-router',
						manifest: workerManifest(splitOriginRouterSource),
						compatibilityDate: '2026-08-15',
						env: {
							APP: { type: 'worker', worker: 'app-worker' },
							AUTH: { type: 'worker', worker: 'auth-worker' },
						},
					},
				},
				{
					config: {
						name: 'auth-worker',
						manifest: workerManifest(controlledWorkerDateScript() + '\n' + authBundle),
						compatibilityDate: '2026-08-15',
						compatibilityFlags: ['nodejs_compat', 'webcrypto_modern_algorithms'],
						env: {
							DB: { type: 'd1', id: '00000000-0000-4000-8000-000000000005' },
							...rateLimits,
							CENTRAL: {
								type: 'fetcher',
								handler: async (request) => {
									const response = await centralPeer.fetch(
										new Request(request.url, {
											method: request.method,
											headers: Object.fromEntries(request.headers),
											...(['GET', 'HEAD'].includes(request.method)
												? {}
												: { body: await request.arrayBuffer() }),
										}),
									);
									return new WorkerResponse(await response.arrayBuffer(), {
										status: response.status,
										headers: Object.fromEntries(response.headers),
									});
								},
							},
							...textBindings({
								...signingBindings,
								SIGN_IN_CONFIGURATION: JSON.stringify(configuration),
								AUTH_SECRET: authSecret,
								AUTH_END_SESSION_SIGNING_KEY: 'synthetic-end-session-key-'.repeat(3),
								FIRST_PARTY_WEB_CLIENT_SECRETS: JSON.stringify({ 'app-web': clientSecret }),
								TURNSTILE_SECRET_KEY: 'synthetic-turnstile-secret',
								GOOGLE_CLIENT_ID: 'fixture',
								GOOGLE_CLIENT_SECRET: 'fixture-secret',
								GITHUB_CLIENT_ID: 'fixture',
								GITHUB_CLIENT_SECRET: 'fixture-secret',
							}),
						},
					},
					dev: {
						outboundService: {
							type: 'fetcher',
							handler: async () => new WorkerResponse(null, { status: 503 }),
						},
					},
				},
				recoveryCaller('auth-worker'),
				{
					config: {
						name: 'app-worker',
						manifest: workerManifest(controlledWorkerDateScript() + '\n' + appBundle),
						compatibilityDate: '2026-08-15',
						compatibilityFlags: ['nodejs_compat', 'webcrypto_modern_algorithms'],
						env: {
							AUTH_HTTP: { type: 'worker', worker: 'auth-worker' },
							AUTH_BFF: { type: 'worker', worker: 'auth-worker', exportName: 'AuthBff' },
							AUTH_JWKS: { type: 'worker', worker: 'auth-worker', exportName: 'SignInJwks' },
							COMPOSER_PROXY: {
								type: 'fetcher',
								handler: async () => {
									composeCalls += 1;
									return new WorkerResponse('{"kind":"done"}\n', {
										headers: { 'content-type': 'application/x-ndjson' },
									});
								},
							},
							COMPOSER_REQUESTS: {
								type: 'rate-limit',
								namespace: '4001',
								simple: { limit: 20, period: 60 },
							},
							...textBindings({
								APP_CONFIGURATION: JSON.stringify({
									appOrigin,
									authOrigin,
									clientId: 'app-web',
									postLogoutRedirectPath: '/signed-out',
									centralWebSocketOrigin: centralOrigin,
								}),
								APP_SESSION_KEYS: JSON.stringify(keys),
								APP_OAUTH_CLIENT_SECRET: clientSecret,
							}),
						},
					},
				},
			],
		};
	}
	let closed = false;
	async function close(): Promise<void> {
		if (closed) return;
		closed = true;
		for (const socket of upgrades) socket.destroy();
		upgrades.clear();
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await central.close();
		await miniflare?.dispose();
		await rm(directory, { recursive: true, force: true });
	}
	try {
		const runtime = new Miniflare(options());
		miniflare = runtime;
		await runtime.ready;
		const binding = await runtime.getD1Database('DB', 'auth-worker');
		const migrationDirectory = path.join(root, 'packages/sign-in-core/drizzle');
		for (const filename of (await readdir(migrationDirectory))
			.filter((name) => name.endsWith('.sql'))
			.sort()) {
			const sql = await readFile(path.join(migrationDirectory, filename), 'utf8');
			for (const statement of sql
				.split('--> statement-breakpoint')
				.map((value) => value.trim())
				.filter(Boolean))
				await binding.prepare(statement).run();
		}
		await initializeWorkerKeys(runtime);
		let database = drizzle(binding, { schema: signInSchema });
		const now = clock.now();
		await database.insert(user).values({
			id: sub,
			name: 'Fixture owner',
			email: 'owner@example.invalid',
			emailVerified: true,
			twoFactorEnabled: true,
			secondFactorSetAt: now,
			createdAt: new Date(now),
			updatedAt: new Date(now),
		});
		await database.insert(session).values({
			id: sid,
			userId: sub,
			token: 'split-origin-owner-session',
			createdAt: new Date(props.sessionAge === 'day-old' ? now - 86_400_000 : now),
			updatedAt: new Date(now),
			expiresAt: new Date(now + 172_800_000),
			secondFactorAt: now,
			secondFactorMethod: 'passkey',
		});
		async function dispatch(url: string, init: RequestInit = {}): Promise<Response> {
			const request = new Request(url, init);
			const response = await runtime.dispatchFetch(url, {
				redirect: 'manual',
				method: request.method,
				headers: {
					...Object.fromEntries(request.headers),
					...(request.headers.has('sec-fetch-mode')
						? { 'MF-Sec-Fetch-Mode': request.headers.get('sec-fetch-mode') ?? '' }
						: {}),
				},
				...(['GET', 'HEAD'].includes(request.method) ? {} : { body: await request.arrayBuffer() }),
			});
			const headers = new Headers(Object.fromEntries(response.headers));
			headers.delete('set-cookie');
			for (const cookie of response.headers.getSetCookie()) headers.append('set-cookie', cookie);
			return new Response(await response.arrayBuffer(), { status: response.status, headers });
		}
		const authHeaders = {
			cookie: `${cookieName}=${cookieValue}`,
			origin: authOrigin,
			'sec-fetch-site': 'same-origin',
			'content-type': 'application/json',
		};
		const created = await dispatch(authOrigin + '/api/auth/organization/create', {
			method: 'POST',
			headers: authHeaders,
			body: JSON.stringify({ name: 'Split origin fixture', slug: 'split-origin-fixture' }),
		});
		if (!created.ok)
			throw new Error(`Fixture organization creation failed: ${String(created.status)}`);
		const organizationId = z.object({ id: z.string() }).parse(await created.json()).id;
		const otherSid = '019f0000-0000-7000-8000-00000000d242';
		const otherToken = 'split-origin-other-live-session';
		await database.insert(session).values({
			id: otherSid,
			userId: sub,
			token: otherToken,
			activeOrganizationId: organizationId,
			createdAt: new Date(now),
			updatedAt: new Date(now),
			expiresAt: new Date(now + 172_800_000),
			secondFactorAt: now,
			secondFactorMethod: 'passkey',
		});
		const otherCookie = `${cookieName}=${encodeURIComponent(`${otherToken}.${await makeSignature(otherToken, authSecret)}`)}`;
		const bootstrap = await dispatch(authOrigin + '/api/auth/owner/bootstrap', {
			method: 'POST',
			headers: authHeaders,
			body: '{}',
		});
		if (!bootstrap.ok) throw new Error(`Fixture web bootstrap failed: ${String(bootstrap.status)}`);
		const jwks = await dispatch(authOrigin + '/api/auth/jwks');
		if (
			!jwks.ok ||
			z.object({ keys: z.array(z.object({ kty: z.string() })).min(1) }).safeParse(await jwks.json())
				.success === false
		)
			throw new Error('Fixture signing keys unavailable');
		return {
			now: () => clock.now(),
			clientSecret,
			appOrigin,
			authOrigin,
			centralOrigin,
			cookie: { name: cookieName, value: cookieValue },
			otherSession: { sid: otherSid, cookie: otherCookie },
			certificate: tls.certificate,
			spkiSha256: tls.spkiSha256,
			organizationId,
			sid,
			sub,
			central,
			mutations,
			composeCalls: () => composeCalls,
			dispatch,
			waitForCreates: (count) =>
				createCount >= count
					? Promise.resolve()
					: new Promise<void>((resolve) => {
							createWaiters.push({ count, resolve });
						}),
			httpsRequest: createSplitOriginTlsClient({
				port: address.port,
				certificate: tls.certificate,
			}),
			rotateKeys: async () => {
				keys = [newKey, oldKey];
				await runtime.setOptions(options());
				database = drizzle(await runtime.getD1Database('DB', 'auth-worker'), {
					schema: signInSchema,
				});
			},
			staleFactor: async () => {
				await database
					.update(session)
					.set({ secondFactorAt: clock.now() - 3_600_000 })
					.where(eq(session.id, sid));
			},
			confirmFactor: async (method) => {
				await database
					.update(session)
					.set({ secondFactorAt: clock.now(), secondFactorMethod: method })
					.where(eq(session.id, sid));
			},
			demote: async (role) => {
				await database.update(member).set({ role }).where(eq(member.userId, sub));
			},
			revoke: (appCookie) =>
				dispatch(appOrigin + '/auth/sign-out', {
					method: 'POST',
					headers: {
						cookie: appCookie,
						origin: appOrigin,
						'sec-fetch-site': 'same-origin',
						accept: 'application/json',
					},
				}),
			currentKeys: () => keys,
			close,
		};
	} catch (error) {
		await close();
		throw error;
	}
}
