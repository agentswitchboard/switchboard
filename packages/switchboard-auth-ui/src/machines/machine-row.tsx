import type { StatusBadgeTone } from '@agent-collaboration/switchboard-ui';
import { ArmedActionButton } from '@agent-collaboration/switchboard-ui/ui/armed-action-button';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { EntityChip } from '@agent-collaboration/switchboard-ui/ui/entity-chip';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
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
	readonly authority: MachinesAuthority;
	readonly embedded?: boolean;
	readonly operation?: MachinesOperationState;
	readonly knownWorkspaces?: readonly MachineWorkspaceOption[] | undefined;
	readonly armDelayMs?: number;
	readonly onCopyId?: ((id: string) => void) | undefined;
	readonly onToggleWorkspaceAllowance?: ((input: MachineAllowanceChange) => void) | undefined;
	readonly onRequestRevoke?: ((machine: OrganizationMachineSummary) => void) | undefined;
}

export const MACHINE_STATE_PRESENTATION = {
	active: { label: 'Active', variant: 'positive', Icon: CheckCircle2Icon },
	revoked: { label: 'Revoked', variant: 'destructive', Icon: ShieldOffIcon },
} satisfies Readonly<
	Record<MachineState, { label: string; variant: StatusBadgeTone; Icon: LucideIcon }>
>;
export function PresenceBadge({
	machine,
}: {
	readonly machine: OrganizationMachineSummary;
}): ReactElement {
	const { variant, dot, label } = describeMachinePresence(machine.presence);
	return (
		<StatusBadge tone={variant} dot={dot}>
			{label}
		</StatusBadge>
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
	armDelayMs,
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
			{!toggle ? (
				<div className="sb-phone-chip-group flex min-w-0 flex-wrap items-center gap-2">
					{visible.map(({ workspaceId, workspaceName }) => (
						<div key={workspaceId} className="min-w-0 max-w-full">
							<EntityChip kind="workspace" mono>
								<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
								<span className="wrap-anywhere whitespace-normal">{workspaceName}</span>
							</EntityChip>
						</div>
					))}
				</div>
			) : (
				<ul
					data-machine-workspace-access=""
					aria-label="Workspace access"
					className="divide-y divide-border-subtle border-t border-border-subtle sm:rounded-md sm:border"
				>
					{visible.map(({ workspaceId, workspaceName, state }): ReactElement => {
						const active = state === 'active';
						const updating =
							operation.kind === 'updating_allowance' &&
							operation.enrollmentId === machine.enrollmentId &&
							operation.workspaceId === workspaceId;
						const ActionIcon = active ? ShieldOffIcon : CheckIcon;
						const ConfirmIcon = active ? AlertTriangleIcon : CheckIcon;
						return (
							<li
								key={workspaceId}
								data-machine-workspace-row={workspaceId}
								aria-label={workspaceName}
								className="flex min-w-0 items-center justify-between gap-2 py-2 sm:gap-3 sm:px-3"
							>
								<div className="flex min-w-0 flex-1 flex-col gap-0.5">
									<div className="flex min-w-0 items-start gap-1.5">
										<LayersIcon
											className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
											aria-hidden="true"
										/>
										<span className="min-w-0 text-sm font-medium text-foreground wrap-anywhere">
											{workspaceName}
										</span>
									</div>
									<div className="flex items-center gap-1.5 text-xs">
										<span
											aria-hidden="true"
											className={
												active
													? 'size-1.5 shrink-0 rounded-full bg-positive'
													: 'size-1.5 shrink-0 rounded-full bg-muted-foreground/50'
											}
										/>
										<span className={active ? 'text-positive' : 'text-muted-foreground'}>
											{active ? 'Granted' : 'No access'}
										</span>
									</div>
								</div>
								<div className="flex min-h-11 shrink-0 items-center">
									<ArmedActionButton
										key={`${machine.enrollmentId}:${workspaceId}:${active ? 'withdraw' : 'grant'}`}
										label={active ? 'Withdraw access' : 'Grant access'}
										armedLabel={active ? 'Confirm withdraw' : 'Confirm grant'}
										pendingLabel={active ? 'Withdrawing…' : 'Granting…'}
										confirmedLabel={active ? 'Withdrawn' : 'Granted'}
										variant={active ? 'destructive-outline' : 'secondary'}
										armedVariant={active ? 'destructive-solid' : 'default'}
										tone={active ? 'destructive' : 'positive'}
										size="sm"
										phoneHitbox
										icon={<ActionIcon className="size-3.5" aria-hidden="true" />}
										armedIcon={<ConfirmIcon className="size-3.5" aria-hidden="true" />}
										{...(armDelayMs === undefined ? {} : { armDelayMs })}
										pending={updating}
										disabled={!eligibility.allowed}
										onConfirm={(): void =>
											toggle({
												enrollmentId: machine.enrollmentId,
												workspaceId,
												nextState: active ? 'withdrawn' : 'active',
											})
										}
									/>
								</div>
							</li>
						);
					})}
				</ul>
			)}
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
			phoneHitbox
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
	const { machine, embedded = false, onCopyId } = props;
	const { label, variant, Icon } = MACHINE_STATE_PRESENTATION[machine.state];
	return (
		<li
			aria-label={machine.label}
			data-machine-row={machine.enrollmentId}
			className={
				embedded
					? 'flex min-w-0 flex-col gap-3 p-4 wrap-anywhere sm:p-5'
					: 'flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 wrap-anywhere sm:p-5'
			}
		>
			<div className="flex min-w-0 items-start justify-between gap-3">
				<div className="flex min-w-0 flex-1 flex-col gap-1.5">
					<div className="flex min-w-0 items-start gap-2">
						<CpuIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<h4 className="min-w-0 text-sm font-semibold wrap-anywhere text-foreground">
							{machine.label}
						</h4>
					</div>
					<div data-machine-badges="" className="flex flex-wrap items-center gap-1.5">
						<PresenceBadge machine={machine} />
						<StatusBadge tone={variant}>
							<Icon className="size-3" aria-hidden="true" />
							{label}
						</StatusBadge>
					</div>
				</div>
				<div className="shrink-0">
					<RevokeButton {...props} />
				</div>
			</div>
			<WorkspaceAccess {...props} />
			<div
				data-machine-metadata=""
				className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-subtle pt-2.5 text-xs text-faint-foreground"
			>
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
		</li>
	);
}
