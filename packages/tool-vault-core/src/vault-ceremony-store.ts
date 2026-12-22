import { and, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

import { isActiveOrgKey } from '#tool-vault-core/org-key-lifecycle-store';
import { decodeUtf8, encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';
import {
	computeOAuthStateDigest,
	openOAuthStateV2,
	sealOAuthStateV2,
	type OpenOAuthStateV2Result,
} from '#tool-vault-core/vault-capability-v2-sealing';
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
	sealVaultEnvelopeV2,
	type VaultEnvelopeBindingV2,
} from '#tool-vault-core/vault-envelope-v2-crypto';
import {
	orgEncryptionKeys,
	vaultCredentialsV2,
	vaultOAuthCeremoniesV2,
} from '#tool-vault-core/vault-sqlite-v2-schema';
import {
	bytesAreEqual,
	normalizeAllowedHosts,
	resolveActiveOrgKeyForWrite,
	openStoredEnvelopeV2,
	type OrgKeyUnavailableFailure,
	vaultTimestamp,
	type VaultStoreContext,
	type VaultWriterFailure,
} from '#tool-vault-core/vault-store-port';
import { writeExchangedTokens } from '#tool-vault-core/vault-token-write';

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
 * credential version 1), so promotion moves bytes without resealing them.
 */
const pkceVerifierEnvelopeVersion = 0;
export const firstCredentialVersion = 1;

export function ceremonyVerifierBinding(
	{ orgId, vaultEnvironment }: Pick<VaultStoreContext, 'orgId' | 'vaultEnvironment'>,
	ceremonyId: string,
	targetGeneration: number,
): VaultEnvelopeBindingV2 {
	return {
		orgId,
		vaultEnvironment,
		rowId: ceremonyId,
		rowGeneration: targetGeneration,
		rowVersion: pkceVerifierEnvelopeVersion,
	};
}

