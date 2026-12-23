import { and, eq, ne, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';

import { readVaultOwnerOrgId } from '#tool-vault-core/org-key-lifecycle-store';
import { credentialBinding } from '#tool-vault-core/vault-ceremony-store';
import {
	decodeVaultCredentialPayload,
	encodeVaultCredentialPayload,
	type VaultCredentialPayload,
} from '#tool-vault-core/vault-credential-payload';
import {
	areCanonicalUuidV7s,
	invalidEntityIdentifier,
	type InvalidEntityIdentifier,
} from '#tool-vault-core/vault-entity-identifiers';
import {
	vaultCredentialsV2,
	vaultOutboundAuditV2,
	type VaultCredentialHealthProjectionV2,
	type VaultOutboundOutcomeV2,
} from '#tool-vault-core/vault-sqlite-v2-schema';
import {
	normalizeAllowedHosts,
	openStoredEnvelopeV2,
	type OrgKeyUnavailableFailure,
	vaultTimestamp,
	type VaultStoreContext,
	type VaultWriterFailure,
} from '#tool-vault-core/vault-store-port';
import { writeExchangedTokens } from '#tool-vault-core/vault-token-write';

/**
 * `vault_credentials` lifecycle after activation (program design §3b and §6):
 *
 * - `purgeCredential(account, disconnect_gen)` is one conditional upsert. It clears the
 *   envelope and advances the zero-secret tombstone to `disconnect_gen` only where the stored
 *   generation is not newer; a held, older purge arriving after a reconnect is
 *   `superseded_no_op` and the newer credential is untouched (Sol N02).
 * - Refresh is single-flight through `refresh_lease_id`; every writeback is fenced by
 *   `account_id`, `account_generation`, `refresh_lease_id`, the acquired expiry and `credential_version`, so a
 *   stalled or superseded refresher never writes old tokens back.
 * - Transient upstream failures project `degraded` and keep the tokens; `invalid_grant` purges
 *   them and projects `reauth_required`. Both stay `health_sync_state = 'pending'` until Central
 *   acknowledges the projection.
 * - `releaseCredentialForDispatch` decrypts and checks the authenticated payload copy against
 *   the SQL hints and the caller's dispatch target before any token leaves the store.
 */
export type PurgeCredentialResult =
	| 'purged'
	| 'superseded_no_op'
	| 'invalid_identifier'
	| 'org_mismatch';

export function purgeCredential(
	context: VaultStoreContext,
	props: {
		readonly accountId: string;
		readonly disconnectGeneration: number;
		readonly nowMs: number;
	},
): PurgeCredentialResult {
	if (!areCanonicalUuidV7s([context.orgId, props.accountId])) {
		return 'invalid_identifier';
	}
	const cleared = {
		credentialVersion: 0,
		healthAttemptCount: 0,
		healthNextAttemptAt: null,
		healthLastError: null,
		healthSyncState: 'acked',
		pendingHealthProjection: 'reauth_required',
		connectorIdHint: null,
		ownerPersonIdHint: null,
		providerSubjectHint: null,
		allowedHostsJson: null,
		sealedCredentialEnv: null,
		kekGeneration: null,
		refreshLeaseId: null,
		refreshLeaseExpiresAt: null,
		accessExpiresAt: null,
	} as const;
	return context.transactions.runInTransaction((database): PurgeCredentialResult => {
		const owner = readVaultOwnerOrgId(database);
		if (owner !== undefined && owner !== context.orgId) return 'org_mismatch';
		const affected = database
			.insert(vaultCredentialsV2)
			.values({
				...cleared,
				accountId: props.accountId,
				accountGeneration: props.disconnectGeneration,
				updatedAt: vaultTimestamp(props.nowMs),
			})
			.onConflictDoUpdate({
				target: vaultCredentialsV2.accountId,
				set: {
					...cleared,
					accountGeneration: sql`excluded.account_generation`,
					updatedAt: sql`excluded.updated_at`,
				},
				setWhere: sql`${vaultCredentialsV2.accountGeneration} <= excluded.account_generation`,
			})
			.returning({ accountId: vaultCredentialsV2.accountId })
			.get();
		return affected ? 'purged' : 'superseded_no_op';
	});
}

export const MIN_REFRESH_LEASE_DURATION_MS = 15_000;
export const DEFAULT_REFRESH_LEASE_DURATION_MS = 60_000;
export const MAX_REFRESH_LEASE_DURATION_MS = 120_000;
export type AcquireRefreshLeaseResult =
	| 'acquired'
	| 'busy'
	| 'lease_id_reused'
	| 'unavailable'
	| 'invalid_identifier'
	| 'invalid_lease_duration';

interface RefreshLeaseIdentity {
	readonly accountId: string;
	readonly accountGeneration: number;
	readonly refreshLeaseId: string;
}

interface RefreshCommitIdentity extends RefreshLeaseIdentity {
	readonly expectedCredentialVersion: number;
	readonly expectedLeaseExpiresAt: number;
}

type RefreshReleaseIdentity = RefreshLeaseIdentity & Partial<RefreshCommitIdentity>;

function matchingLease(props: RefreshReleaseIdentity): SQL | undefined {
	return and(
		eq(vaultCredentialsV2.accountId, props.accountId),
		eq(vaultCredentialsV2.accountGeneration, props.accountGeneration),
		eq(vaultCredentialsV2.refreshLeaseId, props.refreshLeaseId),
		props.expectedCredentialVersion === undefined
			? undefined
			: eq(vaultCredentialsV2.credentialVersion, props.expectedCredentialVersion),
		props.expectedLeaseExpiresAt === undefined
			? undefined
			: eq(vaultCredentialsV2.refreshLeaseExpiresAt, props.expectedLeaseExpiresAt),
	);
}

export function releaseRefreshLease(
	context: VaultStoreContext,
	props: RefreshReleaseIdentity,
): 'released' | 'not_held' | 'invalid_identifier' {
	if (!areCanonicalUuidV7s([context.orgId, props.accountId, props.refreshLeaseId]))
		return 'invalid_identifier';
	return context.transactions.runInTransaction((database) => {
		const released = database
			.update(vaultCredentialsV2)
			.set({ refreshLeaseId: null, refreshLeaseExpiresAt: null })
			.where(matchingLease(props))
			.returning({ id: vaultCredentialsV2.accountId })
			.get();
		return released ? 'released' : 'not_held';
	});
}

export interface AcquireRefreshLeaseProps extends RefreshLeaseIdentity {
	readonly leaseDurationMs: number;
	readonly nowMs: number;
}

/** Takes the single refresh lease when none is held or the holder's lease has expired. */
export function acquireRefreshLease(
	context: VaultStoreContext,
	props: AcquireRefreshLeaseProps,
): AcquireRefreshLeaseResult {
	if (!areCanonicalUuidV7s([context.orgId, props.accountId, props.refreshLeaseId])) {
		return 'invalid_identifier';
	}
	const expiresAt = props.nowMs + props.leaseDurationMs;
	if (
		!Number.isSafeInteger(props.leaseDurationMs) ||
		props.leaseDurationMs < MIN_REFRESH_LEASE_DURATION_MS ||
		props.leaseDurationMs > MAX_REFRESH_LEASE_DURATION_MS ||
		!Number.isSafeInteger(expiresAt)
	)
		return 'invalid_lease_duration';
	return context.transactions.runInTransaction((database): AcquireRefreshLeaseResult => {
		const acquired = database
			.update(vaultCredentialsV2)
			.set({
				refreshLeaseId: props.refreshLeaseId,
				refreshLeaseExpiresAt: expiresAt,
			})
			.where(
				and(
					eq(vaultCredentialsV2.accountId, props.accountId),
					eq(vaultCredentialsV2.accountGeneration, props.accountGeneration),
					isNotNull(vaultCredentialsV2.sealedCredentialEnv),
					or(
						isNull(vaultCredentialsV2.refreshLeaseId),
						and(
							lte(vaultCredentialsV2.refreshLeaseExpiresAt, props.nowMs),
							ne(vaultCredentialsV2.refreshLeaseId, props.refreshLeaseId),
						),
					),
				),
			)
			.returning({ accountId: vaultCredentialsV2.accountId })
			.all();
		if (acquired.length === 1) {
			return 'acquired';
		}
		const held = database
			.select({ refreshLeaseId: vaultCredentialsV2.refreshLeaseId })
			.from(vaultCredentialsV2)
			.where(
				and(
					eq(vaultCredentialsV2.accountId, props.accountId),
					eq(vaultCredentialsV2.accountGeneration, props.accountGeneration),
					isNotNull(vaultCredentialsV2.sealedCredentialEnv),
				),
			)
			.get();
		if (!held) return 'unavailable';
		return held.refreshLeaseId === props.refreshLeaseId ? 'lease_id_reused' : 'busy';
	});
}

export interface RefreshedTokens {
	readonly accessToken: string;
	readonly refreshToken: string | null;
	readonly accessExpiresAtMs: number | null;
}

export type WriteRefreshedCredentialResult =
	| { readonly ok: true; readonly credentialVersion: number }
	| VaultWriterFailure
	| { readonly ok: false; readonly reason: 'lease_lost' | 'credential_unreadable' };

export interface WriteRefreshedCredentialProps extends RefreshCommitIdentity {
	readonly refreshed: RefreshedTokens;
	readonly liveNowMs?: () => number;
	readonly nowMs: number;
}

/** Writes refreshed tokens as the next credential version, only for the same acquisition. */
export async function writeRefreshedCredential(
	context: VaultStoreContext,
	props: WriteRefreshedCredentialProps,
): Promise<WriteRefreshedCredentialResult> {
	if (!areCanonicalUuidV7s([context.orgId, props.accountId, props.refreshLeaseId])) {
		return invalidEntityIdentifier;
	}
	const row = context.transactions.runInTransaction((database) =>
		database.select().from(vaultCredentialsV2).where(matchingLease(props)).get(),
	);
	if (row === undefined || row.sealedCredentialEnv === null) {
		return { ok: false, reason: 'lease_lost' };
	}
	const opened = await openStoredEnvelopeV2(context, {
		binding: credentialBinding(context, {
			accountId: row.accountId,
			accountGeneration: row.accountGeneration,
			credentialVersion: row.credentialVersion,
		}),
		envelopeBytes: row.sealedCredentialEnv,
		expectedOrgKeyGeneration: row.kekGeneration,
	});
	if (!opened.ok && opened.reason === 'org_key_unavailable') {
		releaseRefreshLease(context, props);
		return opened;
	}
	const current = opened.ok ? decodeVaultCredentialPayload(opened.plaintext) : null;
	if (current === null) {
		return { ok: false, reason: 'credential_unreadable' };
	}
	const nextVersion = row.credentialVersion + 1;
	const recovered = row.pendingHealthProjection !== 'active';
	const result = await writeExchangedTokens(context, {
		nowMs: props.nowMs,
		binding: credentialBinding(context, {
			accountId: row.accountId,
			accountGeneration: row.accountGeneration,
			credentialVersion: nextVersion,
		}),
		plaintext: encodeVaultCredentialPayload({
			...current,
			accessToken: props.refreshed.accessToken,
			refreshToken: props.refreshed.refreshToken ?? current.refreshToken,
			accessExpiresAtMs: props.refreshed.accessExpiresAtMs,
		}),
		commit(database, sealed, generation): WriteRefreshedCredentialResult {
			const commitNowMs = props.liveNowMs?.() ?? props.nowMs;
			const written = database
				.update(vaultCredentialsV2)
				.set({
					sealedCredentialEnv: sealed,
					credentialVersion: nextVersion,
					kekGeneration: generation,
					refreshLeaseId: null,
					refreshLeaseExpiresAt: null,
					accessExpiresAt:
						props.refreshed.accessExpiresAtMs === null
							? null
							: vaultTimestamp(props.refreshed.accessExpiresAtMs),
					...(recovered
						? { pendingHealthProjection: 'active' as const, healthSyncState: 'pending' as const }
						: {}),
					updatedAt: vaultTimestamp(commitNowMs),
				})
				.where(
					and(
						matchingLease(props),
						eq(vaultCredentialsV2.credentialVersion, row.credentialVersion),
					),
				)
				.returning({ accountId: vaultCredentialsV2.accountId })
				.all();
			return written.length === 1
				? { ok: true, credentialVersion: nextVersion }
				: { ok: false, reason: 'lease_lost' };
		},
	});
	if (
		!result.ok &&
		(result.reason === 'stale_writer' ||
			result.reason === 'org_key_unavailable' ||
			result.reason === 'uninitialized')
	)
		releaseRefreshLease(context, props);
	return result;
}

export type RefreshFailureKind = 'transient_upstream_error' | 'invalid_grant';

/** Records a failed refresh for the same acquisition; `lease_lost` when the lease moved on. */
export function recordRefreshFailure(
	context: VaultStoreContext,
	props: RefreshCommitIdentity & {
		readonly failure: RefreshFailureKind;
		readonly nowMs: number;
	},
): 'recorded' | 'lease_lost' | 'invalid_identifier' {
	if (!areCanonicalUuidV7s([context.orgId, props.accountId, props.refreshLeaseId])) {
		return 'invalid_identifier';
	}
	const projection: VaultCredentialHealthProjectionV2 =
		props.failure === 'invalid_grant' ? 'reauth_required' : 'degraded';
	const purgeTokens =
		props.failure === 'invalid_grant'
			? {
					connectorIdHint: null,
					sealedCredentialEnv: null,
					accessExpiresAt: null,
					kekGeneration: null,
				}
			: {};
	const recorded = context.transactions.runInTransaction((database) =>
		database
			.update(vaultCredentialsV2)
			.set({
				...purgeTokens,
				pendingHealthProjection: projection,
				healthSyncState: 'pending',
				refreshLeaseId: null,
				refreshLeaseExpiresAt: null,
				updatedAt: vaultTimestamp(props.nowMs),
			})
			.where(matchingLease(props))
			.returning({ accountId: vaultCredentialsV2.accountId })
			.all(),
	);
	return recorded.length === 1 ? 'recorded' : 'lease_lost';
}

export interface PendingHealthProjection {
	readonly accountId: string;
	readonly accountGeneration: number;
	readonly projection: VaultCredentialHealthProjectionV2;
}

/** Health projections Central has not acknowledged yet, for the durable retry alarm. */
export function listPendingHealthProjections(
	context: VaultStoreContext,
): readonly PendingHealthProjection[] {
	return context.transactions.runInTransaction((database) =>
		database
			.select({
				accountId: vaultCredentialsV2.accountId,
				accountGeneration: vaultCredentialsV2.accountGeneration,
				projection: vaultCredentialsV2.pendingHealthProjection,
			})
			.from(vaultCredentialsV2)
			.where(eq(vaultCredentialsV2.healthSyncState, 'pending'))
			.all(),
	);
}

export type AcknowledgeHealthProjectionResult =
	| 'acknowledged'
	| 'not_pending'
	| 'invalid_identifier';

/** Central stored this projection; acknowledges it only if it is still the pending one. */
export function acknowledgeHealthProjection(
	context: VaultStoreContext,
	props: PendingHealthProjection,
): AcknowledgeHealthProjectionResult {
	if (!areCanonicalUuidV7s([context.orgId, props.accountId])) {
		return 'invalid_identifier';
	}
	const acknowledged = context.transactions.runInTransaction((database) =>
		database
			.update(vaultCredentialsV2)
			.set({ healthSyncState: 'acked' })
			.where(
				and(
					eq(vaultCredentialsV2.accountId, props.accountId),
					eq(vaultCredentialsV2.accountGeneration, props.accountGeneration),
					eq(vaultCredentialsV2.pendingHealthProjection, props.projection),
					eq(vaultCredentialsV2.healthSyncState, 'pending'),
				),
			)
			.returning({ accountId: vaultCredentialsV2.accountId })
			.all(),
	);
	return acknowledged.length === 1 ? 'acknowledged' : 'not_pending';
}

/** The dispatch target Central armed: the account, its generation and its pinned hosts. */
export interface CredentialDispatchTarget {
	readonly accountId: string;
	readonly accountGeneration: number;
	readonly allowedHosts: readonly string[];
	/** The host the outbound request will reach; it must be one of `allowedHosts`. */
	readonly targetHost: string;
}

export type ReleasedCredential = Pick<
	VaultCredentialPayload,
	'tokenType' | 'accessToken' | 'accessExpiresAtMs'
> & {
	readonly credentialVersion: number;
};

export type ReleaseCredentialResult =
	| { readonly ok: true; readonly credential: ReleasedCredential }
	| OrgKeyUnavailableFailure
	| InvalidEntityIdentifier
	| {
			readonly ok: false;
			readonly reason: 'not_found' | 'generation_mismatch' | 'purged' | 'credential_unreadable';
	  }
	| {
			readonly ok: false;
			readonly reason: 'payload_hint_mismatch' | 'dispatch_target_mismatch';
			readonly field:
				| 'orgId'
				| 'accountId'
				| 'accountGeneration'
				| 'connectorId'
				| 'ownerPersonId'
				| 'providerSubject'
				| 'allowedHosts';
	  }
	| { readonly ok: false; readonly reason: 'host_not_allowed' };

function hostListsMatch(left: readonly string[], right: readonly string[]): boolean {
	const normalizedLeft = normalizeAllowedHosts(left);
	const normalizedRight = normalizeAllowedHosts(right);
	return (
		normalizedLeft.length === normalizedRight.length &&
		normalizedLeft.every((host, index) => host === normalizedRight[index])
	);
}

function parseHostHints(allowedHostsJson: string | null): readonly string[] | null {
	if (allowedHostsJson === null) {
		return null;
	}
	try {
		const parsed: unknown = JSON.parse(allowedHostsJson);
		return Array.isArray(parsed) && parsed.every((host): host is string => typeof host === 'string')
			? parsed
			: null;
	} catch {
		return null;
	}
}

/** Releases the access token for one armed dispatch after every identity check passes. */
export async function releaseCredentialForDispatch(
	context: VaultStoreContext,
	target: CredentialDispatchTarget,
): Promise<ReleaseCredentialResult> {
	if (!areCanonicalUuidV7s([context.orgId, target.accountId])) {
		return invalidEntityIdentifier;
	}
	const row = context.transactions.runInTransaction((database) =>
		database
			.select()
			.from(vaultCredentialsV2)
			.where(eq(vaultCredentialsV2.accountId, target.accountId))
			.get(),
	);
	if (row === undefined) {
		return { ok: false, reason: 'not_found' };
	}
	if (row.accountGeneration !== target.accountGeneration) {
		return { ok: false, reason: 'generation_mismatch' };
	}
	if (row.sealedCredentialEnv === null) {
		return { ok: false, reason: 'purged' };
	}
	const opened = await openStoredEnvelopeV2(context, {
		binding: credentialBinding(context, {
			accountId: row.accountId,
			accountGeneration: row.accountGeneration,
			credentialVersion: row.credentialVersion,
		}),
		envelopeBytes: row.sealedCredentialEnv,
		expectedOrgKeyGeneration: row.kekGeneration,
	});
	if (!opened.ok && opened.reason === 'org_key_unavailable') return opened;
	const payload = opened.ok ? decodeVaultCredentialPayload(opened.plaintext) : null;
	if (payload === null) {
		return { ok: false, reason: 'credential_unreadable' };
	}
	if (payload.orgId !== context.orgId)
		return { ok: false, reason: 'dispatch_target_mismatch', field: 'orgId' };
	if (payload.accountId !== target.accountId)
		return { ok: false, reason: 'dispatch_target_mismatch', field: 'accountId' };
	if (payload.accountGeneration !== target.accountGeneration)
		return { ok: false, reason: 'dispatch_target_mismatch', field: 'accountGeneration' };
	if (payload.connectorId !== row.connectorIdHint)
		return { ok: false, reason: 'payload_hint_mismatch', field: 'connectorId' };
	if (payload.ownerPersonId !== row.ownerPersonIdHint)
		return { ok: false, reason: 'payload_hint_mismatch', field: 'ownerPersonId' };
	if (payload.providerSubject !== row.providerSubjectHint)
		return { ok: false, reason: 'payload_hint_mismatch', field: 'providerSubject' };
	const hintedHosts = parseHostHints(row.allowedHostsJson);
	if (hintedHosts === null || !hostListsMatch(payload.allowedHosts, hintedHosts))
		return { ok: false, reason: 'payload_hint_mismatch', field: 'allowedHosts' };
	if (!hostListsMatch(payload.allowedHosts, target.allowedHosts))
		return { ok: false, reason: 'dispatch_target_mismatch', field: 'allowedHosts' };
	if (!normalizeAllowedHosts(payload.allowedHosts).includes(target.targetHost.toLowerCase())) {
		return { ok: false, reason: 'host_not_allowed' };
	}
	return {
		ok: true,
		credential: {
			tokenType: payload.tokenType,
			accessToken: payload.accessToken,
			accessExpiresAtMs: payload.accessExpiresAtMs,
			credentialVersion: row.credentialVersion,
		},
	};
}

export interface OutboundAuditRecord {
	readonly dispatchId: string;
	readonly operationId: string;
	readonly accountId: string | null;
	readonly workspaceId: string;
	readonly targetHost: string;
	readonly httpStatus: number | null;
	readonly outcome: VaultOutboundOutcomeV2;
	readonly recordedAtMs: number;
}

export type RecordOutboundAuditResult =
	| 'recorded'
	| 'already_recorded'
	| 'invalid_identifier'
	| 'org_mismatch';

/** Appends one bounded operational HTTP log row; a repeated operation keeps its first row. */
export function recordOutboundAudit(
	context: VaultStoreContext,
	record: OutboundAuditRecord,
): RecordOutboundAuditResult {
	if (
		!areCanonicalUuidV7s([
			context.orgId,
			record.dispatchId,
			record.operationId,
			record.accountId,
			record.workspaceId,
		])
	) {
		return 'invalid_identifier';
	}
	return context.transactions.runInTransaction((database): RecordOutboundAuditResult => {
		const owner = readVaultOwnerOrgId(database);
		if (owner !== undefined && owner !== context.orgId) return 'org_mismatch';
		const inserted = database
			.insert(vaultOutboundAuditV2)
			.values({
				dispatchId: record.dispatchId,
				operationId: record.operationId,
				accountId: record.accountId,
				workspaceId: record.workspaceId,
				targetHost: record.targetHost,
				httpStatus: record.httpStatus,
				outcome: record.outcome,
				recordedAt: vaultTimestamp(record.recordedAtMs),
			})
			.onConflictDoNothing()
			.returning({ dispatchId: vaultOutboundAuditV2.dispatchId })
			.all();
		return inserted.length === 1 ? 'recorded' : 'already_recorded';
	});
}

export * from '#tool-vault-core/vault-refresh-read';
