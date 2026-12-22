import Database from 'better-sqlite3';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';

import {
	createCentralPortalRpcClient,
	centralAccountRequestSchema,
	type CentralAccountRequest,
} from '#tool-vault-core/central-portal-rpc-contracts';
import type { NodeVaultSqliteDatabase } from '#tool-vault-core/node-sqlite/node-vault-sqlite-database';
import type { VaultOAuthClientConfig } from '#tool-vault-core/vault-oauth-client-store';
import {
	acquireAndReadCredentialForRefresh,
	commitOAuthRefreshOutcome,
	completeOAuthCallback,
	consumeOAuthCeremonyForExchange,
	exchangeAndVerifyOAuthCallback,
	executeOAuthRefreshExchange,
	refreshCredentialSingleFlight,
	stageAndActivateOAuthCallback,
	verifyRefreshLeaseOwnership,
	retryPendingCeremonyActivations,
	flushPendingHealthProjections,
	type OAuthCallbackOptions,
	type OAuthCallbackRequest,
} from '#tool-vault-core/vault-oauth-coordinator';
import { generatePkceVerifier } from '#tool-vault-core/vault-oauth-protocol';
import { createOrgVaultSession, type OrgVaultSession } from '#tool-vault-core/vault-org-session';
import { seedCredentialThroughCeremony } from '#tool-vault-core/vault-portal-dispatch-test-fixture';
import {
	createTemporaryVaultFile,
	syntheticRootKeyRing,
	vaultEnvironment,
	syntheticUuidV7,
	credentialMaterial,
	accountLinear as accountId,
	connectorLinear as connectorId,
	orgA as orgId,
	orgB,
	alice,
	type TemporaryVaultFile,
} from '#tool-vault-core/vault-store-test-fixture';

const nowMs = 1_800_000_000_000;
const rootKeyRing = syntheticRootKeyRing(1);
const ceremonyId = syntheticUuidV7(701);
const priorCredential = { ok: true, credential: { accessToken: 'prior-token' } };
const promoted = { ok: true, outcome: 'promoted' };
const pendingActivation = { ok: false, reason: 'central_sync_pending', ceremonyId };
const client: VaultOAuthClientConfig = {
	clientConfigId: syntheticUuidV7(702),
	connectorId,
	clientMode: 'platform_app',
	allowedHosts: ['API.LINEAR.EXAMPLE', 'api.linear.example'],
	issuerUrl: 'https://auth.example.invalid',
	tokenEndpointUrl: 'https://auth.example.invalid/tokens',
	clientId: 'fixture-client',
	clientSecret: 'fixture-client-secret',
};
const lease = {
	accountId,
	accountGeneration: 1,
	refreshLeaseId: syntheticUuidV7(703),
	leaseDurationMs: 30000,
};
const target = {
	accountId,
	accountGeneration: 1,
	targetHost: 'api.linear.example',
	allowedHosts: ['api.linear.example'],
};
const activation = {
	accountId,
	ceremonyId,
	expectedPriorGeneration: 1,
	targetGeneration: 2,
	providerSubject: 'verified-user',
	grantedScopes: ['read', 'write'],
	pinnedHosts: target.allowedHosts,
};
const expectedCall = {
	organizationId: orgId,
	call: { operation: 'activateAccount', ...activation },
};

let file: TemporaryVaultFile;
let database: NodeVaultSqliteDatabase;
let session: OrgVaultSession;
let opens: string[];
let exchanges: URLSearchParams[];
let centralCalls: CentralAccountRequest[];
let reply: () => Response;
let postTokens: () => Promise<Response>;
let options: OAuthCallbackOptions;
let callback: OAuthCallbackRequest;
let verifier: string;

function reopen(): void {
	database.close();
	database = file.open(rootKeyRing).database;
	session = createOrgVaultSession({
		orgId,
		rootKeyRing,
		vaultEnvironment,
		transactions: database.transactions,
	});
}

function updateRow(statement: string): void {
	const connection = new Database(file.filePath);
	try {
		expect(connection.prepare(statement).run().changes).toBe(1);
	} finally {
		connection.close();
	}
}

