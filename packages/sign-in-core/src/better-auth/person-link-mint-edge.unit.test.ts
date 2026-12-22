import { isDpopProofError, verifyDpopProof } from '@better-auth/core/oauth2';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { calculateJwkThumbprint, exportJWK, jwtVerify, SignJWT } from 'jose';
import { expect, it, vi } from 'vitest';

import {
	respondToPersonLinkMint,
	verifyPersonLinkMintProof,
} from '#sign-in-core/better-auth/person-link-mint-edge';
import { createSignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import {
	createSignInSigningServices,
	type SignInSigningServices,
} from '#sign-in-core/better-auth/switchboard-jwt-plugin';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import { personLinkTokenAnswerSchema } from '#sign-in-core/contracts/person-link-mint';
import type { PersonLinkClient } from '#sign-in-core/contracts/person-link-token';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import { fleetPermissionPolicyDigest } from '#sign-in-core/organizations/fleet-permission-policy-digest';
import type { RunOrganizationFleetCall } from '#sign-in-core/organizations/organization-fleet-call';
import { signPersonLinkTokenProof } from '#sign-in-core/person-link/person-link-token-proof';
import {
	bindPersonProofCrypto,
	createPersonProofKey,
} from '#sign-in-core/person-link/person-proof-key';
import {
	bindSignInWebCrypto,
	parseSignInKekEntries,
	sealSignInSigningSeed,
} from '#sign-in-core/signing-keys/index';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';

const issuer = 'https://sign-in.invalid';
const organizationId = '22222222-2222-7222-8222-222222222222';

/**
 * By default every store read fails. Anything that reaches
 * the store answers unavailable, so a refusal before it proves nothing was read. `storeQueries`
 * counts every read but the provider's own startup read of its OAuth resource.
 */
function mintEdge(allowGuard = false): {
	readonly signing: SignInSigningServices;
	readonly provider: ReturnType<typeof createSignInProvider>;
	readonly store: ReturnType<typeof createSignInStore>;
	readonly storeQueries: () => number;
	readonly fleetCalls: () => number;
	readonly mint: (props: {
		readonly client: PersonLinkClient;
		readonly headers: Readonly<Record<string, string>>;
		readonly body: BodyInit;
	}) => Promise<Response>;
} {
	let storeQueries = 0;
	let fleetCalls = 0;
	const database = drizzle(
		async (sql) => {
			// The provider's own startup read of its OAuth resource is not the mint's.
			if (!sql.includes('from "oauthResource"')) storeQueries += 1;
			throw new Error('Controlled unavailable store');
		},
		{ schema: signInSchema },
	);
	const platform = {
		requestLimiter: { allow: async () => ({ kind: 'allowed' }) },
		clock: { now: () => epochMillisecondsSchema.parse(2_208_988_800_000) },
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
	const store = createSignInStore({
		openDatabase: () => database,
		platform,
		ownerEmail: configuration.ownerEmail,
	});
	const runFleetCall: RunOrganizationFleetCall = async (call) => {
		fleetCalls += 1;
		if (allowGuard)
			return {
				kind: 'sent',
				answer: await call.send({ kind: 'first' }),
				recovery: { kind: 'not-needed' },
			};
		return {
			kind: 'held',
			readiness: {
				kind: 'unavailable',
				renewal: { kind: 'signing-unavailable' },
				revisions: { kind: 'not-attempted' },
			},
			recovery: { kind: 'not-needed' },
		};
	};
	const signing = createSignInSigningServices({
		configuration,
		platform,
		store,
		openDatabase: () => database,
		expectedDbIdentity: '019a3dce-2000-7000-8000-000000000015',
		pqCrypto: bindSignInWebCrypto({
			subtle: globalThis.crypto.subtle,
			randomBytes: (size) => globalThis.crypto.getRandomValues(new Uint8Array(size)),
			isBuffer: (value): value is ArrayBuffer => value instanceof ArrayBuffer,
		}),
		kekDocument: parseSignInKekEntries([
			{
				kek_id: '019a3dce-2000-7000-8000-000000000016',
				role: 'write',
				generation: 1,
				key_b64url: 'A'.repeat(43),
			},
		]),
	});
	const provider = createSignInProvider({
		...signing,
		openDatabase: () => database,
		store,
		platform,
		configuration,
		secret: 'test-only-provider-secret-'.repeat(3),
		turnstileSecret: { kind: 'missing' },
		google: { clientId: 'test-google', clientSecret: 'test-only-google-secret' },
		github: { clientId: 'test-github', clientSecret: 'test-only-github-secret' },
		authority: { kind: 'public' },
		requestState: createProviderRequestState(),
	});
	return {
		signing,
		provider,
		store,
		storeQueries: () => storeQueries,
		fleetCalls: () => fleetCalls,
		mint: async ({ client, headers, body }) =>
			respondToPersonLinkMint({
				tokenSigner: signing.tokenSigner,
				request: new Request(
					`${issuer}/api/fleet/organizations/${organizationId}/ws/${client}-token`,
					{ method: 'POST', headers, body, duplex: 'half' },
				),
				client,
				organizationSegment: organizationId,
				configuration,
				platform,
				store,
				provider,
				runFleetCall,
			}),
	};
}

/** A body the client streams 1 KiB at a time, `chunks` times, counting every chunk pulled. */
function streamedBody(chunks: number): {
	readonly body: ReadableStream<Uint8Array>;
	readonly pulled: () => number;
} {
	let pulled = 0;
	return {
		pulled: () => pulled,
		body: new ReadableStream<Uint8Array>(
			{
				pull(controller): void {
					pulled += 1;
					controller.enqueue(new Uint8Array(1024).fill(0x20));
					if (pulled === chunks) controller.close();
				},
			},
			{ highWaterMark: 0 },
		),
	};
}

const browserHeaders = {
	'content-type': 'application/json',
	cookie: 'better-auth.session_token=fixture',
	origin: issuer,
	'sec-fetch-site': 'same-origin',
};
/** A compact JWS whose header names a key, so verification reaches the deployment's JWKS. */
const accessToken = [
	{ alg: 'ML-DSA-65', typ: 'at+jwt', kid: '019a3dce-2000-7000-8000-000000000010' },
	{ sub: 'fixture' },
]
	.map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
	.concat('c2lnbmF0dXJl')
	.join('.');
vi.mock('@better-auth/core/oauth2', { spy: true });
const proofCrypto = bindPersonProofCrypto(globalThis.crypto);
const cliHeaders = {
	'content-type': 'application/json',
	authorization: `DPoP ${accessToken}`,
	dpop: await signPersonLinkTokenProof(proofCrypto, {
		key: await createPersonProofKey(proofCrypto),
		htu: issuer + '/api/fleet/organizations/' + organizationId + '/ws/cli-token',
		accessToken,
		jti: '019a3dce-2000-7000-8000-0000000000d1',
		issuedAtSeconds: 2_208_988_800,
	}),
};

async function answerOf(response: Response): Promise<{
	readonly status: number;
	readonly body: unknown;
	readonly headers: readonly (string | null)[];
}> {
	return {
		status: response.status,
		body: await response.json(),
		headers: [
			response.headers.get('cache-control'),
			response.headers.get('x-content-type-options'),
		],
	};
}

it('a custody read the store cannot answer is 503 authorization-unavailable, not a refused proof', async (): Promise<void> => {
	// Arrange
	const edge = mintEdge();

	// Act
	const response = await edge.mint({ client: 'cli', headers: cliHeaders, body: '{}' });

	// Assert
	expect(await answerOf(response)).toEqual({
		status: 503,
		body: { error: 'authorization-unavailable' },
		headers: ['no-store', 'nosniff'],
	});
	expect(edge.storeQueries()).toBeGreaterThan(0);
	expect(edge.fleetCalls()).toBe(0);
});

it('a huge body from another Origin is refused 403 without reading one byte of it', async (): Promise<void> => {
	// Arrange
	const edge = mintEdge();
	const streamed = streamedBody(64);

	// Act
	const response = await edge.mint({
		client: 'web',
		headers: { ...browserHeaders, origin: 'https://attacker.example.invalid' },
		body: streamed.body,
	});

	// Assert
	expect(await answerOf(response)).toEqual({
		status: 403,
		body: { error: 'origin-refused' },
		headers: ['no-store', 'nosniff'],
	});
	expect(streamed.pulled()).toBe(0);
	expect([edge.storeQueries(), edge.fleetCalls()]).toEqual([0, 0]);
});

it.each<{ readonly client: PersonLinkClient; readonly headers: Readonly<Record<string, string>> }>([
	{ client: 'web', headers: browserHeaders },
	{ client: 'cli', headers: cliHeaders },
	{ client: 'tui-gateway', headers: cliHeaders },
])(
	'$client: a chunked body past 1024 bytes is refused 413 as it streams, with no provider or central effect',
	async ({ client, headers }): Promise<void> => {
		// Arrange
		const edge = mintEdge();
		const streamed = streamedBody(64);

		// Act
		const response = await edge.mint({ client, headers, body: streamed.body });

		// Assert: reading stopped at the first chunk past the cap.
		expect(await answerOf(response)).toEqual({
			status: 413,
			body: { error: 'request-too-large' },
			headers: ['no-store', 'nosniff'],
		});
		expect(streamed.pulled()).toBe(2);
		expect([edge.storeQueries(), edge.fleetCalls()]).toEqual([0, 0]);
	},
);

it('a declared Content-Length past 1024 bytes is refused 413 before any byte is read', async (): Promise<void> => {
	// Arrange
	const edge = mintEdge();
	const streamed = streamedBody(2);

	// Act
	const response = await edge.mint({
		client: 'web',
		headers: { ...browserHeaders, 'content-length': '2048' },
		body: streamed.body,
	});

	// Assert
	expect((await answerOf(response)).status).toBe(413);
	expect(streamed.pulled()).toBe(0);
	expect([edge.storeQueries(), edge.fleetCalls()]).toEqual([0, 0]);
});

it('a JSON body within the cap is read and the mint goes on to authenticate', async (): Promise<void> => {
	// Arrange
	const edge = mintEdge();

	// Act
	const response = await edge.mint({
		client: 'web',
		headers: browserHeaders,
		body: '{"previousAttempt":"not-opened"}',
	});

	// Assert: the control case; past the body, the fixture cookie names no live session.
	expect(await answerOf(response)).toEqual({
		status: 401,
		body: { error: 'session-required' },
		headers: ['no-store', 'nosniff'],
	});
	expect(edge.fleetCalls()).toBe(0);
});

/** A DPoP proof over the CLI mint, signed by a fresh key under `algorithm`, and that key's thumbprint. */
async function mintProof(algorithm: 'ML-DSA-65' | 'ES256' | 'EdDSA'): Promise<{
	readonly proof: string;
	readonly jkt: string;
}> {
	if (algorithm === 'ML-DSA-65') {
		const key = await createPersonProofKey(proofCrypto);
		return {
			proof: await signPersonLinkTokenProof(proofCrypto, {
				key,
				htu: mintUrl,
				accessToken,
				jti: '019a3dce-2000-7000-8000-0000000000d1',
				issuedAtSeconds: 2_208_988_800,
			}),
			jkt: await calculateJwkThumbprint(key.publicJwk),
		};
	}
	const keys = await globalThis.crypto.subtle.generateKey(
		algorithm === 'ES256' ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'Ed25519' },
		true,
		['sign', 'verify'],
	);
	if (!('privateKey' in keys)) throw new Error('Expected a key pair');
	const jwk = await exportJWK(keys.publicKey);
	const ath = Buffer.from(
		await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(accessToken)),
	).toString('base64url');
	const proof = await new SignJWT({
		htm: 'POST',
		htu: mintUrl,
		ath,
		jti: '019a3dce-2000-7000-8000-0000000000d1',
		iat: 2_208_988_800,
	})
		.setProtectedHeader({ alg: algorithm, typ: 'dpop+jwt', jwk })
		.sign(keys.privateKey);
	return { proof, jkt: await calculateJwkThumbprint(jwk) };
}
const mintUrl = `${issuer}/api/fleet/organizations/${organizationId}/ws/cli-token`;

