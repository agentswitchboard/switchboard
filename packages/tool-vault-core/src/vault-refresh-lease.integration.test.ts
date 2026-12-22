import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
	openNodeVaultSqliteDatabase,
	type NodeVaultSqliteDatabase,
} from '#tool-vault-core/node-sqlite/node-vault-sqlite-database';
import {
	acquireAndReadCredentialForRefresh,
	commitOAuthRefreshOutcome,
	verifyRefreshLeaseOwnership,
} from '#tool-vault-core/vault-oauth-coordinator';
import { createOrgVaultSession, type OrgVaultSession } from '#tool-vault-core/vault-org-session';
import { vaultCredentialsV2 } from '#tool-vault-core/vault-sqlite-v2-schema';
import {
	consumeFirstCeremony,
	credentialMaterial,
	firstCeremony,
	firstRefreshLease,
	interceptTransactions,
	orgA,
	orgB,
	syntheticRootKeyRing,
	syntheticUuidV7,
	vaultEnvironment,
} from '#tool-vault-core/vault-store-test-fixture';

const { nowMs, ceremonyId, accountId } = firstCeremony;
const { accountGeneration, refreshLeaseId, leaseDurationMs } = firstRefreshLease;
const lease = { accountId, accountGeneration, refreshLeaseId };
const request = { ...lease, leaseDurationMs };
const expiry = nowMs + leaseDurationMs;
const nextLease = { ...firstRefreshLease, refreshLeaseId: syntheticUuidV7(800) };
const refreshed = {
	accessToken: 'new-access',
	refreshToken: 'new-refresh',
	accessExpiresAtMs: null,
};
const outcome = {
	ok: true,
	tokenResponse: { ...refreshed, tokenType: 'Bearer', grantedScopes: null, idToken: null },
} as const;
const rootKeyRing = syntheticRootKeyRing(1);
const options = { orgId: orgA, vaultEnvironment, rootKeyRing };
let db: NodeVaultSqliteDatabase;
let session: OrgVaultSession;
function credentialRow(): typeof vaultCredentialsV2.$inferSelect {
	const row = db.database.select().from(vaultCredentialsV2).get();
	if (!row) throw new Error('Missing credential');
	return row;
}

beforeEach(async () => {
	db = openNodeVaultSqliteDatabase({ filePath: ':memory:' });
	session = createOrgVaultSession({ ...options, transactions: db.transactions });
	const { store } = session;
	await consumeFirstCeremony(store);
	expect(
		await store.stageOAuthCeremonyResult({
			ceremonyId,
			nowMs,
			material: credentialMaterial('original'),
		}),
	).toEqual({ ok: true });
	expect(await store.promoteOAuthCeremonyResult({ ceremonyId, nowMs })).toEqual({
		ok: true,
		outcome: 'promoted',
	});
});
afterEach(() => db.close());

