import { and, eq, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';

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
import { openVaultEnvelopeV1, sealVaultEnvelopeV1 } from '#tool-vault-core/vault-envelope-crypto';
import {
	vaultCredentials,
	vaultOutboundAudit,
	type VaultCredentialHealthProjection,
	type VaultOutboundOutcome,
} from '#tool-vault-core/vault-sqlite-schema';
import {
	normalizeAllowedHosts,
	refuseWriterBelowCommitFloor,
	vaultTimestamp,
	type VaultStoreContext,
	type VaultWriterRefusal,
} from '#tool-vault-core/vault-store-port';

/**
 * `vault_credentials` lifecycle after activation (program design §3b and §6):
 *
 * - `purgeCredential(account, disconnect_gen)` is one conditional upsert. It clears the
 *   envelope and advances the zero-secret tombstone to `disconnect_gen` only where the stored
 *   generation is not newer; a held, older purge arriving after a reconnect is
 *   `superseded_no_op` and the newer credential is untouched (Sol N02).
 * - Refresh is single-flight through `refresh_lease_id`; every writeback is fenced by
 *   `account_id`, `account_generation`, `refresh_lease_id` (and `credential_version`), so a
 *   stalled or superseded refresher never writes old tokens back.
 * - Transient upstream failures project `degraded` and keep the tokens; `invalid_grant` purges
 *   them and projects `reauth_required`. Both stay `health_sync_state = 'pending'` until Central
 *   acknowledges the projection.
 * - `releaseCredentialForDispatch` decrypts and checks the authenticated payload copy against
 *   the SQL hints and the caller's dispatch target before any token leaves the store.
 */
export type PurgeCredentialResult = 'purged' | 'superseded_no_op' | 'invalid_identifier';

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
	const nowText = vaultTimestamp(props.nowMs);
	const affected = context.transactions.runInTransaction((database) =>
		database
			.insert(vaultCredentials)
			.values({
				accountId: props.accountId,
				accountGeneration: props.disconnectGeneration,
				credentialVersion: 0,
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
				updatedAt: nowText,
			})
			.onConflictDoUpdate({
				target: vaultCredentials.accountId,
				set: {
					connectorIdHint: null,
					sealedCredentialEnv: null,
					accessExpiresAt: null,
					refreshLeaseId: null,
					refreshLeaseExpiresAt: null,
					kekGeneration: null,
					accountGeneration: sql`excluded.account_generation`,
					updatedAt: sql`excluded.updated_at`,
				},
				setWhere: sql`${vaultCredentials.accountGeneration} <= excluded.account_generation`,
			})
			.returning({ accountId: vaultCredentials.accountId })
			.all(),
	);
	return affected.length === 1 ? 'purged' : 'superseded_no_op';
}

export type AcquireRefreshLeaseResult = 'acquired' | 'busy' | 'unavailable' | 'invalid_identifier';

export interface AcquireRefreshLeaseProps {
	readonly accountId: string;
	readonly accountGeneration: number;
	readonly refreshLeaseId: string;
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
	return context.transactions.runInTransaction((database): AcquireRefreshLeaseResult => {
		const acquired = database
			.update(vaultCredentials)
			.set({
				refreshLeaseId: props.refreshLeaseId,
				refreshLeaseExpiresAt: props.nowMs + props.leaseDurationMs,
			})
			.where(
				and(
					eq(vaultCredentials.accountId, props.accountId),
					eq(vaultCredentials.accountGeneration, props.accountGeneration),
					isNotNull(vaultCredentials.sealedCredentialEnv),
					or(
						isNull(vaultCredentials.refreshLeaseId),
						lte(vaultCredentials.refreshLeaseExpiresAt, props.nowMs),
					),
				),
			)
			.returning({ accountId: vaultCredentials.accountId })
			.all();
		if (acquired.length === 1) {
			return 'acquired';
		}
		const held = database
			.select({ accountId: vaultCredentials.accountId })
			.from(vaultCredentials)
			.where(
				and(
					eq(vaultCredentials.accountId, props.accountId),
					eq(vaultCredentials.accountGeneration, props.accountGeneration),
					isNotNull(vaultCredentials.sealedCredentialEnv),
				),
			)
			.get();
		return held === undefined ? 'unavailable' : 'busy';
	});
}

