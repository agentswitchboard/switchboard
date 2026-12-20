import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	epochMillisecondsSchema,
	session,
	signInAudit,
	signInSchema,
	twoFactor,
	user,
	type SignInDatabase,
} from '@agent-collaboration/sign-in-core';
import {
	vaultAdminOperatorMintResultSchema,
	type VaultAdminOperatorTokenIssuer,
} from '@agent-collaboration/sign-in-core/better-auth';
import { startNodeSignInHost } from '@agent-collaboration/sign-in-host-node';
import {
	createVaultAdminOperatorTokenVerifier,
	type VaultAdminAction,
	type VaultAdminExpectedScope,
} from '@agent-collaboration/tool-access/contracts';
import { getCookies } from 'better-auth/cookies';
import { makeSignature } from 'better-auth/crypto';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { decodeJwt } from 'jose';
import { Miniflare } from 'miniflare';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { initialSignInTestTime } from '#sign-in-test-support/test-fixtures/controlled-sign-in-time';
import {
	organizationOne as organizationId,
	textBindings,
} from '#sign-in-test-support/test-fixtures/local-auth-configuration';
import {
	applyLocalSignInMigrations,
	localSignInDatabaseId,
	localSignInCompatibilityDate,
} from '#sign-in-test-support/test-fixtures/local-d1-migrations';
import { passkeyConfirmationOptionsSchema } from '#sign-in-test-support/test-fixtures/passkey-browser-ceremonies';
import { loadProofBundles } from '#sign-in-test-support/test-fixtures/proof-bundle-artifacts';
import { loadProofRateLimitBindings } from '#sign-in-test-support/test-fixtures/proof-rate-limit-bindings';
import {
	signingBindings,
	recoveryCaller,
	initializeWorkerKeys,
	signingSettings,
	genesisRequest,
} from '#sign-in-test-support/test-fixtures/signing-key-fixture';
import { createSoftwarePasskeyAuthenticator } from '#sign-in-test-support/test-fixtures/software-passkey-authenticator';
import {
	turnstileTestSiteKey,
	turnstileTestSecret,
} from '#sign-in-test-support/test-fixtures/turnstile-test-keys';
import { clockedWorkerManifest } from '#sign-in-test-support/test-fixtures/worker-module-manifest';

const issuer = 'https://auth.example.invalid';
const audience = 'https://vault-ops.example.invalid';
const sub = '019f0000-0000-7000-8000-00000000d241';
const sid = '019f0000-0000-7000-8000-00000000d240';
const secret = 'synthetic-operator-test-secret-'.repeat(2);
const sessionToken = 'synthetic-enrolled-operator-session';
const confirmationTime = initialSignInTestTime;
const configuration = {
	issuer,
	mode: 'private',
	ownerEmail: 'owner@example.invalid',
	toolPortalOrigin: issuer,
	managementAudience: issuer + '/management',
	centralIdentityAudience: issuer + '/identity',
	centralAdminAudience: issuer + '/fleet',
	centralWebLinkAudience: 'central-ws-web',
	centralCliLinkAudience: 'central-ws-cli',
	centralWebSocketOrigin: 'wss://auth.example.invalid',
	centralPublicOrigin: issuer,
	adminPageClientId: 'fixture-page',
	ownerFleetCliClientId: 'fixture-fleet',
	ownerCliClientId: 'fixture-owner',
	ownerCliRedirectUri: 'http://127.0.0.1/callback',
	organizationStatementLifetimeSeconds: 10_368_000,
	organizationIds: [organizationId],
	turnstile: { kind: 'deployed', siteKey: turnstileTestSiteKey },
	vaultAdminOperator: { allowedPersonIds: [sub], allowedAudiences: [audience] },
};

interface OperatorHost {
	readonly database: SignInDatabase;
	readonly mint: VaultAdminOperatorTokenIssuer['mintVaultAdminOperatorToken'];
	readonly auth: (request: Request) => Promise<Response>;
	readonly keys: (url: string) => Promise<Response>;
	readonly moveTo: (time: number) => Promise<void>;
	readonly close: () => Promise<void>;
}

