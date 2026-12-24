import { z } from 'zod';

import { ACCOUNT_HARNESS_KINDS, type AccountHarnessKind } from '../shared/harness-labels';

export {
	ACCOUNT_HARNESS_KINDS,
	HARNESS_DISPLAY_LABELS,
	type AccountHarnessKind,
} from '../shared/harness-labels';

z.config({ jitless: true });

export const accountHarnessKindSchema = z.enum(ACCOUNT_HARNESS_KINDS);

const requiredText = z.string().min(1);

export const credentialClassViewSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('personal'), ownerPersonId: requiredText }),
	z.strictObject({
		kind: z.literal('orgCommercial'),
		organizationId: requiredText,
	}),
]);
export type CredentialClassView = z.infer<typeof credentialClassViewSchema>;

export const creditsSummaryViewSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('none') }),
	z.strictObject({ kind: z.literal('availableUnknownBalance') }),
	z.strictObject({ kind: z.literal('limited'), balance: requiredText }),
	z.strictObject({ kind: z.literal('unlimited') }),
]);
export type CreditsSummaryView = z.infer<typeof creditsSummaryViewSchema>;

export const creditUsagePolicySchema = z.enum(['allow', 'disallow']);
export type CreditUsagePolicy = z.infer<typeof creditUsagePolicySchema>;

export const accountHealthStateSchema = z.enum(['unknown', 'healthy', 'degraded', 'blocked']);
export type AccountHealthState = z.infer<typeof accountHealthStateSchema>;

export const profileRuntimeStateSchema = z.enum([
	'stopped',
	'starting',
	'ready',
	'unhealthy',
	'stopping',
]);
export type ProfileRuntimeState = z.infer<typeof profileRuntimeStateSchema>;

export const profileAdminStatusSchema = z.enum(['enabled', 'disabled', 'draining', 'retired']);
export type ProfileAdminStatus = z.infer<typeof profileAdminStatusSchema>;

export const vaultLeaseStateSchema = z.enum([
	'unconfigured',
	'heldVaultSeamUnavailable',
	'awaitingApproval',
	'active',
	'renewing',
	'expired',
	'revoked',
]);
export type VaultLeaseState = z.infer<typeof vaultLeaseStateSchema>;

export const exhaustionEpisodeStateSchema = z.enum([
	'available',
	'opening',
	'retryOpening',
	'exhausted',
	'closing',
]);
export type ExhaustionEpisodeState = z.infer<typeof exhaustionEpisodeStateSchema>;

export const quotaWindowKindSchema = z.enum(['short', 'weekly', 'rolling']);
export type QuotaWindowKind = z.infer<typeof quotaWindowKindSchema>;

export const quotaRunRateConfidenceSchema = z.enum([
	'unknown',
	'insufficient',
	'low',
	'normal',
	'high',
	'stale',
]);
export type QuotaRunRateConfidence = z.infer<typeof quotaRunRateConfidenceSchema>;

export const profileIneligibilityReasonSchema = z.enum([
	'disabled',
	'draining',
	'retired',
	'principalMismatch',
	'signedOut',
	'reauthRequired',
	'authUnavailable',
	'quotaUnavailable',
	'ordinaryUsageDisallowed',
	'spendControlReached',
	'rateLimitReached',
	'bucketExhausted',
	'cooldownActive',
	'personalCrossPersonForbidden',
	'belowWeeklyQuotaFloor',
	'creditsBlockedByPolicy',
	'harnessMismatch',
	'runtimeUnhealthy',
]);
export type ProfileIneligibilityReason = z.infer<typeof profileIneligibilityReasonSchema>;

export const windowExhaustionSummarySchema = z.strictObject({
	kind: quotaWindowKindSchema,
	windowMinutes: z.number().int().positive(),
	remainingPercent: z.number().int().min(0).max(100),
	remainingBps: z.number().int().min(0).max(10_000),
	resetsAtMs: z.number().int().nullable(),
	timeUntilResetMs: z.number().int().nullable(),
});
export type WindowExhaustionSummaryView = z.infer<typeof windowExhaustionSummarySchema>;

export const profileLoadSnapshotSchema = z.strictObject({
	activeSessions: z.number().int().nonnegative(),
	inFlightReservations: z.number().int().nonnegative(),
	fiveMinLoadUnits: z.number().int().nonnegative(),
	runRateBpsPerHour: z.number().int().nonnegative().nullable(),
	confidence: quotaRunRateConfidenceSchema,
});
export type ProfileLoadSnapshotView = z.infer<typeof profileLoadSnapshotSchema>;

export const profilePoolStatusEntrySchema = z.strictObject({
	profileId: z.string().min(1),
	principalSlotId: z.string().min(1).nullable(),
	label: z
		.string()
		.min(1)
		.refine((value: string): boolean => Array.from(value).length <= 128),
	harness: accountHarnessKindSchema,
	credentialClass: credentialClassViewSchema,
	adminStatus: profileAdminStatusSchema,
	healthState: accountHealthStateSchema,
	runtimeState: profileRuntimeStateSchema,
	vaultLeaseState: vaultLeaseStateSchema,
	creditPolicy: creditUsagePolicySchema,
	creditsSummary: creditsSummaryViewSchema,
	creditsBlockedByPolicy: z.boolean(),
	weeklyQuotaFloorBps: z.number().int().min(0).max(1500).nullable(),
	windows: z.array(windowExhaustionSummarySchema),
	ineligibilityReason: profileIneligibilityReasonSchema.nullable(),
	load: profileLoadSnapshotSchema,
});
export type ProfilePoolStatusEntryView = z.infer<typeof profilePoolStatusEntrySchema>;

