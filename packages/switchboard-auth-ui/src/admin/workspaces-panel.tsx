import { useWorkbenchTier } from '@agent-collaboration/switchboard-ui/shell';
import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { ArmedActionButton } from '@agent-collaboration/switchboard-ui/ui/armed-action-button';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { DestructiveConfirmDialog } from '@agent-collaboration/switchboard-ui/ui/destructive-confirm-dialog';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from '@agent-collaboration/switchboard-ui/ui/sheet';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@agent-collaboration/switchboard-ui/ui/table';
import { Textarea } from '@agent-collaboration/switchboard-ui/ui/textarea';
import { IconTooltip } from '@agent-collaboration/switchboard-ui/ui/tooltip';
import { cn } from 'cn';
import {
	AlertCircleIcon,
	AlertTriangleIcon,
	CheckIcon,
	CopyIcon,
	PlusIcon,
	ShieldAlertIcon,
	ShieldOffIcon,
} from 'lucide-react';
import { useState, type ReactElement, type ReactNode } from 'react';

import {
	MachineRevokePicker,
	type MachineRevokePickerProps,
} from '../machines/machine-revoke-picker';
import { formatShortId } from './format-short-id';
import {
	WorkspaceOverview,
	TableLoadingRows,
	tableHeading,
	type WorkspaceOverviewProps,
} from './workspace-overview-section';
export type { WorkspaceListItem } from './workspace-overview-section';
import {
	WorkspaceExtensionsPanel,
	type WorkspaceExtensionsPanelProps,
} from './workspace-extensions-panel';
import {
	WorkspacesMachinesSummary,
	type WorkspacesMachinesSummaryProps,
} from './workspaces-machines-summary';

export type { LoadMorePaginationProps } from './load-more-pagination';

export interface AuditChangeRow {
	readonly id: string;
	readonly when: string;
	readonly whenIso?: string;
	readonly actor: string;
	readonly actorTitle?: string;
	readonly actorResolved?: boolean;
	readonly change: string;
	readonly changeTitle?: string;
	readonly target: string;
	readonly targetTitle?: string;
	/** Optional full canonical line for change-record proofs and tooltips. */
	readonly fullLine?: string;
}

function formatAuditChangeLabel(value: string): string {
	if (value.includes(' ') || value.length === 0) return value;
	const spaced = value.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').toLowerCase();
	return `${spaced.slice(0, 1).toUpperCase()}${spaced.slice(1)}`;
}

export interface MachineRevokeControlProps {
	readonly value?: string;
	readonly onValueChange?: (value: string) => void;
	readonly revoking?: boolean;
	readonly invalid?: boolean;
	readonly onClearInvalid?: () => void;
	readonly armDelayMs?: number;
	/** Optional validator; when false, skips confirmation so `onSubmit` surfaces the inline error. */
	readonly validate?: (enrollmentId: string) => boolean;
	readonly onSubmit: (enrollmentId: string) => void;
}

export interface WorkspacesPanelProps extends WorkspaceOverviewProps {
	readonly extensionsBundle?: WorkspaceExtensionsPanelProps | undefined;
	readonly organizationName?: string;
	/** Use the phone layout inside a fixed-width preview. */
	readonly isPhone?: boolean;
	readonly showPeopleLink?: boolean;
	readonly peopleHref?: string;
	/** The host page (the shell's sub-tab header) already titles it Workspaces: render no `<h1>`. */
	readonly pageTitleFromHost?: boolean;
	readonly audit: readonly AuditChangeRow[];
	/**
	 * The viewer may not read change records (no `organization:readAudit`): the section says so
	 * instead of claiming there are none.
	 */
	readonly auditRestricted?: boolean;
	readonly loading?: boolean;
	readonly statusMessage?: string | null;
	readonly statusTone?: 'info' | 'destructive';
	readonly copiedWorkspaceId?: string | null;
	readonly stepUpSlot?: ReactNode;
	/** Demo/external sheet trigger callback. */
	readonly onNewWorkspace?: () => void;
	/** Built-in right Sheet creation handler for live `/organization-admin`. */
	readonly createSheetOpen?: boolean;
	readonly onCreateSheetOpenChange?: (open: boolean) => void;
	readonly workspaceNameValue?: string;
	readonly onWorkspaceNameChange?: (value: string) => void;
	readonly workspaceDescriptionValue?: string;
	readonly onWorkspaceDescriptionChange?: (value: string) => void;
	readonly creatingWorkspace?: boolean;
	readonly onCreateWorkspace?: (input: {
		readonly name: string;
		readonly description: string;
	}) => void;
	/** Typed UUIDv7 enrollment revoke section (live `/organization-admin` until D9). */
	readonly machineRevoke?: MachineRevokeControlProps;
	/** When supplied, the picker owns revocation and confirmation. */
	readonly machineRevokePicker?: MachineRevokePickerProps;
	readonly machinesSummary?: WorkspacesMachinesSummaryProps | undefined;
	readonly onCopyWorkspaceId?: (workspaceId: string) => void;
	/** Caller-owned `WorkspaceMembersSheet` rendered by the panel. */
	readonly membersSheetSlot?: ReactNode;
}