// Install the fixture clock before importing the unchanged production Worker.
const clockedAuth = `
import {setControlledWorkerTime} from './controlled-date.mjs';
import auth from './application.mjs';
export { OperatorTokenIssuer, SignInJwks, SignInSigningKeyRecovery } from './application.mjs';
export default {
 async fetch(request,env,ctx){
 if(request.method==='POST' && new URL(request.url).pathname==='/__clock'){
 setControlledWorkerTime(await request.json());
 return Response.json({ok:true});
 }
 return auth.fetch(request,env,ctx);
 }
};`;
const caller = `export default {
 async fetch(request,env){
 if(request.method==='GET')return env.SIGN_IN_JWKS.fetch(request);
 return Response.json(await env.OPERATOR_TOKEN_ISSUER.mintVaultAdminOperatorToken(await request.json()));
 }
};`;

async function startWorker(directory: string): Promise<OperatorHost> {
	const root = fileURLToPath(new URL('../../../', import.meta.url));
	const { productionAuth, clock } = await loadProofBundles(root);
	const rateLimits = await loadProofRateLimitBindings(root);
	const resourcePersistencePath = await applyLocalSignInMigrations({
		repositoryRoot: root,
		runtimeDirectory: directory,
	});
	const runtime = new Miniflare({
		resourcePersistencePath,
		telemetry: { enabled: false },
		logRequests: false,
		workers: [
			{
				config: {
					name: 'auth-worker',
					compatibilityDate: localSignInCompatibilityDate,
					compatibilityFlags: ['nodejs_compat', 'webcrypto_modern_algorithms'],
					manifest: clockedWorkerManifest({
						kind: 'storage-proof',
						startup: clockedAuth,
						clock,
						application: productionAuth,
					}),
					env: {
						DB: { type: 'd1', id: localSignInDatabaseId },
						...rateLimits,
						...textBindings({
							...signingBindings,
							SIGN_IN_CONFIGURATION: JSON.stringify(configuration),
							AUTH_SECRET: secret,
							TURNSTILE_SECRET_KEY: turnstileTestSecret,
							GOOGLE_CLIENT_ID: 'fixture',
							GOOGLE_CLIENT_SECRET: 'fixture-secret',
							GITHUB_CLIENT_ID: 'fixture',
							GITHUB_CLIENT_SECRET: 'fixture-secret',
						}),
					},
				},
			},
			recoveryCaller('auth-worker'),
			{
				config: {
					name: 'caller',
					compatibilityDate: localSignInCompatibilityDate,
					manifest: {
						mainModule: 'caller.mjs',
						modules: { 'caller.mjs': { type: 'esm', contents: caller } },
					},
					env: {
						OPERATOR_TOKEN_ISSUER: {
							type: 'worker',
							worker: 'auth-worker',
							exportName: 'OperatorTokenIssuer',
						},
						SIGN_IN_JWKS: { type: 'worker', worker: 'auth-worker', exportName: 'SignInJwks' },
					},
				},
			},
		],
	});
	try {
		await runtime.ready;
		await initializeWorkerKeys(runtime);
		const database = drizzle(await runtime.getD1Database('DB', 'auth-worker'), {
			schema: signInSchema,
		});
		const privateCaller = await runtime.getWorker('caller');
		async function auth(request: Request): Promise<Response> {
			const response = await runtime.dispatchFetch(request.url, {
				method: request.method,
				headers: { ...Object.fromEntries(request.headers), 'cf-connecting-ip': '192.0.2.8' },
				redirect: 'manual',
				...(request.body === null ? {} : { body: await request.arrayBuffer() }),
			});
			const headers = new Headers(Object.fromEntries(response.headers));
			headers.delete('set-cookie');
			for (const cookie of response.headers.getSetCookie()) headers.append('set-cookie', cookie);
			return new Response(await response.arrayBuffer(), { status: response.status, headers });
		}
		return {
			database,
			auth,
			mint: async (input) => {
				const response = await privateCaller.fetch(issuer, {
					method: 'POST',
					body: JSON.stringify(input),
				});
				expect(response.status).toBe(200);
				return vaultAdminOperatorMintResultSchema.parse(await response.json());
			},
			keys: async (url) => {
				const response = await privateCaller.fetch(url);
				return new Response(await response.arrayBuffer(), {
					status: response.status,
					headers: Object.fromEntries(response.headers),
				});
			},
			moveTo: async (time) => {
				const response = await auth(
					new Request(issuer + '/__clock', { method: 'POST', body: JSON.stringify(time) }),
				);
				expect(await response.json()).toEqual({ ok: true });
			},
			close: () => runtime.dispose(),
		};
	} catch (error) {
		await runtime.dispose();
		throw error;
	}
}

