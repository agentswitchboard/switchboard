import type { AccountHarnessKind } from '../shared/harness-labels';
export {
	ACCOUNT_HARNESS_KINDS,
	HARNESS_DISPLAY_LABELS,
	type AccountHarnessKind,
} from '../shared/harness-labels';

export { formatCountdownMs } from '../shared/harness-countdown';

export const PHASE_1_ONBOARDING_HARNESSES = ['claude', 'codex', 'antigravity'] as const;
export type Phase1OnboardingHarnessKind = (typeof PHASE_1_ONBOARDING_HARNESSES)[number];
export const ONBOARDING_METHODS_BY_HARNESS = {
	claude: ['setupToken', 'browserCodePaste', 'nativeApiKey'],
	codex: ['deviceCode', 'nativeApiKey'],
	antigravity: ['browserCodePaste', 'nativeApiKey'],
} as const satisfies Record<Phase1OnboardingHarnessKind, readonly string[]>;
export type OnboardingMethod =
	(typeof ONBOARDING_METHODS_BY_HARNESS)[Phase1OnboardingHarnessKind][number];
export function isPhase1OnboardingHarness(value: string): value is Phase1OnboardingHarnessKind {
	return PHASE_1_ONBOARDING_HARNESSES.some((harness) => harness === value);
}
export function isOnboardingMethodForHarness(
	harness: Phase1OnboardingHarnessKind,
	value: string,
): value is OnboardingMethod {
	return ONBOARDING_METHODS_BY_HARNESS[harness].some((method) => method === value);
}
export type HarnessAuthMethod = 'oauth' | 'setupToken' | 'apiKey';
export function formatAuthMethod(method: HarnessAuthMethod): string {
	return { oauth: 'OAuth', setupToken: 'Setup token', apiKey: 'API key' }[method];
}
export type ExtensionProjectionState =
	| 'unprojected'
	| 'syncing'
	| 'projected'
	| 'drifted'
	| 'failed';
export type ExtensionDiscoveryStatus = 'unchecked' | 'matched' | 'partial' | 'failed';
export interface ProfileExtensionDiscoveryView {
	readonly workspaceId: string;
	readonly bundleRevision: number;
	readonly writtenState: ExtensionProjectionState;
	readonly discoveryStatus: ExtensionDiscoveryStatus;
	readonly expectedSkillNames: readonly string[];
	readonly discoveredSkillNames: readonly string[];
	readonly missingSkillNames: readonly string[];
	readonly observedAtMs: number | null;
	readonly errorCode: string | null;
}
export type CreditsSummaryView =
	| { kind: 'none' }
	| { kind: 'availableUnknownBalance' }
	| { kind: 'limited'; balance: string }
	| { kind: 'unlimited' };
export type PrincipalHealthState =
	| 'authenticated'
	| 'principalMismatch'
	| 'signedOut'
	| 'reauthRequired'
	| 'unavailable';
export type CreditUsagePolicy = 'allow' | 'disallow';
export type AccountHealthState = 'unknown' | 'healthy' | 'degraded' | 'blocked';
export type ProfileRuntimeState = 'stopped' | 'starting' | 'ready' | 'unhealthy' | 'stopping';
export type ProfileAdminStatus = 'enabled' | 'disabled' | 'draining' | 'retired';
export type ExhaustionEpisodeState =
	| 'available'
	| 'opening'
	| 'retryOpening'
	| 'exhausted'
	| 'closing';
export type QuotaWindowKind = 'short' | 'weekly' | 'rolling';
export type QuotaRunRateConfidence =
	| 'unknown'
	| 'insufficient'
	| 'low'
	| 'normal'
	| 'high'
	| 'stale';
export type ProfileIneligibilityReason =
	| 'disabled'
	| 'draining'
	| 'retired'
	| 'principalMismatch'
	| 'signedOut'
	| 'reauthRequired'
	| 'authUnavailable'
	| 'quotaUnavailable'
	| 'ordinaryUsageDisallowed'
	| 'spendControlReached'
	| 'rateLimitReached'
	| 'bucketExhausted'
	| 'cooldownActive'
	| 'ownerMismatch'
	| 'belowWeeklyQuotaFloor'
	| 'creditsBlockedByPolicy'
	| 'harnessMismatch'
	| 'runtimeUnhealthy';
