import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { ArmedActionButton } from '@agent-collaboration/switchboard-ui/ui/armed-action-button';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { DestructiveConfirmDialog } from '@agent-collaboration/switchboard-ui/ui/destructive-confirm-dialog';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { SearchInput } from '@agent-collaboration/switchboard-ui/ui/search-input';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import {
	AlertTriangleIcon,
	KeyboardIcon,
	ListIcon,
	RefreshCwIcon,
	ShieldAlertIcon,
	ShieldOffIcon,
} from 'lucide-react';
import { useId, useState, type ChangeEvent, type ReactElement } from 'react';

import { formatShortId } from '../admin/format-short-id';
import {
	evaluateMachineRevokeEligibility,
	filterAndSortMachines,
	idleMachinesOperation,
	isMachinesOperationBusy,
	resolveMachineWorkspaceAllowances,
	type MachinesAuthority,
	type MachinesOperationState,
	type MachineWorkspaceOption,
} from './machine-list-model';
import type { OrganizationMachineSummary } from './machine-list-schema';
import { PresenceBadge } from './machine-row';

export interface MachineRevokePickerProps {
	readonly armDelayMs?: number;
	readonly machines: readonly OrganizationMachineSummary[];
	readonly loading?: boolean;
	readonly unavailableMessage?: string | null;
	readonly authority: MachinesAuthority;
	readonly operation?: MachinesOperationState;
	readonly onRevoke: (enrollmentId: string) => void;
	readonly onRetryLoad?: () => void;
	readonly allowManualEnrollmentId?: boolean;
	readonly validateManualId?: (id: string) => boolean;
	readonly manualInvalid?: boolean;
	readonly title?: string;
}

function activeWorkspaceNames(
	machine: OrganizationMachineSummary,
	knownWorkspaces?: readonly MachineWorkspaceOption[],
): readonly string[] {
	return resolveMachineWorkspaceAllowances(machine, knownWorkspaces)
		.filter((row) => row.state === 'active')
		.map((row) => row.workspaceName);
}

type RevokeTarget = OrganizationMachineSummary | { readonly enrollmentId: string };

export function MachineRevokeDialog({
	target,
	onCancel,
	onRevoke,
	knownWorkspaces,
}: {
	readonly target: RevokeTarget;
	readonly knownWorkspaces?: readonly MachineWorkspaceOption[] | undefined;
	readonly onCancel: () => void;
	readonly onRevoke: (enrollmentId: string) => void;
}): ReactElement {
	const machine = 'label' in target ? target : null;
	const names = machine ? activeWorkspaceNames(machine, knownWorkspaces) : [];
	return (
		<DestructiveConfirmDialog
			open
			onOpenChange={(open: boolean): void => {
				if (!open) onCancel();
			}}
			title={machine ? `Revoke ${machine.label}?` : 'Revoke this machine?'}
			summary="This disconnects the machine and removes its workspace access in this organization."
			target={{
				label: machine?.label ?? 'Machine',
				metadata: [
					{ label: 'Enrollment ID', value: target.enrollmentId, mono: true },
					{
						label: 'Active workspaces',
						value: machine
							? names.length
								? `${names.length} · ${names.join(', ')}`
								: 'None'
							: 'Workspace details unavailable',
					},
				],
			}}
			consequences={[
				'The current enrollment stops working.',
				'The machine loses access to all active workspaces in this organization.',
			]}
			reversibility="To reconnect, enroll the machine again."
			confirmLabel="Revoke machine"
			confirmIcon={<ShieldOffIcon className="size-3.5" aria-hidden="true" />}
			onConfirm={(): void => onRevoke(target.enrollmentId)}
		/>
	);
}

function MachineChoices({
	machines,
	selectedId,
	onSelect,
}: {
	readonly machines: readonly OrganizationMachineSummary[];
	readonly selectedId: string | null;
	readonly onSelect: (id: string) => void;
}): ReactElement {
	const groupName = useId();
	if (!machines.length)
		return <p className="text-sm text-muted-foreground">No active machines to revoke.</p>;
	return (
		<div role="radiogroup" aria-label="Active machines" className="flex min-w-0 flex-col gap-2">
			{machines.map((machine: OrganizationMachineSummary): ReactElement => {
				const names = activeWorkspaceNames(machine);
				const selected = machine.enrollmentId === selectedId;
				return (
					<label
						key={machine.enrollmentId}
						className="flex min-w-0 cursor-pointer items-start gap-3 rounded-md border border-border-subtle p-3 hover:bg-accent has-checked:border-primary has-checked:bg-primary-tint has-focus-visible:ring-2 has-focus-visible:ring-ring"
					>
						<input
							type="radio"
							name={groupName}
							value={machine.enrollmentId}
							checked={selected}
							aria-checked={selected}
							className="mt-1 shrink-0 accent-primary"
							onChange={(): void => onSelect(machine.enrollmentId)}
						/>
						<span className="flex min-w-0 flex-col gap-1">
							<span className="flex min-w-0 flex-wrap items-center gap-2">
								<span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
									{machine.label}
								</span>
								<PresenceBadge machine={machine} />
								<span className="font-mono text-xs text-muted-foreground">
									{formatShortId(machine.enrollmentId)}
								</span>
							</span>
							<span className="text-xs wrap-anywhere text-muted-foreground">
								{names.length
									? `${names.length} active ${names.length === 1 ? 'workspace' : 'workspaces'} · ${names.join(', ')}`
									: 'No workspace access'}
							</span>
						</span>
					</label>
				);
			})}
		</div>
	);
}

