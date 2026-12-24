import type { SemanticTone } from '@agent-collaboration/switchboard-ui';
import { ArmedActionButton } from '@agent-collaboration/switchboard-ui/ui/armed-action-button';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { ToggleChip } from '@agent-collaboration/switchboard-ui/ui/toggle-chip';
import { IconTooltip } from '@agent-collaboration/switchboard-ui/ui/tooltip';
import {
	type LucideIcon,
	CheckCircle2Icon,
	AlertTriangleIcon,
	CheckIcon,
	CopyIcon,
	CpuIcon,
	LayersIcon,
	ShieldOffIcon,
} from 'lucide-react';
import { useState, type ReactElement } from 'react';

import { formatShortId } from '../admin/format-short-id';
import type { MachineHarnessSnapshotView } from './machine-harnesses-schema';
import {
	MachineHarnessesStrip,
	type MachineProfilePolicyChange,
	type OpenOnboardHarnessInput,
} from './machine-harnesses-strip';
import {
	describeMachinePresence,
	evaluateMachineRevokeEligibility,
	evaluateWorkspaceAllowanceEligibility,
	idleMachinesOperation,
	resolveMachineWorkspaceAllowances,
	type MachinesAuthority,
	type MachinesOperationState,
	type MachineWorkspaceOption,
} from './machine-list-model';
import type {
	MachineAllowanceState,
	MachineState,
	OrganizationMachineSummary,
} from './machine-list-schema';

export interface MachineAllowanceChange {
	readonly enrollmentId: string;
	readonly workspaceId: string;
	readonly nextState: MachineAllowanceState;
}

export interface MachineRowProps {
	readonly machine: OrganizationMachineSummary;
	readonly nowMs?: number | undefined;
	readonly canManageHarnesses?: boolean | undefined;
	readonly harnessSnapshots?: readonly MachineHarnessSnapshotView[] | undefined;
	readonly harnessesLoading?: boolean | undefined;
	readonly harnessesUnavailableMessage?: string | null | undefined;
	readonly policyBusyProfileIds?: ReadonlySet<string> | undefined;
	readonly onSetProfilePolicy?: ((input: MachineProfilePolicyChange) => void) | undefined;
	readonly onOpenOnboardHarness?: ((input: OpenOnboardHarnessInput) => void) | undefined;
	readonly authority: MachinesAuthority;
	readonly operation?: MachinesOperationState;
	readonly knownWorkspaces?: readonly MachineWorkspaceOption[] | undefined;
	readonly armDelayMs?: number;
	readonly onCopyId?: ((id: string) => void) | undefined;
	readonly onToggleWorkspaceAllowance?: ((input: MachineAllowanceChange) => void) | undefined;
	readonly onRequestRevoke?: ((machine: OrganizationMachineSummary) => void) | undefined;
}

export const MACHINE_STATE_PRESENTATION = {
	active: { label: 'Active', variant: 'positive', Icon: CheckCircle2Icon },
	revoked: { label: 'Revoked', variant: 'neutral', Icon: ShieldOffIcon },
} satisfies Readonly<
	Record<MachineState, { label: string; variant: SemanticTone; Icon: LucideIcon }>
>;
export function PresenceBadge({
	machine,
}: {
	readonly machine: OrganizationMachineSummary;
}): ReactElement {
	const { variant, dot, label } = describeMachinePresence(machine.presence);
	return (
		<Badge variant={variant} dot={dot}>
			{label}
		</Badge>
	);
}

function MachineIdentifier({
	label,
	id,
	onCopyId,
}: {
	readonly label: 'Machine' | 'Enrollment';
	readonly id: string;
	readonly onCopyId: MachineRowProps['onCopyId'];
}): ReactElement {
	const [copied, setCopied] = useState(false);
	const action = `Copy ${label.toLowerCase()} ID`;
	return (
		<span className="inline-flex min-w-0 items-center gap-1.5">
			{label} <span className="font-mono text-foreground">{formatShortId(id)}</span>
			{onCopyId ? (
				<IconTooltip
					label={<span className="block max-w-64 wrap-anywhere whitespace-normal">{id}</span>}
				>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={action}
						onClick={(): void => {
							onCopyId(id);
							setCopied(true);
						}}
						onBlur={(): void => setCopied(false)}
					>
						{copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
					</Button>
				</IconTooltip>
			) : null}
		</span>
	);
}

function WorkspaceAccess({
	machine,
	authority,
	operation = idleMachinesOperation,
	knownWorkspaces,
	onToggleWorkspaceAllowance,
}: MachineRowProps): ReactElement {
	const rows = resolveMachineWorkspaceAllowances(machine, knownWorkspaces);
	const eligibility = evaluateWorkspaceAllowanceEligibility(machine, authority, operation);
	const toggle =
		machine.state === 'active' && authority.kind !== 'read_only'
			? onToggleWorkspaceAllowance
			: undefined;
	const visible = toggle ? rows : rows.filter((row) => row.state === 'active');
	if (!visible.length) return <p className="text-xs text-muted-foreground">No workspace access</p>;
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<span className="text-xs font-medium text-muted-foreground">Workspace access</span>
			<div
				data-machine-workspace-toggles=""
				className="sb-phone-chip-group flex min-w-0 flex-wrap items-center gap-2"
			>
				{visible.map(({ workspaceId, workspaceName, state }): ReactElement => {
					if (!toggle)
						return (
							<div key={workspaceId} className="min-w-0 max-w-full">
								<Badge variant="info" mono>
									<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
									<span className="wrap-anywhere whitespace-normal">{workspaceName}</span>
								</Badge>
							</div>
						);
					const active = state === 'active';
					const updating =
						operation.kind === 'updating_allowance' &&
						operation.enrollmentId === machine.enrollmentId &&
						operation.workspaceId === workspaceId;
					return (
						<div key={workspaceId} className="min-w-0 max-w-full">
							<IconTooltip
								label={
									<span className="block max-w-64 wrap-anywhere whitespace-normal">
										{workspaceName}
									</span>
								}
							>
								<ToggleChip
									phoneHitbox
									mono
									icon={<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />}
									label={workspaceName}
									checked={active}
									pending={updating}
									disabled={!eligibility.allowed}
									onToggle={(): void =>
										toggle({
											enrollmentId: machine.enrollmentId,
											workspaceId,
											nextState: active ? 'withdrawn' : 'active',
										})
									}
								/>
							</IconTooltip>
						</div>
					);
				})}
			</div>
		</div>
	);
}

