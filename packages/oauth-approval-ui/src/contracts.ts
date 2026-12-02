import {
	googleAccountPolicySnapshotSchema,
	googleServiceEffectsSchema,
	googleServicePolicyDefaultsSchema,
	oauthAccountActivityAvailabilitySchema,
	oauthApplicationIdSchema,
	oauthServiceIdSchema,
} from '@agent-collaboration/oauth-broker-contracts';
import { z } from 'zod';

const permissionGroupIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,127}$/u);
export const oauthPermissionGroupModelSchema = z
	.object({
		groupId: permissionGroupIdSchema,
		serviceId: oauthServiceIdSchema,
		effect: z.enum(['read', 'write']),
		label: z.string().min(1).max(160),
		warning: z.string().min(1).max(2000),
		offered: z.boolean(),
	})
	.strict();

export const oauthApplicationChoiceModelSchema = z
	.object({
		applicationId: oauthApplicationIdSchema,
		description: z.string().min(1).max(500),
		label: z.string().min(1).max(160),
		groups: z.array(oauthPermissionGroupModelSchema).min(1).max(64).readonly(),
		recommendedGroupIds: z.array(permissionGroupIdSchema).max(64).readonly(),
		selectedGroupIds: z.array(permissionGroupIdSchema).max(64).readonly(),
		suggestedGroupIds: z.array(permissionGroupIdSchema).max(64).readonly().optional(),
		selectionMode: z.enum(['off', 'recommended', 'custom']).optional(),
	})
	.strict()
	.refine((application) => {
		const known = new Set(application.groups.map((group) => group.groupId));
		const offered = new Set(
			application.groups.filter((group) => group.offered).map((group) => group.groupId),
		);
		return (
			known.size === application.groups.length &&
			application.selectedGroupIds.every((id) => known.has(id)) &&
			application.recommendedGroupIds.every((id) => offered.has(id))
		);
	}, 'Permission groups must be known, unique and recommended within the current maximum.');
export type OAuthApplicationChoiceModel = z.infer<typeof oauthApplicationChoiceModelSchema>;

export const oauthApplicationProgressModelSchema = z
	.object({
		applicationId: oauthApplicationIdSchema,
		label: z.string().min(1).max(160),
		status: z.enum(['pending', 'authorizing', 'completed', 'failed']),
	})
	.strict();

export const oauthPermissionFieldErrorSchema = z
	.object({
		applicationId: oauthApplicationIdSchema,
		message: z.string().min(1).max(500),
		serviceId: oauthServiceIdSchema,
	})
	.strict();
export type OAuthPermissionFieldError = z.infer<typeof oauthPermissionFieldErrorSchema>;

export const oauthApprovalPageModelSchema = z.discriminatedUnion('kind', [
	z
		.object({
			agentId: z.string().min(1).max(128),
			ownerLabel: z.string().min(1).max(160),
			accountAlias: z.string().min(1).max(320).optional(),
			applications: z.array(oauthApplicationChoiceModelSchema).min(1).readonly(),
			errors: z.array(oauthPermissionFieldErrorSchema).readonly().optional(),
			kind: z.literal('permission-selection'),
		})
		.strict(),
	z
		.object({
			kind: z.literal('disconnect-confirmation'),
			agentId: z.string().min(1).max(128),
			accountAlias: z.string().min(1).max(320),
			applicationLabel: z.string().min(1).max(160),
		})
		.strict(),
	z
		.object({
			accountLabel: z.string().min(1).max(320),
			applicationLabel: z.string().min(1).max(160),
			previousPermissionLabels: z.array(z.string().min(1).max(200)).readonly().optional(),
			grantedPermissionLabels: z.array(z.string().min(1).max(200)).readonly(),
			kind: z.literal('account-confirmation'),
		})
		.strict(),
	z
		.object({
			applications: z.array(oauthApplicationProgressModelSchema).min(1).readonly(),
			kind: z.literal('application-progress'),
		})
		.strict(),
	z
		.object({
			completed: z.array(z.string().min(1).max(160)).readonly(),
			kind: z.literal('partial-completion'),
			retryable: z.array(z.string().min(1).max(160)).readonly(),
		})
		.strict(),
	z
		.object({
			accountLabel: z.string().min(1).max(320),
			kind: z.literal('completed'),
		})
		.strict(),
	z
		.object({
			kind: z.enum(['expired', 'cancelled', 'failed', 'disconnected', 'pending']),
			message: z.string().min(1).max(500),
		})
		.strict(),
]);
export type OAuthApprovalPageModel = z.infer<typeof oauthApprovalPageModelSchema>;

