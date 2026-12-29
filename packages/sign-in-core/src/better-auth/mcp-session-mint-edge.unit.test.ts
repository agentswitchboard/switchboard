import { mcpPortalCallerTokenClaimsSchema } from '@agent-collaboration/tool-access/contracts';
import { symmetricEncrypt } from 'better-auth/crypto';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { exportJWK, generateKeyPair, jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { beforeEach, expect, it, vi, type Mock, type MockInstance } from 'vitest';

import { respondToMcpSessionMint } from '#sign-in-core/better-auth/mcp-session-mint-edge';
import { createSignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import {
	mcpPortalTokenAnswerSchema,
	mcpSessionTokenPath,
} from '#sign-in-core/contracts/mcp-portal-mint';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import type { SignInSpanAttributes } from '#sign-in-core/contracts/sign-in-tracing';
import {
	machineTokenDecisionSchema,
	unavailableMachineLoginDecisions,
	type MachineLoginDecisions,
} from '#sign-in-core/machine-login/machine-login-contracts';
import { disableMachineEnrollmentClient } from '#sign-in-core/storage/machine-client-store';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';

vi.mock('#sign-in-core/storage/machine-client-store', () => ({
	disableMachineEnrollmentClient: vi.fn(async () => 'disabled'),
}));
beforeEach(() => {
	vi.mocked(disableMachineEnrollmentClient).mockClear();
});

const issuer = 'https://sign-in.invalid';
const machineAudience = 'https://central.example.invalid/machine';
const organizationId = '019a3dce-2000-7000-8000-000000000001';
const workspaceId = '019a3dce-2000-7000-8000-000000000002';
const machineId = '019a3dce-2000-7000-8000-000000000003';
const enrollmentId = '019a3dce-2000-7000-8000-000000000004';
const keyId = '019a3dce-2000-7000-8000-000000000010';
const clientAddress = '192.0.2.44';
const requestBody = {
	centralSessionId: '019a3dce-2000-7000-8000-0000000000ab',
	routerRunId: '019a3dce-2000-7000-8000-0000000000cd',
};
const now = 2_208_988_800;
const machineClaims = {
	iss: issuer,
	sub: enrollmentId,
	aud: machineAudience,
	iat: now,
	exp: now + 3600,
	client_id: enrollmentId,
	azp: enrollmentId,
	principal: { kind: 'machine', machine_id: machineId, enrollment_id: enrollmentId },
	organization_id: organizationId,
	grant_expires_at: now + 3600,
};
type DecideMachineToken = MachineLoginDecisions['decideMachineToken'];
const grants: DecideMachineToken = async () => ({
	kind: 'answered',
	decision: machineTokenDecisionSchema.parse({
		result: 'grant',
		machineId,
		enrollmentId,
		decidedAt: now,
		grantExpiresAt: now + 3600,
	}),
});

/** The real provider signs and verifies with one stored key; central and the limiter are controlled. */
async function sessionMintEdge(
	controls: {
		readonly decide?: DecideMachineToken;
		readonly allow?: SignInPlatform['requestLimiter']['allow'];
	} = {},
): Promise<{
	readonly decide: Mock<DecideMachineToken>;
	readonly allow: Mock<SignInPlatform['requestLimiter']['allow']>;
	readonly readKeys: MockInstance;
	readonly sign: (claims: JWTPayload, header?: { readonly typ?: string }) => Promise<string>;
	readonly publicKey: CryptoKey;
	/** Everything the mint logged or traced, as text. */
	readonly observed: () => string;
	readonly spans: readonly { readonly name: string; readonly attributes: SignInSpanAttributes }[];
	readonly mint: (accessToken: string) => Promise<Response>;
}> {
	const logged: unknown[] = [];
	const spans: { readonly name: string; readonly attributes: SignInSpanAttributes }[] = [];
	const decide = vi.fn<DecideMachineToken>(controls.decide ?? grants);
	const allow = vi.fn<SignInPlatform['requestLimiter']['allow']>(
		controls.allow ?? (async () => ({ kind: 'allowed' })),
	);
	const database = drizzle(
		async () => {
			throw new Error('Controlled unavailable store');
		},
		{ schema: signInSchema },
	);
	const platform = {
		requestLimiter: { allow },
		clock: { now: () => epochMillisecondsSchema.parse(now * 1000) },
		deadlines: {
			start: () => ({ signal: new AbortController().signal, cancel: (): void => undefined }),
		},
		ids: { nextId: () => uuid7Schema.parse('019a3dce-2000-7000-8000-000000000005') },
		runAtomically: async () => ({ kind: 'failed', reason: 'database-error' }),
		centralClient: {
			readStatementDigest: async () => ({ kind: 'unavailable', reason: 'unavailable' }),
			pushAuthorizationRevision: async () => ({ kind: 'unknown', reason: 'unavailable' }),
			provisionOrganization: async () => ({ kind: 'unknown', reason: 'unavailable' }),
		},
		log: (observation): void => {
			logged.push(observation);
		},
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
		centralWebSocketOrigin: 'wss://central.example.invalid',
		centralPublicOrigin: 'https://central.example.invalid',
		adminPageClientId: 'admin-page-local',
		ownerFleetCliClientId: 'owner-fleet-cli-local',
		organizationStatementLifetimeSeconds: 10_368_000,
		organizationIds: [organizationId],
		ownerCliClientId: 'owner-cli',
		ownerCliRedirectUri: 'http://127.0.0.1/callback',
		turnstile: { kind: 'deployed', siteKey: 'test-only-site-key' },
	});
	const provider = createSignInProvider({
		openDatabase: () => database,
		store: createSignInStore({
			openDatabase: () => database,
			platform,
			ownerEmail: configuration.ownerEmail,
		}),
		platform,
		configuration,
		secret: 'test-only-provider-secret-'.repeat(3),
		turnstileSecret: { kind: 'missing' },
		google: { clientId: 'test-google', clientSecret: 'test-only-google-secret' },
		github: { clientId: 'test-github', clientSecret: 'test-only-github-secret' },
		authority: { kind: 'public' },
		requestState: createProviderRequestState(),
	});
	const context = await provider.$context;
	const keys = await generateKeyPair('EdDSA', { extractable: true });
	const readKeys = vi.spyOn(context.adapter, 'findMany').mockResolvedValue([
		{
			id: keyId,
			alg: 'EdDSA',
			createdAt: new Date(now * 1000),
			publicKey: JSON.stringify(await exportJWK(keys.publicKey)),
			privateKey: JSON.stringify(
				await symmetricEncrypt({
					key: context.secretConfig,
					data: JSON.stringify(await exportJWK(keys.privateKey)),
				}),
			),
		},
	]);
	const sign = async (
		claims: JWTPayload,
		header: { readonly typ?: string } = {},
	): Promise<string> =>
		new SignJWT(claims)
			.setProtectedHeader({ alg: 'EdDSA', typ: header.typ ?? 'at+jwt', kid: keyId })
			.sign(keys.privateKey);
	return {
		decide,
		allow,
		readKeys,
		sign,
		publicKey: keys.publicKey,
		observed: (): string => JSON.stringify({ logged, spans }),
		spans,
		mint: async (accessToken: string): Promise<Response> =>
			respondToMcpSessionMint({
				request: new Request(
					new URL(mcpSessionTokenPath({ organizationId, workspaceId }), issuer),
					{
						method: 'POST',
						headers: {
							authorization: `Bearer ${accessToken}`,
							'content-type': 'application/json',
							'x-sign-in-client-address': clientAddress,
						},
						body: JSON.stringify(requestBody),
					},
				),
				route: {
					kind: 'machine-session',
					organizationSegment: organizationId,
					workspaceSegment: workspaceId,
				},
				configuration,
				machineAudience,
				decisions: { ...unavailableMachineLoginDecisions, decideMachineToken: decide },
				platform,
				openDatabase: () => database,
				provider,
				tracer: {
					withSpan: async (name, attributes, run) => {
						spans.push({ name, attributes });
						return run();
					},
				},
			}),
	};
}

async function expectRefusal(
	response: Response,
	expected: { readonly status: number; readonly error: string; readonly retryAfter?: string },
): Promise<void> {
	expect(await response.text()).toBe(JSON.stringify({ error: expected.error }));
	expect(response.status).toBe(expected.status);
	expect(response.headers.get('retry-after')).toBe(expected.retryAfter ?? null);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('x-content-type-options')).toBe('nosniff');
}