export function RevokeButton({
	machine,
	authority,
	operation = idleMachinesOperation,
	armDelayMs,
	onRequestRevoke,
	label = 'Revoke',
}: MachineRowProps & { readonly label?: string }): ReactElement | null {
	if (machine.state === 'revoked' || !onRequestRevoke) return null;
	const eligibility = evaluateMachineRevokeEligibility(machine, authority, operation);
	return (
		<ArmedActionButton
			key={machine.enrollmentId}
			label={label}
			armedLabel="Confirm revoke"
			pendingLabel="Revoking…"
			confirmedLabel="Revoked"
			variant="destructive"
			armedVariant="destructive-solid"
			armedIcon={<AlertTriangleIcon className="size-3.5" aria-hidden="true" />}
			tone="destructive"
			icon={<ShieldOffIcon aria-hidden="true" />}
			size="sm"
			{...(armDelayMs === undefined ? {} : { armDelayMs })}
			disabled={!eligibility.allowed}
			pending={operation.kind === 'revoking' && operation.enrollmentId === machine.enrollmentId}
			onConfirm={(): void => onRequestRevoke(machine)}
		/>
	);
}

export function MachineRow(props: MachineRowProps): ReactElement {
	const { machine, onCopyId } = props;
	const { label, variant, Icon } = MACHINE_STATE_PRESENTATION[machine.state];
	return (
		<li
			aria-label={machine.label}
			data-machine-row={machine.enrollmentId}
			className="flex min-w-0 flex-col gap-3 p-4 wrap-anywhere sm:p-5"
		>
			<div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
				<div className="flex min-w-0 flex-1 basis-64 flex-col gap-1.5">
					<div className="flex min-w-0 items-start gap-2">
						<CpuIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<h4 className="min-w-0 text-sm font-semibold wrap-anywhere text-foreground">
							{machine.label}
						</h4>
					</div>
					<div data-machine-badges="" className="flex flex-wrap items-center gap-1.5">
						<PresenceBadge machine={machine} />
						<Badge variant={variant}>
							<Icon className="size-3" aria-hidden="true" />
							{label}
						</Badge>
					</div>
					<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
						<span>Enrollment gen {machine.enrollmentGeneration}</span>
						<MachineIdentifier
							key={`machine-${machine.machineId}`}
							label="Machine"
							id={machine.machineId}
							onCopyId={onCopyId}
						/>
						<MachineIdentifier
							key={`enrollment-${machine.enrollmentId}`}
							label="Enrollment"
							id={machine.enrollmentId}
							onCopyId={onCopyId}
						/>
					</div>
				</div>
				<RevokeButton {...props} />
			</div>
			<WorkspaceAccess {...props} />
			{props.harnessSnapshots !== undefined ? (
				<MachineHarnessesStrip
					nowMs={props.nowMs}
					workspaceNamesById={
						props.knownWorkspaces
							? new Map(props.knownWorkspaces.map((ws) => [ws.workspaceId, ws.workspaceName]))
							: undefined
					}
					key={machine.enrollmentId}
					machineId={machine.machineId}
					enrollmentId={machine.enrollmentId}
					machineLabel={machine.label}
					machineActive={machine.state === 'active'}
					canManagePolicy={props.canManageHarnesses ?? props.authority.kind === 'can_manage'}
					snapshots={props.harnessSnapshots}
					loading={props.harnessesLoading}
					unavailableMessage={props.harnessesUnavailableMessage}
					busyProfileIds={props.policyBusyProfileIds}
					onSetProfilePolicy={props.onSetProfilePolicy}
					onOpenOnboardHarness={props.onOpenOnboardHarness}
				/>
			) : null}
		</li>
	);
}
