import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { pinnedHostSchema } from '#tool-vault-core/central-portal-rpc-contracts';
import { isActiveOrgKey, readVaultOwnerOrgId } from '#tool-vault-core/org-key-lifecycle-store';
import { decodeUtf8, encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';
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
	vaultOAuthClientsV2,
	type VaultOAuthClientModeV2,
} from '#tool-vault-core/vault-sqlite-v2-schema';
import {
	normalizeAllowedHosts,
	resolveActiveOrgKeyForWrite,
	openStoredEnvelopeV2,
	type OrgKeyUnavailableFailure,
	vaultTimestamp,
	type VaultStoreContext,
	type VaultWriterFailure,
} from '#tool-vault-core/vault-store-port';

/**
 * `vault_oauth_clients`: one OAuth client configuration per connector across the four client
 * modes (DCR, CIMD, platform app, org BYO app). The client secret, when the mode has one, is a
 * packed envelope bound to the client row and swept by KEK rotation with the other two tables.
 */
export interface VaultOAuthClientConfig {
	readonly clientConfigId: string;
	readonly connectorId: string;
	readonly clientMode: VaultOAuthClientModeV2;
	readonly issuerUrl: string;
	readonly tokenEndpointUrl: string;
	/** API destinations for this connector, independent of its OAuth token endpoint. */
	readonly allowedHosts: readonly string[];
	readonly clientId: string;
	/** `null` for public clients that hold no secret. */
	readonly clientSecret: string | null;
}

const allowedHostsSchema = z
	.array(z.string())
	.transform(normalizeAllowedHosts)
	.pipe(z.array(pinnedHostSchema).min(1));
const invalidAllowedHosts = { ok: false, reason: 'invalid_allowed_hosts' } as const;

function clientSecretBinding(
	orgId: string,
	vaultEnvironment: string,
	clientConfigId: string,
): VaultEnvelopeBindingV2 {
	return { orgId, vaultEnvironment, rowId: clientConfigId, rowGeneration: 0, rowVersion: 0 };
}

export type SaveOAuthClientResult =
	| { readonly ok: true }
	| typeof invalidAllowedHosts
	| VaultWriterFailure;

/** Inserts or replaces the connector's client configuration. */
export async function saveOAuthClient(
	context: VaultStoreContext,
	props: { readonly client: VaultOAuthClientConfig; readonly nowMs: number },
): Promise<SaveOAuthClientResult> {
	const { client } = props;
	if (!areCanonicalUuidV7s([context.orgId, client.clientConfigId, client.connectorId])) {
		return invalidEntityIdentifier;
	}
	const parsedHosts = allowedHostsSchema.safeParse(client.allowedHosts);
	if (!parsedHosts.success) return invalidAllowedHosts;
	const { clientSecret } = client;
	const active =
		clientSecret === null ? null : await resolveActiveOrgKeyForWrite(context, props.nowMs);
	if (active !== null && !active.ok) return active;
	const sealedSecret =
		active === null || clientSecret === null
			? null
			: await sealVaultEnvelopeV2({
					orgKey: active.key,
					binding: clientSecretBinding(
						context.orgId,
						context.vaultEnvironment,
						client.clientConfigId,
					),
					plaintext: encodeUtf8(clientSecret),
				});
	return context.transactions.runInTransaction((database): SaveOAuthClientResult => {
		if (active === null) {
			const owner = readVaultOwnerOrgId(database);
			if (owner !== undefined && owner !== context.orgId)
				return { ok: false, reason: 'org_mismatch' };
			if (
				context.requireExplicitOrgKeyInit === true &&
				(owner === undefined ||
					!database
						.select({ id: orgEncryptionKeys.orgKeyId })
						.from(orgEncryptionKeys)
						.where(eq(orgEncryptionKeys.keyState, 'active'))
						.get())
			)
				return { ok: false, reason: 'uninitialized' };
		} else if (!isActiveOrgKey(database, active.key)) return { ok: false, reason: 'stale_writer' };

		database
			.insert(vaultOAuthClientsV2)
			.values({
				clientConfigId: client.clientConfigId,
				connectorId: client.connectorId,
				clientMode: client.clientMode,
				issuerUrl: client.issuerUrl,
				tokenEndpointUrl: client.tokenEndpointUrl,
				allowedHostsJson: JSON.stringify(parsedHosts.data),
				clientId: client.clientId,
				sealedClientSecretEnv: sealedSecret,
				kekGeneration: active?.key.orgKeyGeneration ?? null,
				updatedAt: vaultTimestamp(props.nowMs),
			})
			.onConflictDoUpdate({
				target: vaultOAuthClientsV2.clientConfigId,
				set: {
					connectorId: sql`excluded.connector_id`,
					clientMode: sql`excluded.client_mode`,
					issuerUrl: sql`excluded.issuer_url`,
					tokenEndpointUrl: sql`excluded.token_endpoint_url`,
					allowedHostsJson: sql`excluded.allowed_hosts_json`,
					clientId: sql`excluded.client_id`,
					sealedClientSecretEnv: sql`excluded.sealed_client_secret_env`,
					kekGeneration: sql`excluded.kek_generation`,
					updatedAt: sql`excluded.updated_at`,
				},
			})
			.run();
		return { ok: true };
	});
}

export type ReadOAuthClientResult =
	| { readonly ok: true; readonly client: VaultOAuthClientConfig }
	| OrgKeyUnavailableFailure
	| InvalidEntityIdentifier
	| typeof invalidAllowedHosts
	| { readonly ok: false; readonly reason: 'not_found' | 'secret_unreadable' };

/** Reads a connector's client configuration with its secret opened. */
export async function readOAuthClient(
	context: VaultStoreContext,
	props: { readonly connectorId: string },
): Promise<ReadOAuthClientResult> {
	if (!areCanonicalUuidV7s([context.orgId, props.connectorId])) {
		return invalidEntityIdentifier;
	}
	const row = context.transactions.runInTransaction((database) =>
		database
			.select()
			.from(vaultOAuthClientsV2)
			.where(eq(vaultOAuthClientsV2.connectorId, props.connectorId))
			.get(),
	);
	if (row === undefined) {
		return { ok: false, reason: 'not_found' };
	}
	let storedHosts: unknown;
	try {
		storedHosts = JSON.parse(row.allowedHostsJson);
	} catch {
		return invalidAllowedHosts;
	}
	const parsedHosts = allowedHostsSchema.safeParse(storedHosts);
	if (!parsedHosts.success) return invalidAllowedHosts;
	let clientSecret: string | null = null;
	if (row.sealedClientSecretEnv !== null) {
		const opened = await openStoredEnvelopeV2(context, {
			binding: clientSecretBinding(context.orgId, context.vaultEnvironment, row.clientConfigId),
			envelopeBytes: row.sealedClientSecretEnv,
			expectedOrgKeyGeneration: row.kekGeneration,
		});
		if (!opened.ok && opened.reason === 'org_key_unavailable') return opened;
		clientSecret = opened.ok ? decodeUtf8(opened.plaintext) : null;
		if (clientSecret === null) {
			return { ok: false, reason: 'secret_unreadable' };
		}
	}
	return {
		ok: true,
		client: {
			clientConfigId: row.clientConfigId,
			connectorId: row.connectorId,
			clientMode: row.clientMode,
			issuerUrl: row.issuerUrl,
			tokenEndpointUrl: row.tokenEndpointUrl,
			allowedHosts: parsedHosts.data,
			clientId: row.clientId,
			clientSecret,
		},
	};
}