async function startNode(directory: string): Promise<OperatorHost> {
	let now = confirmationTime - 1000;
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(now);
	const credentials = { clientId: 'fixture', clientSecret: 'fixture-secret' };
	const started = await startNodeSignInHost({
		settings: {
			...signingSettings,
			stateDirectory: directory,
			centralSocketPath: join(directory, 'central.sock'),
			port: 0,
			configuration,
			secret,
			google: credentials,
			github: credentials,
			turnstileSecretKey: turnstileTestSecret,
		},
		clock: { now: () => epochMillisecondsSchema.parse(now) },
	});
	if (started.kind !== 'started') throw new Error(started.reason);
	const { host } = started;
	expect((await host.signingKeyAdmin.initializeEmptyStore(genesisRequest)).kind).toBe('committed');
	// Use the loopback listener while preserving the HTTPS issuer's Host and Origin.
	async function auth(request: Request): Promise<Response> {
		const body = request.body === null ? undefined : await request.text();
		const url = new URL(request.url);
		return new Promise((resolveResponse, reject) => {
			const outgoing = httpRequest(
				new URL(url.pathname + url.search, host.address),
				{
					method: request.method,
					headers: { ...Object.fromEntries(request.headers), host: url.host },
				},
				(incoming) => {
					const headers = new Headers();
					for (const [name, values] of Object.entries(incoming.headersDistinct)) {
						for (const value of values ?? []) headers.append(name, value);
					}
					const chunks: Buffer[] = [];
					incoming.on('data', (chunk: Buffer) => {
						chunks.push(chunk);
					});
					incoming.on('error', reject);
					incoming.on('end', () =>
						resolveResponse(
							new Response(Buffer.concat(chunks), { status: incoming.statusCode ?? 500, headers }),
						),
					);
				},
			);
			outgoing.on('error', reject);
			outgoing.end(body);
		});
	}
	return {
		database: host.configuration.openDatabase(),
		auth,
		mint: host.operatorTokenIssuer.mintVaultAdminOperatorToken,
		keys: (url) => auth(new Request(url)),
		moveTo: async (time) => {
			now = time;
			vi.setSystemTime(time);
		},
		close: () => host.close(),
	};
}

// Fixture prerequisite only. An enrolled operator with a verified app can add a passkey.
async function seedEnrolledOperator(database: SignInDatabase): Promise<void> {
	const at = confirmationTime - 1000;
	const createdAt = new Date(at);
	await database.insert(user).values({
		id: sub,
		email: configuration.ownerEmail,
		name: 'Fixture operator',
		emailVerified: true,
		twoFactorEnabled: true,
		secondFactorSetAt: at,
		createdAt,
		updatedAt: createdAt,
	});
	await database.insert(twoFactor).values({
		id: '019f0000-0000-7000-8000-00000000d242',
		userId: sub,
		secret: 'fixture-only',
		backupCodes: '[]',
		verified: true,
	});
	await database.insert(session).values({
		id: sid,
		userId: sub,
		token: sessionToken,
		createdAt,
		updatedAt: createdAt,
		expiresAt: new Date(at + 86_400_000),
		secondFactorAt: at,
		secondFactorMethod: 'app',
	});
}