export function credentialBinding(
	{ orgId, vaultEnvironment }: Pick<VaultStoreContext, 'orgId' | 'vaultEnvironment'>,
	{
		accountId,
		accountGeneration,
		credentialVersion,
	}: {
		readonly accountId: string;
		readonly accountGeneration: number;
		readonly credentialVersion: number;
	},
): VaultEnvelopeBindingV2 {
	return {
		orgId,
		vaultEnvironment,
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
	| VaultWriterFailure
	| { readonly ok: true; readonly sealedState: string; readonly stateDigest: string }
	| {
			readonly ok: false;
			readonly reason:
				| 'invalid_expiry'
				| 'root_key_not_active'
				| 'malformed'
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
	const sealed = await sealOAuthStateV2({
		keyRing: context.rootKeyRing,
		vaultEnvironment: context.vaultEnvironment,
		nowMs: props.nowMs,
		payload: {
			orgId: context.orgId,
			personId: props.personId,
			connectorId: props.connectorId,
			accountId: props.accountId,
			ceremonyId: props.ceremonyId,
			expectedPriorGeneration: props.expectedPriorGeneration,
			targetGeneration: props.targetGeneration,
			expiresAtMs: props.expiresAtMs,
		},
	});
	if (!sealed.ok) return sealed;
	const sealedState = sealed.token;
	const stateDigest = await computeOAuthStateDigest(sealedState);
	const active = await resolveActiveOrgKeyForWrite(context, props.nowMs);
	if (!active.ok) return active;
	const sealedVerifier = await sealVaultEnvelopeV2({
		orgKey: active.key,
		binding: ceremonyVerifierBinding(context, props.ceremonyId, props.targetGeneration),
		plaintext: encodeUtf8(props.pkceVerifier),
	});
	return context.transactions.runInTransaction((database): CreateOAuthCeremonyResult => {
		if (!isActiveOrgKey(database, active.key)) return { ok: false, reason: 'stale_writer' };
		const inserted = database
			.insert(vaultOAuthCeremoniesV2)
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
				resultKekGeneration: null,
				centralSyncState: 'none',
				pkceKekGeneration: active.key.orgKeyGeneration,
				attemptCount: 0,
				nextAttemptAt: null,
				lastError: null,
				expiresAt: vaultTimestamp(props.expiresAtMs),
				consumedAt: null,
			})
			.onConflictDoNothing()
			.returning({ ceremonyId: vaultOAuthCeremoniesV2.ceremonyId })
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
	| OrgKeyUnavailableFailure
	| Extract<OpenOAuthStateV2Result, { ok: false }>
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
	const opened = await openOAuthStateV2({
		keyRing: context.rootKeyRing,
		vaultEnvironment: context.vaultEnvironment,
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
			.update(vaultOAuthCeremoniesV2)
			.set({ consumedAt: nowText })
			.where(
				and(
					eq(vaultOAuthCeremoniesV2.ceremonyId, opened.state.ceremonyId),
					eq(vaultOAuthCeremoniesV2.stateDigest, opened.stateDigest),
					isNull(vaultOAuthCeremoniesV2.consumedAt),
					eq(vaultOAuthCeremoniesV2.centralSyncState, 'none'),
					gt(vaultOAuthCeremoniesV2.expiresAt, nowText),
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
	const verifier = await openStoredEnvelopeV2(context, {
		binding: ceremonyVerifierBinding(context, consumed.ceremonyId, consumed.targetGeneration),
		envelopeBytes: consumed.sealedPkceVerifierEnv,
		expectedOrgKeyGeneration: consumed.pkceKekGeneration,
	});
	if (!verifier.ok && verifier.reason === 'org_key_unavailable') return verifier;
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
	| VaultWriterFailure
	| { readonly ok: false; readonly reason: 'not_stageable' };

/** Seals exchanged tokens into the consumed ceremony and marks it pending Central's activation. */
export async function stageOAuthCeremonyResult(
	context: VaultStoreContext,
	props: {
		readonly ceremonyId: string;
		readonly material: VaultCredentialMaterial;
		readonly nowMs: number;
	},
): Promise<StageOAuthCeremonyResultResult> {
	if (!areCanonicalUuidV7s([context.orgId, props.ceremonyId, props.material.ownerPersonId])) {
		return invalidEntityIdentifier;
	}
	const ceremony = context.transactions.runInTransaction((database) =>
		database
			.select()
			.from(vaultOAuthCeremoniesV2)
			.where(eq(vaultOAuthCeremoniesV2.ceremonyId, props.ceremonyId))
			.get(),
	);
	if (
		ceremony === undefined ||
		ceremony.consumedAt === null ||
		ceremony.centralSyncState !== 'none'
	) {
		if (context.requireExplicitOrgKeyInit === true) {
			const active = await resolveActiveOrgKeyForWrite(context, props.nowMs);
			if (!active.ok) return active;
		}
		return { ok: false, reason: 'not_stageable' };
	}
	return writeExchangedTokens(context, {
		nowMs: props.nowMs,
		binding: credentialBinding(context, {
			accountId: ceremony.accountId,
			accountGeneration: ceremony.targetGeneration,
			credentialVersion: firstCredentialVersion,
		}),
		plaintext: encodeVaultCredentialPayload({
			...props.material,
			connectorId: ceremony.connectorId,
			allowedHosts: [...normalizeAllowedHosts(props.material.allowedHosts)],
			orgId: context.orgId,
			accountId: ceremony.accountId,
			accountGeneration: ceremony.targetGeneration,
		}),
		commit(database, sealedResult, generation): StageOAuthCeremonyResultResult {
			const staged = database
				.update(vaultOAuthCeremoniesV2)
				.set({
					sealedResultEnv: sealedResult,
					centralSyncState: 'pending',
					resultKekGeneration: generation,
				})
				.where(
					and(
						eq(vaultOAuthCeremoniesV2.ceremonyId, props.ceremonyId),
						isNotNull(vaultOAuthCeremoniesV2.consumedAt),
						eq(vaultOAuthCeremoniesV2.centralSyncState, 'none'),
					),
				)
				.returning({ ceremonyId: vaultOAuthCeremoniesV2.ceremonyId })
				.all();
			return staged.length === 1 ? { ok: true } : { ok: false, reason: 'not_stageable' };
		},
	});
}

export type PromoteOAuthCeremonyResult =
	| { readonly ok: true; readonly outcome: 'promoted' | 'already_promoted' | 'superseded_no_op' }
	| InvalidEntityIdentifier
	| OrgKeyUnavailableFailure
	| { readonly ok: false; readonly reason: 'not_pending' | 'staged_result_unreadable' };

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
			.from(vaultOAuthCeremoniesV2)
			.where(eq(vaultOAuthCeremoniesV2.ceremonyId, props.ceremonyId))
			.get(),
	);
	if (ceremony?.centralSyncState === 'acked') {
		return { ok: true, outcome: 'already_promoted' };
	}
	const staged = ceremony?.sealedResultEnv ?? null;
	if (
		ceremony === undefined ||
		ceremony.centralSyncState !== 'pending' ||
		staged === null ||
		ceremony.resultKekGeneration === null
	) {
		return { ok: false, reason: 'not_pending' };
	}
	const result = await openStagedCredential(context, ceremony, staged);
	if (!result.ok) return result;
	const { payload } = result;
	const stagedKekGen = ceremony.resultKekGeneration;
	const nowText = vaultTimestamp(props.nowMs);
	return context.transactions.runInTransaction((database): PromoteOAuthCeremonyResult => {
		const generation = database
			.select({ state: orgEncryptionKeys.keyState })
			.from(orgEncryptionKeys)
			.where(eq(orgEncryptionKeys.orgKeyGeneration, stagedKekGen))
			.get();
		if (!generation || generation.state === 'retired') return { ok: false, reason: 'not_pending' };
		const stillPending = database
			.select({
				ceremonyId: vaultOAuthCeremoniesV2.ceremonyId,
				sealedResultEnv: vaultOAuthCeremoniesV2.sealedResultEnv,
			})
			.from(vaultOAuthCeremoniesV2)
			.where(
				and(
					eq(vaultOAuthCeremoniesV2.ceremonyId, ceremony.ceremonyId),
					eq(vaultOAuthCeremoniesV2.connectorId, ceremony.connectorId),
					eq(vaultOAuthCeremoniesV2.accountId, ceremony.accountId),
					eq(vaultOAuthCeremoniesV2.targetGeneration, ceremony.targetGeneration),
					eq(vaultOAuthCeremoniesV2.centralSyncState, 'pending'),
					eq(vaultOAuthCeremoniesV2.resultKekGeneration, stagedKekGen),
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
			.insert(vaultCredentialsV2)
			.values({
				accountId: ceremony.accountId,
				accountGeneration: ceremony.targetGeneration,
				credentialVersion: firstCredentialVersion,
				healthAttemptCount: 0,
				healthNextAttemptAt: null,
				healthLastError: null,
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
				target: vaultCredentialsV2.accountId,
				set: {
					accountGeneration: sql`excluded.account_generation`,
					credentialVersion: sql`excluded.credential_version`,
					healthAttemptCount: 0,
					healthNextAttemptAt: null,
					healthLastError: null,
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
				setWhere: sql`${vaultCredentialsV2.accountGeneration} < excluded.account_generation`,
			})
			.returning({ accountId: vaultCredentialsV2.accountId })
			.all();
		const outcome = promoted.length === 1 ? 'promoted' : 'superseded_no_op';
		database
			.update(vaultOAuthCeremoniesV2)
			.set({
				sealedResultEnv: null,
				resultKekGeneration: null,
				centralSyncState: outcome === 'promoted' ? 'acked' : 'cancelled',
			})
			.where(eq(vaultOAuthCeremoniesV2.ceremonyId, ceremony.ceremonyId))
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
			.update(vaultOAuthCeremoniesV2)
			.set({ sealedResultEnv: null, resultKekGeneration: null, centralSyncState: 'cancelled' })
			.where(
				and(
					eq(vaultOAuthCeremoniesV2.ceremonyId, props.ceremonyId),
					inArray(vaultOAuthCeremoniesV2.centralSyncState, ['none', 'pending']),
				),
			)
			.returning({ ceremonyId: vaultOAuthCeremoniesV2.ceremonyId })
			.all();
		if (cancelled.length === 1) {
			return { ok: true, outcome: 'cancelled' };
		}
		const existing = database
			.select({ ceremonyId: vaultOAuthCeremoniesV2.ceremonyId })
			.from(vaultOAuthCeremoniesV2)
			.where(eq(vaultOAuthCeremoniesV2.ceremonyId, props.ceremonyId))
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
				.select({ ceremonyId: vaultOAuthCeremoniesV2.ceremonyId })
				.from(vaultOAuthCeremoniesV2)
				.where(eq(vaultOAuthCeremoniesV2.centralSyncState, 'pending'))
				.all(),
		)
		.map((row) => row.ceremonyId);
}

async function openStagedCredential(
	context: VaultStoreContext,
	ceremony: typeof vaultOAuthCeremoniesV2.$inferSelect,
	staged: Uint8Array,
): Promise<
	| { ok: true; payload: VaultCredentialPayload }
	| OrgKeyUnavailableFailure
	| { ok: false; reason: 'staged_result_unreadable' }
> {
	const opened = await openStoredEnvelopeV2(context, {
		binding: credentialBinding(context, {
			accountId: ceremony.accountId,
			accountGeneration: ceremony.targetGeneration,
			credentialVersion: firstCredentialVersion,
		}),
		envelopeBytes: staged,
		expectedOrgKeyGeneration: ceremony.resultKekGeneration,
	});
	if (!opened.ok && opened.reason === 'org_key_unavailable') return opened;
	const payload = opened.ok ? decodeVaultCredentialPayload(opened.plaintext) : null;

	if (
		payload === null ||
		payload.connectorId !== ceremony.connectorId ||
		payload.orgId !== context.orgId ||
		payload.accountId !== ceremony.accountId ||
		payload.accountGeneration !== ceremony.targetGeneration
	) {
		return { ok: false, reason: 'staged_result_unreadable' };
	}

	return { ok: true, payload };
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
	| OrgKeyUnavailableFailure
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
			.from(vaultOAuthCeremoniesV2)
			.where(
				and(
					eq(vaultOAuthCeremoniesV2.ceremonyId, ceremonyId),
					eq(vaultOAuthCeremoniesV2.centralSyncState, 'pending'),
					isNotNull(vaultOAuthCeremoniesV2.sealedResultEnv),
				),
			)
			.get(),
	);
	if (!ceremony?.sealedResultEnv) return { ok: false, reason: 'not_pending' };
	const result = await openStagedCredential(context, ceremony, ceremony.sealedResultEnv);
	if (!result.ok) return result;
	const { payload } = result;
	if (ceremony.expectedPriorGeneration !== ceremony.targetGeneration - 1)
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
