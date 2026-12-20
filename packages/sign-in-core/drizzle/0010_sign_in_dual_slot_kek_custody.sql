CREATE TABLE sign_in_kek_dual_slot_state (
	id TEXT PRIMARY KEY NOT NULL,
	singleton_slot TEXT NOT NULL UNIQUE,
	phase TEXT NOT NULL,
	operation_id TEXT NOT NULL,
	predecessor_operation_id TEXT,
	write_slot TEXT NOT NULL,
	write_kek_id TEXT NOT NULL,
	write_generation INTEGER NOT NULL,
	write_fingerprint TEXT NOT NULL,
	secondary_slot TEXT,
	secondary_kek_id TEXT,
	secondary_generation INTEGER,
	secondary_fingerprint TEXT,
	write_floor_generation INTEGER NOT NULL,
	retired_generation_floor INTEGER NOT NULL,
	max_seen_generation INTEGER NOT NULL,
	fleet_recovery_epoch INTEGER NOT NULL,
	sweep_completed INTEGER NOT NULL CHECK (sweep_completed IN (0, 1)),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE sign_in_kek_generation_reservations (
	id TEXT PRIMARY KEY NOT NULL,
	kek_generation INTEGER NOT NULL UNIQUE,
	kek_id TEXT NOT NULL UNIQUE,
	kek_fingerprint TEXT NOT NULL,
	reservations_committed INTEGER NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE sign_in_kek_rotation_operations (
	id TEXT PRIMARY KEY NOT NULL,
	op_id TEXT NOT NULL UNIQUE,
	phase_from TEXT NOT NULL,
	phase_to TEXT NOT NULL,
	request_fingerprint TEXT NOT NULL,
	result_json TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE sign_in_signing_key_state ADD COLUMN min_kek_generation INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE sign_in_signing_key_state ADD COLUMN recovery_attempt_count INTEGER NOT NULL DEFAULT 0;