export const oauthApprovalAssetManifestSchema = z
	.object({
		css: z.string().regex(/^oauth\.[a-f0-9]{16}\.css$/u),
		javascript: z.string().regex(/^oauth\.[a-f0-9]{16}\.js$/u),
	})
	.strict();
export type OAuthApprovalAssetManifest = z.infer<typeof oauthApprovalAssetManifestSchema>;

const labelSchema = z.string().min(1).max(320);
const localPathSchema = z
	.string()
	.regex(/^\/oauth\/[A-Za-z0-9/_?=.%:-]+$/u)
	.max(2048);
const csrfSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);

export const oauthAccountPolicyPageSchema = z
	.object({
		agentId: labelSchema,
		accountAlias: labelSchema,
		applicationLabel: labelSchema,
		ownerLabel: labelSchema,
		activities: z
			.array(
				z
					.object({
						operationId: z.string().min(1).max(128),
						availability: oauthAccountActivityAvailabilitySchema,
					})
					.strict(),
			)
			.max(512)
			.readonly(),
		services: googleAccountPolicySnapshotSchema.shape.services,
		after: googleAccountPolicySnapshotSchema.shape.services.optional(),
		defaults: googleServicePolicyDefaultsSchema,
		maximums: googleServiceEffectsSchema,
		state: z.enum(['active', 'applying']),
		canEdit: z.boolean(),
		configRevision: z.string().min(1).max(256),
		overrideRevision: z.number().int().positive(),
		formAction: localPathSchema.optional(),
		csrfToken: csrfSchema.optional(),
		history: z
			.array(
				z
					.object({
						kind: labelSchema,
						timestampMs: z.number().int().nonnegative(),
						oldRevision: z.number().int().positive(),
						newRevision: z.number().int().positive(),
					})
					.strict(),
			)
			.max(100)
			.readonly(),
		connectionActions: z
			.array(z.object({ label: labelSchema, action: localPathSchema }).strict())
			.max(3)
			.readonly(),
		navigationCsrf: csrfSchema,
	})
	.strict();
export type OAuthAccountPolicyPage = z.infer<typeof oauthAccountPolicyPageSchema>;

export const oauthOwnerIndexModelSchema = z
	.object({
		signedInEmail: labelSchema,
		agents: z
			.array(
				z
					.object({
						agentId: labelSchema,
						accounts: z
							.array(z.object({ accountAlias: labelSchema, href: localPathSchema }).strict())
							.readonly(),
						applications: z
							.array(z.object({ applicationId: labelSchema, label: labelSchema }).strict())
							.readonly(),
					})
					.strict(),
			)
			.readonly(),
		csrfToken: csrfSchema,
	})
	.strict();
export type OAuthOwnerIndexModel = z.infer<typeof oauthOwnerIndexModelSchema>;

export const oauthWaitingForAccessModelSchema = z
	.object({
		emailAddress: z.email().optional(),
	})
	.strict();
export type OAuthWaitingForAccessModel = z.infer<typeof oauthWaitingForAccessModelSchema>;

export const oauthShellNonceSchema = z.string().regex(/^[A-Za-z0-9+/=_-]{16,128}$/u);

export const oauthShellAssetPropsSchema = z
	.object({
		assetBasePath: z.string().startsWith('/').max(512).default('/oauth/assets'),
		stylesheetAssetName: z.string().regex(/^oauth\.[a-f0-9]{16}\.css$/u),
		javascriptAssetName: z.string().regex(/^oauth\.[a-f0-9]{16}\.js$/u),
		nonce: oauthShellNonceSchema,
	})
	.strict();
export type OAuthShellAssetProps = z.infer<typeof oauthShellAssetPropsSchema>;

export const oauthClientBootstrapSchema = z.discriminatedUnion('page', [
	z
		.object({
			page: z.literal('approval'),
			model: oauthApprovalPageModelSchema,
			cancelAction: z.string().startsWith('/').max(1_024).optional(),
			continueUrl: z
				.url()
				.refine((value) => new URL(value).protocol === 'https:', {
					message: 'OAuth continuation URLs must use HTTPS.',
				})
				.optional(),
			csrfToken: z.string().min(32).max(512).optional(),
			formAction: z.string().startsWith('/').max(1_024).optional(),
		})
		.strict(),
	z
		.object({
			page: z.literal('account-policy'),
			model: oauthAccountPolicyPageSchema,
		})
		.strict(),
	z
		.object({
			page: z.literal('owner-index'),
			model: oauthOwnerIndexModelSchema,
		})
		.strict(),
	z
		.object({
			page: z.literal('waiting-for-access'),
			model: oauthWaitingForAccessModelSchema,
		})
		.strict(),
]);
export type OAuthClientBootstrap = z.infer<typeof oauthClientBootstrapSchema>;
