import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { getCookies } from 'better-auth/cookies';
import { makeSignature } from 'better-auth/crypto';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	createAuthBffService,
	type AuthBffService,
} from '#sign-in-core/better-auth/auth-bff-service';
import * as fleetGuard from '#sign-in-core/better-auth/organization-fleet-call-guard';
import { respondToPersonLinkMint } from '#sign-in-core/better-auth/person-link-mint-edge';
import { createSignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import {
	createSignInHttpHandler,
	type SignInHttpConfiguration,
} from '#sign-in-core/better-auth/sign-in-http-handler';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import { fleetPermissionPolicyDigest } from '#sign-in-core/organizations/fleet-permission-policy-digest';
import { organizationIdSchema, personIdSchema } from '#sign-in-core/storage/models/sign-in-store';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';

const issuer = 'http://127.0.0.1:9000';
const organizationId = '22222222-2222-7222-8222-222222222222';
const personId = '22222222-2222-7222-8222-222222222223';
const sessionId = '22222222-2222-7222-8222-222222222224';
const router = '11111111-1111-7111-8111-111111111114';
const now = 2_208_988_800_000;

async function fixture(): Promise<{
	readonly bff: AuthBffService;
	readonly get: (path: string) => Promise<Response>;
	readonly mint: (cookie: string | undefined) => Promise<Response>;
	readonly reads: string[];
	readonly batches: readonly number[];
	readonly cookie: string;
	readonly sign: ReturnType<typeof vi.fn>;
	readonly sqlite: DatabaseSync;
}> {
	const sqlite = new DatabaseSync(':memory:');
	const migrations = 'packages/sign-in-core/drizzle';
	for (const file of readdirSync(migrations)
		.filter((name) => name.endsWith('.sql'))
		.toSorted())
		sqlite.exec(readFileSync(migrations + '/' + file, 'utf8'));
	sqlite
		.prepare(
			"INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt,twoFactorEnabled) VALUES(?,'Test','owner@example.invalid',1,0,0,1)",
		)
		.run(personId);
	sqlite
		.prepare("INSERT INTO organization(id,name,slug,createdAt) VALUES(?,'Test org','test-org',0)")
		.run(organizationId);
	sqlite
		.prepare(
			"INSERT INTO member(id,organizationId,userId,role,createdAt) VALUES('membership',?,?,'owner',0)",
		)
		.run(organizationId, personId);
	sqlite
		.prepare(
			"INSERT INTO session(id,userId,activeOrganizationId,token,expiresAt,createdAt,updatedAt) VALUES(?,?,?,'sample',?,0,0)",
		)
		.run(sessionId, personId, organizationId, now + 3600000);
	sqlite
		.prepare(
			"INSERT INTO organization_authorization_revisions(id,revision,state,permission_policy_digest,next_attempt_at,created_at,updated_at) VALUES(?,1,'active',?,0,0,0)",
		)
		.run(organizationId, fleetPermissionPolicyDigest);
	sqlite
		.prepare(
			"INSERT INTO person_organization_authorization_revisions(id,organization_id,person_id,revision,state,next_attempt_at,created_at,updated_at) VALUES(?,?,?,1,'active',0,0,0)",
		)
		.run('22222222-2222-7222-8222-222222222225', organizationId, personId);
	for (const [code, client, expiry] of [
		['A', router, now + 8],
		['B', router, now],
		['C', 'other', now + 9],
	] as const) {
		sqlite
			.prepare(
				"INSERT INTO deviceCode(id,deviceCode,userCode,userId,expiresAt,status,clientId,machineId,machineLabel,organizationId) VALUES(?,?,?,?,?,'pending',?,'machine','Test laptop',?)",
			)
			.run(code, code, code, personId, expiry, client, organizationId);
	}
	const batches: number[] = [];
	const reads: string[] = [];
	let guarded = false;
	const database = drizzle(
		async (sql, params) => {
			if (!guarded) reads.push(sql);
			const statement = sqlite.prepare(sql);
			statement.setReturnArrays(true);
			return {
				rows: statement.all(...z.array(z.union([z.number(), z.string(), z.null()])).parse(params)),
			};
		},
		{ schema: signInSchema },
	);
	const platform = {
		runReadBatch: async (group) => {
			batches.push(group.length);
			const rows = await Promise.all(
				group.map(async (statement) => z.array(z.unknown()).parse(await statement.all())),
			);
			return { kind: 'committed', rows };
		},
		requestLimiter: { allow: async () => ({ kind: 'allowed' }) },
		clock: { now: () => epochMillisecondsSchema.parse(2_208_988_800_000) },
		deadlines: {
			start: () => ({ signal: new AbortController().signal, cancel: (): void => undefined }),
		},
		ids: { nextId: () => uuid7Schema.parse('11111111-1111-7111-8111-111111111111') },
		runAtomically: async () => ({ kind: 'failed', reason: 'database-error' }),
		centralClient: {
			readStatementDigest: async () => ({ kind: 'unavailable', reason: 'unavailable' }),
			pushAuthorizationRevision: async () => ({ kind: 'unknown', reason: 'unavailable' }),
			provisionOrganization: async () => ({ kind: 'unknown', reason: 'unavailable' }),
		},
		log: (): void => undefined,
		crypto: globalThis.crypto,
	} satisfies SignInPlatform;
	const configuration = signInConfigurationSchema.parse({
		issuer,
		mode: 'private',
		ownerEmail: 'owner@example.invalid',
		toolPortalOrigin: 'https://portal.invalid',
		managementAudience: 'https://portal.invalid/management',
		centralIdentityAudience: 'https://central.example.invalid/identity',
		centralAdminAudience: 'https://central.example.invalid/admin',
		centralWebLinkAudience: 'https://central.example.invalid/ws-web',
		centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
		centralWebSocketOrigin: 'ws://127.0.0.1:9100',
		centralPublicOrigin: 'http://127.0.0.1:9100',
		adminPageClientId: 'admin-page-local',
		ownerFleetCliClientId: 'owner-fleet-cli-local',
		organizationStatementLifetimeSeconds: 10_368_000,
		organizationIds: [organizationId],
		ownerCliClientId: 'owner-cli',
		ownerCliRedirectUri: 'http://127.0.0.1/callback',
		turnstile: { kind: 'local', siteKey: 'test-only-site-key' },
		machineLogin: {
			routerClientId: '11111111-1111-7111-8111-111111111114',
			machineAudience: 'https://central.example.invalid/machine',
			linkUrlTemplate: 'https://central.example.invalid/organizations/{organization_id}',
		},
	});
	const store = createSignInStore({
		openDatabase: () => database,
		platform,
		ownerEmail: configuration.ownerEmail,
	});
	const httpConfiguration: SignInHttpConfiguration = {
		openDatabase: () => database,
		store,
		platform,
		configuration,
		secret: 'test-only-provider-secret-'.repeat(3),
		turnstileSecret: { kind: 'missing' },
		google: { clientId: 'test-google', clientSecret: 'test-only-google-secret' },
		github: { clientId: 'test-github', clientSecret: 'test-only-github-secret' },
	};

	const signature = await makeSignature('sample', httpConfiguration.secret);
	const cookie =
		getCookies({ baseURL: issuer }).sessionToken.name +
		'=' +
		encodeURIComponent('sample.' + signature);
	const handler = createSignInHttpHandler(httpConfiguration);
	const get = async (path: string): Promise<Response> =>
		handler(new Request(issuer + path, { headers: { cookie } }));
	const sign = vi.fn(async () => ({ token: 'synthetic' }));
	const signingProvider = (): ReturnType<typeof createSignInProvider> => {
		const provider = createSignInProvider({
			...httpConfiguration,
			requestState: createProviderRequestState(),
			authority: { kind: 'public' },
		});
		vi.spyOn(provider.api, 'signPersonLinkToken').mockImplementation(async () => {
			await provider.$context;
			return sign();
		});
		return provider;
	};
	const mint = async (value: string | undefined): Promise<Response> =>
		respondToPersonLinkMint({
			request: new Request(
				issuer + '/api/fleet/organizations/' + organizationId + '/ws/web-token',
				{
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						origin: issuer,
						...(value ? { cookie: value } : {}),
					},
					body: '{}',
				},
			),
			configuration,
			store,
			platform,
			secret: httpConfiguration.secret,
			get provider() {
				return signingProvider();
			},
			client: 'web',
			organizationSegment: organizationId,
			runFleetCall: async (call) => {
				guarded = true;
				return {
					kind: 'sent',
					answer: await call.send({ kind: 'first' }),
					recovery: { kind: 'not-needed' },
				};
			},
		});
	return {
		sqlite,
		get,
		mint,
		batches,
		reads,
		cookie,
		sign,
		bff: createAuthBffService(httpConfiguration),
	};
}

