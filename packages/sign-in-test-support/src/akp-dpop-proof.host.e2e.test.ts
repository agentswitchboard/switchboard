import { createHash } from 'node:crypto';

import {
	mcpPortalTokenPath,
	personLinkTokenPath,
	type PersonProofKey,
} from '@agent-collaboration/sign-in-core';
import {
	createMemoryProofKeyStore,
	refreshFleetCli,
	signInFleetCli,
	type FleetCliSession,
} from '@agent-collaboration/sign-in-owner-cli';
import { expect, it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { sendExactly } from '#sign-in-test-support/test-fixtures/direct-person-link';
import {
	setupFleetCli,
	type FleetFixture,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';

useControlledSignInClock();

const tokenPath = '/api/auth/oauth2/token';
const workspaceId = '019a3dce-2000-7000-8000-000000000011';

interface ProofInput {
	readonly fixture: FleetFixture;
	readonly session: FleetCliSession;
	readonly path: string;
	readonly method?: 'GET' | 'POST';
}

function proofParts({ fixture, session, path, method }: ProofInput): {
	readonly header: {
		readonly typ: string;
		readonly alg: string;
		readonly jwk: PersonProofKey['publicJwk'];
	};
	readonly claims: Readonly<Record<string, string | number>>;
	readonly ath: string;
	readonly payload: Readonly<Record<string, string | number>>;
} {
	const header = { typ: 'dpop+jwt', alg: 'ML-DSA-65', jwk: session.key.publicJwk };
	const claims = {
		jti: fixture.io.nextId(),
		htm: method ?? 'POST',
		htu: new URL(path, fixture.target.issuer).toString(),
		iat: Math.floor(fixture.io.now() / 1000),
	};
	const ath = createHash('sha256').update(session.accessToken).digest('base64url');
	return { header, claims, ath, payload: path === tokenPath ? claims : { ...claims, ath } };
}

// Sign the original JSON, including duplicate members. A refusal cannot be explained
// by modifying the signing input after the signature was made.
async function signedProof(
	key: PersonProofKey,
	header: unknown,
	payload: unknown,
): Promise<string> {
	const part = (value: unknown): string =>
		Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
	const input = part(header) + '.' + part(payload);
	const signature = await globalThis.crypto.subtle.sign(
		{ name: 'ML-DSA-65' },
		key.privateKey,
		new TextEncoder().encode(input),
	);
	return input + '.' + Buffer.from(signature).toString('base64url');
}

function malformedParts(input: ProofInput): readonly [string, unknown, unknown][] {
	const { header, claims, payload, ath } = proofParts(input);
	const { jwk } = header;
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
	const last = alphabet.indexOf(jwk.pub.slice(-1));
	const alias = jwk.pub.slice(0, -1) + alphabet.charAt(last + 1);
	expect(Buffer.from(alias, 'base64url').equals(Buffer.from(jwk.pub, 'base64url'))).toBe(true);
	const text = JSON.stringify(header);
	const cases: [string, unknown, unknown][] = [
		['extra header', { ...header, kid: 'extra' }, payload],
		['duplicate jwk', text.replace('"jwk":', '"jwk":{},"jwk":'), payload],
		['escaped pub', text.replace('"pub":', '"\\u0070ub":"first","pub":'), payload],
		['duplicate jti', header, JSON.stringify(payload).replace('"jti":', '"jti":"first","jti":')],
		['extra claim', header, { ...payload, foo: true }],
		['wrong ath profile', header, input.path === tokenPath ? { ...claims, ath } : claims],
		['trailing bits', { ...header, jwk: { ...jwk, pub: alias } }, payload],
		['algorithm mismatch', { ...header, jwk: { ...jwk, alg: 'ML-DSA-44' } }, payload],
		['missing algorithm', { ...header, jwk: { kty: jwk.kty, pub: jwk.pub } }, payload],
	];
	for (const size of [1951, 1953])
		cases.push([
			'length ' + String(size),
			{ ...header, jwk: { ...jwk, pub: Buffer.alloc(size).toString('base64url') } },
			payload,
		]);
	for (const field of [
		'priv',
		'd',
		'p',
		'q',
		'dp',
		'dq',
		'qi',
		'oth',
		'k',
		'kid',
		'ext',
		'key_ops',
	])
		cases.push([field, { ...header, jwk: { ...jwk, [field]: 'extra' } }, payload]);
	for (const alg of ['ES256', 'EdDSA', 'RS256']) cases.push([alg, { ...header, alg }, payload]);
	return cases;
}

it('advertises ML-DSA-65 only at issuer-root OAuth discovery and keeps OIDC closed', async () => {
	const { harness } = await setupFleetCli();
	try {
		const root = await harness.auth('/.well-known/oauth-authorization-server', { method: 'GET' });
		expect(root.status).toBe(200);
		expect(await root.json()).toMatchObject({ dpop_signing_alg_values_supported: ['ML-DSA-65'] });
		const provider = await harness.auth('/api/auth/.well-known/oauth-authorization-server', {
			method: 'GET',
		});
		expect(provider.status).toBe(404);
		expect(
			(await harness.auth('/.well-known/openid-configuration', { method: 'GET' })).status,
		).toBe(404);
	} finally {
		await harness.close();
	}
});

it('keeps userinfo closed and mints on the longest route after refresh', async () => {
	const fixture = await setupFleetCli();
	const { io, target, harness } = fixture;
	try {
		harness.centralProvisioning.replyWith('provisioned');
		const store = createMemoryProofKeyStore(io.crypto);
		await signInFleetCli({ target, store, io });
		const session = await refreshFleetCli({ target, store, io });
		if (!session) throw new Error('Missing refreshed session');
		const authorization = 'DPoP ' + session.accessToken;
		for (const method of ['GET', 'POST'] as const) {
			const path = '/api/auth/oauth2/userinfo';
			const { header, payload } = proofParts({ fixture, session, path, method });
			const dpop = await signedProof(session.key, header, payload);
			expect((await harness.auth(path, { method, headers: { authorization, dpop } })).status).toBe(
				404,
			);
		}
		const path = personLinkTokenPath({
			organizationId: target.organizationId,
			client: 'tui-gateway',
		});
		const { header, payload } = proofParts({ fixture, session, path });
		const dpop = await signedProof(session.key, header, payload);
		expect(dpop.length).toBeGreaterThan(8000);
		const minted = await sendExactly({
			method: 'POST',
			url: new URL(path, target.issuer),
			headers: { authorization, dpop, 'content-type': 'application/json' },
			body: JSON.stringify({ targetMachineId: workspaceId }),
		});
		expect(minted.status).toBe(200);
	} finally {
		await harness.close();
	}
});

it.each(['token', 'cli', 'tui-gateway', 'portal'] as const)(
	'refuses signed out-of-profile proofs on %s',
	async (route) => {
		const fixture = await setupFleetCli();
		const { io, target, harness } = fixture;
		try {
			const { organizationId, issuer } = target;
			if (route === 'token') {
				const nonPost = await harness.auth(tokenPath, {
					method: 'GET',
					headers: { dpop: 'malformed' },
				});
				expect(nonPost.status).toBe(404);
			}
			const path =
				route === 'token'
					? tokenPath
					: route === 'portal'
						? mcpPortalTokenPath({ organizationId, workspaceId })
						: personLinkTokenPath({ organizationId, client: route });
			const store = createMemoryProofKeyStore(io.crypto);
			const session = await signInFleetCli({ target, store, io });
			const saved = await store.load();
			if (!saved) throw new Error('Missing refresh credential');
			const body =
				route === 'token'
					? new URLSearchParams({
							grant_type: 'refresh_token',
							client_id: target.ownerFleetCliClientId,
							resource: target.centralAdminAudience,
							refresh_token: saved.refreshToken,
						}).toString()
					: JSON.stringify(route === 'tui-gateway' ? { targetMachineId: workspaceId } : {});
			const refuse = async (label: string, dpop: string): Promise<void> => {
				const answer = await sendExactly({
					url: new URL(path, issuer),
					method: 'POST',
					body,
					headers:
						route === 'token'
							? { 'content-type': 'application/x-www-form-urlencoded', dpop }
							: {
									'content-type': 'application/json',
									authorization: 'DPoP ' + session.accessToken,
									dpop,
								},
				});
				expect(answer.status, label).toBe(route === 'token' ? 400 : 401);
				expect(answer.headers.get('cache-control'), label).toBe('no-store');
				expect(answer.body, label).toEqual(
					route === 'token'
						? {
								error: 'invalid_dpop_proof',
								error_description: 'Invalid ML-DSA-65 DPoP proof envelope.',
							}
						: { error: 'proof-refused' },
				);
			};
			for (const [label, header, payload] of malformedParts({ fixture, session, path }))
				await refuse(label, await signedProof(session.key, header, payload));
			await refuse('oversized', 'A'.repeat(12_289));
			if (route === 'token') expect(await refreshFleetCli({ target, store, io })).not.toBeNull();
		} finally {
			await harness.close();
		}
	},
);
