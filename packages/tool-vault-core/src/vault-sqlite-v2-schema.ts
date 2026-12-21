import { sql } from 'drizzle-orm';
import { check, index, customType, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** Clean-start schema for one organization. Each sealed envelope tracks its own organization key generation. */

/** Blob column holding a packed envelope; drivers return a Buffer (Node) or ArrayBuffer (workerd). */
const packedEnvelopeBlob = customType<{ data: Uint8Array; driverData: Uint8Array | ArrayBuffer }>({
	dataType() {
		return 'blob';
	},
	toDriver(value: Uint8Array): Uint8Array {
		return value;
	},
	fromDriver(value: Uint8Array | ArrayBuffer): Uint8Array {
		return value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value);
	},
});

export const vaultCentralSyncStatesV2 = [
	'none',
	'pending',
	'acked',
	'cancelled',
	'dead_letter',
] as const;
export type VaultCentralSyncStateV2 = (typeof vaultCentralSyncStatesV2)[number];

export const vaultHealthSyncStatesV2 = ['pending', 'acked', 'dead_letter'] as const;
export type VaultHealthSyncStateV2 = (typeof vaultHealthSyncStatesV2)[number];

export const vaultCredentialHealthProjectionsV2 = [
	'active',
	'degraded',
	'reauth_required',
] as const;
export type VaultCredentialHealthProjectionV2 = (typeof vaultCredentialHealthProjectionsV2)[number];

export const vaultOAuthClientModesV2 = ['mcp_dcr', 'cimd', 'platform_app', 'org_byo_app'] as const;
export type VaultOAuthClientModeV2 = (typeof vaultOAuthClientModesV2)[number];

export const vaultOutboundOutcomesV2 = [
	'dispatched',
	'blocked_host',
	'blocked_redirect',
	'refresh_failed',
	'error',
] as const;
export type VaultOutboundOutcomeV2 = (typeof vaultOutboundOutcomesV2)[number];

export const orgEncryptionKeys = sqliteTable(
	'org_encryption_keys',
	{
		orgKeyId: text('org_key_id').primaryKey(),
		orgKeyGeneration: integer('org_key_generation').notNull().unique(),
		keyState: text('key_state', { enum: ['active', 'draining', 'retired'] }).notNull(),
		rootProvider: text('root_provider', { enum: ['cloudflare_secret'] }).notNull(),
		rootKeyRef: text('root_key_ref').notNull(),
		rootWrapFormat: text('root_wrap_format', { enum: ['aes-256-gcm/v1'] }).notNull(),
		wrappedOrgKeyCiphertext: text('wrapped_org_key_ciphertext'),
		rewrapVersion: integer('rewrap_version').notNull().default(1),
		createdAt: text('created_at').notNull(),
		rotatedAt: text('rotated_at'),
		retiredAt: text('retired_at'),
		updatedAt: text('updated_at').notNull(),
	},
	(table) => [index('org_encryption_keys_state_idx').on(table.keyState, table.orgKeyGeneration)],
);
export const vaultOrgMetadata = sqliteTable('vault_org_metadata', {
	singletonSlot: text('singleton_slot').primaryKey(),
	orgId: text('org_id').notNull(),
	createdAt: text('created_at').notNull(),
});
export const vaultOAuthClientsV2 = sqliteTable(
	'vault_oauth_clients',
	{
		clientConfigId: text('client_config_id').primaryKey(),
		connectorId: text('connector_id').notNull().unique(),
		clientMode: text('client_mode', { enum: vaultOAuthClientModesV2 }).notNull(),
		issuerUrl: text('issuer_url').notNull(),
		tokenEndpointUrl: text('token_endpoint_url').notNull(),
		allowedHostsJson: text('allowed_hosts_json').notNull(),
		clientId: text('client_id').notNull(),
		/** NULL for public clients that hold no secret. */
		sealedClientSecretEnv: packedEnvelopeBlob('sealed_client_secret_env'),
		kekGeneration: integer('kek_generation'),
		updatedAt: text('updated_at').notNull(),
	},
	(table) => [
		index('vault_oauth_clients_kek_gen_idx')
			.on(table.kekGeneration)
			.where(sql`${table.sealedClientSecretEnv} IS NOT NULL`),
	],
);

