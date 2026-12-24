import { Alert, AlertTitle, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Select } from '@agent-collaboration/switchboard-ui/ui/select';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { ToggleChip } from '@agent-collaboration/switchboard-ui/ui/toggle-chip';
import { useState, type ReactElement, type ChangeEvent } from 'react';

import { formatShortId } from '../admin/format-short-id';
import { describeReset } from '../shared/harness-countdown';
import {
	describeHarnessErrorCode,
	skillCopyStatus,
	unknownSkillCopyError,
	formatAuthMethod,
	isPhase1OnboardingHarness,
	type ProfileExtensionDiscoveryView,
	HARNESS_DISPLAY_LABELS,
	WEEKLY_QUOTA_FLOOR_OPTIONS,
	formatWeeklyQuotaFloor,
	formatCreditsSummary,
	formatIneligibilityReason,
	isPoolExhausted,
	hasNoUsableAccounts,
	supportsWeeklyQuotaFloor,
	type MachineHarnessSnapshotView,
	type AccountHarnessKind,
	type CreditUsagePolicy,
	type ProfilePoolStatusEntryView,
	type WindowExhaustionSummaryView,
} from './machine-harnesses-schema';

interface MachineEnrollment {
	readonly machineId: string;
	readonly enrollmentId: string;
}

export interface MachineProfilePolicyChange extends MachineEnrollment {
	readonly harness: AccountHarnessKind;
	readonly profileId: string;
	readonly creditPolicy?: CreditUsagePolicy;
	readonly weeklyQuotaFloorBps?: number | null;
}

export interface OpenOnboardHarnessInput extends MachineEnrollment {
	readonly machineLabel: string;
	readonly initialHarness?: AccountHarnessKind;
}

export interface MachineHarnessesStripProps extends MachineEnrollment {
	readonly nowMs?: number | undefined;
	readonly workspaceNamesById?: ReadonlyMap<string, string> | undefined;
	readonly machineLabel: string;
	readonly machineActive: boolean;
	readonly snapshots: readonly MachineHarnessSnapshotView[];
	readonly loading?: boolean | undefined;
	readonly unavailableMessage?: string | null | undefined;
	readonly canManagePolicy: boolean;
	readonly busyProfileIds?: ReadonlySet<string> | undefined;
	readonly onSetProfilePolicy?: ((input: MachineProfilePolicyChange) => void) | undefined;
	readonly onOpenOnboardHarness?: ((input: OpenOnboardHarnessInput) => void) | undefined;
}

function ProfileControls({
	profile,
	busy,
	onChange,
	machineId,
	enrollmentId,
}: MachineEnrollment & {
	readonly profile: ProfilePoolStatusEntryView;
	readonly busy: boolean;
	readonly onChange: MachineHarnessesStripProps['onSetProfilePolicy'];
}): ReactElement {
	const { harness, profileId, weeklyQuotaFloorBps } = profile;
	const target = { machineId, enrollmentId, harness, profileId };
	const allowed = profile.creditPolicy === 'allow';
	const supported = supportsWeeklyQuotaFloor(harness);
	const disabled = busy || !onChange;
	const floor = weeklyQuotaFloorBps ?? 0;
	return (
		<div className="flex flex-wrap items-center gap-3">
			<ToggleChip
				phoneHitbox
				label={allowed ? 'Credits allowed' : 'Allow credits'}
				checked={allowed}
				pending={busy}
				disabled={disabled}
				onToggle={(): void =>
					onChange?.({ ...target, creditPolicy: allowed ? 'disallow' : 'allow' })
				}
			/>
			<label className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
				Keep in reserve each week
				<span className="w-28">
					<Select
						selectSize="sm"
						surface="elevated"
						aria-label={`Keep in reserve each week for ${profile.label}`}
						disabled={disabled || !supported}
						value={floor}
						onChange={(event: ChangeEvent<HTMLSelectElement>): void => {
							const value = Number(event.currentTarget.value);
							if (
								supported &&
								!disabled &&
								WEEKLY_QUOTA_FLOOR_OPTIONS.some((option: number): boolean => option === value)
							)
								onChange({ ...target, weeklyQuotaFloorBps: value });
						}}
					>
						{!WEEKLY_QUOTA_FLOOR_OPTIONS.some((option: number): boolean => option === floor) ? (
							<option disabled value={floor}>
								{formatWeeklyQuotaFloor(floor)}
							</option>
						) : null}
						{WEEKLY_QUOTA_FLOOR_OPTIONS.map((option: number): ReactElement => (
							<option key={option} value={option}>
								{formatWeeklyQuotaFloor(option)}
							</option>
						))}
					</Select>
				</span>
				{supported ? null : <span>Not supported on Cursor</span>}
			</label>
		</div>
	);
}

