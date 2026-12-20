import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
	createSignInStore,
	member,
	organization,
	epochMillisecondsSchema,
	session as sessionTable,
	signInConfigurationSchema,
	trustedSignInClientAddressHeader,
	user as userTable,
} from '@agent-collaboration/sign-in-core';
import {
	createSignInHttpHandler,
	type SignInHttpConfiguration,
} from '@agent-collaboration/sign-in-core/better-auth';
import {
	createNodeSignInConfiguration,
	nodeSignInSettingsSchema,
	openNodeSignInDatabase,
} from '@agent-collaboration/sign-in-host-node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { initializeFixtureSigning } from '#sign-in-test-support/storage-cases/storage-signing';
import { controlledSignInIds } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { signingSettings } from '#sign-in-test-support/test-fixtures/signing-key-fixture';

const issuer = 'http://127.0.0.1:3000';
const nowMs = epochMillisecondsSchema.parse(1_800_000_000_000);

const VALID_COMPOSE_PAYLOAD = {
	submissionId: '11111111-1111-7111-8111-111111111112',
	prompt: 'Show pending approvals',
	organizationName: 'Sunstack',
	viewerRole: 'owner',
	location: {
		page: 'approvals',
		selection: null,
		listFilter: null,
		visibleItems: [
			{ itemKind: 'workspace', itemId: 'ws-1', title: 'staging' },
			{ itemKind: 'passkey', itemId: 'pk-1', title: 'YubiKey 5C' },
			{ itemKind: 'approval', itemId: 'approval-1', title: 'Pending approval' },
		],
		knownThreads: [],
		knownLiveAgents: [],
		availableCardKinds: ['approvalDecision'],
	},
	task: { turns: [], draft: null },
};

const fixtureDirectories = new Map<string, (() => void) | null>();

afterEach(async () => {
	const fixtures = [...fixtureDirectories];
	fixtureDirectories.clear();
	await Promise.all(
		fixtures.map(async ([stateDirectory, closeDatabase]) => {
			try {
				closeDatabase?.();
			} finally {
				await rm(stateDirectory, { recursive: true, force: true });
			}
		}),
	);
});

async function createTestSignInConfig(): Promise<{
	readonly configuration: SignInHttpConfiguration;
	readonly database: ReturnType<
		Extract<
			Awaited<ReturnType<typeof openNodeSignInDatabase>>,
			{ readonly kind: 'available' }
		>['database']['openDatabase']
	>;
}> {
	const stateDirectory = await mkdtemp(path.join(tmpdir(), '2026-12-sign-in-http-compose-'));
	fixtureDirectories.set(stateDirectory, null);
	const opened = await openNodeSignInDatabase({ stateDirectory });
	if (opened.kind !== 'available') throw new Error('Database setup failed');
	fixtureDirectories.set(stateDirectory, opened.database.close);
	const settings = nodeSignInSettingsSchema.parse({
		...signingSettings,
		stateDirectory,
		centralSocketPath: path.join(stateDirectory, 'central.sock'),
		port: 0,
		configuration: signInConfigurationSchema.parse({
			issuer,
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
			organizationIds: ['11111111-1111-7111-8111-111111111111'],
			ownerCliClientId: 'owner-cli-local',
			ownerCliRedirectUri: 'http://127.0.0.1/callback',
			turnstile: { kind: 'local', siteKey: '1x00000000000000000000AA' },
		}),
		secret: 'test-only-compose-secret-'.repeat(3),
		google: { clientId: 'fixture-google-client', clientSecret: 'fixture-google-secret' },
		github: { clientId: 'fixture-github-client', clientSecret: 'fixture-github-secret' },
	});
	const base = createNodeSignInConfiguration({
		settings,
		database: opened.database,
		clock: { now: () => nowMs },
		log: (): void => undefined,
	});
	await initializeFixtureSigning(base);
	const configuration: SignInHttpConfiguration = {
		...base,
		store: createSignInStore({
			openDatabase: base.openDatabase,
			platform: base.platform,
			ownerEmail: settings.configuration.ownerEmail,
		}),
	};
	return { configuration, database: opened.database.openDatabase() };
}

async function signCookieValue(value: string, secret: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	);
	const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
	const base64 = Buffer.from(signature).toString('base64');
	return encodeURIComponent(`${value}.${base64}`);
}

type ComposeFixture = Awaited<ReturnType<typeof createTestSignInConfig>>;
async function seedUserCookie(
	{ database, configuration }: ComposeFixture,
	email: string,
	state: 'confirmed' | 'confirm' | 'no-organization' | 'enroll-app' = 'confirmed',
): Promise<string> {
	const userId = controlledSignInIds.nextId();
	const token = `tok_${controlledSignInIds.nextId()}`;
	const createdAt = new Date(nowMs);
	const organizationId = controlledSignInIds.nextId();
	await database.insert(userTable).values({
		id: userId,
		name: email,
		email,
		emailVerified: true,
		createdAt,
		updatedAt: createdAt,
		secondFactorSetAt: state === 'enroll-app' ? null : nowMs,
	});
	await database.insert(organization).values({
		id: organizationId,
		name: 'Test organization',
		slug: organizationId,
		fleetState: 'ready',
		createdAt,
	});
	await database.insert(member).values({
		id: controlledSignInIds.nextId(),
		organizationId,
		userId,
		role: 'owner',
		createdAt,
	});
	await database.insert(sessionTable).values({
		id: controlledSignInIds.nextId(),
		token,
		userId,
		activeOrganizationId: state === 'no-organization' ? null : organizationId,
		...(state === 'confirmed' ? { secondFactorAt: nowMs, secondFactorMethod: 'passkey' } : {}),
		expiresAt: new Date(nowMs + 3_600_000),
		createdAt,
		updatedAt: createdAt,
	});
	return `better-auth.session_token=${await signCookieValue(token, configuration.secret)}`;
}