const central = createCentralPortalRpcClient(async (request) => {
	centralCalls.push(centralAccountRequestSchema.parse(await request.json()));
	return reply();
});

async function seed(refreshToken: string | null = 'fixture-refresh'): Promise<void> {
	await seedCredentialThroughCeremony(session.store, {
		ceremonyId: syntheticUuidV7(700),
		personId: alice,
		accountId,
		connectorId,
		targetGeneration: 1,
		nowMs,
		material: credentialMaterial('prior-token', {
			refreshToken,
			accessExpiresAtMs: nowMs + 3600000,
		}),
	});
}
async function begin(): Promise<OAuthCallbackRequest> {
	const created = await session.store.createOAuthCeremony({
		ceremonyId,
		accountId,
		connectorId,
		personId: alice,
		expectedPriorGeneration: 1,
		targetGeneration: 2,
		nowMs,
		expiresAtMs: nowMs + 900000,
		pkceVerifier: verifier,
	});
	if (!created.ok) throw new Error(created.reason);
	return {
		sessionPersonId: alice,
		state: created.sealedState,
		code: 'fixture-code',
		redirectUri: 'https://sign-in.invalid/callback',
	};
}
const finishCallback = (): ReturnType<typeof completeOAuthCallback> =>
	completeOAuthCallback(options, callback);
function consumeCallback(): ReturnType<typeof consumeOAuthCeremonyForExchange> {
	return consumeOAuthCeremonyForExchange({
		session,
		sealedState: callback.state,
		sessionPersonId: callback.sessionPersonId,
		nowMs,
	});
}
async function finishSplitCallback(): ReturnType<typeof completeOAuthCallback> {
	const consumed = structuredClone(await consumeCallback());
	if (!consumed.ok) return consumed;
	const { code, redirectUri, sessionPersonId } = callback;
	const exchanged = await exchangeAndVerifyOAuthCallback(options, {
		...consumed,
		code,
		redirectUri,
		sessionPersonId,
	});
	if (!exchanged.ok) return exchanged;
	return stageAndActivateOAuthCallback({
		session,
		central,
		nowMs: options.nowMs,
		ceremonyId: consumed.ceremonyId,
		material: structuredClone(exchanged.material),
	});
}
function release(accountGeneration = 1): ReturnType<OrgVaultSession['unlockForArmedDispatch']> {
	return session.unlockForArmedDispatch({ ...target, accountGeneration });
}
function refresh(): ReturnType<typeof refreshCredentialSingleFlight> {
	return refreshCredentialSingleFlight({ ...options, session, central }, lease);
}
async function acquireRefresh(): Promise<
	Extract<Awaited<ReturnType<typeof acquireAndReadCredentialForRefresh>>, { ok: true }>
> {
	const acquired = await acquireAndReadCredentialForRefresh({
		session,
		request: lease,
		nowMs: options.nowMs,
	});
	if (!acquired.ok) throw new Error(acquired.reason);
	return structuredClone(acquired);
}
async function refreshInPhases(): ReturnType<typeof refreshCredentialSingleFlight> {
	const acquired = await acquireRefresh();
	const context = {
		session,
		nowMs: options.nowMs,
		lease: acquired.lease,
		expectedCredentialVersion: acquired.credentialVersion,
		expiresAt: acquired.expiresAt,
	};
	const outcome = await executeOAuthRefreshExchange(
		{
			...options,
			revalidateLeaseBeforeSend: () =>
				verifyRefreshLeaseOwnership({
					...context,
					expectedCredentialVersion: acquired.credentialVersion,
				}),
		},
		acquired,
	);
	return commitOAuthRefreshOutcome({ ...context, central, outcome: structuredClone(outcome) });
}
function retry(): ReturnType<typeof retryPendingCeremonyActivations> {
	return retryPendingCeremonyActivations({ session, central, nowMs: () => nowMs });
}
function health(): ReturnType<typeof flushPendingHealthProjections> {
	return flushPendingHealthProjections({ session, central, nowMs: () => nowMs });
}
function activate(alreadyActivated = false): Response {
	return Response.json({
		result: 'accountActivated',
		accountId,
		accountGeneration: 2,
		alreadyActivated,
	});
}

