CREATE TABLE sign_in_signing_key_state (
	id INTEGER PRIMARY KEY NOT NULL,
	db_identity TEXT NOT NULL,
	lifecycle_mode TEXT NOT NULL,
	restore_epoch INTEGER NOT NULL,
	key_set_generation INTEGER NOT NULL,
	recovery_staged_kid TEXT,
	fenced_at INTEGER,
	updated_at INTEGER NOT NULL,
	CONSTRAINT signing_singleton CHECK (id = 1),
	CONSTRAINT signing_mode CHECK (lifecycle_mode IN ('normal', 'recovering', 'fenced')),
	CONSTRAINT signing_ordering CHECK (restore_epoch BETWEEN 0 AND 9007199254740991 AND key_set_generation BETWEEN 0 AND 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE sign_in_signing_keys (
	kid TEXT PRIMARY KEY NOT NULL,
	db_identity TEXT NOT NULL,
	algorithm TEXT NOT NULL,
	key_purpose TEXT NOT NULL,
	slot TEXT NOT NULL,
	public_key_b64url TEXT NOT NULL,
	wrapped_seed_b64url TEXT,
	kek_id TEXT,
	max_other_exp_epoch_seconds INTEGER NOT NULL,
	max_statement_exp_epoch_seconds INTEGER NOT NULL,
	statement_re_sign_verified_at INTEGER,
	created_at INTEGER NOT NULL,
	activated_at INTEGER,
	retired_at INTEGER,
	revoked_at INTEGER,
	CONSTRAINT signing_algorithm CHECK (algorithm = 'ML-DSA-65'),
	CONSTRAINT signing_purpose CHECK (key_purpose = 'sign_in_token_signing'),
	CONSTRAINT signing_custody CHECK ((slot IN ('revoked', 'retired') AND wrapped_seed_b64url IS NULL AND kek_id IS NULL) OR (slot IN ('active', 'staged', 'grace') AND wrapped_seed_b64url IS NOT NULL AND kek_id IS NOT NULL)),
	CONSTRAINT signing_watermarks CHECK (max_other_exp_epoch_seconds >= 0 AND max_statement_exp_epoch_seconds >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX signing_one_staged ON sign_in_signing_keys (slot) WHERE slot = 'staged';
--> statement-breakpoint
CREATE UNIQUE INDEX signing_one_active ON sign_in_signing_keys (slot) WHERE slot = 'active';
--> statement-breakpoint
CREATE UNIQUE INDEX signing_one_grace ON sign_in_signing_keys (slot) WHERE slot = 'grace';
--> statement-breakpoint
CREATE TABLE sign_in_signing_key_operations (
	op_id TEXT PRIMARY KEY NOT NULL,
	attempt_id TEXT NOT NULL,
	operation_kind TEXT NOT NULL,
	request_fingerprint TEXT NOT NULL,
	result_json TEXT NOT NULL,
	created_at INTEGER NOT NULL
);
