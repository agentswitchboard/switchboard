import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { pinnedHostSchema } from '#tool-vault-core/central-portal-rpc-contracts';
import { decodeUtf8, encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';
import {
	areCanonicalUuidV7s,
	invalidEntityIdentifier,
	type InvalidEntityIdentifier,
} from '#tool-vault-core/vault-entity-identifiers';
import {
	openVaultEnvelopeV1,
	sealVaultEnvelopeV1,
	type VaultEnvelopeBinding,
} from '#tool-vault-core/vault-envelope-crypto';
import { vaultOAuthClients, type VaultOAuthClientMode } from '#tool-vault-core/vault-sqlite-schema';
import {
	normalizeAllowedHosts,
	refuseWriterBelowCommitFloor,
	vaultTimestamp,
	type VaultStoreContext,
	type VaultWriterRefusal,
} from '#tool-vault-core/vault-store-port';

/**
 * `vault_oauth_clients`: one OAuth client configuration per connector across the four client
 * modes (DCR, CIMD, platform app, org BYO app). The client secret, when the mode has one, is a
 * packed envelope bound to the client row and swept by KEK rotation with the other two tables.
 */
export interface VaultOAuthClientConfig {
	readonly clientConfigId: string;
	readonly connectorId: string;
	readonly clientMode: VaultOAuthClientMode;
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

function clientSecretBinding(orgId: string, clientConfigId: string): VaultEnvelopeBinding {
	return { orgId, rowId: clientConfigId, rowGeneration: 0, rowVersion: 0 };
}

export type SaveOAuthClientResult =
	| { readonly ok: true }
	| InvalidEntityIdentifier
	| typeof invalidAllowedHosts
	| { readonly ok: false; readonly reason: VaultWriterRefusal };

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
	const sealedSecret =
		client.clientSecret === null
			? null
			: await sealVaultEnvelopeV1({
					keyRing: context.keyRing,
					binding: clientSecretBinding(context.orgId, client.clientConfigId),
					plaintext: encodeUtf8(client.clientSecret),
				});
	const writeKekGen = context.keyRing.writeKey.kekGen;
	return context.transactions.runInTransaction((database): SaveOAuthClientResult => {
		const refusal = refuseWriterBelowCommitFloor(database, writeKekGen);
		if (refusal !== null) {
			return { ok: false, reason: refusal };
		}
		database
			.insert(vaultOAuthClients)
			.values({
				clientConfigId: client.clientConfigId,
				connectorId: client.connectorId,
				clientMode: client.clientMode,
				issuerUrl: client.issuerUrl,
				tokenEndpointUrl: client.tokenEndpointUrl,
				allowedHostsJson: JSON.stringify(parsedHosts.data),
				clientId: client.clientId,
				sealedClientSecretEnv: sealedSecret,
				kekGeneration: sealedSecret === null ? null : writeKekGen,
				updatedAt: vaultTimestamp(props.nowMs),
			})
			.onConflictDoUpdate({
				target: vaultOAuthClients.clientConfigId,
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
			.from(vaultOAuthClients)
			.where(eq(vaultOAuthClients.connectorId, props.connectorId))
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
		const opened = await openVaultEnvelopeV1({
			keyRing: context.keyRing,
			binding: clientSecretBinding(context.orgId, row.clientConfigId),
			envelopeBytes: row.sealedClientSecretEnv,
		});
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