const windowLabels = { short: 'Short', weekly: 'Weekly', rolling: 'Rolling' };

const principalLabels = {
	authenticated: 'Signed in',
	principalMismatch: 'Signed in to a different account',
	signedOut: 'Signed out',
	reauthRequired: 'Sign in again',
	unavailable: 'Sign-in status unknown',
} satisfies Record<NonNullable<ProfilePoolStatusEntryView['principalState']>, string>;
function SkillDiscovery({
	entry,
	workspaceName,
}: {
	readonly entry: ProfileExtensionDiscoveryView;
	readonly workspaceName: string;
}): ReactElement {
	const { label, variant } = skillCopyStatus[entry.writtenState];
	const found = `Harness found ${entry.discoveredSkillNames.length} of ${entry.expectedSkillNames.length}`;
	const [discovered, tone] = (
		{
			unchecked: ['Not checked yet', 'neutral'],
			matched: [found, 'positive'],
			partial: [found, 'warning'],
			failed: [
				entry.writtenState === 'failed'
					? 'Not checked: copy failed'
					: entry.errorCode !== null
						? 'Check failed'
						: 'No skills found',
				'destructive',
			],
		} as const
	)[entry.discoveryStatus];
	return (
		<div className="flex min-w-0 flex-col gap-1 wrap-anywhere">
			<div className="flex min-w-0 flex-wrap items-center gap-1.5">
				<span title={entry.workspaceId}>{workspaceName}</span>
				<Badge>Version {entry.bundleRevision}</Badge>
				<Badge variant={variant}>{label}</Badge>
				<Badge variant={tone}>{discovered}</Badge>
			</div>
			{entry.discoveryStatus !== 'unchecked' && entry.missingSkillNames.length > 0 ? (
				<p className="text-warning wrap-anywhere">Missing: {entry.missingSkillNames.join(', ')}</p>
			) : null}
			{entry.errorCode !== null ? (
				<>
					<p>{describeHarnessErrorCode(entry.errorCode) ?? unknownSkillCopyError}</p>
					<details className="text-xs text-muted-foreground">
						<summary className="cursor-pointer py-1">Technical details</summary>
						<div className="flex flex-col gap-2 py-2 tabular-nums">
							<code className="min-w-0 font-mono break-all">{entry.errorCode}</code>
						</div>
					</details>
				</>
			) : null}
		</div>
	);
}

function LastChangedTime({ observedAtMs }: { readonly observedAtMs: number }): ReactElement {
	const observed = new Date(observedAtMs);
	if (!Number.isFinite(observed.getTime())) return <span>Last change unknown</span>;
	const iso = observed.toISOString();
	return (
		<time dateTime={iso} className="text-xs text-muted-foreground">
			Last changed {iso.slice(0, 19).replace('T', ' ')} UTC
		</time>
	);
}

function quotaWindowLabel(window: WindowExhaustionSummaryView, nowMs: number | undefined): string {
	const label = `${windowLabels[window.kind]} · ${window.remainingPercent}% left`;
	if (window.remainingPercent === 100) return label;
	const reset = describeReset(window.resetsAtMs, nowMs);
	return reset === null ? label : `${label} · ${reset}`;
}