describe('createSignInHttpHandler POST /api/ui/compose edge wiring (R10)', () => {
	it.each([
		{},
		{ origin: 'https://other.invalid' },
		{ origin: issuer, 'sec-fetch-site': 'cross-site' },
		{ origin: issuer, 'sec-fetch-site': 'same-site' },
		{ origin: issuer, authorization: 'Bearer synthetic' },
		{ origin: issuer, dpop: 'synthetic' },
	])('refuses non-origin or ambiguous credentials before session access %#', async (extra) => {
		const fixture = await createTestSignInConfig();
		const cookie = await seedUserCookie(fixture, 'owner@example.invalid');
		const openDatabase = vi.fn(fixture.configuration.openDatabase);
		const fetch = vi.fn();
		const handler = createSignInHttpHandler(
			{ ...fixture.configuration, openDatabase },
			{ composerProxy: { kind: 'service-binding', service: { fetch } } },
		);
		openDatabase.mockClear();
		const response = await handler(
			new Request(issuer + '/api/ui/compose', {
				method: 'POST',
				headers: {
					cookie,
					'content-type': 'application/json',
					[trustedSignInClientAddressHeader]: '203.0.113.7',
					...extra,
				},
				body: JSON.stringify(VALID_COMPOSE_PAYLOAD),
			}),
		);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: 'origin-refused' });
		expect(openDatabase).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each(['no-organization', 'enroll-app', 'hidden'] as const)(
		'refuses a signed-in account with %s',
		async (state) => {
			const fixture = await createTestSignInConfig();
			const cookie = await seedUserCookie(
				fixture,
				'owner@example.invalid',
				state === 'hidden' ? 'confirmed' : state,
			);
			if (state === 'hidden')
				vi.spyOn(fixture.configuration.store.factors, 'readSession').mockResolvedValueOnce({
					kind: 'available',
					value: null,
				});
			const fetch = vi.fn();
			const handler = createSignInHttpHandler(fixture.configuration, {
				composerProxy: { kind: 'service-binding', service: { fetch } },
			});
			const response = await handler(
				new Request(issuer + '/api/ui/compose', {
					method: 'POST',
					headers: {
						cookie,
						origin: issuer,
						'content-type': 'application/json',
						[trustedSignInClientAddressHeader]: '203.0.113.7',
					},
					body: JSON.stringify(VALID_COMPOSE_PAYLOAD),
				}),
			);
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: 'organization-access-required' });
			expect(fetch).not.toHaveBeenCalled();
		},
	);

	it.each(['confirmed', 'confirm'] as const)(
		'returns 401 when signed out and strips browser headers for %s',
		async (state) => {
			const { configuration, database } = await createTestSignInConfig();
			const captured: Request[] = [];
			const sampleNdjson = [
				'{"type":"root","mode":"show","drawerSize":null}',
				'{"type":"section","section":{"kind":"approvalSummaryList","filter":"all","workspaceId":null}}',
				'{"type":"done"}',
			].join('\n');

			const handler = createSignInHttpHandler(configuration, {
				composerProxy: {
					kind: 'service-binding',
					service: {
						fetch: async (outboundRequest) => {
							captured.push(outboundRequest);
							return new Response(`${sampleNdjson}\n`, {
								status: 200,
								headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
							});
						},
					},
				},
			});

			// 1. Signed-out POST returns 401 with 0 upstream calls.
			const signedOut = await handler(
				new Request(`${issuer}/api/ui/compose`, {
					method: 'POST',
					headers: {
						origin: issuer,
						'content-type': 'application/json',

						[trustedSignInClientAddressHeader]: '203.0.113.7',
					},
					body: JSON.stringify(VALID_COMPOSE_PAYLOAD),
				}),
			);
			expect(signedOut.status).toBe(401);
			expect(captured).toHaveLength(0);

			const cookieHeader = await seedUserCookie(
				{ configuration, database },
				'owner@example.invalid',
				state,
			);

			// 2. Unconfigured handler returns 503 after auth check.
			const unconfiguredHandler = createSignInHttpHandler(configuration);
			const unconfiguredResponse = await unconfiguredHandler(
				new Request(`${issuer}/api/ui/compose`, {
					method: 'POST',
					headers: {
						origin: issuer,
						'content-type': 'application/json',
						cookie: cookieHeader,
						[trustedSignInClientAddressHeader]: '203.0.113.7',
					},
					body: JSON.stringify(VALID_COMPOSE_PAYLOAD),
				}),
			);
			expect(unconfiguredResponse.status).toBe(503);

			// 3. Authenticated POST strips Cookie & custom headers and forwards validated JSON only.
			const authenticatedResponse = await handler(
				new Request(`${issuer}/api/ui/compose`, {
					method: 'POST',
					headers: {
						origin: issuer,
						'content-type': 'application/json',
						cookie: cookieHeader,
						'sec-fetch-site': 'same-origin',
						'x-custom-secret': 'drop-me',
						[trustedSignInClientAddressHeader]: '203.0.113.7',
					},
					body: JSON.stringify(VALID_COMPOSE_PAYLOAD),
				}),
			);
			expect(authenticatedResponse.status).toBe(200);
			expect(authenticatedResponse.headers.get('cache-control')).toBe('no-store');
			expect(authenticatedResponse.headers.get('content-type')).toContain('application/x-ndjson');
			expect(await authenticatedResponse.text()).toBe(`${sampleNdjson}\n`);

			expect(captured).toHaveLength(1);
			const outbound = captured[0];
			expect(outbound?.headers.get('cookie')).toBeNull();
			expect(outbound?.headers.get('authorization')).toBeNull();
			expect(outbound?.headers.get('x-custom-secret')).toBeNull();
			expect([...(outbound?.headers.keys() ?? [])].sort()).toEqual(['accept', 'content-type']);
			expect(await outbound?.json()).toEqual(VALID_COMPOSE_PAYLOAD);
		},
	);

	it('enforces AUTH_REQUESTS rate limit before reaching upstream proxy (0 proxy calls on 429)', async () => {
		const { configuration } = await createTestSignInConfig();
		const upstreamFetch = vi.fn();
		const limitedConfig: SignInHttpConfiguration = {
			...configuration,
			platform: {
				...configuration.platform,
				requestLimiter: {
					allow: async () => ({ kind: 'limited', retryAfterSeconds: 30 }),
				},
			},
		};
		const handler = createSignInHttpHandler(limitedConfig, {
			composerProxy: { kind: 'service-binding', service: { fetch: upstreamFetch } },
		});
		const response = await handler(
			new Request(`${issuer}/api/ui/compose`, {
				method: 'POST',
				headers: {
					origin: issuer,
					'content-type': 'application/json',
					[trustedSignInClientAddressHeader]: '203.0.113.7',
				},
				body: JSON.stringify(VALID_COMPOSE_PAYLOAD),
			}),
		);
		expect(response.status).toBe(429);
		expect(response.headers.get('retry-after')).toBe('30');
		expect(upstreamFetch).not.toHaveBeenCalled();
	});

	it('enforces per-user sliding-window compose rate limit with 429 + Retry-After + 0 proxy calls, user isolation, and clock reset', async () => {
		let currentMs = Number(nowMs);
		const { configuration, database } = await createTestSignInConfig();
		const clockedConfiguration: SignInHttpConfiguration = {
			...configuration,
			platform: {
				...configuration.platform,
				clock: { now: () => epochMillisecondsSchema.parse(currentMs) },
			},
		};
		const upstreamFetch = vi.fn(
			async () =>
				new Response('{"type":"root","mode":"show","drawerSize":null}\n{"type":"done"}\n', {
					status: 200,
					headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
				}),
		);
		const handler = createSignInHttpHandler(clockedConfiguration, {
			composerProxy: { kind: 'service-binding', service: { fetch: upstreamFetch } },
			composeRateLimit: { limit: 2, windowMs: 60_000 },
		});

		const userACookie = await seedUserCookie({ configuration, database }, 'owner@example.invalid');
		const userBCookie = await seedUserCookie({ configuration, database }, 'member@example.invalid');
		const postCompose = async (cookie: string): Promise<Response> =>
			await handler(
				new Request(`${issuer}/api/ui/compose`, {
					method: 'POST',
					headers: {
						origin: issuer,
						'content-type': 'application/json',
						cookie,
						[trustedSignInClientAddressHeader]: '203.0.113.8',
					},
					body: JSON.stringify(VALID_COMPOSE_PAYLOAD),
				}),
			);

		expect((await postCompose(userACookie)).status).toBe(200);
		currentMs += 10_000;
		expect((await postCompose(userACookie)).status).toBe(200);
		expect(upstreamFetch).toHaveBeenCalledTimes(2);

		currentMs += 5_000;
		const rateLimited = await postCompose(userACookie);
		expect(rateLimited.status).toBe(429);
		expect(rateLimited.headers.get('retry-after')).toBe('45');
		expect(upstreamFetch).toHaveBeenCalledTimes(2);

		// Second user is unaffected by user A's compose quota.
		expect((await postCompose(userBCookie)).status).toBe(200);
		expect(upstreamFetch).toHaveBeenCalledTimes(3);

		// Advancing clock past 60_000ms resets user A's window.
		currentMs = Number(nowMs) + 60_000;
		expect((await postCompose(userACookie)).status).toBe(200);
		expect(upstreamFetch).toHaveBeenCalledTimes(4);
	});
});
