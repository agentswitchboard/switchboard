import { useWorkbenchTier } from '@agent-collaboration/switchboard-ui/shell';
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
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from '@agent-collaboration/switchboard-ui/ui/sheet';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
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
import { WorkspaceMembershipCell, WorkspaceViewerRole } from './workspace-membership-cell';
import type { WorkspaceMembershipStatus } from './workspace-membership-schema';
import {
	WorkspacesMachinesSummary,
	type WorkspacesMachinesSummaryProps,
} from './workspaces-machines-summary';

export interface WorkspaceListItem {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly status: string;
}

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
	/** When `requireConfirmation` is true, asks via AlertDialog before calling `onSubmit`. */
	readonly requireConfirmation?: boolean;
	/** Optional validator; when false, skips confirmation so `onSubmit` surfaces the inline error. */
	readonly validate?: (enrollmentId: string) => boolean;
	readonly onSubmit: (enrollmentId: string) => void;
}

export interface WorkspacesPanelProps {
	readonly organizationName?: string;
	/** Use the phone layout inside a fixed-width preview. */
	readonly isPhone?: boolean;
	readonly showPeopleLink?: boolean;
	readonly peopleHref?: string;
	/** The host page (the shell's sub-tab header) already titles it Workspaces: render no `<h1>`. */
	readonly pageTitleFromHost?: boolean;
	readonly workspaces: readonly WorkspaceListItem[];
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
	/** Viewer membership keyed by workspace ID; when provided, the role and access columns are shown. */
	readonly membershipStatus?: Readonly<Record<string, WorkspaceMembershipStatus>>;
	/** Opens the members sheet for a joined workspace. */
	readonly onOpenMembers?: (workspaceId: string) => void;
	/** Org Owner explicit, audited self-join of an unjoined workspace (R6). */
	readonly onJoinWorkspaceAsOwner?: (workspaceId: string) => void;
	/** Workspace whose Owner self-join is in flight; its Join button is disabled. */
	readonly joiningWorkspaceId?: string | null;
	/** Caller-owned `WorkspaceMembersSheet` rendered by the panel. */
	readonly membersSheetSlot?: ReactNode;
}

const WORKSPACE_LOADING_CELLS = ['sm', 'md', 'sm', 'badge'] as const;
const WORKSPACE_WITH_MEMBERSHIP_LOADING_CELLS = ['sm', 'sm', 'badge', 'badge'] as const;

function TableLoadingRows(props: {
	readonly label: string;
	readonly cells: readonly ('sm' | 'md' | 'badge')[];
	readonly secondColumnClass?: string;
	readonly colSpan?: number;
}): ReactElement {
	return (
		<>
			{[0, 1].map((row) => (
				<TableRow
					key={row}
					{...(row === 0 ? { 'aria-busy': true, 'aria-label': props.label } : {})}
				>
					{props.cells.map((size, index) => (
						<TableCell
							key={index}
							colSpan={props.colSpan}
							className={index === 1 ? props.secondColumnClass : undefined}
						>
							<Skeleton size={size} />
						</TableCell>
					))}
				</TableRow>
			))}
		</>
	);
}