it('signs a pinned gateway token only for a proof over the gateway mint URL', async (): Promise<void> => {
	const edge = mintEdge(true);
	const context = await edge.provider.$context;

	const now = 2_208_988_800;
	const keyId = '019a3dce-2000-7000-8000-000000000010';
	const { pqCrypto, kekDocument, signingKeys } = edge.signing;
	const dbIdentity = signingKeys.expectedDbIdentity;
	const seed = pqCrypto.randomBytes(32);
	const privateKey = await pqCrypto.importMlDsa65Seed(seed);
	const publicKey = await pqCrypto.importMlDsa65PublicKey(
		await pqCrypto.deriveMlDsa65PublicKey(privateKey),
	);
	const sealed = await sealSignInSigningSeed({
		kid: keyId,
		dbIdentity,
		pqCrypto,
		kekDocument,
		seed,
	});
	vi.spyOn(signingKeys, 'readFreshCustodySnapshot').mockResolvedValue({
		state: {
			id: 1,
			dbIdentity,
			lifecycleMode: 'normal',
			restoreEpoch: 0,
			keySetGeneration: 1,
			recoveryStagedKid: null,
			fencedAt: null,
			updatedAt: 0,
		},
		keys: [
			{
				...sealed.row,
				slot: 'active',
				maxOtherExpEpochSeconds: 0,
				maxStatementExpEpochSeconds: 0,
				statementReSignVerifiedAt: null,
				createdAt: 0,
				activatedAt: 0,
				retiredAt: null,
				revokedAt: null,
			},
		],
	});
	vi.spyOn(signingKeys, 'advanceWatermark').mockResolvedValue(true);
	vi.spyOn(context.internalAdapter, 'reserveVerificationValue').mockResolvedValue(true);
	const subjectId = '019a3dce-2000-7000-8000-000000000011';
	const sessionExpiresAt = epochMillisecondsSchema.parse((now + 3600) * 1000);
	vi.spyOn(edge.store.authorizations, 'readPersonFleetSnapshot').mockResolvedValue({
		kind: 'available',
		value: {
			sessionExpiresAt,
			organizationId,
			confirmation: { kind: 'unconfirmed' },
			memberRole: 'member',
			subject: { id: subjectId, revision: 1, state: 'active' },
			organizationFence: {
				revision: 1,
				state: 'active',
				permissionPolicyDigest: fleetPermissionPolicyDigest,
			},
		},
	});
	const key = await createPersonProofKey(proofCrypto);
	const credential = await new SignJWT({
		client_id: 'fleet',
		azp: 'fleet',
		scope: 'fleet:admin',
		jti: 'access',
		iss: issuer,
		aud: 'https://central.example.invalid/admin',
		sub: '019a3dce-2000-7000-8000-000000000012',
		sid: '019a3dce-2000-7000-8000-000000000013',
		iat: now,
		exp: now + 300,
		token_profile: 'person-fleet',
		organization_id: organizationId,
		authorization_subject_id: subjectId,
		person_revision: 1,
		organization_revision: 1,
		permission_policy_digest: fleetPermissionPolicyDigest,
		permissions: [],
		session_expires_at_ms: sessionExpiresAt,
		authorization_snapshot_at_ms: now * 1000,
		authorization_snapshot_valid_until_ms: (now + 300) * 1000,
		cnf: { jkt: await calculateJwkThumbprint(key.publicJwk) },
	})
		.setProtectedHeader({ alg: 'ML-DSA-65', typ: 'at+jwt', kid: keyId })
		.sign(privateKey);
	const targetMachineId = '019a3dce-2000-7000-8000-000000000014';
	const mint = async (htu: string): Promise<Response> =>
		edge.mint({
			client: 'tui-gateway',
			body: JSON.stringify({ targetMachineId }),
			headers: {
				'content-type': 'application/json',
				authorization: `DPoP ${credential}`,
				dpop: await signPersonLinkTokenProof(proofCrypto, {
					key,
					htu,
					jti: '019a3dce-2000-7000-8000-000000000015',
					issuedAtSeconds: now,
					accessToken: credential,
				}),
			},
		});
	expect(await answerOf(await mint(mintUrl))).toEqual({
		status: 401,
		body: { error: 'proof-refused' },
		headers: ['no-store', 'nosniff'],
	});
	expect(edge.fleetCalls()).toBe(0);
	const response = await mint(
		`${issuer}/api/fleet/organizations/${organizationId}/ws/tui-gateway-token`,
	);
	expect(response.status).toBe(200);
	const { token, url } = personLinkTokenAnswerSchema.parse(await response.json());
	expect(url).toBe(`wss://central.example.invalid/v1/organizations/${organizationId}/ws/cli`);
	const verified = await jwtVerify(token, publicKey, {
		issuer,
		audience: 'https://central.example.invalid/ws-cli',
		algorithms: ['ML-DSA-65'],
		currentDate: new Date(now * 1000),
	});
	expect(verified.payload).toMatchObject({
		token_profile: 'person-ws-tui-gateway',
		target_machine_id: targetMachineId,
	});
	expect(edge.fleetCalls()).toBe(1);
});