export interface WindowExhaustionSummaryView {
	kind: QuotaWindowKind;
	windowMinutes: number;
	remainingPercent: number;
	remainingBps: number;
	resetsAtMs: number | null;
	timeUntilResetMs: number | null;
}
export interface ProfileLoadSnapshotView {
	activeSessions: number;
	inFlightReservations: number;
	fiveMinLoadUnits: number;
	runRateBpsPerHour: number | null;
	confidence: QuotaRunRateConfidence;
}
export interface ProfilePoolStatusEntryView {
	profileId: string;
	principalSlotId: string | null;
	principalState: PrincipalHealthState;
	label: string;
	harness: AccountHarnessKind;
	ownerPersonId: string;
	authMethod: HarnessAuthMethod;
	extensionDiscoveries: readonly ProfileExtensionDiscoveryView[];
	adminStatus: ProfileAdminStatus;
	healthState: AccountHealthState;
	runtimeState: ProfileRuntimeState;
	creditPolicy: CreditUsagePolicy;
	creditsSummary: CreditsSummaryView;
	creditsBlockedByPolicy: boolean;
	weeklyQuotaFloorBps: number | null;
	windows: readonly WindowExhaustionSummaryView[];
	ineligibilityReason: ProfileIneligibilityReason | null;
	load: ProfileLoadSnapshotView;
}
export interface PoolExhaustionSummaryView {
	exhaustionEpisodeState: ExhaustionEpisodeState;
	earliestResetAtMs: number | null;
	timeUntilEarliestResetMs: number | null;
	usableCount: number;
	blockedCount: number;
	blockedWithCreditsCount: number;
	reasons: readonly { profileId: string; reason: ProfileIneligibilityReason }[];
}
export interface MachineHarnessSnapshotView {
	machineId: string;
	enrollmentId: string;
	harness: AccountHarnessKind;
	snapshotRevision: string;
	observedAtMs: number;
	profiles: readonly ProfilePoolStatusEntryView[];
	exhaustion: PoolExhaustionSummaryView;
}
interface ChallengeFields {
	ceremonyId: string;
	kid: string;
	expiresInMs: number | null;
}
export type OnboardingCeremonyState =
	| { kind: 'idle' }
	| { kind: 'requestingChallenge' }
	| (ChallengeFields & { kind: 'awaitingDeviceCode'; userCode: string; verificationUri: string })
	| (ChallengeFields & {
			kind: 'awaitingSecretInput';
			algorithm: string;
	  } & (
				| { method: 'browserCodePaste'; authorizationUri: string }
				| { method: 'setupToken' | 'nativeApiKey' }
			))
	| { kind: 'sealing' }
	| { kind: 'submitting' }
	| { kind: 'completed'; profileLabel: string; harness: AccountHarnessKind }
	| { kind: 'expired'; message: string }
	| { kind: 'cancelled' }
	| { kind: 'failed'; message: string };
export const WEEKLY_QUOTA_FLOOR_OPTIONS = [
	0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500,
] as const;

export function supportsWeeklyQuotaFloor(harness: AccountHarnessKind): boolean {
	return harness !== 'cursor';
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
	ownerMismatch: 'Account belongs to another user',
	belowWeeklyQuotaFloor: 'Reserved by weekly quota floor',
	creditsBlockedByPolicy: 'Credits blocked by policy',
	harnessMismatch: 'Harness mismatch',
	runtimeUnhealthy: 'Runtime unhealthy',
} satisfies Record<ProfileIneligibilityReason, string>;

export function formatIneligibilityReason(reason: ProfileIneligibilityReason): string {
	return ineligibilityLabels[reason];
}

export function isPoolExhausted(exhaustion: PoolExhaustionSummaryView): boolean {
	return exhaustion.exhaustionEpisodeState === 'exhausted';
}

export function hasNoUsableAccounts(exhaustion: PoolExhaustionSummaryView): boolean {
	return (
		isPoolExhausted(exhaustion) || (exhaustion.usableCount === 0 && exhaustion.blockedCount > 0)
	);
}
