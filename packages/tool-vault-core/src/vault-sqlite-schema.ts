import { customType, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * OrgVaultDO / Node Vault SQLite schema (program design §3b, Group D): five tables, secrets
 * only, one database per organization. Every secret-bearing column holds a packed v1 envelope
 * (`vault-envelope-crypto.ts`). Closed vocabularies are typed in TypeScript without SQL `CHECK`
 * constraints, following Central's convention; the store is the only writer.
 *
 * The same Drizzle definitions run on Cloudflare Durable Object SQLite and on Node
 * `better-sqlite3`; `VAULT_SQLITE_DDL_STATEMENTS` creates them on an empty store.
 */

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

export const vaultCentralSyncStates = ['none', 'pending', 'acked', 'cancelled'] as const;
export type VaultCentralSyncState = (typeof vaultCentralSyncStates)[number];

export const vaultHealthSyncStates = ['pending', 'acked'] as const;
export type VaultHealthSyncState = (typeof vaultHealthSyncStates)[number];

export const vaultCredentialHealthProjections = ['active', 'degraded', 'reauth_required'] as const;
export type VaultCredentialHealthProjection = (typeof vaultCredentialHealthProjections)[number];

export const vaultOAuthClientModes = ['mcp_dcr', 'cimd', 'platform_app', 'org_byo_app'] as const;
export type VaultOAuthClientMode = (typeof vaultOAuthClientModes)[number];

export const vaultOutboundOutcomes = [
	'dispatched',
	'blocked_host',
	'blocked_redirect',
	'refresh_failed',
	'error',
] as const;
export type VaultOutboundOutcome = (typeof vaultOutboundOutcomes)[number];

/** The singleton slot value: a technical marker, not an entity id. */
export const vaultKekCommitFloorSlot = 'org';

export const vaultKekCommitFloor = sqliteTable('vault_kek_commit_floor', {
	singletonSlot: text('singleton_slot').primaryKey(),
	kekCommitFloorGeneration: integer('kek_commit_floor_generation').notNull(),
	kekVerifierV1: text('kek_verifier_v1').notNull(),
	needsResweep: integer('needs_resweep').notNull(),
	updatedAt: text('updated_at').notNull(),
});

export const vaultOAuthClients = sqliteTable('vault_oauth_clients', {
	clientConfigId: text('client_config_id').primaryKey(),
	connectorId: text('connector_id').notNull().unique(),
	clientMode: text('client_mode', { enum: vaultOAuthClientModes }).notNull(),
	issuerUrl: text('issuer_url').notNull(),
	tokenEndpointUrl: text('token_endpoint_url').notNull(),
	allowedHostsJson: text('allowed_hosts_json').notNull(),
	clientId: text('client_id').notNull(),
	/** NULL for public clients that hold no secret. */
	sealedClientSecretEnv: packedEnvelopeBlob('sealed_client_secret_env'),
	kekGeneration: integer('kek_generation'),
	updatedAt: text('updated_at').notNull(),
});

export const vaultOAuthCeremonies = sqliteTable('vault_oauth_ceremonies', {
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
	centralSyncState: text('central_sync_state', { enum: vaultCentralSyncStates }).notNull(),
	kekGeneration: integer('kek_generation').notNull(),
	expiresAt: text('expires_at').notNull(),
	consumedAt: text('consumed_at'),
});

export const vaultCredentials = sqliteTable('vault_credentials', {
	accountId: text('account_id').primaryKey(),
	accountGeneration: integer('account_generation').notNull(),
	credentialVersion: integer('credential_version').notNull(),
	healthSyncState: text('health_sync_state', { enum: vaultHealthSyncStates }).notNull(),
	pendingHealthProjection: text('pending_health_projection', {
		enum: vaultCredentialHealthProjections,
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
});

/** Plain bounded operational log; no foreign key, so a credential purge is never blocked. */
export const vaultOutboundAudit = sqliteTable('vault_outbound_audit', {
	dispatchId: text('dispatch_id').primaryKey(),
	operationId: text('operation_id').notNull().unique(),
	accountId: text('account_id'),
	workspaceId: text('workspace_id').notNull(),
	targetHost: text('target_host').notNull(),
	httpStatus: integer('http_status'),
	outcome: text('outcome', { enum: vaultOutboundOutcomes }).notNull(),
	recordedAt: text('recorded_at').notNull(),
});

export const vaultSqliteSchema = {
	vaultKekCommitFloor,
	vaultOAuthClients,
	vaultOAuthCeremonies,
	vaultCredentials,
	vaultOutboundAudit,
};
export type VaultSqliteSchema = typeof vaultSqliteSchema;

/** Clean-start DDL for an empty Vault store. Matches the Drizzle tables above column for column. */
export const VAULT_SQLITE_DDL_STATEMENTS: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS vault_kek_commit_floor (
		singleton_slot TEXT NOT NULL PRIMARY KEY,
		kek_commit_floor_generation INTEGER NOT NULL,
		kek_verifier_v1 TEXT NOT NULL,
		needs_resweep INTEGER NOT NULL,
		updated_at TEXT NOT NULL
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
		kek_generation INTEGER NOT NULL,
		expires_at TEXT NOT NULL,
		consumed_at TEXT
	)`,
	`CREATE TABLE IF NOT EXISTS vault_credentials (
		account_id TEXT NOT NULL PRIMARY KEY,
		account_generation INTEGER NOT NULL,
		credential_version INTEGER NOT NULL,
		health_sync_state TEXT NOT NULL,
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
];