it('signs a five-minute session token and leaves nothing private in a log or span', async () => {
	const edge = await sessionMintEdge();
	const accessToken = await edge.sign(machineClaims);
	const response = await edge.mint(accessToken);
	expect(response.status).toBe(200);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('x-content-type-options')).toBe('nosniff');
	const answer = mcpPortalTokenAnswerSchema.parse(await response.json());
	expect(answer).toMatchObject({
		expiresAt: now + 300,
		portalUrl: `https://portal.invalid/workspaces/${workspaceId}/mcp`,
	});
	const verified = await jwtVerify(answer.token, edge.publicKey, {
		issuer,
		audience: 'switchboard-mcp-portal',
		typ: 'at+jwt',
		currentDate: new Date(now * 1000),
	});
	expect(mcpPortalCallerTokenClaimsSchema.parse(verified.payload).caller).toEqual({
		kind: 'machine_session',
		central_session_id: requestBody.centralSessionId,
		machine_id: machineId,
		router_run_id: requestBody.routerRunId,
	});
	expect(edge.allow.mock.calls).toEqual([
		[{ requestClass: 'mcp-session-token', address: enrollmentId }],
	]);
	expect(edge.spans).toEqual([
		{
			name: 'sign-in.mcp-session-mint',
			attributes: {
				'url.route': '/api/fleet/organizations/:id/workspaces/:workspaceId/mcp-session-token',
			},
		},
	]);
	for (const secret of [accessToken, answer.token, ...Object.values(requestBody)])
		expect(edge.observed()).not.toContain(secret);
});