beforeEach(async () => {
	file = createTemporaryVaultFile();
	database = file.open(rootKeyRing).database;
	session = createOrgVaultSession({
		orgId,
		rootKeyRing,
		vaultEnvironment,
		transactions: database.transactions,
	});
	expect(await session.store.saveOAuthClient({ client, nowMs })).toEqual({ ok: true });
	opens = [];
	exchanges = [];
	centralCalls = [];
	verifier = generatePkceVerifier();
	reply = () => activate();
	postTokens = async () =>
		Response.json({
			access_token: 'next-token',
			refresh_token: 'next-refresh',
			scope: 'read write',
			expires_in: 60,
		});
	options = {
		central,
		rootKeyRing,
		vaultEnvironment,
		nowMs: () => nowMs,
		orgVaults: {
			openSession(requestedOrg) {
				opens.push(requestedOrg);
				return session;
			},
		},
		resolveHostAddresses: async () => ['93.184.216.34'],
		fetch: async (_url, init) => {
			exchanges.push(new URLSearchParams(init.body));
			return await postTokens();
		},
		resolveIdentity: async ({ tokenResponse, client: registered, connectorId: connector }) => {
			if (
				connector !== connectorId ||
				registered.clientSecret !== client.clientSecret ||
				!tokenResponse.grantedScopes
			)
				return { ok: false, reason: 'identity_unverified' };
			return {
				ok: true,
				providerSubject: 'verified-user',
				ownerPersonId: alice,
				grantedScopes: tokenResponse.grantedScopes,
				allowedHosts: registered.allowedHosts.flatMap((host) => [host.toUpperCase(), host]),
			};
		},
	};
});
afterEach(() => file.dispose());

describe('lease-bound credential reads on file SQLite', () => {
	it('authenticates the connector and reads only the live lease at the exact expiry boundary', async () => {
		await seed();
		expect(session.store.acquireRefreshLease({ ...lease, nowMs })).toBe('acquired');
		const read = { ...lease, nowMs: nowMs + lease.leaseDurationMs - 1 };
		expect(await session.readForRefresh(read)).toEqual({
			ok: true,
			credential: {
				connectorId,
				credentialVersion: 1,
				refreshToken: 'fixture-refresh',
				tokenType: 'Bearer',
				accessExpiresAtMs: nowMs + 3600000,
				providerSubject: 'linear-user-42',
				grantedScopes: ['issues:write'],
				allowedHosts: target.allowedHosts,
			},
		});
		const expiredOrUnowned = [
			{ nowMs: read.nowMs + 1 },
			{ nowMs: read.nowMs + 2 },
			{ refreshLeaseId: syntheticUuidV7(704) },
			{ accountGeneration: 2 },
		];
		const results = await Promise.all(
			expiredOrUnowned.map((override) => session.readForRefresh({ ...read, ...override })),
		);
		for (const result of results) expect(result).toEqual({ ok: false, reason: 'lease_lost' });
	});

	it('refuses connector hint tampering on both release paths and clears it on purge', async () => {
		await seed();
		expect(session.store.acquireRefreshLease({ ...lease, nowMs })).toBe('acquired');
		updateRow(`UPDATE vault_credentials SET connector_id_hint = '${syntheticUuidV7(999)}'`);
		const denied = { ok: false, reason: 'payload_hint_mismatch', field: 'connectorId' };
		expect(await Promise.all([release(), session.readForRefresh({ ...lease, nowMs })])).toEqual([
			denied,
			denied,
		]);
		expect(session.store.purgeCredential({ accountId, disconnectGeneration: 2, nowMs })).toBe(
			'purged',
		);
		const raw = new Database(file.filePath, { readonly: true });
		try {
			expect(raw.prepare('SELECT connector_id_hint FROM vault_credentials').get()).toEqual({
				connector_id_hint: null,
			});
		} finally {
			raw.close();
		}
	});

	it('refuses a missing refresh token or malformed lease id', async () => {
		await seed(null);
		expect(session.store.acquireRefreshLease({ ...lease, nowMs })).toBe('acquired');
		expect(await session.readForRefresh({ ...lease, nowMs })).toEqual({
			ok: false,
			reason: 'no_refresh_token',
		});
		expect(await session.readForRefresh({ ...lease, nowMs, refreshLeaseId: 'bad' })).toEqual({
			ok: false,
			reason: 'invalid_identifier',
		});
	});

	it('refuses both reads on a wrong root before releasing secrets or metadata', async () => {
		await seed();
		expect(session.store.acquireRefreshLease({ ...lease, nowMs })).toBe('acquired');
		callback = await begin();
		reply = () => new Response(null, { status: 503 });
		expect(await finishCallback()).toEqual(pendingActivation);
		const wrong = createOrgVaultSession({
			vaultEnvironment,
			orgId,
			rootKeyRing: syntheticRootKeyRing(1, 42),
			transactions: database.transactions,
		});
		const refused = {
			ok: false,
			reason: 'org_key_unavailable',
			keyFailure: 'authentication_failed',
		};
		expect(await wrong.readForRefresh({ ...lease, nowMs })).toEqual(refused);
		expect(await wrong.readPendingCeremonyActivation({ ceremonyId })).toEqual(refused);
	});
});

