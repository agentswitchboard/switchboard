import { sql } from 'drizzle-orm';
import { sqliteTable, check, uniqueIndex, text, integer } from 'drizzle-orm/sqlite-core';
export const signInSigningKeyState = sqliteTable(
	'sign_in_signing_key_state',
	{
		id: integer('id').primaryKey().notNull(),
		dbIdentity: text('db_identity').notNull(),
		lifecycleMode: text('lifecycle_mode', { enum: ['normal', 'fenced', 'recovering'] }).notNull(),
		restoreEpoch: integer('restore_epoch').notNull(),
		keySetGeneration: integer('key_set_generation').notNull(),
		recoveryStagedKid: text('recovery_staged_kid'),
		fencedAt: integer('fenced_at'),
		updatedAt: integer('updated_at').notNull(),
	},
	() => [
		check('signing_singleton', sql`id = 1`),
		check('signing_mode', sql`lifecycle_mode IN ('normal', 'recovering', 'fenced')`),
		check(
			'signing_ordering',
			sql`restore_epoch BETWEEN 0 AND 9007199254740991 AND key_set_generation BETWEEN 0 AND 9007199254740991`,
		),
	],
);
export const signInSigningKeys = sqliteTable(
	'sign_in_signing_keys',
	{
		kid: text('kid').primaryKey().notNull(),
		dbIdentity: text('db_identity').notNull(),
		algorithm: text('algorithm').notNull(),
		keyPurpose: text('key_purpose').notNull(),
		slot: text('slot', { enum: ['staged', 'active', 'grace', 'retired', 'revoked'] }).notNull(),
		publicKeyB64url: text('public_key_b64url').notNull(),
		wrappedSeedB64url: text('wrapped_seed_b64url'),
		kekId: text('kek_id'),
		maxOtherExpEpochSeconds: integer('max_other_exp_epoch_seconds').notNull(),
		maxStatementExpEpochSeconds: integer('max_statement_exp_epoch_seconds').notNull(),
		statementReSignVerifiedAt: integer('statement_re_sign_verified_at'),
		createdAt: integer('created_at').notNull(),
		activatedAt: integer('activated_at'),
		retiredAt: integer('retired_at'),
		revokedAt: integer('revoked_at'),
	},
	(keys) => [
		check('signing_algorithm', sql`algorithm = 'ML-DSA-65'`),
		check('signing_purpose', sql`key_purpose = 'sign_in_token_signing'`),
		check(
			'signing_custody',
			sql`(slot IN ('revoked', 'retired') AND wrapped_seed_b64url IS NULL AND kek_id IS NULL) OR (slot IN ('active', 'staged', 'grace') AND wrapped_seed_b64url IS NOT NULL AND kek_id IS NOT NULL)`,
		),
		check(
			'signing_watermarks',
			sql`max_other_exp_epoch_seconds >= 0 AND max_statement_exp_epoch_seconds >= 0`,
		),
		uniqueIndex('signing_one_staged')
			.on(keys.slot)
			.where(sql`slot = 'staged'`),
		uniqueIndex('signing_one_active')
			.on(keys.slot)
			.where(sql`slot = 'active'`),
		uniqueIndex('signing_one_grace')
			.on(keys.slot)
			.where(sql`slot = 'grace'`),
	],
);
export const signInSigningKeyOperations = sqliteTable('sign_in_signing_key_operations', {
	opId: text('op_id').primaryKey().notNull(),
	attemptId: text('attempt_id').notNull(),
	operationKind: text('operation_kind').notNull(),
	requestFingerprint: text('request_fingerprint').notNull(),
	adminRequestFingerprint: text('admin_request_fingerprint'),
	resultJson: text('result_json').notNull(),
	createdAt: integer('created_at').notNull(),
});