it.each<{ readonly algorithm: 'ML-DSA-65' | 'ES256' | 'EdDSA'; readonly accepted: boolean }>([
	{ algorithm: 'ML-DSA-65', accepted: true },
	{ algorithm: 'ES256', accepted: false },
	{ algorithm: 'EdDSA', accepted: false },
])(
	'a CLI mint proof bound to the token key is accepted only under ML-DSA-65: $algorithm',
	async ({ algorithm, accepted }): Promise<void> => {
		// Arrange: a proof that is valid in every other respect for this POST and token.
		const { proof, jkt } = await mintProof(algorithm);

		// Act
		const verified = await verifyPersonLinkMintProof({
			proof,
			url: mintUrl,
			accessToken,
			expectedJkt: jkt,
			nowSeconds: 2_208_988_800,
			replayStore: { reserve: () => true },
		}).then(
			(): 'accepted' => 'accepted',
			(error: unknown): 'refused' | 'failed' => (isDpopProofError(error) ? 'refused' : 'failed'),
		);

		// Assert
		expect(verified).toBe(accepted ? 'accepted' : 'refused');
	},
);

it('rejects oversized proofs before token verification and before Better Auth even on direct calls', async () => {
	const edge = mintEdge();
	const token = vi.spyOn(edge.signing.tokenSigner, 'verifyToken');
	const verifier = vi.mocked(verifyDpopProof);
	verifier.mockClear();
	const proof = 'a'.repeat(12_289);
	const answer = await edge.mint({
		client: 'cli',
		headers: { ...cliHeaders, dpop: proof },
		body: '{}',
	});
	expect(await answerOf(answer)).toEqual({
		status: 401,
		body: { error: 'proof-refused' },
		headers: ['no-store', 'nosniff'],
	});
	expect(token).not.toHaveBeenCalled();
	await expect(
		verifyPersonLinkMintProof({
			proof,
			url: mintUrl,
			accessToken,
			expectedJkt: 'unused',
			nowSeconds: 2_208_988_800,
			replayStore: { reserve: () => true },
		}),
	).rejects.toMatchObject({ code: 'invalid_dpop_proof' });
	expect(verifier).not.toHaveBeenCalled();
});