const { client_id: _clientId, azp: _azp, ...unboundClaims } = machineClaims;
it.each([
	['a person-fleet token', { ...unboundClaims, aud: 'https://central.example.invalid/admin' }, {}],
	['a portal token', { ...unboundClaims, aud: 'switchboard-mcp-portal' }, {}],
	['a connect grant', { ...unboundClaims, aud: 'switchboard-mcp-connect' }, {}],
	['another issuer', { ...machineClaims, iss: 'https://other.invalid' }, {}],
	['an expired token', { ...machineClaims, iat: now - 3600, exp: now }, {}],
	['another token type', machineClaims, { typ: 'JWT' }],
	// The verifier overwrites `client_id` with `azp`, so only the payload as signed shows this one.
	['a client other than its enrollment', { ...machineClaims, client_id: machineId }, {}],
] as const)('refuses %s this deployment signed, before central', async (_name, claims, header) => {
	const edge = await sessionMintEdge();
	const token = await edge.sign(claims, header);
	await expectRefusal(await edge.mint(token), { status: 401, error: 'machine-token-invalid' });
	expect(edge.allow.mock.calls).toEqual([
		[{ requestClass: 'mcp-session-token', address: clientAddress }],
	]);
	expect(edge.decide).not.toHaveBeenCalled();
});

it('refuses a machine token another key signed, or one that is no token', async () => {
	const edge = await sessionMintEdge();
	const stranger = await sessionMintEdge();
	const refused = { status: 401, error: 'machine-token-invalid' };
	await expectRefusal(await edge.mint(await stranger.sign(machineClaims)), refused);
	await expectRefusal(await edge.mint('not-a-token'), refused);
	expect(edge.decide).not.toHaveBeenCalled();
});

