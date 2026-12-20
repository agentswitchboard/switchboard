import { createHash, createHmac } from 'node:crypto';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import {
	centralAccountRequestSchema,
	derivePkceCodeChallengeS256,
	generatePkceVerifier,
	type CentralAccountRequest,
} from '@agent-collaboration/tool-vault-core';
import { afterAll, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import {
	createNodeVaultOAuthCallbackClient,
	startNodeVaultOAuthUnixListener,
} from '#node-host/mcp-portal-server/index';
import { openNodeOrgVaultDirectory } from '#node-host/mcp-portal-server/node-org-vault-directory';
import { oidcSigningKey } from '#node-host/test-fixtures/oidc-signing-key';

import {
	epochMillisecondsSchema,
	user,
	session,
	type SignInDatabaseFactory,
} from '../../../sign-in-core/dist/index.js';
import {
	syntheticRootKeyRing,
	syntheticUuidV7,
	orgA as orgId,
	alice,
	accountLinear as accountId,
	connectorLinear as connectorId,
} from '../../../tool-vault-core/src/vault-store-test-fixture.js';

const issuer = 'https://localhost:9000';
const callbackPath = '/oauth/connectors/callback';
const provider = 'https://auth.example.invalid';
const now = epochMillisecondsSchema.parse(2_208_988_800_000);
const rootKeyRing = syntheticRootKeyRing(1);
const rootKeyRingJson = JSON.stringify(rootKeyRing);
const vaultEnvironment = 'node-test';
const ceremonyId = syntheticUuidV7(701);
const target = {
	accountId,
	accountGeneration: 1,
	allowedHosts: ['api.example.invalid'],
	targetHost: 'api.example.invalid',
};
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(now);
afterAll(() => vi.useRealTimers());

// Load the built sibling host at runtime so its JSX source graph stays outside tool-host-node.
const hostEntry = new URL('../../../sign-in-host-node/dist/index.js', import.meta.url);
const startedHost = z.object({
	kind: z.literal('started'),
	host: z.object({
		address: z.instanceof(URL),
		close: z.custom<() => Promise<void>>((value) => typeof value === 'function'),
		configuration: z.object({
			secret: z.string(),
			openDatabase: z.custom<SignInDatabaseFactory>((value) => typeof value === 'function'),
		}),
	}),
});
async function signedInCookie(
	host: z.infer<typeof startedHost>['host'],
	personId: string,
	sequence: number,
): Promise<string> {
	const database = host.configuration.openDatabase();
	const dates = { createdAt: new Date(now), updatedAt: new Date(now) };
	const token = 'synthetic-session-' + sequence;
	await database.insert(user).values({
		...dates,
		id: personId,
		name: 'Person',
		email: 'person' + sequence + '@example.invalid',
		emailVerified: true,
	});
	await database.insert(session).values({
		...dates,
		id: syntheticUuidV7(sequence),
		userId: personId,
		token,
		expiresAt: new Date(now + 3600000),
	});
	const signature = createHmac('sha256', host.configuration.secret).update(token).digest('base64');
	return '__Secure-better-auth.session_token=' + encodeURIComponent(token + '.' + signature);
}

async function begin(directory: string): Promise<{ state: string; challenge: string }> {
	const vaults = openNodeOrgVaultDirectory({ directory, rootKeyRing, vaultEnvironment });
	try {
		const vault = vaults.sessionFor(orgId);
		if (!vault) throw new Error('Missing test organization');
		expect(
			await vault.store.saveOAuthClient({
				nowMs: now,
				client: {
					clientConfigId: syntheticUuidV7(702),
					connectorId,
					clientMode: 'platform_app',
					allowedHosts: target.allowedHosts,
					issuerUrl: provider,
					tokenEndpointUrl: provider + '/token',
					clientId: 'fixture-client',
					clientSecret: null,
				},
			}),
		).toEqual({ ok: true });
		expect(vault.store.inspectOrgKeyLifecycle()).toEqual({ state: 'uninitialized' });
		const pkceVerifier = generatePkceVerifier();
		const result = await vault.store.createOAuthCeremony({
			ceremonyId,
			accountId,
			personId: alice,
			connectorId,
			expectedPriorGeneration: 0,
			targetGeneration: 1,
			pkceVerifier,
			nowMs: now,
			expiresAtMs: now + 60000,
		});
		if (!result.ok) throw new Error(result.reason);
		expect(result.sealedState).toMatch(/^osv2[.]/u);
		expect(vault.store.inspectOrgKeyLifecycle()).toMatchObject({
			state: 'ready',
			generations: [{ generationNumber: 1, status: 'active' }],
		});
		return {
			state: result.sealedState,
			challenge: await derivePkceCodeChallengeS256(pkceVerifier),
		};
	} finally {
		vaults.close();
	}
}

it.each(['connected', 'pending', 'wrong signature', 'private JWKS'] as const)(
	'completes a live cookie callback through Node Vault and reopens %s state',
	async (outcome) => {
		// Leave space for the listener's private bind name under the Unix socket path limit.
		const root = await mkdtemp(tmpdir() + sep);
		onTestFinished(async () => await rm(root, { recursive: true, force: true }));
		await chmod(root, 0o700);
		const { state, challenge } = await begin(root);
		const algorithm = outcome === 'pending' ? 'RS256' : 'EdDSA';
		const signingKey = oidcSigningKey(algorithm);
		const idToken = (outcome === 'wrong signature' ? oidcSigningKey(algorithm) : signingKey).issue({
			iss: provider,
			sub: 'verified-subject',
			aud: 'fixture-client',
			exp: now / 1000 + 300,
		});
		const jwksHost =
			outcome === 'private JWKS' ? 'private.example.invalid' : 'keys.example.invalid';
		const metadataRequests: string[] = [];
		const exchanges: URLSearchParams[] = [];
		const activations: CentralAccountRequest[] = [];
		const unexpected: string[] = [];
		const peer = createServer((request, response) => {
			const chunks: Buffer[] = [];
			request.on('data', (chunk: Buffer) => chunks.push(chunk));
			request.on('end', () => {
				const body = Buffer.concat(chunks).toString();
				response.setHeader('content-type', 'application/json');
				if (request.method === 'GET' && request.url === '/.well-known/openid-configuration') {
					response.end(
						JSON.stringify({ issuer: provider, jwks_uri: 'https://' + jwksHost + '/keys' }),
					);
					return;
				}
				if (request.method === 'GET' && request.url === '/keys') {
					response.end(JSON.stringify({ keys: [signingKey.jwk] }));
					return;
				}
				if (request.method === 'POST' && request.url === '/token') {
					const form = new URLSearchParams(body);
					exchanges.push(form);
					const actual = createHash('sha256')
						.update(form.get('code_verifier') ?? '')
						.digest('base64url');
					if (
						actual !== challenge ||
						form.get('code') !== 'fixture-code' ||
						form.get('redirect_uri') !== issuer + callbackPath
					) {
						response.writeHead(400).end(JSON.stringify({ error: 'invalid_grant' }));
						return;
					}
					response.end(
						JSON.stringify({
							id_token: idToken,
							access_token: 'fixture-access',
							refresh_token: 'fixture-refresh',
							scope: 'issues:write',
							expires_in: 3600,
						}),
					);
					return;
				}
				if (
					request.method === 'POST' &&
					request.url === '/internal/mcp-portal' &&
					request.headers['x-central-entry'] === 'private-mcp-portal'
				) {
					const parsed = centralAccountRequestSchema.safeParse(JSON.parse(body));
					if (parsed.success) {
						activations.push(parsed.data);
						if (outcome === 'pending') response.writeHead(503).end();
						else
							response.end(
								JSON.stringify({
									result: 'accountActivated',
									accountId,
									accountGeneration: 1,
									alreadyActivated: false,
								}),
							);
						return;
					}
				}
				unexpected.push(request.url ?? 'unknown');
				response.writeHead(400).end();
			});
		});
		await new Promise<void>((resolve, reject) => {
			peer.once('error', reject);
			peer.listen(0, '127.0.0.1', resolve);
		});
		onTestFinished(
			async () =>
				await new Promise<void>((resolve) => {
					peer.close(() => resolve());
					peer.closeAllConnections();
				}),
		);
		const address = peer.address();
		if (!address || typeof address === 'string') throw new Error('No peer port');
		const origin = 'http://127.0.0.1:' + address.port;
		let vaultNow: number = now;
		const vault = createNodeVaultOAuthCallbackClient({
			vaultDirectory: root,
			rootKeyRingJson,
			vaultEnvironment,
			nowMs: () => vaultNow,
			central: { kind: 'loopback', origin },
			outbound: {
				resolveHostAddresses: async (hostname) =>
					hostname === 'private.example.invalid'
						? ['10.0.0.5']
						: hostname === 'keys.example.invalid' || hostname === 'auth.example.invalid'
							? ['93.184.216.34']
							: [],
				fetch: async (url, init) => {
					if (init.method === 'GET') metadataRequests.push(url);
					else expect(url).toBe(provider + '/token');
					expect(init.resolvedAddresses).toEqual(['93.184.216.34']);
					expect(init.redirect).toBe('manual');
					return await fetch(origin + new URL(url).pathname, {
						method: init.method,
						headers: init.headers,
						...(init.method === 'POST' ? { body: init.body } : {}),
						redirect: init.redirect,
						signal: init.signal,
					});
				},
			},
		});
		onTestFinished(() => vault.close());
		const vaultOAuthSocketPath = join(root, 'vault.sock');
		const listener = await startNodeVaultOAuthUnixListener({
			socketPath: vaultOAuthSocketPath,
			callbackClient: vault,
		});
		onTestFinished(async () => await listener.close());
		const settings = {
			dbIdentity: syntheticUuidV7(706),
			keyWrapKeks: [
				{ kek_id: syntheticUuidV7(707), generation: 1, role: 'write', key_b64url: 'A'.repeat(43) },
			],
			vaultOAuthSocketPath,
			stateDirectory: join(root, 'state'),
			centralSocketPath: join(root, 'signin.sock'),
			port: 0,
			configuration: {
				issuer,
				mode: 'private',
				ownerEmail: 'owner@example.invalid',
				toolPortalOrigin: 'https://portal.example.invalid',
				managementAudience: 'https://portal.example.invalid/management',
				centralIdentityAudience: 'https://central.example.invalid/identity',
				centralAdminAudience: 'https://central.example.invalid/admin',
				centralWebLinkAudience: 'central-web-fixture',
				centralCliLinkAudience: 'central-cli-fixture',
				centralWebSocketOrigin: 'wss://central.example.invalid',
				centralPublicOrigin: 'https://central.example.invalid',
				adminPageClientId: 'fixture-admin-page',
				ownerFleetCliClientId: 'fixture-owner-fleet-cli',
				organizationStatementLifetimeSeconds: 10_368_000,
				organizationIds: [orgId],
				ownerCliClientId: 'fixture-owner-cli',
				ownerCliRedirectUri: 'http://127.0.0.1/callback',
				turnstile: { kind: 'local', siteKey: 'fixture-site-key' },
			},
			secret: 'fixture-sign-in-secret-'.repeat(2),
			google: { clientId: 'fixture-google', clientSecret: 'fixture-google-secret' },
			github: { clientId: 'fixture-github', clientSecret: 'fixture-github-secret' },
		};
		const entry: unknown = await import(hostEntry.href);
		if (
			!entry ||
			typeof entry !== 'object' ||
			!('startNodeSignInHost' in entry) ||
			typeof entry.startNodeSignInHost !== 'function'
		)
			throw new Error('Missing Node Sign-in entry');
		const { host } = startedHost.parse(
			await entry.startNodeSignInHost({
				settings,
				clock: { now: () => now },
			}),
		);
		onTestFinished(async () => await host.close());
		const owner = await signedInCookie(host, alice, 703);
		const other = await signedInCookie(host, syntheticUuidV7(705), 704);
		async function visit(cookie: string, sealedState: string): Promise<string | null> {
			const url = new URL(callbackPath, host.address);
			url.searchParams.set('state', sealedState);
			url.searchParams.set('code', 'fixture-code');
			const answer = await fetch(url, { headers: { cookie }, redirect: 'manual' });
			expect(answer.status).toBe(303);
			expect(answer.headers.get('referrer-policy')).toBe('no-referrer');
			expect(await answer.text()).toBe('');
			return answer.headers.get('location');
		}
		const error = issuer + '/api/auth/error?error=connector_';
		expect(await visit(other, state)).toBe(error + 'person_mismatch');
		expect(await visit(owner, state + 'XX')).toBe(error + 'state_invalid');
		vaultNow = now + 60001;
		expect(await visit(owner, state)).toBe(error + 'state_expired');
		vaultNow = now;
		expect(exchanges).toHaveLength(0);
		expect(activations).toHaveLength(0);
		const refused = outcome === 'wrong signature' || outcome === 'private JWKS';
		expect(await visit(owner, state)).toBe(
			refused ? error + 'identity_unverified' : issuer + '/owner-ready?connector=' + outcome,
		);
		expect(metadataRequests).toEqual([
			provider + '/.well-known/openid-configuration',
			...(outcome === 'private JWKS' ? [] : ['https://keys.example.invalid/keys']),
		]);
		expect(await visit(owner, state)).toBe(error + 'state_replayed');
		expect(exchanges).toHaveLength(1);
		expect(exchanges[0]?.get('grant_type')).toBe('authorization_code');
		expect(exchanges[0]?.get('client_id')).toBe('fixture-client');
		expect(activations).toEqual(
			refused
				? []
				: [
						{
							organizationId: orgId,
							call: {
								operation: 'activateAccount',
								accountId,
								ceremonyId,
								expectedPriorGeneration: 0,
								targetGeneration: 1,
								providerSubject: 'verified-subject',
								grantedScopes: ['issues:write'],
								pinnedHosts: target.allowedHosts,
							},
						},
					],
		);
		expect(unexpected).toEqual([]);
		await listener.close();
		vault.close();
		const reopened = openNodeOrgVaultDirectory({ directory: root, rootKeyRing, vaultEnvironment });
		onTestFinished(() => reopened.close());
		const unlocked = await reopened.access.unlockForArmedDispatch(orgId, target);
		const pending = reopened.sessionFor(orgId)?.store.listCeremoniesPendingCentralSync();
		if (outcome === 'connected') {
			expect(unlocked).toMatchObject({
				ok: true,
				credential: { accessToken: 'fixture-access', credentialVersion: 1 },
			});
			expect(
				await reopened.access.unlockForArmedDispatch(orgId, {
					...target,
					targetHost: new URL(provider).host,
				}),
			).toEqual({ ok: false, reason: 'host_not_allowed' });
			expect(pending).toEqual([]);
		} else {
			expect(unlocked).toEqual({ ok: false, reason: 'not_found' });
			expect(pending).toEqual(refused ? [] : [ceremonyId]);
		}
	},
);
