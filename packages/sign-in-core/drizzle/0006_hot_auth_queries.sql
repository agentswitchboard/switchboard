CREATE INDEX `deviceCode_approver_pending_idx` ON `deviceCode` (`organizationId`, `userId`, `clientId`, `status`, `expiresAt`, `id`);
--> statement-breakpoint
CREATE INDEX `organization_pending_revision_idx` ON `organization_authorization_revisions` (`next_attempt_at`, `id`) WHERE `revision` > `acknowledged_revision`;
--> statement-breakpoint
CREATE INDEX `person_pending_organization_revision_idx` ON `person_organization_authorization_revisions` (`organization_id`, `next_attempt_at`, `id`) WHERE `revision` > `acknowledged_revision`;
--> statement-breakpoint
CREATE INDEX `person_pending_revision_idx` ON `person_organization_authorization_revisions` (`next_attempt_at`, `id`) WHERE `revision` > `acknowledged_revision`;
--> statement-breakpoint
CREATE INDEX `member_organizationId_userId_idx` ON `member` (`organizationId`, `userId`);
--> statement-breakpoint
CREATE INDEX `organization_fleetState_idx` ON `organization` (`fleetState`);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_lower_email_uidx` ON `user` (lower(`email`));