function PickerList({
	props,
	selectedId,
	onSelect,
}: {
	readonly props: MachineRevokePickerProps;
	readonly selectedId: string | null;
	readonly onSelect: (id: string | null) => void;
}): ReactElement {
	const [query, setQuery] = useState('');
	if (props.loading)
		return (
			<div role="status" aria-label="Loading machines">
				<Spinner aria-hidden="true" />
			</div>
		);
	if ((props.unavailableMessage ?? null) !== null)
		return (
			<Alert variant="destructive">
				<div className="flex flex-1 flex-wrap items-center justify-between gap-2">
					<AlertDescription>{props.unavailableMessage}</AlertDescription>
					{props.onRetryLoad ? (
						<Button type="button" size="sm" variant="secondary" onClick={props.onRetryLoad}>
							<RefreshCwIcon className="size-3.5" aria-hidden="true" />
							Retry
						</Button>
					) : null}
				</div>
			</Alert>
		);
	const choices = filterAndSortMachines(props.machines, { state: 'active', query });
	return (
		<>
			<SearchInput
				aria-label="Search active machines"
				placeholder="Search active machines…"
				value={query}
				onValueChange={(next): void => {
					setQuery(next);
					onSelect(null);
				}}
			/>
			<MachineChoices machines={choices} selectedId={selectedId} onSelect={onSelect} />
		</>
	);
}

export function MachineRevokePicker(props: MachineRevokePickerProps): ReactElement {
	const {
		machines,
		authority,
		operation = idleMachinesOperation,
		allowManualEnrollmentId = false,
		onRevoke,
	} = props;
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [manualEntry, setManualEntry] = useState<string | null>(null);
	const [confirming, setConfirming] = useState<RevokeTarget | null>(null);
	const manual = allowManualEnrollmentId && manualEntry !== null;
	const candidate = manual ? manualEntry.trim() : selectedId;
	const selected = machines.find((item) => item.enrollmentId === candidate);
	const invalid =
		manual &&
		(props.manualInvalid === true ||
			(candidate && props.validateManualId && !props.validateManualId(candidate)));
	const available = manual || (!props.loading && (props.unavailableMessage ?? null) === null);
	const canEnterManually =
		manual && authority.kind === 'can_manage' && !isMachinesOperationBusy(operation);
	const eligibility = selected
		? evaluateMachineRevokeEligibility(selected, authority, operation)
		: undefined;
	const eligible = eligibility?.allowed ?? canEnterManually;
	const target =
		available && eligible && candidate && !invalid
			? (selected ?? { enrollmentId: candidate })
			: null;
	// A removed selection must not turn into a manual target or regain consent on a later refresh.
	if (selectedId && (!available || selected?.state !== 'active')) setSelectedId(null);
	if (!allowManualEnrollmentId && manualEntry !== null) setManualEntry(null);
	if (
		confirming &&
		(!target ||
			confirming.enrollmentId !== target.enrollmentId ||
			'label' in confirming !== 'label' in target)
	)
		setConfirming(null);
	return (
		<Card padding="md">
			<div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
				<div className="flex items-start gap-3">
					<ShieldAlertIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-destructive" />
					<div className="flex min-w-0 flex-col gap-1">
						<h3 className="text-base font-semibold text-foreground">
							{props.title ?? 'Revoke a machine'}
						</h3>
						<p className="text-sm text-muted-foreground">
							Select an active machine to disconnect it and remove its workspace access.
						</p>
					</div>
				</div>
				{authority.kind !== 'can_manage' ? (
					<Alert variant={authority.kind === 'read_only' ? 'info' : 'warning'}>
						<AlertDescription>{authority.reason}</AlertDescription>
					</Alert>
				) : null}
				{manual ? (
					<label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
						Enrollment ID
						<Input
							typography="mono"
							value={manualEntry}
							aria-invalid={Boolean(invalid)}
							onChange={(event: ChangeEvent<HTMLInputElement>): void =>
								setManualEntry(event.currentTarget.value)
							}
						/>
					</label>
				) : (
					<PickerList props={props} selectedId={selectedId} onSelect={setSelectedId} />
				)}
				{canEnterManually && selected?.state === 'revoked' && eligibility?.allowed === false ? (
					<p role="status" className="text-xs text-muted-foreground">
						{eligibility.reason}
					</p>
				) : invalid ? (
					<p role="alert" className="text-xs text-destructive">
						Enter a valid enrollment ID.
					</p>
				) : null}
				<div className="flex flex-wrap items-center justify-end gap-2">
					{allowManualEnrollmentId ? (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							aria-expanded={manual}
							onClick={(): void => {
								setSelectedId(null);
								setManualEntry(manual ? null : '');
							}}
						>
							{manual ? (
								<ListIcon className="size-3.5" aria-hidden="true" />
							) : (
								<KeyboardIcon className="size-3.5" aria-hidden="true" />
							)}
							{manual ? 'Choose from list' : 'Enter enrollment ID manually'}
						</Button>
					) : null}
					<ArmedActionButton
						key={target?.enrollmentId ?? 'none'}
						label="Revoke selected machine"
						armedLabel="Confirm revoke"
						pendingLabel="Revoking…"
						confirmedLabel="Revoked"
						variant="destructive"
						armedVariant="destructive-solid"
						tone="destructive"
						icon={<ShieldOffIcon className="size-3.5" aria-hidden="true" />}
						armedIcon={<AlertTriangleIcon className="size-3.5" aria-hidden="true" />}
						size="sm"
						disabled={!target}
						pending={operation.kind === 'revoking'}
						{...(props.armDelayMs === undefined ? {} : { armDelayMs: props.armDelayMs })}
						onConfirm={(): void => {
							if (target) setConfirming(target);
						}}
					/>
				</div>
				{confirming && target ? (
					<MachineRevokeDialog
						target={target}
						onCancel={(): void => setConfirming(null)}
						onRevoke={onRevoke}
					/>
				) : null}
			</div>
		</Card>
	);
}
