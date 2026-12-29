CREATE TABLE `personCliDeviceCode` (
	`id` text PRIMARY KEY NOT NULL,
	`deviceCode` text NOT NULL,
	`userCode` text NOT NULL,
	`clientId` text NOT NULL,
	`organizationId` text NOT NULL,
	`resource` text NOT NULL,
	`scope` text NOT NULL,
	`status` text NOT NULL,
	`userId` text,
	`approverSessionId` text,
	`requestIp` text,
	`requestUserAgent` text,
	`expiresAt` integer NOT NULL,
	`lastPolledAt` integer,
	`pollingInterval` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX `personCliDeviceCode_deviceCode_uidx` ON `personCliDeviceCode` (`deviceCode`);--> statement-breakpoint
CREATE UNIQUE INDEX `personCliDeviceCode_userCode_uidx` ON `personCliDeviceCode` (`userCode`);--> statement-breakpoint
CREATE INDEX `personCliDeviceCode_org_status_expires_idx` ON `personCliDeviceCode` (`organizationId`, `status`, `expiresAt`);--> statement-breakpoint
CREATE TRIGGER deviceCode_unique_userCode_insert BEFORE INSERT ON deviceCode
WHEN EXISTS (SELECT 1 FROM personCliDeviceCode WHERE userCode = NEW.userCode)
BEGIN
	SELECT RAISE(ABORT, 'UNIQUE constraint failed: deviceCode.userCode');
END;--> statement-breakpoint
CREATE TRIGGER deviceCode_unique_userCode_update BEFORE UPDATE OF userCode ON deviceCode
WHEN EXISTS (SELECT 1 FROM personCliDeviceCode WHERE userCode = NEW.userCode)
BEGIN
	SELECT RAISE(ABORT, 'UNIQUE constraint failed: deviceCode.userCode');
END;--> statement-breakpoint
CREATE TRIGGER personCliDeviceCode_unique_userCode_insert BEFORE INSERT ON personCliDeviceCode
WHEN EXISTS (SELECT 1 FROM deviceCode WHERE userCode = NEW.userCode)
BEGIN
	SELECT RAISE(ABORT, 'UNIQUE constraint failed: personCliDeviceCode.userCode');
END;--> statement-breakpoint
CREATE TRIGGER personCliDeviceCode_unique_userCode_update BEFORE UPDATE OF userCode ON personCliDeviceCode
WHEN EXISTS (SELECT 1 FROM deviceCode WHERE userCode = NEW.userCode)
BEGIN
	SELECT RAISE(ABORT, 'UNIQUE constraint failed: personCliDeviceCode.userCode');
END;--> statement-breakpoint
UPDATE `oauthClient`
SET `grantTypes` = '["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:device_code"]'
WHERE `grantTypes` = '["authorization_code","refresh_token"]'
  AND `scopes` = '["fleet:admin","offline_access"]'
  AND `tokenEndpointAuthMethod` = 'none'
  AND `applicationType` = 'native'
  AND `requirePKCE` = 1
  AND `skipConsent` = 1;