export function WorkspacesPanel(props: WorkspacesPanelProps): ReactElement {
	const [internalCopiedId, setInternalCopiedId] = useState<string | null>(null);
	const [internalSheetOpen, setInternalSheetOpen] = useState(false);
	const [internalWorkspaceName, setInternalWorkspaceName] = useState('');
	const [internalWorkspaceDescription, setInternalWorkspaceDescription] = useState('');
	const [internalEnrollmentId, setInternalEnrollmentId] = useState('');
	const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
	if (props.machineRevokePicker !== undefined && confirmRevokeId !== null) setConfirmRevokeId(null);

	const workspaceName =
		props.workspaceNameValue !== undefined ? props.workspaceNameValue : internalWorkspaceName;
	const setWorkspaceName = props.onWorkspaceNameChange ?? setInternalWorkspaceName;
	const workspaceDescription =
		props.workspaceDescriptionValue !== undefined
			? props.workspaceDescriptionValue
			: internalWorkspaceDescription;
	const setWorkspaceDescription =
		props.onWorkspaceDescriptionChange ?? setInternalWorkspaceDescription;

	const enrollmentId =
		props.machineRevoke?.value !== undefined ? props.machineRevoke.value : internalEnrollmentId;
	const setEnrollmentId = (nextValue: string): void => {
		if (props.machineRevoke?.onValueChange !== undefined) {
			props.machineRevoke.onValueChange(nextValue);
			return;
		}
		setInternalEnrollmentId(nextValue);
	};

	const copiedId =
		props.copiedWorkspaceId !== undefined ? props.copiedWorkspaceId : internalCopiedId;
	const sheetOpen = props.createSheetOpen !== undefined ? props.createSheetOpen : internalSheetOpen;
	const setSheetOpen = props.onCreateSheetOpenChange ?? setInternalSheetOpen;

	const handleNewWorkspaceClick = (): void => {
		if (props.onCreateWorkspace !== undefined) {
			setSheetOpen(true);
			return;
		}
		props.onNewWorkspace?.();
	};

	const handleCopy = (workspaceId: string): void => {
		if (props.copiedWorkspaceId === undefined) {
			setInternalCopiedId(workspaceId);
			window.setTimeout(() => {
				setInternalCopiedId((prev) => (prev === workspaceId ? null : prev));
			}, 1500);
		}
		props.onCopyWorkspaceId?.(workspaceId);
	};

	const showMembership = props.membershipStatus !== undefined;
	const phoneAudit = useWorkbenchTier(props.isPhone === true ? 'phone' : undefined) === 'phone';
	const desktopColumnClass = props.isPhone === true ? 'hidden' : 'hidden sm:table-cell';
	const mobileAuditMetaClass =
		props.isPhone === true
			? 'mt-1 flex flex-col gap-1 font-normal'
			: 'mt-1 flex flex-col gap-1 font-normal sm:hidden';
	const renderCopyAuditId = (id: string, placement: 'phone-meta' | 'id-column'): ReactElement => (
		<button
			type="button"
			aria-label={`Copy change record ID ${id}`}
			onClick={(): void => handleCopy(id)}
			className={cn(
				'inline-flex cursor-pointer items-center gap-1.5 rounded py-0.5 font-mono text-xs text-faint-foreground transition-colors hover:bg-accent hover:text-foreground',
				placement === 'phone-meta' ? 'pl-0 pr-1.5' : 'px-1.5',
			)}
		>
			<code title={id}>{formatShortId(id)}</code>
			{copiedId === id ? (
				<CheckIcon className="size-3 shrink-0 text-positive" aria-hidden="true" />
			) : (
				<CopyIcon className="size-3 shrink-0" aria-hidden="true" />
			)}
		</button>
	);
	const renderCopyWorkspaceId = (workspaceId: string): ReactElement => (
		// The full ID and what pressing does, in the designed tooltip (Rule 4, never a native `title`).
		<IconTooltip label={`Copy workspace ID (${workspaceId})`} side="top">
			<button
				type="button"
				aria-label={`Copy workspace ID ${workspaceId}`}
				onClick={(): void => {
					handleCopy(workspaceId);
				}}
				className="inline-flex cursor-pointer items-center gap-1.5 rounded py-0.5 font-mono text-xs text-faint-foreground transition-colors hover:bg-accent hover:text-foreground"
			>
				<code className="whitespace-nowrap">{formatShortId(workspaceId)}</code>
				{copiedId === workspaceId ? (
					<CheckIcon className="size-3 shrink-0 text-positive" aria-hidden="true" />
				) : (
					<CopyIcon className="size-3 shrink-0" aria-hidden="true" />
				)}
			</button>
		</IconTooltip>
	);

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

			{props.statusMessage !== undefined &&
			props.statusMessage !== null &&
			props.statusMessage.length > 0 ? (
				<Alert
					id="status"
					role="status"
					aria-live="polite"
					variant={props.statusTone === 'info' ? 'info' : 'destructive'}
				>
					{props.statusTone === 'info' ? null : (
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
					)}
					<AlertDescription>{props.statusMessage}</AlertDescription>
				</Alert>
			) : (
				<p id="status" role="status" aria-live="polite" className="sr-only" />
			)}

			{sheetOpen ? null : props.stepUpSlot}

			<Card padding="flush">
				<div className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground">
					Active Workspaces ({props.workspaces.length})
				</div>
				<Table id="workspaces" aria-label="Workspaces">
					<TableHeader>
						<TableRow>
							<TableHead>{showMembership ? 'Workspace' : 'Name'}</TableHead>
							{showMembership ? (
								<>
									<TableHead className={desktopColumnClass}>ID</TableHead>
									<TableHead aria-label="Your role">
										{props.isPhone === true ? (
											'Role'
										) : (
											<>
												<span className="sm:hidden">Role</span>
												<span className="hidden sm:inline">Your role</span>
											</>
										)}
									</TableHead>
									<TableHead className="text-right">Access</TableHead>
								</>
							) : (
								<>
									<TableHead>Description</TableHead>
									<TableHead>ID</TableHead>
									<TableHead>Status</TableHead>
								</>
							)}
						</TableRow>
					</TableHeader>
					<TableBody>
						{props.loading === true ? (
							<TableLoadingRows
								label="Loading workspaces"
								{...(showMembership ? { secondColumnClass: desktopColumnClass } : {})}
								cells={
									showMembership ? WORKSPACE_WITH_MEMBERSHIP_LOADING_CELLS : WORKSPACE_LOADING_CELLS
								}
							/>
						) : props.workspaces.length === 0 ? (
							<TableRow>
								<TableCell colSpan={4} tone="muted">
									No active workspaces yet.
								</TableCell>
							</TableRow>
						) : (
							props.workspaces.map((ws) => (
								<TableRow key={ws.id} data-workspace-row={ws.id}>
									<TableCell weight="semibold">
										<span data-workspace-name="" className="block wrap-anywhere">
											{ws.name}
										</span>
										{showMembership ? (
											<div className={props.isPhone === true ? undefined : 'sm:hidden'}>
												{renderCopyWorkspaceId(ws.id)}
											</div>
										) : null}
										{showMembership && props.isPhone !== true ? (
											<div className="mt-1 hidden flex-wrap items-center gap-2 font-normal sm:flex">
												<Badge variant="positive" dot data-workspace-status="">
													{ws.status}
												</Badge>
												<span className="text-xs wrap-anywhere text-muted-foreground">
													{ws.description}
												</span>
											</div>
										) : null}
									</TableCell>
									{showMembership ? (
										<>
											<TableCell className={desktopColumnClass}>
												{renderCopyWorkspaceId(ws.id)}
											</TableCell>
											<TableCell data-workspace-role="">
												<WorkspaceViewerRole status={props.membershipStatus?.[ws.id]} />
											</TableCell>
											<TableCell className="text-right">
												<WorkspaceMembershipCell
													workspaceId={ws.id}
													workspaceName={ws.name}
													status={props.membershipStatus?.[ws.id]}
													joining={props.joiningWorkspaceId === ws.id}
													onOpenMembers={props.onOpenMembers}
													onJoinWorkspaceAsOwner={props.onJoinWorkspaceAsOwner}
												/>
											</TableCell>
										</>
									) : (
										<>
											<TableCell tone="muted">{ws.description}</TableCell>
											<TableCell>{renderCopyWorkspaceId(ws.id)}</TableCell>
											<TableCell>
												<Badge variant="positive" dot data-workspace-status="">
													{ws.status}
												</Badge>
											</TableCell>
										</>
									)}
								</TableRow>
							))
						)}
					</TableBody>
				</Table>
			</Card>

			{props.machinesSummary !== undefined ? (
				<WorkspacesMachinesSummary {...props.machinesSummary} />
			) : null}
			{props.machineRevokePicker !== undefined ? (
				<MachineRevokePicker {...props.machineRevokePicker} />
			) : props.machineRevoke !== undefined ? (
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
								const raw = new FormData(event.currentTarget).get('enrollmentId');
								const candidate = typeof raw === 'string' ? raw.trim() : enrollmentId.trim();
								if (
									props.machineRevoke?.requireConfirmation === true &&
									candidate.length > 0 &&
									(props.machineRevoke.validate === undefined ||
										props.machineRevoke.validate(candidate))
								) {
									setConfirmRevokeId(candidate);
									return;
								}
								props.machineRevoke?.onSubmit(candidate);
							}}
						>
							<div className="flex flex-col gap-1.5">
								<label
									htmlFor="revoke-enrollment-id"
									className="text-xs font-medium text-muted-foreground"
								>
									Enrollment ID
								</label>
								<Input
									id="revoke-enrollment-id"
									name="enrollmentId"
									autoComplete="off"
									spellCheck={false}
									typography="mono"
									placeholder="019a3dce-..."
									value={enrollmentId}
									aria-invalid={props.machineRevoke.invalid === true}
									aria-describedby="revoke-enrollment-id-help"
									disabled={props.machineRevoke.revoking === true}
									onChange={(event): void => {
										setEnrollmentId(event.target.value);
										props.machineRevoke?.onClearInvalid?.();
									}}
									required
								/>
								<p id="revoke-enrollment-id-help" className="text-xs text-muted-foreground">
									{props.machineRevoke.invalid === true
										? 'Enter the enrollment ID exactly as shown in its change record.'
										: 'The machine stops working in this organization once central revokes it.'}
								</p>
							</div>
							<div className="flex">
								<Button
									type="submit"
									variant="destructive"
									disabled={props.machineRevoke.revoking === true}
								>
									{props.machineRevoke.revoking === true ? (
										<Spinner />
									) : (
										<ShieldOffIcon className="size-4" aria-hidden="true" />
									)}
									<span>
										{props.machineRevoke.revoking === true ? 'Revoking…' : 'Revoke machine'}
									</span>
								</Button>
							</div>
						</form>
					</section>
				</Card>
			) : null}

			<Card padding="flush">
				<div className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground">
					Recent Changes
				</div>
				<Table id="change-records" aria-label="Change records">
					<TableHeader>
						<TableRow>
							<TableHead className={desktopColumnClass}>When</TableHead>
							<TableHead className={desktopColumnClass}>Actor</TableHead>
							<TableHead>Change</TableHead>
							<TableHead className={desktopColumnClass}>Target</TableHead>
							<TableHead className={desktopColumnClass}>ID</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{props.loading === true ? (
							<TableLoadingRows label="Loading change records" cells={['md']} colSpan={5} />
						) : props.auditRestricted === true ? (
							// Not "no records": the viewer may not read them, so none is claimed either way.
							<TableRow data-change-records-restricted="">
								<TableCell colSpan={5} tone="muted">
									Organization change records require audit access.
								</TableCell>
							</TableRow>
						) : props.audit.length === 0 ? (
							<TableRow>
								<TableCell colSpan={5} tone="muted">
									No change records yet.
								</TableCell>
							</TableRow>
						) : (
							props.audit.map((row) => (
								<TableRow
									key={row.id}
									data-change-record-row=""
									data-change-record-line={row.fullLine}
								>
									<TableCell tone="faint" mono className={desktopColumnClass}>
										<time
											dateTime={row.whenIso ?? row.when}
											title={row.whenIso ?? row.when}
											className="whitespace-nowrap"
										>
											{row.when}
										</time>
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
													<time
														dateTime={row.whenIso ?? row.when}
														title={row.whenIso ?? row.when}
														className="font-mono whitespace-nowrap"
													>
														{row.when}
													</time>
													{renderCopyAuditId(row.id, 'phone-meta')}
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
										{renderCopyAuditId(row.id, 'id-column')}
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
									<label
										htmlFor="workspace-name"
										className="text-xs font-medium text-muted-foreground"
									>
										Name
									</label>
									<Input
										id="workspace-name"
										name="name"
										maxLength={256}
										required
										value={workspaceName}
										disabled={props.creatingWorkspace === true}
										onChange={(event): void => {
											setWorkspaceName(event.target.value);
										}}
									/>
								</div>
								<div className="flex flex-col gap-1.5">
									<label
										htmlFor="workspace-description"
										className="text-xs font-medium text-muted-foreground"
									>
										Description
									</label>
									<Textarea
										id="workspace-description"
										name="description"
										maxLength={2048}
										value={workspaceDescription}
										disabled={props.creatingWorkspace === true}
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
											disabled={props.creatingWorkspace === true}
											onClick={(): void => {
												setSheetOpen(false);
											}}
										>
											Cancel
										</Button>
									</div>
									<div className="flex flex-1 flex-col">
										<Button type="submit" disabled={props.creatingWorkspace === true}>
											{props.creatingWorkspace === true ? (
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

			<AlertDialog
				open={confirmRevokeId !== null}
				onOpenChange={(open): void => {
					if (!open) {
						setConfirmRevokeId(null);
					}
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Revoke machine enrollment?</AlertDialogTitle>
						<AlertDialogDescription>
							This disconnects the machine and revokes its workspace access in this organization.
						</AlertDialogDescription>
					</AlertDialogHeader>
					{confirmRevokeId !== null ? (
						<div className="rounded-lg border border-border-subtle bg-input px-3.5 py-2.5 font-mono text-xs text-foreground">
							{confirmRevokeId}
						</div>
					) : null}
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							onClick={(): void => {
								if (confirmRevokeId !== null) {
									props.machineRevoke?.onSubmit(confirmRevokeId);
									setConfirmRevokeId(null);
								}
							}}
						>
							<ShieldOffIcon aria-hidden="true" />
							<span>Revoke machine</span>
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