export interface RefreshedTokens {
	readonly accessToken: string;
	readonly refreshToken: string | null;
	readonly accessExpiresAtMs: number | null;
}

export type WriteRefreshedCredentialResult =
	| { readonly ok: true; readonly credentialVersion: number }
	| InvalidEntityIdentifier
	| {
			readonly ok: false;
			readonly reason: VaultWriterRefusal | 'lease_lost' | 'credential_unreadable';
	  };

export interface WriteRefreshedCredentialProps {
	readonly accountId: string;
	readonly accountGeneration: number;
	readonly refreshLeaseId: string;
	readonly refreshed: RefreshedTokens;
	readonly nowMs: number;
}

/** Writes refreshed tokens as the next credential version, only while holding the live lease. */
export async function writeRefreshedCredential(
	context: VaultStoreContext,
	props: WriteRefreshedCredentialProps,
): Promise<WriteRefreshedCredentialResult> {
	if (!areCanonicalUuidV7s([context.orgId, props.accountId, props.refreshLeaseId])) {
		return invalidEntityIdentifier;
	}
	const row = context.transactions.runInTransaction((database) =>
		database
			.select()
			.from(vaultCredentials)
			.where(
				and(
					eq(vaultCredentials.accountId, props.accountId),
					eq(vaultCredentials.accountGeneration, props.accountGeneration),
					eq(vaultCredentials.refreshLeaseId, props.refreshLeaseId),
				),
			)
			.get(),
	);
	if (row === undefined || row.sealedCredentialEnv === null) {
		return { ok: false, reason: 'lease_lost' };
	}
	const opened = await openVaultEnvelopeV1({
		keyRing: context.keyRing,
		binding: credentialBinding(
			context.orgId,
			row.accountId,
			row.accountGeneration,
			row.credentialVersion,
		),
		envelopeBytes: row.sealedCredentialEnv,
	});
	const current = opened.ok ? decodeVaultCredentialPayload(opened.plaintext) : null;
	if (current === null) {
		return { ok: false, reason: 'credential_unreadable' };
	}
	const nextVersion = row.credentialVersion + 1;
	const sealed = await sealVaultEnvelopeV1({
		keyRing: context.keyRing,
		binding: credentialBinding(context.orgId, row.accountId, row.accountGeneration, nextVersion),
		plaintext: encodeVaultCredentialPayload({
			...current,
			accessToken: props.refreshed.accessToken,
			refreshToken: props.refreshed.refreshToken ?? current.refreshToken,
			accessExpiresAtMs: props.refreshed.accessExpiresAtMs,
		}),
	});
	const recovered = row.pendingHealthProjection !== 'active';
	return context.transactions.runInTransaction((database): WriteRefreshedCredentialResult => {
		const refusal = refuseWriterBelowCommitFloor(database, context.keyRing.writeKey.kekGen);
		if (refusal !== null) {
			return { ok: false, reason: refusal };
		}
		const written = database
			.update(vaultCredentials)
			.set({
				sealedCredentialEnv: sealed,
				credentialVersion: nextVersion,
				kekGeneration: context.keyRing.writeKey.kekGen,
				refreshLeaseId: null,
				refreshLeaseExpiresAt: null,
				accessExpiresAt:
					props.refreshed.accessExpiresAtMs === null
						? null
						: vaultTimestamp(props.refreshed.accessExpiresAtMs),
				...(recovered
					? { pendingHealthProjection: 'active' as const, healthSyncState: 'pending' as const }
					: {}),
				updatedAt: vaultTimestamp(props.nowMs),
			})
			.where(
				and(
					eq(vaultCredentials.accountId, props.accountId),
					eq(vaultCredentials.accountGeneration, props.accountGeneration),
					eq(vaultCredentials.refreshLeaseId, props.refreshLeaseId),
					eq(vaultCredentials.credentialVersion, row.credentialVersion),
				),
			)
			.returning({ accountId: vaultCredentials.accountId })
			.all();
		return written.length === 1
			? { ok: true, credentialVersion: nextVersion }
			: { ok: false, reason: 'lease_lost' };
	});
}

