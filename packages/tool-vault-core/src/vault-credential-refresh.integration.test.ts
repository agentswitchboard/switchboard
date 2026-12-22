import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CredentialDispatchTarget } from '#tool-vault-core/vault-credential-store';
import type { VaultLifecycleStore } from '#tool-vault-core/vault-lifecycle-store';
import {
	accountLinear,
	alice,
	connectorLinear,
	createTemporaryVaultFile,
	credentialMaterial,
	syntheticRootKeyRing,
	syntheticUuidV7,
	type TemporaryVaultFile,
} from '#tool-vault-core/vault-store-test-fixture';

const generation = 1;
const leaseDurationMs = 30_000;
const dispatchTarget: CredentialDispatchTarget = {
	accountId: accountLinear,
	accountGeneration: generation,
	allowedHosts: ['api.linear.example'],
	targetHost: 'api.linear.example',
};
const ceremonyConnect = syntheticUuidV7(0xce00);
const ceremonyReconnect = syntheticUuidV7(0xce03);
const leaseA = syntheticUuidV7(0x1ea0a);
const leaseB = syntheticUuidV7(0x1ea0b);
const leaseOldGeneration = syntheticUuidV7(0x1ea00);
const leaseOne = syntheticUuidV7(0x1ea01);

let vaultFile: TemporaryVaultFile;
let store: VaultLifecycleStore;
const nowMs = 2_000_000;

/** Activates one ceremony through the real ceremony path (Central acked) with `accessToken`. */
async function activateCeremony(
	target: VaultLifecycleStore,
	ceremony: { ceremonyId: string; prior: number; target: number; accessToken: string },
): Promise<void> {
	const created = await target.createOAuthCeremony({
		ceremonyId: ceremony.ceremonyId,
		personId: alice,
		connectorId: connectorLinear,
		accountId: accountLinear,
		expectedPriorGeneration: ceremony.prior,
		targetGeneration: ceremony.target,
		pkceVerifier: `pkce-${ceremony.ceremonyId}`,
		expiresAtMs: nowMs + 900_000,
		nowMs,
	});
	if (!created.ok) throw new Error(created.reason);
	await target.consumeOAuthCeremony({
		sealedState: created.sealedState,
		sessionPersonId: alice,
		nowMs,
	});
	await target.stageOAuthCeremonyResult({
		nowMs,
		ceremonyId: ceremony.ceremonyId,
		material: credentialMaterial(ceremony.accessToken),
	});
	const promoted = await target.promoteOAuthCeremonyResult({
		ceremonyId: ceremony.ceremonyId,
		nowMs,
	});
	if (!promoted.ok || promoted.outcome !== 'promoted') {
		throw new Error(`promotion failed: ${JSON.stringify(promoted)}`);
	}
}

/** Connects the account at generation 1 with `token-v1`. */
async function connectAccount(target: VaultLifecycleStore): Promise<void> {
	await activateCeremony(target, {
		ceremonyId: ceremonyConnect,
		prior: 0,
		target: generation,
		accessToken: 'token-v1',
	});
}

function executeRawSql(
	statement: string,
	...parameters: readonly (string | number | null)[]
): void {
	const connection = new Database(vaultFile.filePath);
	try {
		connection.prepare(statement).run(...parameters);
	} finally {
		connection.close();
	}
}

function readCredentialColumns(): Record<string, unknown> {
	const connection = new Database(vaultFile.filePath, { readonly: true });
	try {
		const row: unknown = connection
			.prepare(
				'SELECT account_generation, credential_version, health_sync_state, pending_health_projection, refresh_lease_id, sealed_credential_env IS NOT NULL AS has_envelope FROM vault_credentials WHERE account_id = ?',
			)
			.get(accountLinear);
		return typeof row === 'object' && row !== null ? { ...row } : {};
	} finally {
		connection.close();
	}
}

async function releasedToken(target: CredentialDispatchTarget = dispatchTarget): Promise<string> {
	const released = await store.releaseCredentialForDispatch(target);
	return released.ok ? released.credential.accessToken : `refused:${released.reason}`;
}

beforeEach(async () => {
	vaultFile = createTemporaryVaultFile();
	store = vaultFile.open(syntheticRootKeyRing(1)).store;
	await connectAccount(store);
});

afterEach(() => {
	vaultFile.dispose();
});