it.each([0, -1, 1, 14_999, 15_000.5, 1.5, 120_001, Number.NaN, Number.POSITIVE_INFINITY])(
	'rejects lease duration %s without locking the credential',
	async (duration) => {
		expect(
			session.store.acquireRefreshLease({ ...firstRefreshLease, leaseDurationMs: duration }),
		).toBe('invalid_lease_duration');
		expect(
			await acquireAndReadCredentialForRefresh({
				session,
				request: { ...request, leaseDurationMs: duration },
				nowMs: () => nowMs,
			}),
		).toEqual({ ok: false, reason: 'invalid_request' });
		expect(credentialRow().refreshLeaseId).toBeNull();
	},
);
it('rejects overflowing expiry and releases only the matching account, generation and lease', () => {
	const { store } = session;
	expect(store.acquireRefreshLease({ ...firstRefreshLease, nowMs: Number.MAX_SAFE_INTEGER })).toBe(
		'invalid_lease_duration',
	);
	expect(store.acquireRefreshLease({ ...firstRefreshLease, leaseDurationMs: 120_000 })).toBe(
		'acquired',
	);
	expect(store.releaseRefreshLease({ ...lease, refreshLeaseId: 'bad' })).toBe('invalid_identifier');
	expect(store.releaseRefreshLease({ ...lease, accountId: syntheticUuidV7(802) })).toBe('not_held');
	expect(store.releaseRefreshLease({ ...lease, accountGeneration: 2 })).toBe('not_held');
	expect(store.releaseRefreshLease(nextLease)).toBe('not_held');
	expect(store.acquireRefreshLease(nextLease)).toBe('busy');
	expect(store.releaseRefreshLease(lease)).toBe('released');
	expect(credentialRow()).toMatchObject({ refreshLeaseId: null, refreshLeaseExpiresAt: null });
	expect(store.acquireRefreshLease({ ...nextLease, leaseDurationMs: 15_000 })).toBe('acquired');
});
it.each(['not_found', 'payload_hint_mismatch'] as const)(
	'releases the acquired lease after %s',
	async (reason) => {
		if (reason === 'payload_hint_mismatch')
			db.database
				.update(vaultCredentialsV2)
				.set({ connectorIdHint: syntheticUuidV7(801) })
				.run();
		expect(
			await acquireAndReadCredentialForRefresh({ session, request, nowMs: () => nowMs }),
		).toMatchObject({ ok: false, reason });
		expect(session.store.acquireRefreshLease(nextLease)).toBe('acquired');
	},
);
it.each(['invalid_grant', 'transient_upstream_error'] as const)(
	'records %s at exact expiry when nobody took over',
	(failure) => {
		const { store } = session;
		expect(store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
		expect(
			store.recordRefreshFailure({
				...lease,
				nowMs: expiry,
				failure,
				expectedCredentialVersion: 1,
				expectedLeaseExpiresAt: expiry,
			}),
		).toBe('recorded');
		expect(credentialRow().refreshLeaseId).toBeNull();
		expect(store.listPendingHealthProjections()).toEqual([
			{
				accountId,
				accountGeneration,
				projection: failure === 'invalid_grant' ? 'reauth_required' : 'degraded',
			},
		]);
	},
);
it('refuses a different acquisition before opening the credential', async () => {
	const { store } = session;
	expect(store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
	db.database
		.update(vaultCredentialsV2)
		.set({ sealedCredentialEnv: new Uint8Array([1]) })
		.run();
	expect(
		await store.writeRefreshedCredential({
			...lease,
			nowMs,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: expiry - 1,
			refreshed,
		}),
	).toEqual({ ok: false, reason: 'lease_lost' });
});
it.each([expiry - 1, expiry, expiry + 1])(
	'uses the live clock inside the write transaction at %i',
	async (commitTime) => {
		let clock: number = nowMs;
		const transactions = interceptTransactions(db.transactions, (step) => {
			if (step === 2) clock = commitTime;
		});
		const { store } = createOrgVaultSession({ ...options, transactions });
		expect(session.store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
		const result = await store.writeRefreshedCredential({
			...lease,
			nowMs,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: expiry,
			liveNowMs: () => clock,
			refreshed,
		});
		expect(clock).toBe(commitTime);
		expect(result).toEqual({ ok: true, credentialVersion: 2 });
		expect(credentialRow().updatedAt).toBe(new Date(commitTime).toISOString());
	},
);
it.each([Number.NaN, Infinity, expiry + 0.5, expiry + 1])(
	'rejects invalid or inflated caller expiry %s',
	async (expiresAt) => {
		const { store } = session;
		expect(store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
		const before = credentialRow();
		const projectCredentialHealth = vi.fn(async (): Promise<never> => {
			throw new Error('Unexpected projection');
		});
		const context = {
			session,
			lease,
			expectedCredentialVersion: 1,
			expiresAt,
			nowMs: () => (Number.isSafeInteger(expiresAt) ? expiry : nowMs),
			central: { projectCredentialHealth },
		};
		expect(await commitOAuthRefreshOutcome({ ...context, outcome })).toEqual({
			ok: false,
			reason: 'lease_lost',
		});
		expect(
			await commitOAuthRefreshOutcome({
				...context,
				outcome: { ok: false, reason: 'invalid_grant' },
			}),
		).toEqual({ ok: false, reason: 'lease_lost' });
		expect(await verifyRefreshLeaseOwnership(context)).toBe(false);
		expect(projectCredentialHealth).not.toHaveBeenCalled();
		expect(credentialRow()).toEqual(before);
	},
);
it('rejects a mismatched acquisition before sealing or projecting health', async () => {
	let clock: number = nowMs;
	const transactions = interceptTransactions(db.transactions, (step) => {
		if (step === 2) clock = expiry;
	});
	const writer = createOrgVaultSession({ ...options, transactions });
	expect(session.store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
	const before = credentialRow();
	const result = await commitOAuthRefreshOutcome({
		session: writer,
		expectedCredentialVersion: 1,
		lease,
		expiresAt: expiry + 1000,
		nowMs: () => clock,
		outcome,
		central: {
			projectCredentialHealth: async () => {
				throw new Error('Unexpected projection');
			},
		},
	});
	expect(clock).toBe(nowMs);
	expect(result).toEqual({ ok: false, reason: 'lease_lost' });
	expect(credentialRow()).toEqual(before);
});
it('refuses a foreign purge without changing the credential', () => {
	const other = createOrgVaultSession({ ...options, orgId: orgB, transactions: db.transactions });
	const before = credentialRow();
	expect(other.store.purgeCredential({ accountId, disconnectGeneration: 2, nowMs })).toBe(
		'org_mismatch',
	);
	expect(credentialRow()).toEqual(before);
});
it('clears every hint and pending retry on disconnect', () => {
	const { store } = session;
	expect(store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
	expect(
		store.recordRefreshFailure({
			...lease,
			nowMs,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: expiry,
			failure: 'transient_upstream_error',
		}),
	).toBe('recorded');
	db.database
		.update(vaultCredentialsV2)
		.set({
			healthAttemptCount: 3,
			healthNextAttemptAt: new Date(expiry).toISOString(),
			healthLastError: 'retry',
		})
		.run();
	expect(store.acquireRefreshLease(nextLease)).toBe('acquired');
	expect(store.listPendingHealthProjections()).toEqual([
		{ accountId, accountGeneration, projection: 'degraded' },
	]);
	const purge = { accountId, disconnectGeneration: 2, nowMs: nowMs + 1 };
	expect(store.purgeCredential(purge)).toBe('purged');
	expect(store.listPendingHealthProjections()).toEqual([]);
	expect(credentialRow()).toEqual({
		accountId,
		accountGeneration: 2,
		credentialVersion: 0,
		healthSyncState: 'acked',
		pendingHealthProjection: 'reauth_required',
		healthAttemptCount: 0,
		healthNextAttemptAt: null,
		healthLastError: null,
		connectorIdHint: null,
		ownerPersonIdHint: null,
		providerSubjectHint: null,
		allowedHostsJson: null,
		accessExpiresAt: null,
		kekGeneration: null,
		refreshLeaseId: null,
		refreshLeaseExpiresAt: null,
		sealedCredentialEnv: null,
		updatedAt: new Date(nowMs + 1).toISOString(),
	});
});

it('rejects reuse of the current lease ID even at expiry', () => {
	const { store } = session;
	expect(store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
	const before = credentialRow();
	expect(store.acquireRefreshLease({ ...firstRefreshLease, nowMs: expiry })).toBe(
		'lease_id_reused',
	);
	expect(credentialRow()).toEqual(before);
});

it.each(['version', 'reacquisition'] as const)(
	'fences stale success and invalid_grant after %s',
	async (scenario) => {
		const { store } = session;
		expect(store.acquireRefreshLease(firstRefreshLease)).toBe('acquired');
		if (scenario === 'reacquisition') {
			expect(store.acquireRefreshLease({ ...nextLease, nowMs: expiry })).toBe('acquired');
			expect(
				store.recordRefreshFailure({
					...nextLease,
					expectedCredentialVersion: 1,
					expectedLeaseExpiresAt: expiry + nextLease.leaseDurationMs,
					nowMs: expiry,
					failure: 'transient_upstream_error',
				}),
			).toBe('recorded');
			expect(store.acquireRefreshLease({ ...firstRefreshLease, nowMs: expiry + 1000 })).toBe(
				'acquired',
			);
			expect(credentialRow().refreshLeaseExpiresAt).toBe(expiry + 1000 + leaseDurationMs);
		}
		const before = credentialRow();
		const stale = {
			...lease,
			nowMs: scenario === 'version' ? nowMs : expiry + 1000,
			expectedCredentialVersion: scenario === 'version' ? 2 : 1,
			expectedLeaseExpiresAt: expiry,
		};
		expect(await store.writeRefreshedCredential({ ...stale, refreshed })).toEqual({
			ok: false,
			reason: 'lease_lost',
		});
		expect(store.recordRefreshFailure({ ...stale, failure: 'invalid_grant' })).toBe('lease_lost');
		expect(credentialRow()).toEqual(before);
	},
);