export type RefreshFailureKind = 'transient_upstream_error' | 'invalid_grant';

/** Records a failed refresh under the live lease; `lease_lost` when the lease moved on. */
export function recordRefreshFailure(
	context: VaultStoreContext,
	props: {
		readonly accountId: string;
		readonly accountGeneration: number;
		readonly refreshLeaseId: string;
		readonly failure: RefreshFailureKind;
		readonly nowMs: number;
	},
): 'recorded' | 'lease_lost' | 'invalid_identifier' {
	if (!areCanonicalUuidV7s([context.orgId, props.accountId, props.refreshLeaseId])) {
		return 'invalid_identifier';
	}
	const projection: VaultCredentialHealthProjection =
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
			.update(vaultCredentials)
			.set({
				...purgeTokens,
				pendingHealthProjection: projection,
				healthSyncState: 'pending',
				refreshLeaseId: null,
				refreshLeaseExpiresAt: null,
				updatedAt: vaultTimestamp(props.nowMs),
			})
			.where(
				and(
					eq(vaultCredentials.accountId, props.accountId),
					eq(vaultCredentials.accountGeneration, props.accountGeneration),
					eq(vaultCredentials.refreshLeaseId, props.refreshLeaseId),
				),
			)
			.returning({ accountId: vaultCredentials.accountId })
			.all(),
	);
	return recorded.length === 1 ? 'recorded' : 'lease_lost';
}

export interface PendingHealthProjection {
	readonly accountId: string;
	readonly accountGeneration: number;
	readonly projection: VaultCredentialHealthProjection;
}

/** Health projections Central has not acknowledged yet, for the durable retry alarm. */
export function listPendingHealthProjections(
	context: VaultStoreContext,
): readonly PendingHealthProjection[] {
	return context.transactions.runInTransaction((database) =>
		database
			.select({
				accountId: vaultCredentials.accountId,
				accountGeneration: vaultCredentials.accountGeneration,
				projection: vaultCredentials.pendingHealthProjection,
			})
			.from(vaultCredentials)
			.where(eq(vaultCredentials.healthSyncState, 'pending'))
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
			.update(vaultCredentials)
			.set({ healthSyncState: 'acked' })
			.where(
				and(
					eq(vaultCredentials.accountId, props.accountId),
					eq(vaultCredentials.accountGeneration, props.accountGeneration),
					eq(vaultCredentials.pendingHealthProjection, props.projection),
					eq(vaultCredentials.healthSyncState, 'pending'),
				),
			)
			.returning({ accountId: vaultCredentials.accountId })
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
			.from(vaultCredentials)
			.where(eq(vaultCredentials.accountId, target.accountId))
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
	const opened = await openVaultEnvelopeV1({
		keyRing: context.keyRing,
		binding: credentialBinding(
			context.orgId,
			row.accountId,
			row.accountGeneration,
			row.credentialVersion,
		),
		envelopeBytes: row.sealedCredentialEnv,
	});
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
	readonly outcome: VaultOutboundOutcome;
	readonly recordedAtMs: number;
}

export type RecordOutboundAuditResult = 'recorded' | 'already_recorded' | 'invalid_identifier';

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
	const inserted = context.transactions.runInTransaction((database) =>
		database
			.insert(vaultOutboundAudit)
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
			.returning({ dispatchId: vaultOutboundAudit.dispatchId })
			.all(),
	);
	return inserted.length === 1 ? 'recorded' : 'already_recorded';
}

export * from '#tool-vault-core/vault-refresh-read';