describe('(e) single-flight refresh fenced by account, generation and lease', () => {
	it('lets exactly one of five concurrent refreshers on separate connections write back', async () => {
		// Arrange: five Vault instances, each with its own better-sqlite3 connection to one file.
		const refreshers = Array.from({ length: 5 }, (_unused, index) => ({
			store: vaultFile.open(syntheticRootKeyRing(1)).store,
			leaseId: syntheticUuidV7(0x1ea10 + index),
		}));

		// Act
		const outcomes = await Promise.all(
			refreshers.map(async (refresher) => {
				const lease = refresher.store.acquireRefreshLease({
					accountId: accountLinear,
					accountGeneration: generation,
					refreshLeaseId: refresher.leaseId,
					leaseDurationMs,
					nowMs,
				});
				if (lease !== 'acquired') return lease;
				const written = await refresher.store.writeRefreshedCredential({
					accountId: accountLinear,
					accountGeneration: generation,
					refreshLeaseId: refresher.leaseId,
					expectedCredentialVersion: 1,
					expectedLeaseExpiresAt: nowMs + leaseDurationMs,
					refreshed: {
						accessToken: `token-from-${refresher.leaseId}`,
						refreshToken: null,
						accessExpiresAtMs: nowMs + 3_600_000,
					},
					nowMs,
				});
				return written.ok ? `wrote:${refresher.leaseId}` : `failed:${written.reason}`;
			}),
		);

		// Assert
		const writers = outcomes.filter((outcome) => outcome.startsWith('wrote:'));
		expect(writers).toHaveLength(1);
		expect(outcomes.filter((outcome) => outcome === 'busy')).toHaveLength(4);
		expect(readCredentialColumns()).toMatchObject({
			credential_version: 2,
			refresh_lease_id: null,
		});
		expect(await releasedToken()).toBe(`token-from-${writers[0]?.slice('wrote:'.length) ?? ''}`);
	});

	it('never lets a stalled refresher whose lease expired write its old tokens back', async () => {
		// Arrange: A takes the lease and stalls past expiry; B recovers the lease and refreshes.
		expect(
			store.acquireRefreshLease({
				accountId: accountLinear,
				accountGeneration: generation,
				refreshLeaseId: leaseA,
				leaseDurationMs,
				nowMs,
			}),
		).toBe('acquired');
		expect(
			store.acquireRefreshLease({
				accountId: accountLinear,
				accountGeneration: generation,
				refreshLeaseId: leaseB,
				leaseDurationMs,
				nowMs: nowMs + leaseDurationMs - 1,
			}),
		).toBe('busy');
		expect(
			store.acquireRefreshLease({
				accountId: accountLinear,
				accountGeneration: generation,
				refreshLeaseId: leaseB,
				leaseDurationMs,
				nowMs: nowMs + leaseDurationMs,
			}),
		).toBe('acquired');
		const fresh = await store.writeRefreshedCredential({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseB,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + 2 * leaseDurationMs,
			refreshed: { accessToken: 'token-b', refreshToken: 'refresh-b', accessExpiresAtMs: null },
			nowMs: nowMs + leaseDurationMs + 1,
		});

		// Act
		const stalled = await store.writeRefreshedCredential({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseA,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + leaseDurationMs,
			refreshed: {
				accessToken: 'token-a-stale',
				refreshToken: 'refresh-a',
				accessExpiresAtMs: null,
			},
			nowMs: nowMs + leaseDurationMs + 2,
		});
		const stalledFailure = store.recordRefreshFailure({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseA,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + leaseDurationMs,
			failure: 'invalid_grant',
			nowMs: nowMs + leaseDurationMs + 3,
		});

		// Assert
		expect(fresh).toEqual({ ok: true, credentialVersion: 2 });
		expect(stalled).toEqual({ ok: false, reason: 'lease_lost' });
		expect(stalledFailure).toBe('lease_lost');
		expect(await releasedToken()).toBe('token-b');
	});

	it('refuses a lease or writeback for a superseded account generation', () => {
		// Act
		const staleGeneration = store.acquireRefreshLease({
			accountId: accountLinear,
			accountGeneration: generation - 1,
			refreshLeaseId: leaseOldGeneration,
			leaseDurationMs,
			nowMs,
		});

		// Assert
		expect(staleGeneration).toBe('unavailable');
	});
});

/**
 * In-flight writebacks. A refresher's writeback reads the row (transaction 2), opens and seals
 * envelopes asynchronously, then commits (transaction 3); transaction 1 is its lease acquire.
 * The intercepting port runs another instance's write just before that commit.
 */
