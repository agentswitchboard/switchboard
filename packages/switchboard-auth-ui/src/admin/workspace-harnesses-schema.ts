import { z } from 'zod';

import { ACCOUNT_HARNESS_KINDS } from '../shared/harness-labels';

z.config({ jitless: true });

const accountHarnessKindSchema = z.enum(ACCOUNT_HARNESS_KINDS);

export const workspaceHarnessUsageSummarySchema = z.strictObject({
	workspaceId: z.string().min(1),
	earliestResetAtMs: z.int().nullable().optional(),
	timeUntilEarliestResetMs: z.int().nullable().optional(),
	floorProtectedProfiles: z.int().nonnegative().optional(),
	totalProfiles: z.number().int().nonnegative(),
	usableProfiles: z.number().int().nonnegative(),
	blockedProfiles: z.number().int().nonnegative(),
	creditsBlockedProfiles: z.number().int().nonnegative(),
	personalProfiles: z.number().int().nonnegative(),
	orgCommercialProfiles: z.number().int().nonnegative(),
	harnesses: z.array(
		z.strictObject({
			harness: accountHarnessKindSchema,
			usableCount: z.number().int().nonnegative(),
			totalCount: z.number().int().nonnegative(),
			creditsBlockedCount: z.number().int().nonnegative(),
		}),
	),
});
export type WorkspaceHarnessUsageSummary = z.infer<typeof workspaceHarnessUsageSummarySchema>;

export const workspaceExtensionProjectionStateSchema = z.enum([
	'unprojected',
	'syncing',
	'projected',
	'drifted',
	'failed',
]);
export type WorkspaceExtensionProjectionState = z.infer<
	typeof workspaceExtensionProjectionStateSchema
>;

export const workspaceExtensionSkillSchema = z.strictObject({
	name: z.string().min(1).max(128),
	description: z.string().max(256).nullable(),
	sha512: z.string().min(1),
});
export type WorkspaceExtensionSkill = z.infer<typeof workspaceExtensionSkillSchema>;

export const workspaceExtensionProjectionSchema = z.strictObject({
	machineId: z.string().min(1),
	harness: accountHarnessKindSchema.exactOptional(),
	machineLabel: z.string().min(1),
	state: workspaceExtensionProjectionStateSchema,
	revision: z.number().int().nonnegative(),
	observedDigest: z.string().min(1).nullable(),
	lastErrorCode: z.string().min(1).nullable(),
});
export type WorkspaceExtensionProjection = z.infer<typeof workspaceExtensionProjectionSchema>;

export const workspaceExtensionBundleViewSchema = z.strictObject({
	workspaceId: z.string().min(1),
	workspaceName: z.string().min(1),
	revision: z.number().int().nonnegative(),
	sha512Digest: z.string().min(1).nullable(),
	skills: z.array(workspaceExtensionSkillSchema),
	projections: z.array(workspaceExtensionProjectionSchema),
});
export type WorkspaceExtensionBundleView = z.infer<typeof workspaceExtensionBundleViewSchema>;