async function confirmOperatorPasskey(host: OperatorHost): Promise<void> {
	const authenticator = await createSoftwarePasskeyAuthenticator();
	const cookieName = getCookies({ baseURL: issuer }).sessionToken.name;
	expect(cookieName).toBe('__Secure-better-auth.session_token');
	const cookies = new Map([
		[
			cookieName,
			encodeURIComponent(`${sessionToken}.${await makeSignature(sessionToken, secret)}`),
		],
	]);
	async function ceremony(path: string, body?: unknown): Promise<Response> {
		const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
		const response = await host.auth(
			new Request(issuer + '/api/auth/passkey/' + path, {
				headers: {
					cookie,
					origin: issuer,
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
				},
				...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
			}),
		);
		expect(response.status, path).toBe(200);
		for (const line of response.headers.getSetCookie()) {
			const pair = line.split(';')[0] ?? '';
			const index = pair.indexOf('=');
			if (index > 0) cookies.set(pair.slice(0, index), pair.slice(index + 1));
		}
		return response;
	}
	await host.moveTo(confirmationTime - 500);
	const registration = z
		.object({
			challenge: z.string(),
			rp: z.object({ id: z.string() }),
			authenticatorSelection: z.object({ userVerification: z.literal('required') }),
		})
		.parse(await (await ceremony('generate-register-options')).json());
	await ceremony('verify-registration', {
		name: 'Operator passkey',
		response: authenticator.registrationResponse({
			challenge: registration.challenge,
			rpId: registration.rp.id,
			origin: issuer,
			userVerified: true,
		}),
	});
	await host.moveTo(confirmationTime);
	const { challengeId, options } = passkeyConfirmationOptionsSchema.parse(
		await (await ceremony('confirm-options', {})).json(),
	);
	expect(options.allowCredentials).toEqual([{ id: authenticator.credentialId }]);
	const confirmed = await ceremony('confirm', {
		challengeId,
		response: authenticator.authenticationResponse({
			challenge: options.challenge,
			rpId: options.rpId,
			origin: issuer,
			userVerified: true,
		}),
	});
	expect(await confirmed.json()).toEqual({ status: true });
	expect(
		await host.database
			.select({ method: session.secondFactorMethod, at: session.secondFactorAt })
			.from(session)
			.where(eq(session.id, sid)),
	).toEqual([{ method: 'passkey', at: confirmationTime }]);
}

const base = { sub, sid, audience };
const rotate = { ...base, action: 'rotate', organizationId } as const;
const stepUp = {
	ok: false,
	refusal: {
		kind: 'second-factor-required',
		maxAgeSeconds: 60,
		acr: 'urn:switchboard:2fa:passkey',
	},
};

async function verifyScopes(host: OperatorHost): Promise<void> {
	let now = confirmationTime + 17_450;
	await host.moveTo(now);
	const jwksUrl = new URL('/api/auth/jwks', issuer);
	const verifier = createVaultAdminOperatorTokenVerifier({
		issuer,
		audience,
		allowedPersonIds: [sub],
		now: () => now,
		jwksUrl,
		jwksFetch: (url) => host.keys(url),
	});
	const stampedAt = Math.floor(confirmationTime / 1000);
	const issuedAt = Math.floor(now / 1000);
	expect(stampedAt).toBeLessThan(issuedAt);
	async function verifyAction(action: VaultAdminAction): Promise<void> {
		const scope: VaultAdminExpectedScope =
			action === 'can_retire_root' ? { action } : { action, organizationId };
		const result = await host.mint({ ...base, ...scope });
		if (!result.ok) throw new Error(`${action} refused: ${result.refusal.kind}`);
		const mutation = action !== 'inspect' && action !== 'can_retire_root';
		const organization = action === 'can_retire_root' ? null : organizationId;
		expect(decodeJwt(result.token).second_factor_at).toBe(mutation ? stampedAt : undefined);
		expect(result.secondFactorAtEpochSeconds).toBe(mutation ? stampedAt : null);
		expect(result.issuedAtEpochSeconds).toBe(issuedAt);
		expect(result.expiresAtEpochSeconds).toBe((mutation ? stampedAt : issuedAt) + 300);
		expect(await verifier.verify(result.token, scope)).toEqual({
			kind: 'verified',
			proof: {
				personId: sub,
				action,
				organizationId: organization,
				jti: result.jti,
				issuedAt,
				expiresAt: result.expiresAtEpochSeconds,
				secondFactorAt: result.secondFactorAtEpochSeconds,
			},
		});
		const rows = await host.database
			.select()
			.from(signInAudit)
			.where(eq(signInAudit.requestId, result.jti));
		expect(JSON.stringify(rows).includes(result.token)).toBe(false);
		expect(rows).toEqual([
			{
				id: `${result.jti}:vault-admin-operator-mint`,
				kind: 'vault-admin-operator-mint',
				organizationId: organization,
				actorUserId: sub,
				requestId: result.jti,
				phase: 'minted',
				changeKind: action,
				targetId: audience,
				at: now,
			},
		]);
	}
	// The first issuance creates the provider key used for the remaining scopes.
	await verifyAction('inspect');
	await verifyAction('initialize');
	await verifyAction('rotate');
	await verifyAction('sweep');
	await verifyAction('retire');
	await verifyAction('can_retire_root');
	now = confirmationTime + 60_000;
	await host.moveTo(now);
	const result = await host.mint(rotate);
	if (!result.ok) throw new Error(result.refusal.kind);
	expect((await verifier.verify(result.token, rotate)).kind).toBe('verified');
	now += 1;
	await host.moveTo(now);
	expect(await host.mint(rotate)).toEqual(stepUp);
}

