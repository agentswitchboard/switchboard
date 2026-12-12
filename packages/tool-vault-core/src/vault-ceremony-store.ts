import { and, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

import { decodeUtf8, encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';
import {
	computeOAuthStateDigest,
	openOAuthStateV1,
	sealOAuthStateV1,
	type OpenOAuthStateResult,
} from '#tool-vault-core/vault-capability-sealing';
import {
	decodeVaultCredentialPayload,
	encodeVaultCredentialPayload,
	type VaultCredentialMaterial,
	type VaultCredentialPayload,
} from '#tool-vault-core/vault-credential-payload';
import {
	areCanonicalUuidV7s,
	invalidEntityIdentifier,
	type InvalidEntityIdentifier,
} from '#tool-vault-core/vault-entity-identifiers';
import {
	openVaultEnvelopeV1,
	readVaultEnvelopeKekGeneration,
	sealVaultEnvelopeV1,
	type VaultEnvelopeBinding,
} from '#tool-vault-core/vault-envelope-crypto';
import { vaultCredentials, vaultOAuthCeremonies } from '#tool-vault-core/vault-sqlite-schema';
import {
	bytesAreEqual,
	normalizeAllowedHosts,
	refuseWriterBelowCommitFloor,
	vaultTimestamp,
	type VaultStoreContext,
	type VaultWriterRefusal,
} from '#tool-vault-core/vault-store-port';

/**
 * The Vault half of the ceremony-fenced connect/reconnect saga (program design §6).
 *
 * 1. `createOAuthCeremony` seals the PKCE verifier and the callback state for one
 *    `(ceremony_id, expected_prior_generation, target_generation)`.
 * 2. `consumeOAuthCeremony` opens the state, checks the session person, and consumes the row
 *    exactly once (a replayed state digest finds no unconsumed row).
 * 3. `stageOAuthCeremonyResult` seals the exchanged tokens into `sealed_result_env` with
 *    `central_sync_state = 'pending'`; the live credential is untouched.
 * 4. After Central answers `Activated` or `AlreadyActivated`, `promoteOAuthCeremonyResult` moves
 *    the staged envelope into `vault_credentials` only where the stored generation is older
 *    than the target (or absent). After `StaleOrCancelledCeremony`, `cancelOAuthCeremony` drops
 *    the staged envelope and stops retries.
 *
 * The staged envelope is sealed for its final home (row `account_id`, the target generation,
 * credential version 1), so promotion moves bytes without decrypting them again.
 */
const pkceVerifierEnvelopeVersion = 0;
export const firstCredentialVersion = 1;

export function ceremonyVerifierBinding(
	orgId: string,
	ceremonyId: string,
	targetGeneration: number,
): VaultEnvelopeBinding {
	return {
		orgId,
		rowId: ceremonyId,
		rowGeneration: targetGeneration,
		rowVersion: pkceVerifierEnvelopeVersion,
	};
}

export function credentialBinding(
	orgId: string,
	accountId: string,
	accountGeneration: number,
	credentialVersion: number,
): VaultEnvelopeBinding {
	return {
		orgId,
		rowId: accountId,
		rowGeneration: accountGeneration,
		rowVersion: credentialVersion,
	};
}

export interface CreateOAuthCeremonyProps {
	readonly ceremonyId: string;
	readonly personId: string;
	readonly connectorId: string;
	readonly accountId: string;
	readonly expectedPriorGeneration: number;
	readonly targetGeneration: number;
	readonly pkceVerifier: string;
	readonly expiresAtMs: number;
	readonly nowMs: number;
}

export type CreateOAuthCeremonyResult =
	| { readonly ok: true; readonly sealedState: string; readonly stateDigest: string }
	| {
			readonly ok: false;
			readonly reason:
				| VaultWriterRefusal
				| 'invalid_identifier'
				| 'invalid_generations'
				| 'duplicate_ceremony';
	  };

export async function createOAuthCeremony(
	context: VaultStoreContext,
	props: CreateOAuthCeremonyProps,
): Promise<CreateOAuthCeremonyResult> {
	if (
		!areCanonicalUuidV7s([
			context.orgId,
			props.ceremonyId,
			props.personId,
			props.connectorId,
			props.accountId,
		])
	) {
		return invalidEntityIdentifier;
	}
	if (
		props.targetGeneration !== props.expectedPriorGeneration + 1 ||
		props.expectedPriorGeneration < 0
	) {
		return { ok: false, reason: 'invalid_generations' };
	}
	const sealedState = await sealOAuthStateV1(context.keyRing, {
		orgId: context.orgId,
		personId: props.personId,
		connectorId: props.connectorId,
		accountId: props.accountId,
		ceremonyId: props.ceremonyId,
		expectedPriorGeneration: props.expectedPriorGeneration,
		targetGeneration: props.targetGeneration,
		expiresAtMs: props.expiresAtMs,
	});
	const stateDigest = await computeOAuthStateDigest(sealedState);
	const sealedVerifier = await sealVaultEnvelopeV1({
		keyRing: context.keyRing,
		binding: ceremonyVerifierBinding(context.orgId, props.ceremonyId, props.targetGeneration),
		plaintext: encodeUtf8(props.pkceVerifier),
	});
	return context.transactions.runInTransaction((database): CreateOAuthCeremonyResult => {
		const refusal = refuseWriterBelowCommitFloor(database, context.keyRing.writeKey.kekGen);
		if (refusal !== null) {
			return { ok: false, reason: refusal };
		}
		const inserted = database
			.insert(vaultOAuthCeremonies)
			.values({
				ceremonyId: props.ceremonyId,
				stateDigest,
				personId: props.personId,
				connectorId: props.connectorId,
				accountId: props.accountId,
				expectedPriorGeneration: props.expectedPriorGeneration,
				targetGeneration: props.targetGeneration,
				sealedPkceVerifierEnv: sealedVerifier,
				sealedResultEnv: null,
				centralSyncState: 'none',
				kekGeneration: context.keyRing.writeKey.kekGen,
				expiresAt: vaultTimestamp(props.expiresAtMs),
				consumedAt: null,
			})
			.onConflictDoNothing()
			.returning({ ceremonyId: vaultOAuthCeremonies.ceremonyId })
			.all();
		return inserted.length === 1
			? { ok: true, sealedState, stateDigest }
			: { ok: false, reason: 'duplicate_ceremony' };
	});
}

export interface ConsumedOAuthCeremony {
	readonly ceremonyId: string;
	readonly connectorId: string;
	readonly accountId: string;
	readonly expectedPriorGeneration: number;
	readonly targetGeneration: number;
	readonly pkceVerifier: string;
}

export type ConsumeOAuthCeremonyResult =
	| { readonly ok: true; readonly ceremony: ConsumedOAuthCeremony }
	| Extract<OpenOAuthStateResult, { ok: false }>
	| {
			readonly ok: false;
			readonly reason:
				| 'org_mismatch'
				| 'replayed_or_unknown'
				| 'ceremony_mismatch'
				| 'verifier_unreadable';
	  };

export interface ConsumeOAuthCeremonyProps {
	readonly sealedState: string;
	readonly sessionPersonId: string;
	readonly nowMs: number;
}

/** Single-use: the conditional consume is the replay barrier for a repeated state digest. */
export async function consumeOAuthCeremony(
	context: VaultStoreContext,
	props: ConsumeOAuthCeremonyProps,
): Promise<ConsumeOAuthCeremonyResult> {
	const opened = await openOAuthStateV1({
		keyRing: context.keyRing,
		sealedState: props.sealedState,
		sessionPersonId: props.sessionPersonId,
		nowMs: props.nowMs,
	});
	if (!opened.ok) {
		return opened;
	}
	if (opened.state.orgId !== context.orgId) {
		return { ok: false, reason: 'org_mismatch' };
	}
	const nowText = vaultTimestamp(props.nowMs);
	const consumed = context.transactions.runInTransaction((database) =>
		database
			.update(vaultOAuthCeremonies)
			.set({ consumedAt: nowText })
			.where(
				and(
					eq(vaultOAuthCeremonies.ceremonyId, opened.state.ceremonyId),
					eq(vaultOAuthCeremonies.stateDigest, opened.stateDigest),
					isNull(vaultOAuthCeremonies.consumedAt),
					eq(vaultOAuthCeremonies.centralSyncState, 'none'),
					gt(vaultOAuthCeremonies.expiresAt, nowText),
				),
			)
			.returning()
			.get(),
	);
	if (consumed === undefined) {
		return { ok: false, reason: 'replayed_or_unknown' };
	}
	if (
		consumed.personId !== opened.state.personId ||
		consumed.accountId !== opened.state.accountId ||
		consumed.connectorId !== opened.state.connectorId ||
		consumed.expectedPriorGeneration !== opened.state.expectedPriorGeneration ||
		consumed.targetGeneration !== opened.state.targetGeneration
	) {
		return { ok: false, reason: 'ceremony_mismatch' };
	}
	const verifier = await openVaultEnvelopeV1({
		keyRing: context.keyRing,
		binding: ceremonyVerifierBinding(context.orgId, consumed.ceremonyId, consumed.targetGeneration),
		envelopeBytes: consumed.sealedPkceVerifierEnv,
	});
	const pkceVerifier = verifier.ok ? decodeUtf8(verifier.plaintext) : null;
	if (pkceVerifier === null) {
		return { ok: false, reason: 'verifier_unreadable' };
	}
	return {
		ok: true,
		ceremony: {
			ceremonyId: consumed.ceremonyId,
			connectorId: consumed.connectorId,
			accountId: consumed.accountId,
			expectedPriorGeneration: consumed.expectedPriorGeneration,
			targetGeneration: consumed.targetGeneration,
			pkceVerifier,
		},
	};
}

export type StageOAuthCeremonyResultResult =
	| { readonly ok: true }
	| InvalidEntityIdentifier
	| { readonly ok: false; readonly reason: VaultWriterRefusal | 'not_stageable' };

/** Seals exchanged tokens into the consumed ceremony and marks it pending Central's activation. */
export async function stageOAuthCeremonyResult(
	context: VaultStoreContext,
	props: { readonly ceremonyId: string; readonly material: VaultCredentialMaterial },
): Promise<StageOAuthCeremonyResultResult> {
	if (!areCanonicalUuidV7s([context.orgId, props.ceremonyId, props.material.ownerPersonId])) {
		return invalidEntityIdentifier;
	}
	const ceremony = context.transactions.runInTransaction((database) =>
		database
			.select()
			.from(vaultOAuthCeremonies)
			.where(eq(vaultOAuthCeremonies.ceremonyId, props.ceremonyId))
			.get(),
	);
	if (
		ceremony === undefined ||
		ceremony.consumedAt === null ||
		ceremony.centralSyncState !== 'none'
	) {
		return { ok: false, reason: 'not_stageable' };
	}
	const sealedResult = await sealVaultEnvelopeV1({
		keyRing: context.keyRing,
		binding: credentialBinding(
			context.orgId,
			ceremony.accountId,
			ceremony.targetGeneration,
			firstCredentialVersion,
		),
		plaintext: encodeVaultCredentialPayload({
			...props.material,
			connectorId: ceremony.connectorId,
			allowedHosts: [...normalizeAllowedHosts(props.material.allowedHosts)],
			orgId: context.orgId,
			accountId: ceremony.accountId,
			accountGeneration: ceremony.targetGeneration,
		}),
	});
	const writeKekGen = context.keyRing.writeKey.kekGen;
	return context.transactions.runInTransaction((database): StageOAuthCeremonyResultResult => {
		const refusal = refuseWriterBelowCommitFloor(database, writeKekGen);
		if (refusal !== null) {
			return { ok: false, reason: refusal };
		}
		const staged = database
			.update(vaultOAuthCeremonies)
			.set({
				sealedResultEnv: sealedResult,
				centralSyncState: 'pending',
				kekGeneration: sql`min(${vaultOAuthCeremonies.kekGeneration}, ${writeKekGen})`,
			})
			.where(
				and(
					eq(vaultOAuthCeremonies.ceremonyId, props.ceremonyId),
					isNotNull(vaultOAuthCeremonies.consumedAt),
					eq(vaultOAuthCeremonies.centralSyncState, 'none'),
				),
			)
			.returning({ ceremonyId: vaultOAuthCeremonies.ceremonyId })
			.all();
		return staged.length === 1 ? { ok: true } : { ok: false, reason: 'not_stageable' };
	});
}

export type PromoteOAuthCeremonyResult =
	| { readonly ok: true; readonly outcome: 'promoted' | 'already_promoted' | 'superseded_no_op' }
	| InvalidEntityIdentifier
	| {
			readonly ok: false;
			readonly reason: VaultWriterRefusal | 'not_pending' | 'staged_result_unreadable';
	  };

/**
 * Called after Central answered `Activated` or `AlreadyActivated` for this ceremony. Promotes
 * the staged envelope only over an absent row or an older generation; a newer generation (for
 * example a disconnect tombstone) is left untouched and the staged envelope is dropped.
 */
export async function promoteOAuthCeremonyResult(
	context: VaultStoreContext,
	props: { readonly ceremonyId: string; readonly nowMs: number },
): Promise<PromoteOAuthCeremonyResult> {
	if (!areCanonicalUuidV7s([context.orgId, props.ceremonyId])) {
		return invalidEntityIdentifier;
	}
	const ceremony = context.transactions.runInTransaction((database) =>
		database
			.select()
			.from(vaultOAuthCeremonies)
			.where(eq(vaultOAuthCeremonies.ceremonyId, props.ceremonyId))
			.get(),
	);
	if (ceremony?.centralSyncState === 'acked') {
		return { ok: true, outcome: 'already_promoted' };
	}
	const staged = ceremony?.sealedResultEnv ?? null;
	if (ceremony === undefined || ceremony.centralSyncState !== 'pending' || staged === null) {
		return { ok: false, reason: 'not_pending' };
	}
	const payload = await openStagedCredential(context, ceremony, staged);
	const stagedKekGen = readVaultEnvelopeKekGeneration(staged);
	if (payload === null || stagedKekGen === null)
		return { ok: false, reason: 'staged_result_unreadable' };
	const nowText = vaultTimestamp(props.nowMs);
	return context.transactions.runInTransaction((database): PromoteOAuthCeremonyResult => {
		const refusal = refuseWriterBelowCommitFloor(database, context.keyRing.writeKey.kekGen);
		if (refusal !== null) {
			return { ok: false, reason: refusal };
		}
		const stillPending = database
			.select({
				ceremonyId: vaultOAuthCeremonies.ceremonyId,
				sealedResultEnv: vaultOAuthCeremonies.sealedResultEnv,
			})
			.from(vaultOAuthCeremonies)
			.where(
				and(
					eq(vaultOAuthCeremonies.ceremonyId, ceremony.ceremonyId),
					eq(vaultOAuthCeremonies.connectorId, ceremony.connectorId),
					eq(vaultOAuthCeremonies.accountId, ceremony.accountId),
					eq(vaultOAuthCeremonies.targetGeneration, ceremony.targetGeneration),
					eq(vaultOAuthCeremonies.centralSyncState, 'pending'),
				),
			)
			.get();
		if (
			stillPending === undefined ||
			stillPending.sealedResultEnv === null ||
			!bytesAreEqual(stillPending.sealedResultEnv, staged)
		) {
			return { ok: false, reason: 'not_pending' };
		}
		const promoted = database
			.insert(vaultCredentials)
			.values({
				accountId: ceremony.accountId,
				accountGeneration: ceremony.targetGeneration,
				credentialVersion: firstCredentialVersion,
				healthSyncState: 'acked',
				pendingHealthProjection: 'active',
				connectorIdHint: ceremony.connectorId,
				ownerPersonIdHint: payload.ownerPersonId,
				providerSubjectHint: payload.providerSubject,
				allowedHostsJson: JSON.stringify(normalizeAllowedHosts(payload.allowedHosts)),
				sealedCredentialEnv: staged,
				kekGeneration: stagedKekGen,
				refreshLeaseId: null,
				refreshLeaseExpiresAt: null,
				accessExpiresAt:
					payload.accessExpiresAtMs === null ? null : vaultTimestamp(payload.accessExpiresAtMs),
				updatedAt: nowText,
			})
			.onConflictDoUpdate({
				target: vaultCredentials.accountId,
				set: {
					accountGeneration: sql`excluded.account_generation`,
					credentialVersion: sql`excluded.credential_version`,
					healthSyncState: sql`excluded.health_sync_state`,
					pendingHealthProjection: sql`excluded.pending_health_projection`,
					connectorIdHint: sql`excluded.connector_id_hint`,
					ownerPersonIdHint: sql`excluded.owner_person_id_hint`,
					providerSubjectHint: sql`excluded.provider_subject_hint`,
					allowedHostsJson: sql`excluded.allowed_hosts_json`,
					sealedCredentialEnv: sql`excluded.sealed_credential_env`,
					kekGeneration: sql`excluded.kek_generation`,
					refreshLeaseId: null,
					refreshLeaseExpiresAt: null,
					accessExpiresAt: sql`excluded.access_expires_at`,
					updatedAt: sql`excluded.updated_at`,
				},
				setWhere: sql`${vaultCredentials.accountGeneration} < excluded.account_generation`,
			})
			.returning({ accountId: vaultCredentials.accountId })
			.all();
		const outcome = promoted.length === 1 ? 'promoted' : 'superseded_no_op';
		database
			.update(vaultOAuthCeremonies)
			.set({
				sealedResultEnv: null,
				centralSyncState: outcome === 'promoted' ? 'acked' : 'cancelled',
			})
			.where(eq(vaultOAuthCeremonies.ceremonyId, ceremony.ceremonyId))
			.run();
		return { ok: true, outcome };
	});
}

export type CancelOAuthCeremonyResult =
	| { readonly ok: true; readonly outcome: 'cancelled' | 'already_terminal' }
	| InvalidEntityIdentifier
	| { readonly ok: false; readonly reason: 'not_found' };

/** Central answered `StaleOrCancelledCeremony`: drop the staged tokens and stop retrying. */
export function cancelOAuthCeremony(
	context: VaultStoreContext,
	props: { readonly ceremonyId: string },
): CancelOAuthCeremonyResult {
	if (!areCanonicalUuidV7s([context.orgId, props.ceremonyId])) {
		return invalidEntityIdentifier;
	}
	return context.transactions.runInTransaction((database): CancelOAuthCeremonyResult => {
		const cancelled = database
			.update(vaultOAuthCeremonies)
			.set({ sealedResultEnv: null, centralSyncState: 'cancelled' })
			.where(
				and(
					eq(vaultOAuthCeremonies.ceremonyId, props.ceremonyId),
					inArray(vaultOAuthCeremonies.centralSyncState, ['none', 'pending']),
				),
			)
			.returning({ ceremonyId: vaultOAuthCeremonies.ceremonyId })
			.all();
		if (cancelled.length === 1) {
			return { ok: true, outcome: 'cancelled' };
		}
		const existing = database
			.select({ ceremonyId: vaultOAuthCeremonies.ceremonyId })
			.from(vaultOAuthCeremonies)
			.where(eq(vaultOAuthCeremonies.ceremonyId, props.ceremonyId))
			.get();
		return existing === undefined
			? { ok: false, reason: 'not_found' }
			: { ok: true, outcome: 'already_terminal' };
	});
}

/** Ceremonies still waiting for Central's activation answer, for the bounded retry alarm. */
export function listCeremoniesPendingCentralSync(context: VaultStoreContext): readonly string[] {
	return context.transactions
		.runInTransaction((database) =>
			database
				.select({ ceremonyId: vaultOAuthCeremonies.ceremonyId })
				.from(vaultOAuthCeremonies)
				.where(eq(vaultOAuthCeremonies.centralSyncState, 'pending'))
				.all(),
		)
		.map((row) => row.ceremonyId);
}

async function openStagedCredential(
	context: VaultStoreContext,
	ceremony: typeof vaultOAuthCeremonies.$inferSelect,
	staged: Uint8Array,
): Promise<VaultCredentialPayload | null> {
	const opened = await openVaultEnvelopeV1({
		keyRing: context.keyRing,
		binding: credentialBinding(
			context.orgId,
			ceremony.accountId,
			ceremony.targetGeneration,
			firstCredentialVersion,
		),
		envelopeBytes: staged,
	});
	const payload = opened.ok ? decodeVaultCredentialPayload(opened.plaintext) : null;

	if (
		payload === null ||
		payload.connectorId !== ceremony.connectorId ||
		payload.orgId !== context.orgId ||
		payload.accountId !== ceremony.accountId ||
		payload.accountGeneration !== ceremony.targetGeneration
	) {
		return null;
	}

	return payload;
}

export interface PendingCeremonyActivation {
	readonly ceremonyId: string;
	readonly connectorId: string;
	readonly accountId: string;
	readonly expectedPriorGeneration: number;
	readonly targetGeneration: number;
	readonly providerSubject: string;
	readonly grantedScopes: readonly string[];
	readonly pinnedHosts: readonly string[];
}
export type ReadPendingCeremonyActivationResult =
	| { readonly ok: true; readonly activation: PendingCeremonyActivation }
	| InvalidEntityIdentifier
	| { readonly ok: false; readonly reason: 'not_pending' | 'staged_result_unreadable' };

export async function readPendingCeremonyActivation(
	context: VaultStoreContext,
	props: { readonly ceremonyId: string },
): Promise<ReadPendingCeremonyActivationResult> {
	const { ceremonyId } = props;
	if (!areCanonicalUuidV7s([context.orgId, ceremonyId])) return invalidEntityIdentifier;
	const ceremony = context.transactions.runInTransaction((db) =>
		db
			.select()
			.from(vaultOAuthCeremonies)
			.where(
				and(
					eq(vaultOAuthCeremonies.ceremonyId, ceremonyId),
					eq(vaultOAuthCeremonies.centralSyncState, 'pending'),
					isNotNull(vaultOAuthCeremonies.sealedResultEnv),
				),
			)
			.get(),
	);
	if (!ceremony?.sealedResultEnv) return { ok: false, reason: 'not_pending' };
	const payload = await openStagedCredential(context, ceremony, ceremony.sealedResultEnv);
	if (!payload || ceremony.expectedPriorGeneration !== ceremony.targetGeneration - 1)
		return { ok: false, reason: 'staged_result_unreadable' };
	return {
		ok: true,
		activation: {
			ceremonyId,
			connectorId: payload.connectorId,
			accountId: payload.accountId,
			expectedPriorGeneration: ceremony.expectedPriorGeneration,
			targetGeneration: payload.accountGeneration,
			providerSubject: payload.providerSubject,
			grantedScopes: payload.grantedScopes,
			pinnedHosts: normalizeAllowedHosts(payload.allowedHosts),
		},
	};
}
