import { isDpopProofError } from '@better-auth/core/oauth2';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { calculateJwkThumbprint, exportJWK, SignJWT } from 'jose';
import { expect, it } from 'vitest';

import {
	respondToPersonLinkMint,
	verifyPersonLinkMintProof,
} from '#sign-in-core/better-auth/person-link-mint-edge';
import { createSignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import type { PersonLinkClient } from '#sign-in-core/contracts/person-link-token';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import type { RunOrganizationFleetCall } from '#sign-in-core/organizations/organization-fleet-call';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';

const issuer = 'https://sign-in.invalid';
const organizationId = '22222222-2222-7222-8222-222222222222';

/**
 * The real mint edge over the real provider, whose every store read fails: anything that reaches
 * the store answers unavailable, so a refusal before it proves nothing was read. `storeQueries`
 * counts every read but the provider's own startup read of its OAuth resource.
 */
function mintEdge(): {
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
	const runFleetCall: RunOrganizationFleetCall = async () => {
		fleetCalls += 1;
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
	return {
		storeQueries: () => storeQueries,
		fleetCalls: () => fleetCalls,
		mint: async ({ client, headers, body }) =>
			respondToPersonLinkMint({
				request: new Request(
					`${issuer}/api/fleet/organizations/${organizationId}/ws/${client}-token`,
					{ method: 'POST', headers, body, duplex: 'half' },
				),
				client,
				organizationSegment: organizationId,
				configuration,
				platform,
				store,
				provider: createSignInProvider({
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
				}),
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
const accessToken = [{ alg: 'EdDSA', typ: 'at+jwt', kid: 'fixture-key' }, { sub: 'fixture' }]
	.map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
	.concat('c2lnbmF0dXJl')
	.join('.');
const cliHeaders = {
	'content-type': 'application/json',
	authorization: `DPoP ${accessToken}`,
	dpop: 'fixture-proof',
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

it('a JWKS read the store cannot answer is 503 authorization-unavailable, not a refused proof', async (): Promise<void> => {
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
async function mintProof(algorithm: 'ES256' | 'EdDSA'): Promise<{
	readonly proof: string;
	readonly jkt: string;
}> {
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

it.each<{ readonly algorithm: 'ES256' | 'EdDSA'; readonly accepted: boolean }>([
	{ algorithm: 'ES256', accepted: true },
	{ algorithm: 'EdDSA', accepted: false },
])(
	'a CLI mint proof bound to the token key is accepted only under ES256: $algorithm',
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