// Negative variants only. These edits never establish a positive confirmation.
async function verifyNegativeVariants(host: OperatorHost): Promise<void> {
	const { database, mint } = host;
	const now = confirmationTime + 60_001;
	async function refuseMethod(method: 'app' | 'recoveryCode'): Promise<void> {
		await database
			.update(session)
			.set({ secondFactorMethod: method, secondFactorAt: now })
			.where(eq(session.id, sid));
		expect(await mint(rotate)).toEqual(stepUp);
	}
	await refuseMethod('app');
	await refuseMethod('recoveryCode');
	await database
		.update(session)
		.set({ secondFactorMethod: 'passkey', secondFactorAt: now + 1 })
		.where(eq(session.id, sid));
	expect(await mint(rotate)).toEqual(stepUp);
	await database
		.update(session)
		.set({ secondFactorMethod: null, secondFactorAt: null })
		.where(eq(session.id, sid));
	expect(await mint(rotate)).toEqual(stepUp);
	await database.update(user).set({ emailVerified: false }).where(eq(user.id, sub));
	expect(await mint(rotate)).toEqual({ ok: false, refusal: { kind: 'session-revoked' } });
	await database.update(user).set({ emailVerified: true }).where(eq(user.id, sub));
	await database
		.update(session)
		.set({ expiresAt: new Date(now) })
		.where(eq(session.id, sid));
	expect(await mint(rotate)).toEqual({ ok: false, refusal: { kind: 'session-expired' } });
	await database.delete(session).where(eq(session.id, sid));
	expect(await mint(rotate)).toEqual({ ok: false, refusal: { kind: 'session-revoked' } });
	expect(
		await database
			.select()
			.from(signInAudit)
			.where(eq(signInAudit.kind, 'vault-admin-operator-mint')),
	).toHaveLength(7);
}

describe.each(['cloudflare', 'node'] as const)('%s operator issuance', (target) => {
	it('requires real UV confirmation for mutations, verifies all scopes and refuses stale or revoked authority', async (): Promise<void> => {
		const directory = await mkdtemp(resolve(tmpdir(), 'operator-mint-'));
		try {
			const host = await (target === 'cloudflare' ? startWorker(directory) : startNode(directory));
			try {
				await seedEnrolledOperator(host.database);
				await host.moveTo(confirmationTime - 1000);
				expect(await host.mint(rotate)).toEqual(stepUp);
				await confirmOperatorPasskey(host);
				const response = await host.auth(
					new Request(issuer + '/api/auth/vault-admin-operator/mint', {
						method: 'POST',
						headers: { 'content-type': 'application/json', origin: issuer },
						body: JSON.stringify(rotate),
					}),
				);
				expect(response.status).toBe(404);
				await verifyScopes(host);
				await verifyNegativeVariants(host);
			} finally {
				await host.close();
			}
		} finally {
			if (target === 'node') vi.useRealTimers();
			await rm(directory, { recursive: true, force: true });
		}
	});
});