it.each(['/approvals', '/me', '/people', '/machines', '/organization-admin'])(
	'reads %s in one navigation batch',
	async (path) => {
		const { get, sqlite, batches, reads } = await fixture();
		try {
			const response = await get(path);
			expect(response.status).toBe(200);
			const html = await response.text();
			expect(batches).toEqual([path === '/approvals' ? 3 : 2]);
			expect(reads).toHaveLength(batches[0] ?? 0);
			expect(html).not.toContain('sample');
			if (path === '/approvals') {
				expect(html).toContain('Test laptop');
				expect(html).toContain('hasEnrolledPasskey&quot;:false');
				expect(html).not.toContain('userCode&quot;:&quot;B');
				expect(html).not.toContain('userCode&quot;:&quot;C');
			}
		} finally {
			sqlite.close();
		}
	},
);
it.each([
	['UPDATE session SET expiresAt=0', '/sign-in', 401],
	['UPDATE user SET emailVerified=0', '/sign-in', 401],
	['DELETE FROM member', '/owner-ready', 401],
	['UPDATE session SET activeOrganizationId=NULL;DELETE FROM member', '/owner-ready', 403],
	['UPDATE user SET twoFactorEnabled=0', '/owner-ready', 200],
	["UPDATE member SET role='member'", null, 200],
	['', null, 200],
] as const)(
	'enforces navigation and pre-guard mint admission after %s',
	async (sql, location, status) => {
		const { get, sqlite, mint, cookie, reads, sign } = await fixture();
		try {
			sqlite.exec(sql);
			const page = await get('/approvals');
			expect(page.headers.get('location')).toBe(location);
			if (!location) expect(page.status).toBe(200);
			if (sql.includes('role=')) expect(await page.text()).not.toContain('Test laptop');
			reads.length = 0;
			expect((await mint(cookie)).status).toBe(status);
			expect(reads).toHaveLength(1);
			expect(reads[0]).toContain('person_organization_authorization_revisions');
			expect(sign).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
		} finally {
			sqlite.close();
		}
	},
);
it('rejects missing and invalid signatures without a lookup and reads a newly enrolled passkey', async () => {
	const { get, sqlite, mint, cookie, reads } = await fixture();
	try {
		expect((await mint(undefined)).status).toBe(401);
		const separator = cookie.lastIndexOf('.') + 1;
		expect(separator).toBeGreaterThan(0);
		const signature = decodeURIComponent(cookie.slice(separator));
		const altered = (signature.startsWith('A') ? 'B' : 'A') + signature.slice(1);
		const forged = cookie.slice(0, separator) + encodeURIComponent(altered);
		expect(decodeURIComponent(forged).length).toBe(decodeURIComponent(cookie).length);
		expect((await mint(forged)).status).toBe(401);
		expect(reads).toHaveLength(0);
		sqlite
			.prepare(
				"INSERT INTO passkey(id,publicKey,userId,credentialID,counter,deviceType,backedUp) VALUES('key','synthetic',?,'id',0,'singleDevice',0)",
			)
			.run(personId);
		expect(await (await get('/approvals')).text()).toContain('hasEnrolledPasskey&quot;:true');
	} finally {
		sqlite.close();
	}
});