function ProfileRow({
	profile,
	strip,
}: {
	readonly profile: ProfilePoolStatusEntryView;
	readonly strip: MachineHarnessesStripProps;
}): ReactElement {
	const reason = profile.ineligibilityReason;
	const credits = formatCreditsSummary(profile.creditsSummary);
	return (
		<li
			data-machine-profile-row={profile.profileId}
			className="flex min-w-0 flex-col gap-2 rounded-lg border border-border-subtle bg-input/50 p-3"
		>
			<div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
				<span className="truncate font-medium text-foreground" title={profile.label}>
					{profile.label}
				</span>
				<Badge variant="neutral">{formatAuthMethod(profile.authMethod)}</Badge>
				<Badge
					variant={
						profile.healthState === 'healthy'
							? 'positive'
							: profile.healthState === 'unknown'
								? 'neutral'
								: 'warning'
					}
				>
					<span title="Account health">
						Health · {profile.healthState.charAt(0).toUpperCase() + profile.healthState.slice(1)}
					</span>
				</Badge>
				<Badge
					variant={
						profile.runtimeState === 'ready'
							? 'positive'
							: profile.runtimeState === 'unhealthy'
								? 'warning'
								: 'neutral'
					}
				>
					<span title="Harness program on this Mac">
						Harness · {profile.runtimeState.charAt(0).toUpperCase() + profile.runtimeState.slice(1)}
					</span>
				</Badge>
				{profile.principalState ? (
					<Badge variant={profile.principalState === 'authenticated' ? 'positive' : 'warning'}>
						{principalLabels[profile.principalState]}
					</Badge>
				) : null}
			</div>
			{profile.extensionDiscoveries.length > 0 ? (
				<div
					data-profile-extension-discoveries=""
					className="flex min-w-0 flex-col gap-1.5 border-t border-border-subtle pt-2 text-xs"
				>
					<h6 className="font-medium">Workspace skills</h6>
					{profile.extensionDiscoveries.map((entry) => (
						<SkillDiscovery
							key={entry.workspaceId}
							entry={entry}
							workspaceName={
								strip.workspaceNamesById?.get(entry.workspaceId) ?? formatShortId(entry.workspaceId)
							}
						/>
					))}
				</div>
			) : null}
			{profile.windows.length ? (
				<div className="flex flex-wrap gap-2">
					{profile.windows.map((window: WindowExhaustionSummaryView): ReactElement => (
						<div
							className="flex min-w-0 flex-1 basis-44 flex-col gap-1 text-xs"
							key={`${window.kind}-${window.windowMinutes}`}
						>
							<span className="whitespace-normal">{quotaWindowLabel(window, strip.nowMs)}</span>
							<svg
								role="progressbar"
								aria-label={`${windowLabels[window.kind]} quota remaining for ${profile.label}`}
								aria-valuenow={window.remainingPercent}
								aria-valuemin={0}
								aria-valuemax={100}
								className="h-1.5 w-full overflow-hidden rounded-full bg-border-subtle"
							>
								<rect
									width={`${window.remainingPercent}%`}
									height="100%"
									className={
										window.remainingPercent <= 15
											? 'fill-current text-warning'
											: 'fill-current text-positive'
									}
								/>
							</svg>
						</div>
					))}
				</div>
			) : null}
			{profile.creditsBlockedByPolicy || reason === 'creditsBlockedByPolicy' ? (
				<p
					data-profile-credits-blocked=""
					className="text-xs text-warning"
				>{`${profile.creditsSummary.kind === 'availableUnknownBalance' ? credits : `${credits} available`}, but turned off`}</p>
			) : null}
			{reason && reason !== 'creditsBlockedByPolicy' ? (
				<Badge variant="warning">
					<span className="whitespace-normal">{formatIneligibilityReason(reason)}</span>
				</Badge>
			) : null}
			<ProfileControls
				machineId={strip.machineId}
				enrollmentId={strip.enrollmentId}
				profile={profile}
				busy={strip.busyProfileIds?.has(profile.profileId) ?? false}
				onChange={
					strip.machineActive && strip.canManagePolicy ? strip.onSetProfilePolicy : undefined
				}
			/>
		</li>
	);
}

function ExhaustionBanner({
	snapshot,
	nowMs,
}: {
	readonly nowMs: number | undefined;
	readonly snapshot: MachineHarnessSnapshotView;
}): ReactElement {
	const { exhaustion, harness } = snapshot;
	const count = exhaustion.blockedWithCreditsCount;
	const reset = describeReset(exhaustion.earliestResetAtMs, nowMs);
	return (
		<Alert variant="warning" data-machine-pool-exhausted="">
			<div>
				<AlertTitle>
					{isPoolExhausted(exhaustion)
						? `All ${HARNESS_DISPLAY_LABELS[harness]} accounts are used up`
						: `No ${HARNESS_DISPLAY_LABELS[harness]} accounts can be used right now`}
				</AlertTitle>
				<AlertDescription>
					{reset !== null ? (
						<p>{exhaustion.earliestResetAtMs === null ? reset : `Earliest reset: ${reset}`}</p>
					) : null}
					{count > 0 ? (
						<p>
							{count === 1
								? '1 account has credits turned off. Allow credits below to use it now.'
								: `${count} accounts have credits turned off. Allow credits below to use them now.`}
						</p>
					) : null}
				</AlertDescription>
			</div>
		</Alert>
	);
}