export const vaultOAuthCeremoniesV2 = sqliteTable(
	'vault_oauth_ceremonies',
	{
		ceremonyId: text('ceremony_id').primaryKey(),
		stateDigest: text('state_digest').notNull().unique(),
		personId: text('person_id').notNull(),
		connectorId: text('connector_id').notNull(),
		accountId: text('account_id').notNull(),
		expectedPriorGeneration: integer('expected_prior_generation').notNull(),
		targetGeneration: integer('target_generation').notNull(),
		sealedPkceVerifierEnv: packedEnvelopeBlob('sealed_pkce_verifier_env').notNull(),
		/** Staged reconnect tokens, held until Central's activation CAS acks; dropped on cancel. */
		sealedResultEnv: packedEnvelopeBlob('sealed_result_env'),
		centralSyncState: text('central_sync_state', { enum: vaultCentralSyncStatesV2 }).notNull(),
		pkceKekGeneration: integer('pkce_kek_generation').notNull(),
		resultKekGeneration: integer('result_kek_generation'),
		attemptCount: integer('attempt_count').notNull().default(0),
		nextAttemptAt: text('next_attempt_at'),
		lastError: text('last_error'),
		expiresAt: text('expires_at').notNull(),
		consumedAt: text('consumed_at'),
	},
	(table) => [
		check(
			'paired_result_generation',
			sql`(${table.sealedResultEnv} IS NULL) = (${table.resultKekGeneration} IS NULL)`,
		),
		index('vault_oauth_ceremonies_pending_sync_idx')
			.on(table.nextAttemptAt, table.ceremonyId)
			.where(sql`${table.centralSyncState} = 'pending'`),
		index('vault_oauth_ceremonies_active_exp_idx')
			.on(table.expiresAt)
			.where(sql`${table.consumedAt} IS NULL`),
		index('vault_oauth_ceremonies_pkce_kek_gen_idx').on(table.pkceKekGeneration),
		index('vault_oauth_ceremonies_result_kek_gen_idx')
			.on(table.resultKekGeneration)
			.where(sql`${table.sealedResultEnv} IS NOT NULL`),
	],
);

export const vaultCredentialsV2 = sqliteTable(
	'vault_credentials',
	{
		accountId: text('account_id').primaryKey(),
		accountGeneration: integer('account_generation').notNull(),
		credentialVersion: integer('credential_version').notNull(),
		healthAttemptCount: integer('health_attempt_count').notNull().default(0),
		healthNextAttemptAt: text('health_next_attempt_at'),
		healthLastError: text('health_last_error'),
		healthSyncState: text('health_sync_state', { enum: vaultHealthSyncStatesV2 }).notNull(),
		pendingHealthProjection: text('pending_health_projection', {
			enum: vaultCredentialHealthProjectionsV2,
		}).notNull(),
		/** NULL only on a zero-secret purge tombstone that never held a credential. */
		connectorIdHint: text('connector_id_hint'),
		ownerPersonIdHint: text('owner_person_id_hint'),
		providerSubjectHint: text('provider_subject_hint'),
		allowedHostsJson: text('allowed_hosts_json'),
		/** NULL on a purge tombstone. */
		sealedCredentialEnv: packedEnvelopeBlob('sealed_credential_env'),
		kekGeneration: integer('kek_generation'),
		refreshLeaseId: text('refresh_lease_id'),
		refreshLeaseExpiresAt: integer('refresh_lease_expires_at'),
		accessExpiresAt: text('access_expires_at'),
		updatedAt: text('updated_at').notNull(),
	},
	(table) => [
		index('vault_credentials_pending_health_idx')
			.on(table.healthNextAttemptAt, table.accountId)
			.where(sql`${table.healthSyncState} = 'pending'`),
		index('vault_credentials_kek_gen_idx')
			.on(table.kekGeneration)
			.where(sql`${table.sealedCredentialEnv} IS NOT NULL`),
	],
);

/** Plain bounded operational log; no foreign key, so a credential purge is never blocked. */
export const vaultOutboundAuditV2 = sqliteTable(
	'vault_outbound_audit',
	{
		dispatchId: text('dispatch_id').primaryKey(),
		operationId: text('operation_id').notNull().unique(),
		accountId: text('account_id'),
		workspaceId: text('workspace_id').notNull(),
		targetHost: text('target_host').notNull(),
		httpStatus: integer('http_status'),
		outcome: text('outcome', { enum: vaultOutboundOutcomesV2 }).notNull(),
		recordedAt: text('recorded_at').notNull(),
	},
	(table) => [index('vault_outbound_audit_recorded_at_idx').on(table.recordedAt)],
);

export const vaultSqliteSchemaV2 = {
	orgEncryptionKeys,
	vaultOrgMetadata,
	vaultOAuthClientsV2,
	vaultOAuthCeremoniesV2,
	vaultCredentialsV2,
	vaultOutboundAuditV2,
};
export type VaultSqliteSchemaV2 = typeof vaultSqliteSchemaV2;