const bffSession = { sub: personIdSchema.parse(personId), sid: uuid7Schema.parse(sessionId) };
it.each(['/approvals', '/machines', '/organization-admin', '/people', '/me'])(
	'reads BFF route %s with one batch and no follow-up SELECT',
	async (route) => {
		const { sqlite, bff, batches, reads } = await fixture();
		try {
			const reply = await bff.readSignedInRouteContext({ ...bffSession, route });
			expect(reply).toMatchObject({
				ok: true,
				context: { kind: 'signed-in-app', navigation: { page: route } },
			});
			const statements = route === '/approvals' ? 3 : 2;
			expect(batches).toEqual([statements]);
			expect(reads).toHaveLength(statements);
		} finally {
			sqlite.close();
		}
	},
);

it('reaches the BFF mint guard after one joined authorization read', async () => {
	const { sqlite, bff, batches, reads } = await fixture();
	const reachedGuard = vi.fn();
	const prepare = vi
		.spyOn(fleetGuard, 'createOrganizationFleetCallRunner')
		.mockReturnValue(async () => {
			reachedGuard();
			return {
				kind: 'held',
				readiness: {
					kind: 'unavailable',
					renewal: { kind: 'signing-unavailable' },
					revisions: { kind: 'not-attempted' },
				},
				recovery: { kind: 'not-needed' },
			};
		});
	try {
		const result = await bff.mintPersonLinkWebToken({
			...bffSession,
			organizationId: organizationIdSchema.parse(organizationId),
		});
		expect(prepare).toHaveBeenCalledOnce();
		expect(reachedGuard).toHaveBeenCalledOnce();
		expect(result).toEqual({ ok: false, refusal: { kind: 'unavailable' } });
		expect(batches).toEqual([]);
		expect(reads).toHaveLength(1);
		expect(reads[0]).toContain('person_organization_authorization_revisions');
		expect(reads[0]).toMatch(/\borganization_authorization_revisions\b/);
	} finally {
		prepare.mockRestore();
		sqlite.close();
	}
});

it.each([
	["UPDATE session SET activeOrganizationId='22222222-2222-7222-8222-222222222229'", '/sign-in'],
	['DELETE FROM member', '/sign-in'],
	['UPDATE session SET activeOrganizationId=NULL', '/owner-ready'],
	['UPDATE session SET activeOrganizationId=NULL;DELETE FROM member', '/owner-ready'],
])('redirects admin navigation after %s to %s', async (sql, destination) => {
	const { sqlite, get } = await fixture();
	try {
		sqlite.exec(sql);
		const response = await get('/organization-admin');
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe(issuer + destination);
	} finally {
		sqlite.close();
	}
});