describe('OAuth callback and persisted activation', () => {
	beforeEach(async () => {
		await seed();
		callback = await begin();
	});
	it('rejects cross-person state before opening an organization', async () => {
		const answer = await completeOAuthCallback(options, { ...callback, sessionPersonId: orgB });
		expect(opens).toEqual([]);
		expect(answer).toEqual({ ok: false, reason: 'person_mismatch' });
		expect(exchanges).toEqual([]);
		expect(centralCalls).toEqual([]);
	});
	it('rejects malformed, forged and expired callbacks before opening a session', async () => {
		const answers = await Promise.all([
			completeOAuthCallback(options, { ...callback, code: '' }),
			completeOAuthCallback(options, { ...callback, redirectUri: 'http://plain.invalid' }),
			completeOAuthCallback(options, { ...callback, redirectUri: 'bad uri' }),
			completeOAuthCallback(options, { ...callback, state: callback.state + '!' }),
			completeOAuthCallback({ ...options, nowMs: () => nowMs + 900000 }, callback),
		]);
		expect(answers).toEqual(
			['invalid_callback', 'invalid_callback', 'invalid_callback', 'forged', 'expired'].map(
				(reason) => ({
					ok: false,
					reason,
				}),
			),
		);
		expect(opens).toEqual([]);
	});

	it.each(['{', 'null', '[]', '[42]', '["api.invalid","bad:443"]'])(
		'rejects corrupted client hosts %s before exchange',
		async (hosts) => {
			updateRow(`UPDATE vault_oauth_clients SET allowed_hosts_json = '${hosts}'`);
			const denied = { ok: false, reason: 'invalid_allowed_hosts' };
			const read = await session.store.readOAuthClient({ connectorId });
			expect([read.ok ? { ok: true } : read, await finishCallback()]).toEqual([denied, denied]);
			expect(exchanges).toEqual([]);
			expect(centralCalls).toEqual([]);
			expect(await release()).toMatchObject(priorCredential);
		},
	);

	it('cannot replay a consumed ceremony after a crash before exchange', async () => {
		expect(await consumeCallback()).toEqual({
			ok: true,
			ceremonyId,
			connectorId,
			pkceVerifier: verifier,
			client: { ...client, allowedHosts: target.allowedHosts },
		});
		reopen();
		expect(await consumeCallback()).toEqual({ ok: false, reason: 'replayed_or_unknown' });
		expect(await retry()).toEqual({ ok: true, results: [] });
		expect(await release()).toMatchObject(priorCredential);
		expect(exchanges).toEqual([]);
		expect(centralCalls).toEqual([]);
	});

	it.each([
		['composed', finishCallback, [orgId, orgId]],
		['split', finishSplitCallback, []],
	] as const)(
		'%s callback consumes the code once and promotes exactly the verified response',
		async (_route, finish, expectedOpens) => {
			reopen();
			expect(await session.store.readOAuthClient({ connectorId })).toEqual({
				ok: true,
				client: { ...client, allowedHosts: target.allowedHosts },
			});
			expect(target.allowedHosts).not.toContain(new URL(client.tokenEndpointUrl).host);
			expect(await finish()).toEqual(promoted);
			expect(await finish()).toEqual({ ok: false, reason: 'replayed_or_unknown' });
			expect(opens).toEqual(expectedOpens);
			expect(exchanges).toHaveLength(1);
			expect(exchanges[0]?.get('code_verifier')).toBe(verifier);
			expect(centralCalls).toEqual([expectedCall]);
			expect(await release(2)).toMatchObject({
				ok: true,
				credential: { accessToken: 'next-token', accessExpiresAtMs: nowMs + 60000 },
			});
		},
	);

	it.each([false, true])(
		'reopens staged activation after outage with alreadyActivated=%s',
		async (already) => {
			reply = () => new Response(null, { status: 503 });
			expect(await finishCallback()).toEqual(pendingActivation);
			expect(await release()).toMatchObject(priorCredential);
			reopen();
			expect(await session.readPendingCeremonyActivation({ ceremonyId })).toEqual({
				ok: true,
				activation: { ...activation, connectorId },
			});
			reply = () => activate(already);
			expect(await retry()).toEqual({ ok: true, results: [{ ceremonyId, result: promoted }] });
			expect(await retry()).toEqual({ ok: true, results: [] });
			expect(centralCalls).toEqual([expectedCall, expectedCall]);
			expect(exchanges).toHaveLength(1);
			expect(await release(2)).toMatchObject({
				ok: true,
				credential: { accessToken: 'next-token' },
			});
			expect(await session.readPendingCeremonyActivation({ ceremonyId })).toEqual({
				ok: false,
				reason: 'not_pending',
			});
		},
	);

	it('drops staged tokens on stale ceremony and stops retries', async () => {
		reply = () =>
			Response.json({ result: 'refused', reason: { kind: 'staleOrCancelledCeremony' } });
		expect(await finishCallback()).toEqual({ ok: false, reason: 'staleOrCancelledCeremony' });
		reopen();
		expect(await retry()).toEqual({ ok: true, results: [] });
		expect(centralCalls).toHaveLength(1);
		expect(await release()).toMatchObject(priorCredential);
	});

	it.each(['callback', 'retry'])(
		'cancels accountNotFound on %s and stops retrying',
		async (phase) => {
			const prior = await release();
			expect(prior).toMatchObject(priorCredential);
			if (phase === 'retry') {
				reply = () =>
					Response.json({ result: 'refused', reason: { kind: 'retryableUnavailable' } });
				expect(await finishCallback()).toEqual(pendingActivation);
				reopen();
			}
			reply = () => Response.json({ result: 'refused', reason: { kind: 'accountNotFound' } });
			const result = { ok: false, reason: 'accountNotFound' };
			if (phase === 'retry') {
				expect(await retry()).toEqual({ ok: true, results: [{ ceremonyId, result }] });
			} else {
				expect(await finishCallback()).toEqual(result);
			}

			reopen();
			expect(await retry()).toEqual({ ok: true, results: [] });
			expect(session.store.listCeremoniesPendingCentralSync()).toEqual([]);
			expect(await release()).toEqual(prior);
			expect(centralCalls).toEqual(
				phase === 'retry' ? [expectedCall, expectedCall] : [expectedCall],
			);
			expect(exchanges).toHaveLength(1);
			const raw = new Database(file.filePath, { readonly: true });
			try {
				expect(
					raw
						.prepare(
							'SELECT central_sync_state, sealed_result_env IS NULL AND result_kek_generation IS NULL AS cleared FROM vault_oauth_ceremonies WHERE ceremony_id = ?',
						)
						.get(ceremonyId),
				).toEqual({ central_sync_state: 'cancelled', cleared: 1 });
			} finally {
				raw.close();
			}
		},
	);

	it.each(["sealed_result_env = x'00'", `connector_id = '${syntheticUuidV7(712)}'`])(
		'rejects corrupted pending %s before activation or promotion',
		async (change) => {
			reply = () => new Response(null, { status: 503 });
			expect(await finishCallback()).toEqual(pendingActivation);
			updateRow(`UPDATE vault_oauth_ceremonies SET ${change} WHERE central_sync_state = 'pending'`);
			const denied = { ok: false, reason: 'staged_result_unreadable' };
			expect(await session.readPendingCeremonyActivation({ ceremonyId })).toEqual(denied);
			expect(await session.store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual(denied);
			expect(await retry()).toEqual({ ok: true, results: [{ ceremonyId, result: denied }] });
			expect(centralCalls).toHaveLength(1);
		},
	);

	it.each([
		['another owner', syntheticUuidV7(713), target.allowedHosts],
		['empty allowed hosts', alice, []],
	] as const)(
		'rejects resolver success with %s before staging',
		async (_label, ownerPersonId, allowedHosts) => {
			const result = await completeOAuthCallback(
				{
					...options,
					resolveIdentity: async () => ({
						ok: true,
						ownerPersonId,
						allowedHosts,
						providerSubject: activation.providerSubject,
						grantedScopes: activation.grantedScopes,
					}),
				},
				callback,
			);
			expect(result).toEqual({ ok: false, reason: 'identity_unverified' });
			expect(session.store.listCeremoniesPendingCentralSync()).toEqual([]);
			expect(centralCalls).toEqual([]);
		},
	);

	it('does not stage an unverified identity', async () => {
		expect(
			await completeOAuthCallback(
				{ ...options, resolveIdentity: async () => ({ ok: false, reason: 'identity_unverified' }) },
				callback,
			),
		).toEqual({ ok: false, reason: 'identity_unverified' });
		expect(session.store.listCeremoniesPendingCentralSync()).toEqual([]);
		expect(centralCalls).toEqual([]);
	});
});

describe('single-flight refresh and health projection', () => {
	beforeEach(async () => {
		await seed();
		reply = () => Response.json({ result: 'credentialHealthProjected', accountId });
	});
	it.each([
		['composed', refresh],
		['split', refreshInPhases],
	] as const)(
		'%s refresh excludes a concurrent caller while the exchange is in flight',
		async (_route, run) => {
			const entered = Promise.withResolvers<void>();
			const response = Promise.withResolvers<Response>();
			postTokens = () => {
				entered.resolve();
				return response.promise;
			};
			const first = run();
			await entered.promise;
			try {
				const request = { ...lease, refreshLeaseId: syntheticUuidV7(720) };
				expect(
					await acquireAndReadCredentialForRefresh({ session, request, nowMs: options.nowMs }),
				).toEqual({ ok: false, reason: 'busy' });
				expect(
					await refreshCredentialSingleFlight({ ...options, central, session }, request),
				).toEqual({ ok: false, reason: 'busy' });
			} finally {
				response.resolve(
					Response.json({ access_token: 'rotated', refresh_token: 'rotated-refresh' }),
				);
				await first;
			}
			expect(await first).toEqual({ ok: true, credentialVersion: 2 });
			expect(exchanges).toHaveLength(1);
			expect(exchanges[0]?.get('refresh_token')).toBe('fixture-refresh');
			expect(await release()).toMatchObject({
				ok: true,
				credential: { accessToken: 'rotated', credentialVersion: 2 },
			});
			expect(session.store.acquireRefreshLease({ ...lease, nowMs })).toBe('acquired');
			expect(await session.readForRefresh({ ...lease, nowMs })).toMatchObject({
				ok: true,
				credential: { refreshToken: 'rotated-refresh' },
			});
		},
	);

	it('checks the lease id, version and remaining time after reading the credential', async () => {
		const acquired = await acquireRefresh();
		const context = {
			session,
			lease: acquired.lease,
			expectedCredentialVersion: 1,
			expiresAt: nowMs + lease.leaseDurationMs,
			nowMs: options.nowMs,
		};
		expect(acquired).toEqual({
			ok: true,
			lease: { accountId, accountGeneration: 1, refreshLeaseId: lease.refreshLeaseId },
			expiresAt: context.expiresAt,
			credentialVersion: 1,
			client: { ...client, allowedHosts: target.allowedHosts },
			refreshToken: 'fixture-refresh',
		});
		expect(await verifyRefreshLeaseOwnership(context)).toBe(true);
		expect(await verifyRefreshLeaseOwnership({ ...context, expectedCredentialVersion: 2 })).toBe(
			false,
		);
		expect(
			await verifyRefreshLeaseOwnership({
				...context,
				lease: { ...context.lease, refreshLeaseId: syntheticUuidV7(721) },
			}),
		).toBe(false);
		expect(
			await verifyRefreshLeaseOwnership({
				...context,
				nowMs: vi.fn(() => context.expiresAt).mockReturnValueOnce(nowMs),
			}),
		).toBe(false);
	});

	it('fences both commit paths when another lease owns the credential', async () => {
		const acquired = await acquireRefresh();
		const outcome = await executeOAuthRefreshExchange(
			{ ...options, revalidateLeaseBeforeSend: async () => true },
			acquired,
		);
		expect(outcome.ok).toBe(true);
		const context = {
			session,
			central,
			nowMs: options.nowMs,
			expiresAt: acquired.expiresAt,
			expectedCredentialVersion: acquired.credentialVersion,
			lease: { ...acquired.lease, refreshLeaseId: syntheticUuidV7(722) },
		};
		const lost = { ok: false, reason: 'lease_lost' };
		expect(await commitOAuthRefreshOutcome({ ...context, outcome })).toEqual(lost);
		expect(
			await commitOAuthRefreshOutcome({
				...context,
				outcome: { ok: false, reason: 'invalid_grant' },
			}),
		).toEqual(lost);
		expect(centralCalls).toEqual([]);
		expect(await session.readForRefresh({ ...acquired.lease, nowMs })).toMatchObject({
			ok: true,
			credential: { credentialVersion: 1, refreshToken: 'fixture-refresh' },
		});
	});

	it('defaults the lease to 60 seconds', async () => {
		const { accountGeneration, refreshLeaseId } = lease;
		expect(
			await acquireAndReadCredentialForRefresh({
				session,
				request: { accountId, accountGeneration, refreshLeaseId },
				nowMs: options.nowMs,
			}),
		).toMatchObject({ ok: true, expiresAt: nowMs + 60_000 });
	});

	it.each([30_000, 45_000])(
		'persists a rotation returned after %i ms without takeover',
		async (elapsed) => {
			let clock = nowMs;
			const respond = postTokens;
			postTokens = async () => {
				clock += elapsed;
				return respond();
			};
			options = { ...options, nowMs: () => clock };
			expect(await refresh()).toEqual({ ok: true, credentialVersion: 2 });
			expect(exchanges).toHaveLength(1);
			reopen();
			expect(await acquireRefresh()).toMatchObject({
				credentialVersion: 2,
				refreshToken: 'next-refresh',
			});
			expect(centralCalls).toEqual([]);
		},
	);

	it('records a late invalid grant and projects the failure', async () => {
		let clock = nowMs;
		options = { ...options, nowMs: () => clock };
		postTokens = async () => {
			clock += 45_000;
			return Response.json({ error: 'invalid_grant' }, { status: 400 });
		};
		expect(await refresh()).toEqual({ ok: false, reason: 'invalid_grant' });
		expect(centralCalls).toMatchObject([{ call: { credentialState: 'reauthRequired' } }]);
		reopen();
		expect(await release()).toEqual({ ok: false, reason: 'purged' });
	});

	it.each([
		['unauthorized_client', 'oauth_error', 'transient_upstream_error', 'degraded'],
		['invalid_grant', 'invalid_grant', 'invalid_grant', 'reauthRequired'],
	] as const)(
		'records %s under the lease and projects the matching health',
		async (error, reason, failure, credentialState) => {
			postTokens = async () => Response.json({ error }, { status: 400 });
			const record = vi.spyOn(session.store, 'recordRefreshFailure');
			expect(await refreshInPhases()).toEqual({ ok: false, reason });
			expect(record).toHaveBeenCalledWith({
				accountId,
				accountGeneration: 1,
				refreshLeaseId: lease.refreshLeaseId,
				expectedCredentialVersion: 1,
				expectedLeaseExpiresAt: nowMs + lease.leaseDurationMs,
				failure,
				nowMs,
			});
			expect(centralCalls).toEqual([
				{
					organizationId: orgId,
					call: {
						operation: 'projectCredentialHealth',
						accountId,
						accountGeneration: 1,
						credentialState,
					},
				},
			]);
			expect(session.store.listPendingHealthProjections()).toEqual([]);
			reopen();
			if (error === 'invalid_grant')
				expect(await release()).toEqual({ ok: false, reason: 'purged' });
			else expect(await release()).toMatchObject(priorCredential);
		},
	);

	it('flushes pending health without opening secrets when the root is unavailable for this org', async () => {
		expect(session.store.acquireRefreshLease({ ...lease, nowMs })).toBe('acquired');
		expect(
			session.store.recordRefreshFailure({
				...lease,
				nowMs,
				expectedCredentialVersion: 1,
				expectedLeaseExpiresAt: nowMs + lease.leaseDurationMs,
				failure: 'transient_upstream_error',
			}),
		).toBe('recorded');
		session = createOrgVaultSession({
			orgId,
			vaultEnvironment,
			rootKeyRing: syntheticRootKeyRing(2),
			transactions: database.transactions,
		});
		expect(await release()).toEqual({
			ok: false,
			reason: 'org_key_unavailable',
			keyFailure: 'root_key_missing',
		});
		expect(await health()).toEqual({ ok: true, acknowledged: 1, pending: 0 });
		expect(centralCalls).toEqual([
			{
				organizationId: orgId,
				call: {
					operation: 'projectCredentialHealth',
					accountId,
					accountGeneration: 1,
					credentialState: 'degraded',
				},
			},
		]);
	});
	it('keeps tokens on 503 then projects active after successful recovery', async () => {
		postTokens = async () => new Response(null, { status: 503 });
		expect(await refresh()).toEqual({ ok: false, reason: 'transient_upstream_error' });
		expect(await release()).toMatchObject(priorCredential);
		postTokens = async () => Response.json({ access_token: 'recovered' });
		expect(await refresh()).toEqual({ ok: true, credentialVersion: 2 });
		expect(centralCalls).toEqual(
			['degraded', 'active'].map((credentialState) => ({
				organizationId: orgId,
				call: {
					operation: 'projectCredentialHealth',
					accountId,
					accountGeneration: 1,
					credentialState,
				},
			})),
		);
		expect(session.store.listPendingHealthProjections()).toEqual([]);
	});

	it('purges invalid_grant and acknowledges reauthRequired only after matching Central success', async () => {
		postTokens = async () => Response.json({ error: 'invalid_grant' }, { status: 400 });
		reply = () => new Response(null, { status: 503 });
		expect(await refresh()).toEqual({ ok: false, reason: 'invalid_grant' });
		expect(await release()).toEqual({ ok: false, reason: 'purged' });
		reopen();
		reply = () => Response.json({ result: 'refused', reason: { kind: 'accountNotFound' } });
		expect(await health()).toEqual({ ok: true, acknowledged: 0, pending: 1 });
		reply = () => Response.json({ result: 'credentialHealthProjected', accountId });
		expect(await health()).toEqual({ ok: true, acknowledged: 1, pending: 0 });
		expect(centralCalls).toEqual(
			Array.from({ length: 3 }, () => ({
				organizationId: orgId,
				call: {
					operation: 'projectCredentialHealth',
					accountId,
					accountGeneration: 1,
					credentialState: 'reauthRequired',
				},
			})),
		);
	});
});

it('does not send refresh credentials after the lease expires during DNS resolution', async () => {
	await seed();
	let clock = nowMs;
	const result = await refreshCredentialSingleFlight(
		{
			...options,
			session,
			central,
			nowMs: () => clock,
			resolveHostAddresses: async () => {
				clock += lease.leaseDurationMs;
				return ['93.184.216.34'];
			},
		},
		lease,
	);
	expect(exchanges).toEqual([]);
	expect(result).toEqual({ ok: false, reason: 'lease_lost' });
	expect(await release()).toMatchObject(priorCredential);
});
