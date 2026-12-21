import { and, eq, gt, isNotNull } from 'drizzle-orm';

import { credentialBinding } from '#tool-vault-core/vault-ceremony-store';
import {
	decodeVaultCredentialPayload,
	type VaultCredentialPayload,
} from '#tool-vault-core/vault-credential-payload';
import {
	areCanonicalUuidV7s,
	invalidEntityIdentifier,
	type InvalidEntityIdentifier,
} from '#tool-vault-core/vault-entity-identifiers';
import { vaultCredentialsV2 } from '#tool-vault-core/vault-sqlite-v2-schema';
import {
	type VaultEnvelopeReadFailure,
	isVaultEnvelopeReadFailure,
	openStoredEnvelopeV2,
	type VaultStoreContext,
} from '#tool-vault-core/vault-store-port';
export type ReadCredentialForRefreshProps = {
	readonly accountId: string;
	readonly accountGeneration: number;
	readonly refreshLeaseId: string;
	readonly nowMs: number;
};
export type RefreshCredential = Pick<
	VaultCredentialPayload,
	| 'connectorId'
	| 'tokenType'
	| 'accessExpiresAtMs'
	| 'providerSubject'
	| 'grantedScopes'
	| 'allowedHosts'
> & { readonly credentialVersion: number; readonly refreshToken: string };
export type ReadCredentialForRefreshResult =
	| { readonly ok: true; readonly credential: RefreshCredential }
	| VaultEnvelopeReadFailure
	| InvalidEntityIdentifier
	| {
			readonly ok: false;
			readonly reason: 'lease_lost' | 'no_refresh_token' | 'credential_unreadable';
	  }
	| {
			readonly ok: false;
			readonly reason: 'payload_hint_mismatch';
			readonly field: 'connectorId' | 'orgId' | 'accountId' | 'accountGeneration';
	  };

export async function readCredentialForRefresh(
	context: VaultStoreContext,
	props: ReadCredentialForRefreshProps,
): Promise<ReadCredentialForRefreshResult> {
	const { accountId, accountGeneration, refreshLeaseId, nowMs } = props;
	if (!areCanonicalUuidV7s([context.orgId, accountId, refreshLeaseId]))
		return invalidEntityIdentifier;
	const liveLease = and(
		eq(vaultCredentialsV2.accountId, accountId),
		eq(vaultCredentialsV2.accountGeneration, accountGeneration),
		eq(vaultCredentialsV2.refreshLeaseId, refreshLeaseId),
		isNotNull(vaultCredentialsV2.sealedCredentialEnv),
		gt(vaultCredentialsV2.refreshLeaseExpiresAt, nowMs),
	);
	const row = context.transactions.runInTransaction((database) =>
		database.select().from(vaultCredentialsV2).where(liveLease).get(),
	);
	if (!row?.sealedCredentialEnv) return { ok: false, reason: 'lease_lost' };
	const opened = await openStoredEnvelopeV2(context, {
		binding: credentialBinding(context, {
			accountId: accountId,
			accountGeneration: accountGeneration,
			credentialVersion: row.credentialVersion,
		}),
		envelopeBytes: row.sealedCredentialEnv,
		expectedOrgKeyGeneration: row.kekGeneration,
	});
	if (isVaultEnvelopeReadFailure(opened)) return opened;
	const payload = opened.ok ? decodeVaultCredentialPayload(opened.plaintext) : null;
	if (!payload) return { ok: false, reason: 'credential_unreadable' };
	if (payload.orgId !== context.orgId)
		return { ok: false, reason: 'payload_hint_mismatch', field: 'orgId' };
	if (payload.accountId !== accountId)
		return { ok: false, reason: 'payload_hint_mismatch', field: 'accountId' };
	if (payload.accountGeneration !== accountGeneration)
		return { ok: false, reason: 'payload_hint_mismatch', field: 'accountGeneration' };
	if (payload.connectorId !== row.connectorIdHint)
		return { ok: false, reason: 'payload_hint_mismatch', field: 'connectorId' };
	const {
		connectorId,
		refreshToken,
		tokenType,
		accessExpiresAtMs,
		providerSubject,
		grantedScopes,
		allowedHosts,
	} = payload;
	if (refreshToken === null) return { ok: false, reason: 'no_refresh_token' };
	// A lease may have changed hands during asynchronous decryption.
	const current = context.transactions.runInTransaction((database) =>
		database
			.select({ version: vaultCredentialsV2.credentialVersion })
			.from(vaultCredentialsV2)
			.where(and(liveLease, eq(vaultCredentialsV2.connectorIdHint, connectorId)))
			.get(),
	);
	if (current?.version !== row.credentialVersion) return { ok: false, reason: 'lease_lost' };
	return {
		ok: true,
		credential: {
			connectorId,
			credentialVersion: row.credentialVersion,
			refreshToken,
			tokenType,
			accessExpiresAtMs,
			providerSubject,
			grantedScopes,
			allowedHosts,
		},
	};
}
