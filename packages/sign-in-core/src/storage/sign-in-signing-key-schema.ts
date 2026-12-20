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
		minKekGeneration: integer('min_kek_generation').notNull().default(0),
		recoveryAttemptCount: integer('recovery_attempt_count').notNull().default(0),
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
export const signInKekDualSlotState = sqliteTable(
	'sign_in_kek_dual_slot_state',
	{
		id: text('id').primaryKey().notNull(),
		singletonSlot: text('singleton_slot').notNull().unique(),
		phase: text('phase').notNull(),
		operationId: text('operation_id').notNull(),
		predecessorOperationId: text('predecessor_operation_id'),
		writeSlot: text('write_slot').notNull(),
		writeKekId: text('write_kek_id').notNull(),
		writeGeneration: integer('write_generation').notNull(),
		writeFingerprint: text('write_fingerprint').notNull(),
		secondarySlot: text('secondary_slot'),
		secondaryKekId: text('secondary_kek_id'),
		secondaryGeneration: integer('secondary_generation'),
		secondaryFingerprint: text('secondary_fingerprint'),
		writeFloorGeneration: integer('write_floor_generation').notNull(),
		retiredGenerationFloor: integer('retired_generation_floor').notNull(),
		maxSeenGeneration: integer('max_seen_generation').notNull(),
		fleetRecoveryEpoch: integer('fleet_recovery_epoch').notNull(),
		sweepCompleted: integer('sweep_completed', { mode: 'boolean' }).notNull(),
		createdAt: integer('created_at').notNull(),
		updatedAt: integer('updated_at').notNull(),
	},
	(table) => [check('kek_sweep_boolean', sql`${table.sweepCompleted} IN (0,1)`)],
);
export const signInKekGenerationReservations = sqliteTable('sign_in_kek_generation_reservations', {
	id: text('id').primaryKey().notNull(),
	kekGeneration: integer('kek_generation').notNull().unique(),
	kekId: text('kek_id').notNull().unique(),
	kekFingerprint: text('kek_fingerprint').notNull(),
	reservationsCommitted: integer('reservations_committed').notNull(),
	createdAt: integer('created_at').notNull(),
	updatedAt: integer('updated_at').notNull(),
});
export const signInKekRotationOperations = sqliteTable('sign_in_kek_rotation_operations', {
	id: text('id').primaryKey().notNull(),
	opId: text('op_id').notNull().unique(),
	phaseFrom: text('phase_from').notNull(),
	phaseTo: text('phase_to').notNull(),
	requestFingerprint: text('request_fingerprint').notNull(),
	resultJson: text('result_json').notNull(),
	createdAt: integer('created_at').notNull(),
	updatedAt: integer('updated_at').notNull(),
});