export const poolExhaustionSummarySchema = z.strictObject({
	exhaustionEpisodeState: exhaustionEpisodeStateSchema,
	earliestResetAtMs: z.number().int().nullable(),
	timeUntilEarliestResetMs: z.number().int().nullable(),
	usableCount: z.number().int().nonnegative(),
	blockedCount: z.number().int().nonnegative(),
	blockedWithCreditsCount: z.number().int().nonnegative(),
	reasons: z.array(
		z.strictObject({ profileId: z.string().min(1), reason: profileIneligibilityReasonSchema }),
	),
});
export type PoolExhaustionSummaryView = z.infer<typeof poolExhaustionSummarySchema>;

export const machineHarnessSnapshotSchema = z.strictObject({
	machineId: z.string().min(1),
	enrollmentId: z.string().min(1),
	harness: accountHarnessKindSchema,
	scopeKey: requiredText.exactOptional(),
	snapshotRevision: z.string().min(1),
	observedAtMs: z.number().int(),
	profiles: z.array(profilePoolStatusEntrySchema),
	exhaustion: poolExhaustionSummarySchema,
});
export type MachineHarnessSnapshotView = z.infer<typeof machineHarnessSnapshotSchema>;

export const onboardingMethodSchema = z.enum([
	'deviceCode',
	'browserCodePaste',
	'setupToken',
	'nativeApiKey',
	'cloudVaultLease',
]);
export type OnboardingMethod = z.infer<typeof onboardingMethodSchema>;

const challengeFields = {
	ceremonyId: requiredText,
	kid: requiredText,
	expiresInMs: z.number().int().nullable(),
};

export const onboardingCeremonyStateSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('idle') }),
	z.strictObject({
		kind: z.literal('awaitingLocalCli'),
		ceremonyId: requiredText,
		commandHint: requiredText,
		expiresInMs: z.int().nullable(),
	}),
	z.strictObject({
		kind: z.literal('awaitingCloudVaultBind'),
		ceremonyId: requiredText,
		vaultAccountId: requiredText,
		expiresInMs: z.int().nullable(),
	}),
	z.strictObject({ kind: z.literal('requestingChallenge') }),
	z.strictObject({
		kind: z.literal('awaitingDeviceCode'),
		...challengeFields,
		userCode: requiredText,
		verificationUri: z.url({ protocol: /^https$/u }),
	}),
	z.strictObject({
		kind: z.literal('awaitingSecretInput'),
		...challengeFields,
		method: onboardingMethodSchema.exclude(['deviceCode']),
		algorithm: requiredText,
	}),
	z.strictObject({ kind: z.literal('sealing') }),
	z.strictObject({ kind: z.literal('submitting') }),
	z.strictObject({
		kind: z.literal('completed'),
		profileLabel: requiredText,
		harness: accountHarnessKindSchema,
	}),
	z.strictObject({ kind: z.literal('expired'), message: requiredText }),
	z.strictObject({ kind: z.literal('cancelled') }),
	z.strictObject({ kind: z.literal('failed'), message: requiredText }),
]);
export type OnboardingCeremonyState = z.infer<typeof onboardingCeremonyStateSchema>;

export const WEEKLY_QUOTA_FLOOR_OPTIONS = [
	0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500,
] as const;

export function supportsWeeklyQuotaFloor(harness: AccountHarnessKind): boolean {
	return harness !== 'cursor';
}

export function formatCountdownMs(ms: number | null): string {
	if (ms === null) return 'Reset time unavailable';
	if (ms <= 0) return 'Resetting now';
	if (ms < 60_000) return '<1m';
	if (ms < 3_600_000) return `${Math.ceil(ms / 60_000)}m`;
	const hours = Math.floor(ms / 3_600_000);
	const minutes = Math.floor(ms / 60_000) % 60;
	if (hours < 24) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
	const days = Math.floor(hours / 24);
	return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

export function formatCreditsSummary(summary: CreditsSummaryView): string {
	switch (summary.kind) {
		case 'none':
			return 'None';
		case 'limited':
			return `${summary.balance} credits`;
		case 'availableUnknownBalance':
			return 'Credits available';
		case 'unlimited':
			return 'Unlimited credits';
		default:
			return summary satisfies never;
	}
}

export function formatWeeklyQuotaFloor(bps: number | null): string {
	return bps === null || bps === 0
		? 'Off (0%)'
		: `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`;
}

const ineligibilityLabels = {
	disabled: 'Disabled',
	draining: 'Draining',
	retired: 'Retired',
	principalMismatch: 'Account identity mismatch',
	signedOut: 'Signed out',
	reauthRequired: 'Sign in again',
	authUnavailable: 'Authentication unavailable',
	quotaUnavailable: 'Quota unavailable',
	ordinaryUsageDisallowed: 'Standard usage disabled',
	spendControlReached: 'Spending limit reached',
	rateLimitReached: 'Rate limit reached',
	bucketExhausted: 'Quota exhausted',
	cooldownActive: 'Cooldown active',
	personalCrossPersonForbidden: 'Personal account belongs to another user',
	belowWeeklyQuotaFloor: 'Reserved by weekly quota floor',
	creditsBlockedByPolicy: 'Credits blocked by policy',
	harnessMismatch: 'Harness mismatch',
	runtimeUnhealthy: 'Runtime unhealthy',
} satisfies Record<ProfileIneligibilityReason, string>;

export function formatIneligibilityReason(reason: ProfileIneligibilityReason): string {
	return ineligibilityLabels[reason];
}

export function isPoolExhausted(exhaustion: PoolExhaustionSummaryView): boolean {
	return (
		exhaustion.exhaustionEpisodeState === 'exhausted' ||
		(exhaustion.usableCount === 0 && exhaustion.blockedCount > 0)
	);
}