describe('(e) a superseded in-flight refresh never writes back', () => {
	it('returns lease_lost to a gen-1 refresher after disconnect (gen 2) and reconnect (gen 3), leaving gen 3 untouched', async () => {
		// Arrange
		expect(
			store.acquireRefreshLease({
				accountId: accountLinear,
				accountGeneration: generation,
				refreshLeaseId: leaseA,
				leaseDurationMs,
				nowMs,
			}),
		).toBe('acquired');
		expect(
			store.purgeCredential({ accountId: accountLinear, disconnectGeneration: 2, nowMs }),
		).toBe('purged');
		await activateCeremony(store, {
			ceremonyId: ceremonyReconnect,
			prior: 2,
			target: 3,
			accessToken: 'token-reconnected',
		});
		const reconnectedRow = readCredentialColumns();

		// Act
		const lateWriteback = await store.writeRefreshedCredential({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseA,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + leaseDurationMs,
			refreshed: { accessToken: 'token-a-stale', refreshToken: null, accessExpiresAtMs: null },
			nowMs: nowMs + 1,
		});

		// Assert
		expect(lateWriteback).toEqual({ ok: false, reason: 'lease_lost' });
		expect(reconnectedRow).toMatchObject({
			account_generation: 3,
			credential_version: 1,
			refresh_lease_id: null,
			has_envelope: 1,
		});
		expect(readCredentialColumns()).toEqual(reconnectedRow);
		expect(await releasedToken({ ...dispatchTarget, accountGeneration: 3 })).toBe(
			'token-reconnected',
		);
	});

	it('fences a refresher whose commit lands after a purge that ran while it was sealing', async () => {
		// Arrange
		let interleavedPurge = 'not_run';
		const refresherA = vaultFile.openIntercepted(syntheticRootKeyRing(1), (transactionNumber) => {
			if (transactionNumber === 3) {
				interleavedPurge = store.purgeCredential({
					accountId: accountLinear,
					disconnectGeneration: 2,
					nowMs,
				});
			}
		});
		expect(
			refresherA.acquireRefreshLease({
				accountId: accountLinear,
				accountGeneration: generation,
				refreshLeaseId: leaseA,
				leaseDurationMs,
				nowMs,
			}),
		).toBe('acquired');

		// Act
		const writeback = await refresherA.writeRefreshedCredential({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseA,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + leaseDurationMs,
			refreshed: { accessToken: 'token-after-purge', refreshToken: null, accessExpiresAtMs: null },
			nowMs: nowMs + 1,
		});

		// Assert
		expect(interleavedPurge).toBe('purged');
		expect(writeback).toEqual({ ok: false, reason: 'lease_lost' });
		expect(readCredentialColumns()).toMatchObject({
			account_generation: 2,
			has_envelope: 0,
			refresh_lease_id: null,
		});
		expect(await releasedToken({ ...dispatchTarget, accountGeneration: 2 })).toBe('refused:purged');
	});

	it('fences a refresher whose lease expired and was taken by B while it was sealing', async () => {
		// Arrange
		let interleavedAcquire = 'not_run';
		const refresherA = vaultFile.openIntercepted(syntheticRootKeyRing(1), (transactionNumber) => {
			if (transactionNumber === 3) {
				interleavedAcquire = store.acquireRefreshLease({
					accountId: accountLinear,
					accountGeneration: generation,
					refreshLeaseId: leaseB,
					leaseDurationMs,
					nowMs: nowMs + leaseDurationMs,
				});
			}
		});
		expect(
			refresherA.acquireRefreshLease({
				accountId: accountLinear,
				accountGeneration: generation,
				refreshLeaseId: leaseA,
				leaseDurationMs,
				nowMs,
			}),
		).toBe('acquired');

		// Act
		const writebackA = await refresherA.writeRefreshedCredential({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseA,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + leaseDurationMs,
			refreshed: { accessToken: 'token-a-stale', refreshToken: null, accessExpiresAtMs: null },
			nowMs: nowMs + leaseDurationMs - 1,
		});
		const writebackB = await store.writeRefreshedCredential({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseB,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + 2 * leaseDurationMs,
			refreshed: { accessToken: 'token-b', refreshToken: null, accessExpiresAtMs: null },
			nowMs: nowMs + leaseDurationMs + 2,
		});

		// Assert
		expect(interleavedAcquire).toBe('acquired');
		expect(writebackA).toEqual({ ok: false, reason: 'lease_lost' });
		expect(writebackB).toEqual({ ok: true, credentialVersion: 2 });
		expect(readCredentialColumns()).toMatchObject({
			credential_version: 2,
			refresh_lease_id: null,
		});
		expect(await releasedToken()).toBe('token-b');
	});
});

