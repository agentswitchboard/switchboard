CREATE TABLE `person_cli_login` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
	`client_id` text NOT NULL REFERENCES `oauthClient`(`clientId`) ON DELETE CASCADE,
	`organization_id` text NOT NULL,
	`dpop_jkt` text NOT NULL,
	`second_factor_at` integer,
	`second_factor_method` text,
	`approving_session_id` text,
	`source_device_code_id` text,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);--> statement-breakpoint
CREATE INDEX `person_cli_login_user_org_idx` ON `person_cli_login` (`user_id`, `organization_id`);--> statement-breakpoint
CREATE INDEX `person_cli_login_user_revoked_idx` ON `person_cli_login` (`user_id`, `revoked_at`);--> statement-breakpoint
CREATE INDEX `person_cli_login_approving_session_idx` ON `person_cli_login` (`user_id`, `approving_session_id`, `dpop_jkt`);--> statement-breakpoint
CREATE UNIQUE INDEX `person_cli_login_source_device_code_uidx` ON `person_cli_login` (`source_device_code_id`) WHERE `source_device_code_id` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `oauthRefreshToken` ADD COLUMN `chain_id` text;--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_chain_id_idx` ON `oauthRefreshToken` (`chain_id`);--> statement-breakpoint
ALTER TABLE `oauthRefreshToken` ADD COLUMN `legacy_adoption_state` text DEFAULT 'pending';--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_legacy_adoption_pending_idx` ON `oauthRefreshToken` (`legacy_adoption_state`) WHERE `legacy_adoption_state` = 'pending';--> statement-breakpoint
ALTER TABLE `personCliDeviceCode` ADD COLUMN `redeemed_cli_login_id` text;--> statement-breakpoint
UPDATE `oauthRefreshToken`
SET `chain_id` = `clientId`
WHERE `chain_id` IS NULL
  AND `referenceId` LIKE '%:%';--> statement-breakpoint
UPDATE `oauthRefreshToken`
SET `legacy_adoption_state` = NULL
WHERE `chain_id` IS NOT NULL
   OR `referenceId` IS NOT NULL
   OR `revoked` IS NOT NULL;
