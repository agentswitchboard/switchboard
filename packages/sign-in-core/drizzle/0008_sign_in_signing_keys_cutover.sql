DROP TABLE `jwks`;
--> statement-breakpoint
ALTER TABLE `sign_in_signing_key_operations` ADD `admin_request_fingerprint` text;