export function MachineHarnessesStrip(props: MachineHarnessesStripProps): ReactElement {
	const {
		machineId,
		enrollmentId,
		machineLabel,
		onOpenOnboardHarness,
		snapshots,
		loading,
		unavailableMessage,
	} = props;
	const [selected, setSelected] = useState<AccountHarnessKind | null>(null);
	const active =
		snapshots.find((item: MachineHarnessSnapshotView): boolean => item.harness === selected) ??
		snapshots.find((item: MachineHarnessSnapshotView): boolean =>
			hasNoUsableAccounts(item.exhaustion),
		) ??
		snapshots[0];
	const mismatched = snapshots.some(
		(item: MachineHarnessSnapshotView): boolean =>
			item.machineId !== machineId ||
			item.enrollmentId !== enrollmentId ||
			item.profiles.some(
				(profile: ProfilePoolStatusEntryView): boolean => profile.harness !== item.harness,
			),
	);
	const error =
		unavailableMessage ??
		(mismatched ? 'Harness information unavailable for this enrollment.' : null);
	return (
		<section
			aria-label={`Harnesses & accounts on ${machineLabel}`}
			className="flex min-w-0 flex-col gap-3 border-t border-border-subtle pt-3"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h5 className="text-sm font-semibold text-foreground">Harnesses &amp; accounts</h5>
				{onOpenOnboardHarness ? (
					<Button
						type="button"
						size="xs"
						variant="secondary"
						disabled={!props.machineActive || !props.canManagePolicy}
						onClick={(): void =>
							onOpenOnboardHarness({
								machineId,
								enrollmentId,
								machineLabel,
								...(active && isPhase1OnboardingHarness(active.harness) && !error && !loading
									? { initialHarness: active.harness }
									: {}),
							})
						}
					>
						Onboard harness
					</Button>
				) : null}
			</div>
			{error !== null ? (
				<Alert variant="warning">{error}</Alert>
			) : loading ? (
				<div
					role="status"
					aria-label="Loading harnesses"
					aria-busy="true"
					className="flex flex-col gap-2"
				>
					<Skeleton size="sm" />
					<Skeleton size="sm" />
				</div>
			) : !active ? (
				<p className="text-xs text-muted-foreground">No harnesses configured on this Mac yet.</p>
			) : (
				<>
					<div className="flex flex-wrap gap-2">
						{snapshots.map((snapshot: MachineHarnessSnapshotView): ReactElement => {
							const { harness, exhaustion, profiles } = snapshot;
							return (
								<Button
									type="button"
									key={harness}
									size="xs"
									variant={active === snapshot ? 'secondary' : 'ghost'}
									data-machine-harness-tab={harness}
									aria-pressed={active === snapshot}
									onClick={(): void => setSelected(harness)}
								>
									{HARNESS_DISPLAY_LABELS[harness]}
									<Badge
										dot
										variant={
											hasNoUsableAccounts(exhaustion)
												? 'warning'
												: exhaustion.usableCount > 0
													? 'positive'
													: 'neutral'
										}
									>
										{exhaustion.usableCount}/{profiles.length}
									</Badge>
								</Button>
							);
						})}
					</div>
					<LastChangedTime observedAtMs={active.observedAtMs} />
					{hasNoUsableAccounts(active.exhaustion) ? (
						<ExhaustionBanner snapshot={active} nowMs={props.nowMs} />
					) : null}
					{active.profiles.length ? (
						<ul className="flex min-w-0 flex-col gap-2">
							{active.profiles.map((profile: ProfilePoolStatusEntryView): ReactElement => (
								<ProfileRow key={profile.profileId} profile={profile} strip={props} />
							))}
						</ul>
					) : (
						<p className="text-xs text-muted-foreground">
							No {HARNESS_DISPLAY_LABELS[active.harness]} accounts on this Mac yet.
						</p>
					)}
				</>
			)}
		</section>
	);
}