export const VAULT_SQLITE_V2_DDL_STATEMENTS: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS org_encryption_keys (
		org_key_id TEXT NOT NULL PRIMARY KEY,
		org_key_generation INTEGER NOT NULL UNIQUE,
		key_state TEXT NOT NULL,
		root_provider TEXT NOT NULL,
		root_key_ref TEXT NOT NULL,
		root_wrap_format TEXT NOT NULL,
		wrapped_org_key_ciphertext TEXT,
		rewrap_version INTEGER NOT NULL DEFAULT 1,
		created_at TEXT NOT NULL,
		rotated_at TEXT,
		retired_at TEXT,
		updated_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS vault_org_metadata (
		singleton_slot TEXT NOT NULL PRIMARY KEY,
		org_id TEXT NOT NULL,
		created_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS vault_oauth_clients (
		client_config_id TEXT NOT NULL PRIMARY KEY,
		connector_id TEXT NOT NULL UNIQUE,
		client_mode TEXT NOT NULL,
		issuer_url TEXT NOT NULL,
		token_endpoint_url TEXT NOT NULL,
		allowed_hosts_json TEXT NOT NULL,
		client_id TEXT NOT NULL,
		sealed_client_secret_env BLOB,
		kek_generation INTEGER,
		updated_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS vault_oauth_ceremonies (
		ceremony_id TEXT NOT NULL PRIMARY KEY,
		state_digest TEXT NOT NULL UNIQUE,
		person_id TEXT NOT NULL,
		connector_id TEXT NOT NULL,
		account_id TEXT NOT NULL,
		expected_prior_generation INTEGER NOT NULL,
		target_generation INTEGER NOT NULL,
		sealed_pkce_verifier_env BLOB NOT NULL,
		sealed_result_env BLOB,
		central_sync_state TEXT NOT NULL,
		pkce_kek_generation INTEGER NOT NULL,
		result_kek_generation INTEGER,
		attempt_count INTEGER NOT NULL DEFAULT 0,
		next_attempt_at TEXT,
		last_error TEXT,
		expires_at TEXT NOT NULL,
		consumed_at TEXT,
		CONSTRAINT paired_result_generation CHECK ((sealed_result_env IS NULL) = (result_kek_generation IS NULL))
	)`,
	`CREATE TABLE IF NOT EXISTS vault_credentials (
		account_id TEXT NOT NULL PRIMARY KEY,
		account_generation INTEGER NOT NULL,
		credential_version INTEGER NOT NULL,
		health_sync_state TEXT NOT NULL,
		health_attempt_count INTEGER NOT NULL DEFAULT 0,
		health_next_attempt_at TEXT,
		health_last_error TEXT,
		pending_health_projection TEXT NOT NULL,
		connector_id_hint TEXT,
		owner_person_id_hint TEXT,
		provider_subject_hint TEXT,
		allowed_hosts_json TEXT,
		sealed_credential_env BLOB,
		kek_generation INTEGER,
		refresh_lease_id TEXT,
		refresh_lease_expires_at INTEGER,
		access_expires_at TEXT,
		updated_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS vault_outbound_audit (
		dispatch_id TEXT NOT NULL PRIMARY KEY,
		operation_id TEXT NOT NULL UNIQUE,
		account_id TEXT,
		workspace_id TEXT NOT NULL,
		target_host TEXT NOT NULL,
		http_status INTEGER,
		outcome TEXT NOT NULL,
		recorded_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS org_encryption_keys_state_idx
		ON org_encryption_keys(key_state, org_key_generation)`,
	`CREATE INDEX IF NOT EXISTS vault_oauth_ceremonies_pending_sync_idx
		ON vault_oauth_ceremonies(next_attempt_at, ceremony_id)
		WHERE central_sync_state = 'pending'`,
	`CREATE INDEX IF NOT EXISTS vault_oauth_ceremonies_active_exp_idx
		ON vault_oauth_ceremonies(expires_at)
		WHERE consumed_at IS NULL`,
	`CREATE INDEX IF NOT EXISTS vault_oauth_ceremonies_pkce_kek_gen_idx
		ON vault_oauth_ceremonies(pkce_kek_generation)`,
	`CREATE INDEX IF NOT EXISTS vault_oauth_ceremonies_result_kek_gen_idx
		ON vault_oauth_ceremonies(result_kek_generation)
		WHERE sealed_result_env IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS vault_credentials_pending_health_idx
		ON vault_credentials(health_next_attempt_at, account_id)
		WHERE health_sync_state = 'pending'`,
	`CREATE INDEX IF NOT EXISTS vault_credentials_kek_gen_idx
		ON vault_credentials(kek_generation)
		WHERE sealed_credential_env IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS vault_oauth_clients_kek_gen_idx
		ON vault_oauth_clients(kek_generation)
		WHERE sealed_client_secret_env IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS vault_outbound_audit_recorded_at_idx
		ON vault_outbound_audit(recorded_at)`,
];