describe('(f) refresh failures project health without losing or keeping the wrong tokens', () => {
	it('keeps the tokens and projects degraded on a transient 503', async () => {
		// Arrange
		store.acquireRefreshLease({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseOne,
			leaseDurationMs,
			nowMs,
		});

		// Act
		const recorded = store.recordRefreshFailure({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseOne,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + leaseDurationMs,
			failure: 'transient_upstream_error',
			nowMs,
		});

		// Assert
		expect(recorded).toBe('recorded');
		expect(readCredentialColumns()).toMatchObject({
			has_envelope: 1,
			pending_health_projection: 'degraded',
			health_sync_state: 'pending',
			refresh_lease_id: null,
		});
		expect(await releasedToken()).toBe('token-v1');
		expect(store.listPendingHealthProjections()).toEqual([
			{ accountId: accountLinear, accountGeneration: generation, projection: 'degraded' },
		]);
	});

	it('purges the tokens and projects reauth_required on invalid_grant until Central acknowledges', async () => {
		// Arrange
		store.acquireRefreshLease({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseOne,
			leaseDurationMs,
			nowMs,
		});

		// Act
		const recorded = store.recordRefreshFailure({
			accountId: accountLinear,
			accountGeneration: generation,
			refreshLeaseId: leaseOne,
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + leaseDurationMs,
			failure: 'invalid_grant',
			nowMs,
		});
		const staleAck = store.acknowledgeHealthProjection({
			accountId: accountLinear,
			accountGeneration: generation,
			projection: 'degraded',
		});
		const ack = store.acknowledgeHealthProjection({
			accountId: accountLinear,
			accountGeneration: generation,
			projection: 'reauth_required',
		});

		// Assert
		expect(recorded).toBe('recorded');
		expect(staleAck).toBe('not_pending');
		expect(ack).toBe('acknowledged');
		expect(readCredentialColumns()).toMatchObject({
			has_envelope: 0,
			pending_health_projection: 'reauth_required',
			health_sync_state: 'acked',
		});
		expect(await releasedToken()).toBe('refused:purged');
	});
});

describe('(g) payload-vs-hint verification before any token is released', () => {
	it.each([
		['owner_person_id_hint', '01900000-0000-7000-8000-000000000b0b', 'ownerPersonId'],
		['provider_subject_hint', 'linear-user-attacker', 'providerSubject'],
		['allowed_hosts_json', '["api.linear.example","attacker.example"]', 'allowedHosts'],
	] as const)('refuses release when the %s column was tampered', async (column, value, field) => {
		// Arrange
		executeRawSql(
			`UPDATE vault_credentials SET ${column} = ? WHERE account_id = ?`,
			value,
			accountLinear,
		);

		// Act
		const released = await store.releaseCredentialForDispatch(dispatchTarget);

		// Assert
		expect(released).toEqual({ ok: false, reason: 'payload_hint_mismatch', field });
	});

	it('refuses a dispatch target whose pinned hosts differ from the authenticated payload', async () => {
		// Act
		const released = await store.releaseCredentialForDispatch({
			...dispatchTarget,
			allowedHosts: ['api.linear.example', 'attacker.example'],
			targetHost: 'attacker.example',
		});

		// Assert
		expect(released).toEqual({
			ok: false,
			reason: 'dispatch_target_mismatch',
			field: 'allowedHosts',
		});
	});

	it('refuses a target host outside the pinned hosts', async () => {
		// Act
		const released = await store.releaseCredentialForDispatch({
			...dispatchTarget,
			targetHost: 'uploads.linear.example',
		});

		// Assert
		expect(released).toEqual({ ok: false, reason: 'host_not_allowed' });
	});

	it('refuses a dispatch armed for another account generation', async () => {
		// Act
		const released = await store.releaseCredentialForDispatch({
			...dispatchTarget,
			accountGeneration: generation + 1,
		});

		// Assert
		expect(released).toEqual({ ok: false, reason: 'generation_mismatch' });
	});

	it('refuses an envelope copied from another row (row AAD binding)', async () => {
		// Arrange: plant this account's envelope into a second account row with identical hints.
		executeRawSql(
			`INSERT INTO vault_credentials SELECT '01900000-0000-7000-8000-00000000acc9', account_generation, credential_version,
			 health_sync_state, health_attempt_count, health_next_attempt_at, health_last_error, pending_health_projection, connector_id_hint, owner_person_id_hint, provider_subject_hint, allowed_hosts_json,
			 sealed_credential_env, kek_generation, NULL, NULL, access_expires_at, updated_at FROM vault_credentials WHERE account_id = ?`,
			accountLinear,
		);

		// Act
		const released = await store.releaseCredentialForDispatch({
			...dispatchTarget,
			accountId: '01900000-0000-7000-8000-00000000acc9',
		});

		// Assert
		expect(released).toEqual({ ok: false, reason: 'credential_unreadable' });
	});

	it('releases the token when every hint and the dispatch target match', async () => {
		// Act
		const released = await store.releaseCredentialForDispatch(dispatchTarget);

		// Assert
		expect(released).toEqual({
			ok: true,
			credential: {
				tokenType: 'Bearer',
				accessToken: 'token-v1',
				credentialVersion: 1,
				accessExpiresAtMs: 3600000,
			},
		});
	});
});
