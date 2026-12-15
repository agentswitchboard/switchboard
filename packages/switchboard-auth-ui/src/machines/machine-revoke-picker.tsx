import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@agent-collaboration/switchboard-ui/ui/alert-dialog';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { ShieldAlertIcon } from 'lucide-react';
import { useId, useRef, useState, type ChangeEvent, type ReactElement } from 'react';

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
	const consumed = useRef(false);
	const machine = 'label' in target ? target : null;
	const names = machine ? activeWorkspaceNames(machine, knownWorkspaces) : [];
	return (
		<AlertDialog
			open
			onOpenChange={(open: boolean): void => {
				if (!open) onCancel();
			}}
		>
			<AlertDialogContent>
				<div className="flex min-w-0 max-h-96 flex-col gap-4 overflow-y-auto wrap-anywhere">
					<AlertDialogHeader>
						<AlertDialogTitle>
							{machine ? `Revoke ${machine.label}?` : 'Revoke this machine?'}
						</AlertDialogTitle>
						<AlertDialogDescription>
							This disconnects the machine and removes its workspace access in this organization.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<dl className="grid min-w-0 gap-2 rounded-md border border-border-subtle bg-accent/40 p-3 text-sm">
						{machine ? (
							<div>
								<dt className="text-xs text-muted-foreground">Machine</dt>
								<dd>{machine.label}</dd>
							</div>
						) : null}
						<div>
							<dt className="text-xs text-muted-foreground">Enrollment ID</dt>
							<dd className="font-mono wrap-anywhere">{target.enrollmentId}</dd>
						</div>
						<div>
							<dt className="text-xs text-muted-foreground">Active workspaces</dt>
							<dd>
								{machine
									? names.length
										? `${names.length} · ${names.join(', ')}`
										: 'None'
									: 'Workspace details unavailable'}
							</dd>
						</div>
					</dl>
				</div>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						type="button"
						onClick={(): void => {
							if (consumed.current) return;
							consumed.current = true;
							onCancel();
							onRevoke(target.enrollmentId);
						}}
					>
						Revoke machine
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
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
							Retry
						</Button>
					) : null}
				</div>
			</Alert>
		);
	const choices = filterAndSortMachines(props.machines, { state: 'active', query });
	return (
		<>
			<Input
				aria-label="Search active machines"
				placeholder="Search active machines…"
				value={query}
				onChange={(event: ChangeEvent<HTMLInputElement>): void => {
					setQuery(event.currentTarget.value);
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
							{manual ? 'Choose from list' : 'Enter enrollment ID manually'}
						</Button>
					) : null}
					<Button
						type="button"
						variant="destructive"
						size="sm"
						disabled={!target}
						onClick={(): void => setConfirming(target)}
					>
						{operation.kind === 'revoking' ? (
							<>
								<Spinner aria-hidden="true" />
								Revoking…
							</>
						) : (
							'Revoke selected machine'
						)}
					</Button>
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