it.each([
	['enrollmentNotActive', 1],
	['superseded', 1],
	['idleExpired', 1],
	['wrongClient', 0],
] as const)(
	'keeps central’s %s to itself and ends the local client where the enrollment ended',
	async (kind, disabled) => {
		const edge = await sessionMintEdge({
			decide: async () => ({
				kind: 'answered',
				decision: { result: 'refuse', reason: { kind } },
			}),
		});
		const response = await edge.mint(await edge.sign(machineClaims));
		await expectRefusal(response, { status: 403, error: 'enrollment-refused' });
		expect(disableMachineEnrollmentClient).toHaveBeenCalledTimes(disabled);
		expect(edge.observed()).not.toContain(kind);
	},
);

it.each([
	['central cannot be reached', async () => ({ kind: 'unavailable', reason: 'timeout' })],
	['central answers unavailable', async () => ({ kind: 'answered-unavailable' })],
	[
		'the link fails',
		async (): Promise<never> => {
			throw new Error('Controlled link failure');
		},
	],
] satisfies readonly (readonly [string, DecideMachineToken])[])(
	'says when to retry when %s',
	async (_name, decide) => {
		const edge = await sessionMintEdge({ decide });
		await expectRefusal(await edge.mint(await edge.sign(machineClaims)), {
			status: 503,
			error: 'authorization-unavailable',
			retryAfter: '5',
		});
	},
);

it('says when to retry when ending the refused client could not be stored', async () => {
	vi.mocked(disableMachineEnrollmentClient).mockRejectedValueOnce(new Error('Controlled store'));
	const edge = await sessionMintEdge({
		decide: async () => ({
			kind: 'answered',
			decision: { result: 'refuse', reason: { kind: 'enrollmentNotActive' } },
		}),
	});
	await expectRefusal(await edge.mint(await edge.sign(machineClaims)), {
		status: 503,
		error: 'authorization-unavailable',
		retryAfter: '5',
	});
});

it('says when to retry when the keys cannot be read or the token cannot be signed', async () => {
	const unreadable = await sessionMintEdge();
	const token = await unreadable.sign(machineClaims);
	unreadable.readKeys.mockRejectedValue(new Error('Controlled unavailable store'));
	await expectRefusal(await unreadable.mint(token), {
		status: 503,
		error: 'authorization-unavailable',
		retryAfter: '5',
	});
	expect(unreadable.allow).not.toHaveBeenCalled();

	const unsigned = await sessionMintEdge();
	const signedBeforeFault = await unsigned.sign(machineClaims);
	unsigned.decide.mockImplementation(async (request, options) => {
		unsigned.readKeys.mockRejectedValue(new Error('Controlled unavailable store'));
		return grants(request, options);
	});
	await expectRefusal(await unsigned.mint(signedBeforeFault), {
		status: 503,
		error: 'signing-unavailable',
		retryAfter: '5',
	});
});

it.each([
	['a proven machine', machineClaims, enrollmentId],
	['an unproven one', { ...machineClaims, aud: 'https://other.invalid' }, clientAddress],
])('counts %s, and fails closed without the counter', async (_name, claims, address) => {
	const limited = await sessionMintEdge({
		allow: async () => ({ kind: 'limited', retryAfterSeconds: 23 }),
	});
	await expectRefusal(await limited.mint(await limited.sign(claims)), {
		status: 429,
		error: 'rate-limited',
		retryAfter: '23',
	});
	expect(limited.allow.mock.calls).toEqual([[{ requestClass: 'mcp-session-token', address }]]);
	expect(limited.observed()).toContain('request-limited');
	expect(limited.observed()).not.toContain(address);
	const broken = await sessionMintEdge({
		allow: async (): Promise<never> => {
			throw new Error('Controlled counter failure');
		},
	});
	await expectRefusal(await broken.mint(await broken.sign(claims)), {
		status: 503,
		error: 'sign-in-unavailable',
		retryAfter: '5',
	});
	for (const edge of [limited, broken]) expect(edge.decide).not.toHaveBeenCalled();
});