function fieldLabel(id: string, label: string): ReactElement {
	return (
		<label htmlFor={id} className="text-xs font-medium text-muted-foreground">
			{label}
		</label>
	);
}

function auditTime(row: AuditChangeRow, phone: boolean): ReactElement {
	const timestamp = row.whenIso ?? row.when;
	return (
		<time
			dateTime={timestamp}
			title={timestamp}
			className={phone ? 'font-mono whitespace-nowrap' : 'whitespace-nowrap'}
		>
			{row.when}
		</time>
	);
}

export function WorkspacesPanel(props: WorkspacesPanelProps): ReactElement {
	const [internalCopiedId, setInternalCopiedId] = useState<string | null>(null);
	const [internalSheetOpen, setInternalSheetOpen] = useState(false);
	const [internalWorkspaceName, setInternalWorkspaceName] = useState('');
	const [internalWorkspaceDescription, setInternalWorkspaceDescription] = useState('');
	const [internalEnrollmentId, setInternalEnrollmentId] = useState('');
	const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
	const {
		machineRevoke,
		machineRevokePicker,
		workspaceNameValue: workspaceName = internalWorkspaceName,
		onWorkspaceNameChange: setWorkspaceName = setInternalWorkspaceName,
		workspaceDescriptionValue: workspaceDescription = internalWorkspaceDescription,
		onWorkspaceDescriptionChange: setWorkspaceDescription = setInternalWorkspaceDescription,
		copiedWorkspaceId: copiedId = internalCopiedId,
		createSheetOpen: sheetOpen = internalSheetOpen,
		statusMessage,
		isPhone,
		audit,
		loading,
	} = props;
	if (machineRevokePicker !== undefined && confirmRevokeId !== null) setConfirmRevokeId(null);
	const revoking = machineRevoke?.revoking === true;
	const enrollmentId = machineRevoke?.value ?? internalEnrollmentId;
	const trimmedId = enrollmentId.trim();
	const candidateValid =
		trimmedId.length > 0 &&
		(machineRevoke?.validate === undefined || machineRevoke.validate(trimmedId));
	const setEnrollmentId = (nextValue: string): void => {
		if (machineRevoke?.onValueChange === undefined) setInternalEnrollmentId(nextValue);
		else machineRevoke.onValueChange(nextValue);
	};
	const setSheetOpen = props.onCreateSheetOpenChange ?? setInternalSheetOpen;

	const handleNewWorkspaceClick = (): void => {
		if (props.onCreateWorkspace !== undefined) {
			setSheetOpen(true);
			return;
		}
		props.onNewWorkspace?.();
	};

	const handleCopy = (workspaceId: string): void => {
		if (props.copiedWorkspaceId === undefined) setInternalCopiedId(workspaceId);
		props.onCopyWorkspaceId?.(workspaceId);
	};

	const auditRestricted = props.auditRestricted === true;
	const creatingWorkspace = props.creatingWorkspace === true;
	const phoneAudit = useWorkbenchTier(isPhone === true ? 'phone' : undefined) === 'phone';
	const desktopColumnClass = isPhone === true ? 'hidden' : 'hidden sm:table-cell';
	const mobileAuditMetaClass =
		isPhone === true
			? 'mt-1 flex flex-col gap-1 font-normal'
			: 'mt-1 flex flex-col gap-1 font-normal sm:hidden';
	const renderCopyId = (
		id: string,
		placement: 'workspace' | 'phone-meta' | 'id-column',
	): ReactElement => {
		const workspace = placement === 'workspace';
		const button = (
			<button
				type="button"
				aria-label={`Copy ${workspace ? 'workspace' : 'change record'} ID ${id}`}
				onClick={(): void => handleCopy(id)}
				onBlur={(): void => setInternalCopiedId(null)}
				className={cn(
					'inline-flex cursor-pointer items-center gap-1.5 rounded py-0.5 font-mono text-xs text-faint-foreground transition-colors hover:bg-accent hover:text-foreground',
					placement === 'phone-meta' && 'pl-0 pr-1.5',
					placement === 'id-column' && 'px-1.5',
				)}
			>
				<code
					title={workspace ? undefined : id}
					className={workspace ? 'whitespace-nowrap' : undefined}
				>
					{formatShortId(id)}
				</code>
				{copiedId === id ? (
					<CheckIcon className="size-3 shrink-0 text-positive" aria-hidden="true" />
				) : (
					<CopyIcon className="size-3 shrink-0" aria-hidden="true" />
				)}
			</button>
		);
		return workspace ? (
			<IconTooltip label={`Copy workspace ID (${id})`} side="top">
				{button}
			</IconTooltip>
		) : (
			button
		);
	};

	return (
		<div data-sb-view="workspaces" className="flex flex-col gap-5">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 flex-col gap-0.5">
					{props.pageTitleFromHost === true ? null : (
						<h1 className="text-xl font-semibold tracking-tight text-foreground">Workspaces</h1>
					)}
					{props.organizationName !== undefined ? (
						<div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
							<span className="break-words">{props.organizationName}</span>
							{props.showPeopleLink === true ? (
								<a
									href={props.peopleHref ?? '/people'}
									className="font-medium text-primary-text hover:underline"
								>
									People
								</a>
							) : null}
						</div>
					) : null}
				</div>
				<Button type="button" onClick={handleNewWorkspaceClick}>
					<PlusIcon className="size-4" aria-hidden="true" />
					<span>New workspace</span>
				</Button>
			</div>

			{statusMessage ? (
				<Alert
					id="status"
					role="status"
					aria-live="polite"
					variant={props.statusTone === 'info' ? 'info' : 'destructive'}
				>
					{props.statusTone === 'info' ? null : (
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
					)}
					<AlertDescription>{statusMessage}</AlertDescription>
				</Alert>
			) : (
				<p id="status" role="status" aria-live="polite" className="sr-only" />
			)}

			{sheetOpen ? null : props.stepUpSlot}

			<WorkspaceOverview overview={props} renderCopyId={renderCopyId} />
			{props.extensionsBundle ? <WorkspaceExtensionsPanel {...props.extensionsBundle} /> : null}

			{props.machinesSummary !== undefined ? (
				<WorkspacesMachinesSummary {...props.machinesSummary} />
			) : null}
			{machineRevokePicker !== undefined ? (
				<MachineRevokePicker {...machineRevokePicker} />
			) : machineRevoke !== undefined ? (
				<Card padding="md">
					<section aria-labelledby="revoke-machine-heading" className="flex min-w-0 flex-col gap-3">
						<div className="flex items-center gap-2">
							<ShieldAlertIcon className="size-4 text-destructive" aria-hidden="true" />
							<h2 id="revoke-machine-heading" className="text-sm font-semibold text-foreground">
								Revoke a machine enrollment
							</h2>
						</div>
						<form
							id="revoke-machine"
							noValidate
							className="flex flex-col gap-3"
							onSubmit={(event): void => {
								event.preventDefault();
								if (revoking) return;
								if (!candidateValid) {
									machineRevoke.onSubmit(trimmedId);
									return;
								}
								event.currentTarget
									.querySelector<HTMLButtonElement>('[data-sb-confirm-phase]')
									?.focus();
							}}
						>
							<div className="flex flex-col gap-1.5">
								{fieldLabel('revoke-enrollment-id', 'Enrollment ID')}
								<Input
									id="revoke-enrollment-id"
									name="enrollmentId"
									autoComplete="off"
									spellCheck={false}
									typography="mono"
									placeholder="019a3dce-..."
									value={enrollmentId}
									aria-invalid={machineRevoke.invalid === true}
									aria-describedby="revoke-enrollment-id-help"
									disabled={revoking}
									onChange={(event): void => {
										setEnrollmentId(event.target.value);
										machineRevoke.onClearInvalid?.();
									}}
									required
								/>
								<p id="revoke-enrollment-id-help" className="text-xs text-muted-foreground">
									{machineRevoke.invalid === true
										? 'Enter the enrollment ID exactly as shown in its change record.'
										: 'The machine stops working in this organization once central revokes it.'}
								</p>
							</div>
							<div className="flex">
								{candidateValid ? (
									<ArmedActionButton
										key={trimmedId}
										label="Revoke machine"
										armedLabel="Confirm revoke"
										pendingLabel="Revoking…"
										confirmedLabel="Revoked"
										variant="destructive"
										armedVariant="destructive-solid"
										tone="destructive"
										icon={<ShieldOffIcon className="size-3.5" aria-hidden="true" />}
										armedIcon={<AlertTriangleIcon className="size-3.5" aria-hidden="true" />}
										size="sm"
										pending={revoking}
										{...(machineRevoke.armDelayMs === undefined
											? {}
											: { armDelayMs: machineRevoke.armDelayMs })}
										onConfirm={(): void => setConfirmRevokeId(trimmedId)}
									/>
								) : (
									<Button type="submit" variant="destructive" size="sm" disabled={revoking}>
										<ShieldOffIcon className="size-3.5" aria-hidden="true" />
										<span>Revoke machine</span>
									</Button>
								)}
							</div>
						</form>
					</section>
				</Card>
			) : null}

			<Card padding="flush">
				{tableHeading('Recent Changes')}
				<Table id="change-records" aria-label="Change records">
					<TableHeader>
						<TableRow>
							{['When', 'Actor', 'Change', 'Target', 'ID'].map((label) => (
								<TableHead
									key={label}
									className={label === 'Change' ? undefined : desktopColumnClass}
								>
									{label}
								</TableHead>
							))}
						</TableRow>
					</TableHeader>
					<TableBody>
						{loading === true ? (
							<TableLoadingRows
								label="Loading change records"
								cells={{ change: 'md' }}
								colSpan={5}
							/>
						) : auditRestricted || audit.length === 0 ? (
							<TableRow data-change-records-restricted={auditRestricted ? '' : undefined}>
								<TableCell colSpan={5} tone="muted">
									{auditRestricted
										? 'Organization change records require audit access.'
										: 'No change records yet.'}
								</TableCell>
							</TableRow>
						) : (
							audit.map((row) => (
								<TableRow
									key={row.id}
									data-change-record-row=""
									data-change-record-line={row.fullLine}
								>
									<TableCell tone="faint" mono className={desktopColumnClass}>
										{auditTime(row, false)}
									</TableCell>
									<TableCell mono={row.actorResolved === false} className={desktopColumnClass}>
										<span title={row.actorTitle} className="block max-w-36 truncate">
											{row.actor}
										</span>
									</TableCell>
									<TableCell weight="medium">
										<span title={row.changeTitle}>{formatAuditChangeLabel(row.change)}</span>
										{phoneAudit ? (
											<div className={mobileAuditMetaClass}>
												<span
													title={row.targetTitle ?? row.target}
													className={cn(
														'text-xs wrap-anywhere text-muted-foreground',
														(row.targetTitle === undefined || row.targetTitle === row.target) &&
															'font-mono',
													)}
												>
													{row.target}
												</span>
												<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-faint-foreground">
													<span
														title={row.actorTitle}
														className={cn(
															'min-w-0 truncate',
															row.actorResolved === false && 'font-mono',
														)}
													>
														{row.actor}
													</span>
													<span aria-hidden="true">·</span>
													{auditTime(row, true)}
													{renderCopyId(row.id, 'phone-meta')}
												</div>
											</div>
										) : null}
									</TableCell>
									<TableCell
										tone="muted"
										mono={row.targetTitle === undefined || row.targetTitle === row.target}
										className={desktopColumnClass}
									>
										<span title={row.targetTitle ?? row.target} className="block max-w-36 truncate">
											{row.target}
										</span>
									</TableCell>
									<TableCell tone="faint" mono className={desktopColumnClass}>
										{renderCopyId(row.id, 'id-column')}
									</TableCell>
								</TableRow>
							))
						)}
					</TableBody>
				</Table>
			</Card>

			{props.onCreateWorkspace !== undefined ? (
				<Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
					<SheetContent side="right">
						<SheetHeader>
							<SheetTitle>Create a workspace</SheetTitle>
							<SheetDescription>Organize machines, policies, and approvals.</SheetDescription>
						</SheetHeader>
						<div className="flex flex-1 flex-col gap-4 overflow-y-auto">
							{props.stepUpSlot}
							<form
								id="create-workspace"
								className="flex flex-1 flex-col gap-4"
								onSubmit={(event): void => {
									event.preventDefault();
									const fields = new FormData(event.currentTarget);
									const rawName = fields.get('name');
									const rawDescription = fields.get('description');
									props.onCreateWorkspace?.({
										name: typeof rawName === 'string' ? rawName : workspaceName,
										description:
											typeof rawDescription === 'string' ? rawDescription : workspaceDescription,
									});
								}}
							>
								<div className="flex flex-col gap-1.5">
									{fieldLabel('workspace-name', 'Name')}
									<Input
										id="workspace-name"
										name="name"
										maxLength={256}
										required
										value={workspaceName}
										disabled={creatingWorkspace}
										onChange={(event): void => {
											setWorkspaceName(event.target.value);
										}}
									/>
								</div>
								<div className="flex flex-col gap-1.5">
									{fieldLabel('workspace-description', 'Description')}
									<Textarea
										id="workspace-description"
										name="description"
										maxLength={2048}
										value={workspaceDescription}
										disabled={creatingWorkspace}
										onChange={(event): void => {
											setWorkspaceDescription(event.target.value);
										}}
									/>
								</div>
								<SheetFooter>
									<div className="flex flex-1 flex-col">
										<Button
											type="button"
											variant="secondary"
											disabled={creatingWorkspace}
											onClick={(): void => {
												setSheetOpen(false);
											}}
										>
											Cancel
										</Button>
									</div>
									<div className="flex flex-1 flex-col">
										<Button type="submit" disabled={creatingWorkspace}>
											{creatingWorkspace ? (
												<Spinner />
											) : (
												<PlusIcon className="size-4" aria-hidden="true" />
											)}
											<span>Create workspace</span>
										</Button>
									</div>
								</SheetFooter>
							</form>
						</div>
					</SheetContent>
				</Sheet>
			) : null}

			{props.membersSheetSlot}

			<DestructiveConfirmDialog
				open={confirmRevokeId !== null}
				onOpenChange={(open: boolean): void => {
					if (!open) setConfirmRevokeId(null);
				}}
				title="Revoke machine enrollment?"
				summary="This disconnects the machine and revokes its workspace access in this organization."
				target={{
					label: 'Machine enrollment',
					metadata: [{ label: 'Enrollment ID', value: confirmRevokeId ?? '', mono: true }],
				}}
				consequences={[
					'The machine disconnects from this organization.',
					'The revoked enrollment cannot access its workspaces.',
				]}
				reversibility="Enroll the machine again to restore access."
				disabled={revoking || machineRevoke === undefined || confirmRevokeId === null}
				confirmIcon={<ShieldOffIcon aria-hidden="true" />}
				confirmLabel="Revoke machine"
				onConfirm={(): void => {
					if (confirmRevokeId !== null) machineRevoke?.onSubmit(confirmRevokeId);
				}}
			/>
		</div>
	);
}
