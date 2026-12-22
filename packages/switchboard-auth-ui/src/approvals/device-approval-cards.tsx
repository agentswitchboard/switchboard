import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button, buttonVariants } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Checkbox } from '@agent-collaboration/switchboard-ui/ui/checkbox';
import { ConfirmActionButton } from '@agent-collaboration/switchboard-ui/ui/confirm-action-button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@agent-collaboration/switchboard-ui/ui/table';
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	CheckCircle2Icon,
	CheckIcon,
	CpuIcon,
	LaptopIcon,
	XIcon,
} from 'lucide-react';
import type { ReactElement } from 'react';

import {
	ApprovalCardDetails,
	ApprovalCardSurface,
	type ApprovalDetailsInteraction,
} from './approval-card-details';
import {
	APPROVAL_REQUEST_STATUS_PRESENTATION,
	SESSION_ACTION_STATUS_PRESENTATION,
} from './approval-status-presentation';
import { useApprovalConfirmation } from './use-approval-confirmation';

export interface MachineLoginWorkspaceChoice {
	readonly id: string;
	readonly name: string;
	readonly description: string;
}

export interface MachineLoginApprovalCardProps extends ApprovalDetailsInteraction {
	readonly workspacesHref?: string;
	readonly userCode: string;
	readonly machineLabel: string;
	readonly organizationName?: string;
	readonly status: 'waiting' | 'approved' | 'denied';
	readonly recovering?: boolean;
	readonly workspaces: readonly MachineLoginWorkspaceChoice[];
	readonly workspacesLoading?: boolean;
	readonly workspacesUnavailable?: boolean;
	/** Single-selection mode (demo). */
	readonly selectedWorkspaceId?: string;
	readonly onSelectWorkspace?: (workspaceId: string) => void;
	/** Multi-selection checkbox mode (live DEL-19 `/device`). */
	readonly selectedWorkspaceIds?: readonly string[];
	readonly onToggleWorkspace?: (workspaceId: string, checked: boolean) => void;
	readonly factorNote?: string;
	readonly disabled?: boolean;
	readonly approveDisabled?: boolean;
	readonly approveLabel?: string;
	readonly showDeny?: boolean;
	readonly viewMarker?: 'approvals-home' | 'device-approval';
	readonly devicePageState?: string;
	readonly onApprove: () => void;
	readonly onDeny: () => void;
	readonly onCollapseComplete?: (() => void) | undefined;
}

export function MachineLoginApprovalCard(props: MachineLoginApprovalCardProps): ReactElement {
	const isMultiSelect = props.onToggleWorkspace !== undefined;
	const actionsDisabled = props.disabled === true || props.status !== 'waiting';
	const approveDisabled = actionsDisabled || props.approveDisabled === true;
	const isTerminal = props.status !== 'waiting';
	const isApproved = props.status === 'approved';
	const expandedSurface = props.surface === 'pane' || props.keepDecidedExpanded === true;
	const factorNote =
		props.factorNote ??
		(props.surface === 'pane' ? '' : 'Confirm with passkey or authenticator app if prompted.');
	const confirmation = useApprovalConfirmation({
		requestId: props.userCode,
		isDecided: isTerminal,
		decidedAction: isTerminal ? props.status : undefined,
		collapseDelayMs: props.collapseDelayMs,
		onCollapseComplete: props.onCollapseComplete,
	});
	const appearance =
		props.status === 'approved'
			? SESSION_ACTION_STATUS_PRESENTATION.approved
			: APPROVAL_REQUEST_STATUS_PRESENTATION[props.status];
	const StatusIcon = appearance.Icon;
	const selectedWorkspaces = props.workspaces.filter((workspace) =>
		isMultiSelect
			? props.selectedWorkspaceIds?.includes(workspace.id) === true
			: props.selectedWorkspaceId === workspace.id,
	);

	return (
		<ApprovalCardSurface
			surface={props.surface}
			{...(expandedSurface
				? {
						'data-sb-approval-card': props.userCode,
						'data-sb-approval-kind': 'machineLogin',
						'data-sb-approval-status': props.status,
					}
				: {})}
			{...(props.viewMarker === undefined ? {} : { 'data-sb-view': props.viewMarker })}
			{...(props.devicePageState === undefined
				? {}
				: { 'data-device-page-state': props.devicePageState })}
		>
			<ApprovalCardDetails
				surface={props.surface}
				keepDecidedExpanded={props.keepDecidedExpanded}
				outcomeDetail={props.outcomeDetail}
				key={props.userCode}
				requestId={props.userCode}
				detailsExpanded={props.detailsExpanded}
				onDetailsExpandedChange={props.onDetailsExpandedChange}
				collapsePhase={confirmation.collapsePhase}
				decided={
					isTerminal
						? {
								appearance,
								outcomeLabel: appearance.label,
								status: (
									<Badge variant={appearance.variant}>
										<StatusIcon className="size-3.5" aria-hidden="true" />
										{appearance.label}
									</Badge>
								),
								summary: props.machineLabel,
							}
						: undefined
				}
				waitingHeader={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex flex-wrap items-center gap-1.5">
							<Badge variant="neutral">
								<LaptopIcon className="size-3.5" aria-hidden="true" />
								<span>Machine Login</span>
							</Badge>
							<Badge variant="neutral" mono>
								<CpuIcon className="size-3.5 shrink-0 text-faint-foreground" aria-hidden="true" />
								<span>{props.machineLabel}</span>
							</Badge>
						</div>
						<span className="text-xs text-faint-foreground">
							{props.recovering === true ? 'Approval in progress' : 'Verify code matches terminal'}
						</span>
					</div>
				}
			>
				{isTerminal && confirmation.confirmedAction === undefined ? (
					<div
						className={
							props.surface === 'pane'
								? 'flex flex-col gap-4 text-xs text-muted-foreground'
								: 'flex flex-col gap-1 pt-4 text-xs text-muted-foreground'
						}
					>
						{expandedSurface || props.metaLine !== undefined ? (
							<>
								<h2 className="text-base font-semibold tracking-tight text-foreground">
									Machine login
								</h2>
								{props.metaLine}
							</>
						) : null}
						<p>
							{expandedSurface || props.metaLine !== undefined ? 'Code' : 'Machine login'} ·{' '}
							<span className="font-mono">{props.userCode}</span>
						</p>
						{isApproved && selectedWorkspaces.length > 0 ? (
							<p>
								Workspace access ·{' '}
								{selectedWorkspaces.map((workspace) => workspace.name).join(', ')}
							</p>
						) : null}
					</div>
				) : (
					<div
						className={
							props.surface === 'pane' ? 'flex flex-col gap-4' : 'flex flex-col gap-4 pt-4'
						}
					>
						{props.organizationName !== undefined ||
						props.metaLine !== undefined ||
						props.surface === 'pane' ? (
							<div className="flex flex-col gap-0.5">
								<h2 className="text-base font-semibold tracking-tight text-foreground">
									{props.recovering === true
										? 'Approval in progress'
										: 'Check the code on your machine'}
								</h2>
								{props.metaLine !== undefined ? (
									props.metaLine
								) : props.organizationName !== undefined ? (
									<p className="text-xs text-muted-foreground">
										{props.machineLabel} · {props.organizationName}
									</p>
								) : null}
							</div>
						) : null}

						<div className="rounded-lg border border-border bg-input py-4 text-center font-mono text-2xl font-bold tracking-widest text-foreground tabular-nums">
							{props.userCode}
						</div>

						{props.recovering === true ? (
							<p className="text-sm text-muted-foreground">
								Retry approval with the original workspace selection.
							</p>
						) : props.workspacesLoading === true ? (
							<div aria-busy="true" className="flex flex-col gap-2">
								<p className="text-xs font-medium text-muted-foreground">
									Workspaces this machine can use
								</p>
								<span className="sr-only">Loading workspaces…</span>
								{[0, 1].map((row) => (
									<div
										key={row}
										aria-hidden="true"
										className="flex items-center gap-2.5 rounded-md border border-border-subtle bg-input px-3.5 py-2.5"
									>
										<Skeleton size="icon" />
										<Skeleton size="md" />
									</div>
								))}
							</div>
						) : props.workspacesUnavailable === true ? (
							<Alert variant="destructive">
								<AlertDescription>
									Couldn't load workspaces. Reload this page to try again.
								</AlertDescription>
							</Alert>
						) : props.workspaces.length === 0 ? (
							<div className="flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-input px-3.5 py-3 text-sm text-muted-foreground">
								<p>This organization has no active workspaces.</p>
								<a
									href={props.workspacesHref ?? '/organization-admin'}
									className="text-xs font-medium text-primary-text hover:underline"
								>
									Create a workspace in Workspaces →
								</a>
							</div>
						) : isMultiSelect ? (
							<fieldset disabled={actionsDisabled} className="flex flex-col gap-2">
								<legend className="mb-2 text-xs font-medium text-muted-foreground">
									Workspaces this machine can use
								</legend>
								{props.workspaces.map((ws) => {
									const checked = props.selectedWorkspaceIds?.includes(ws.id) ?? false;
									const inputId = `workspace-${ws.id}`;
									return (
										<div
											key={ws.id}
											className="flex items-start gap-3 rounded-md border border-border-subtle bg-input px-3.5 py-2.5 transition-colors hover:border-border"
										>
											<Checkbox
												id={inputId}
												disabled={actionsDisabled}
												checked={checked}
												onCheckedChange={(nextChecked): void => {
													props.onToggleWorkspace?.(ws.id, nextChecked === true);
												}}
											/>
											<div className="flex min-w-0 flex-col gap-0.5">
												<label
													htmlFor={inputId}
													className="cursor-pointer text-sm font-medium text-foreground"
												>
													{ws.name}
												</label>
												{ws.description.trim().length > 0 ? (
													<p
														data-slot="field-description"
														className="text-xs break-words text-faint-foreground"
													>
														{ws.description}
													</p>
												) : null}
											</div>
										</div>
									);
								})}
							</fieldset>
						) : (
							<div className="flex flex-col gap-2">
								<span className="text-xs font-medium text-muted-foreground">Workspace</span>
								{props.workspaces.map((ws) => (
									<label
										key={ws.id}
										className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border-subtle bg-input px-3.5 py-2.5 hover:border-border"
									>
										<div className="min-w-0">
											<div className="text-sm font-medium text-foreground">{ws.name}</div>
											<div className="text-xs break-words text-faint-foreground">
												{ws.description}
											</div>
										</div>
										<input
											type="radio"
											name="device-workspace"
											checked={props.selectedWorkspaceId === ws.id}
											disabled={actionsDisabled}
											onChange={(): void => {
												props.onSelectWorkspace?.(ws.id);
											}}
										/>
									</label>
								))}
							</div>
						)}

						<div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
							{factorNote !== '' ? (
								<span className="text-xs text-faint-foreground">{factorNote}</span>
							) : null}
							<div className="ml-auto flex items-center justify-end gap-2">
								{props.showDeny !== false ? (
									<ConfirmActionButton
										id="device-deny"
										type="button"
										size="sm"
										variant="destructive-outline"
										tone="destructive"
										state={confirmation.stateFor('denied')}
										confirmedLabel="Denied"
										disabled={actionsDisabled}
										onClick={(): void => {
											confirmation.selectAction('denied');
											props.onDeny();
										}}
									>
										<XIcon className="size-4" aria-hidden="true" />
										<span>Deny</span>
									</ConfirmActionButton>
								) : null}
								<ConfirmActionButton
									id="device-approve"
									type="button"
									size="sm"
									variant="positive"
									state={confirmation.stateFor('approved')}
									confirmedLabel="Approved"
									disabled={approveDisabled}
									onClick={(): void => {
										confirmation.selectAction('approved');
										props.onApprove();
									}}
								>
									<CheckIcon className="size-4" aria-hidden="true" />
									<span>{props.approveLabel ?? 'Approve login'}</span>
								</ConfirmActionButton>
							</div>
						</div>
					</div>
				)}
			</ApprovalCardDetails>
		</ApprovalCardSurface>
	);
}

export interface PendingMachineLoginRow {
	readonly userCode: string;
	readonly machineLabel: string;
}

export interface PendingMachineLoginsCardProps {
	readonly pendingLogins: readonly PendingMachineLoginRow[];
	readonly deviceHref?: string;
}

export function buildDeviceCodeHref(baseHref: string, userCode: string): string {
	const hashIndex = baseHref.indexOf('#');
	const page = hashIndex < 0 ? baseHref : baseHref.slice(0, hashIndex);
	const fragment = hashIndex < 0 ? '' : baseHref.slice(hashIndex);
	const separator = page.includes('?')
		? page.endsWith('?') || page.endsWith('&')
			? ''
			: '&'
		: '?';
	return `${page}${separator}user_code=${encodeURIComponent(userCode)}${fragment}`;
}

/** Pending machine logins, each with a `Review` link to its `/device` page. No heading or form. */
export function PendingMachineLoginsCard(props: PendingMachineLoginsCardProps): ReactElement {
	return (
		<Card padding="flush" data-sb-view="pending-machine-logins">
			<div className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground">
				Pending logins ({props.pendingLogins.length})
			</div>
			<Table aria-label="Pending logins">
				<TableHeader>
					<TableRow>
						<TableHead>Machine</TableHead>
						<TableHead>Status</TableHead>
						<TableHead>Action</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{props.pendingLogins.map(({ userCode, machineLabel }) => (
						<TableRow key={userCode}>
							<TableCell weight="semibold">{machineLabel}</TableCell>
							<TableCell>
								<Badge variant="warning" dot>
									Waiting for approval
								</Badge>
							</TableCell>
							<TableCell>
								<a
									href={buildDeviceCodeHref(props.deviceHref ?? '/device', userCode)}
									className={buttonVariants({ variant: 'secondary', size: 'sm' })}
								>
									<ArrowRightIcon className="size-3.5" aria-hidden="true" />
									Review
								</a>
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</Card>
	);
}

export interface ApprovalsHomeViewProps {
	/** When showCodeEntry is true, use a query-free URL such as `/device`. Native GET submission replaces the action's query string. */
	readonly deviceHref?: string;
	readonly organizationName: string;
	readonly canApproveMachines: boolean;
	readonly pendingLogins: readonly PendingMachineLoginRow[];
	readonly viewMarker?: 'approvals-home' | 'device-approval';
	/**
	 * Show the `Code shown on your machine` entry form (default `true`, for `/device`). `/approvals`
	 * passes `false` and offers a link to `/device` instead.
	 */
	readonly showCodeEntry?: boolean;
}

export function ApprovalsHomeView(props: ApprovalsHomeViewProps): ReactElement {
	const deviceHref = props.deviceHref ?? '/device';
	const viewMarker = props.viewMarker ?? 'approvals-home';
	const showCodeEntry = props.showCodeEntry ?? true;

	return (
		<div data-sb-view={viewMarker} className="flex flex-col gap-5">
			<div className="flex flex-col gap-0.5">
				<h1 className="text-xl font-semibold tracking-tight text-foreground">Approvals</h1>
				<p className="text-xs text-muted-foreground">
					Machine login requests in {props.organizationName}.
				</p>
			</div>

			{props.pendingLogins.length > 0 ? (
				<PendingMachineLoginsCard pendingLogins={props.pendingLogins} deviceHref={deviceHref} />
			) : (
				<Card padding="md">
					<div className="flex items-start gap-3">
						<span className="grid size-9 shrink-0 place-items-center rounded-lg border border-positive-border bg-positive-tint text-positive">
							<CheckCircle2Icon className="size-4" aria-hidden="true" />
						</span>
						<div className="flex flex-col gap-1">
							<h2 className="text-sm font-semibold text-foreground">No pending approvals</h2>
							<p className="text-xs text-muted-foreground">
								New machine login requests in {props.organizationName} will appear here.
							</p>
						</div>
					</div>
				</Card>
			)}

			{props.canApproveMachines && !showCodeEntry ? (
				<div className="flex">
					<a href={deviceHref} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
						<span>Enter a code from your machine</span>
						<ArrowRightIcon aria-hidden="true" />
					</a>
				</div>
			) : null}

			{props.canApproveMachines && showCodeEntry ? (
				<Card padding="md">
					<form method="get" action={deviceHref} className="flex flex-col gap-3">
						<div className="flex flex-col gap-1.5">
							<label
								htmlFor="device-code-entry"
								className="text-xs font-medium text-muted-foreground"
							>
								Code shown on your machine
							</label>
							<Input
								id="device-code-entry"
								name="user_code"
								autoComplete="off"
								typography="code"
								placeholder="XXXX-XXXX"
								required
							/>
						</div>
						<div className="flex">
							<Button type="submit">
								<span>Continue</span>
								<ArrowRightIcon className="size-4" aria-hidden="true" />
							</Button>
						</div>
					</form>
				</Card>
			) : null}
		</div>
	);
}

export function DeviceApprovedCard(props: {
	readonly approvalsHref?: string;
	readonly label: string;
	readonly organization: string;
	readonly workspaceCount?: number;
}): ReactElement {
	return (
		<Card
			emphasis="strong"
			padding="md"
			data-sb-view="device-approval"
			data-device-page-state="approved"
		>
			<div className="flex flex-col gap-4">
				<div className="flex items-start gap-3">
					<span className="grid size-10 shrink-0 place-items-center rounded-lg border border-positive-border bg-positive-tint text-positive">
						<CheckCircle2Icon className="size-5" aria-hidden="true" />
					</span>
					<div className="flex flex-col gap-0.5">
						<h2 className="text-base font-semibold tracking-tight text-foreground">
							Machine approved
						</h2>
						<p className="text-xs text-muted-foreground">
							{props.label} · {props.organization}
						</p>
					</div>
				</div>
				<div className="flex flex-col gap-1 text-sm text-muted-foreground">
					<p>The machine can now finish logging in.</p>
					{props.workspaceCount !== undefined ? (
						<p>Workspaces approved: {props.workspaceCount}</p>
					) : null}
				</div>
				<div className="flex">
					<a
						href={props.approvalsHref ?? '/approvals'}
						className={buttonVariants({ variant: 'secondary' })}
					>
						<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
						Back to Approvals
					</a>
				</div>
			</div>
		</Card>
	);
}

export function DeviceDecisionMessageCard(props: {
	readonly state: string;
	readonly title: string;
	readonly message: string;
	readonly tone: 'info' | 'destructive';
	readonly actionLabel: string;
	readonly actionHref?: string;
	readonly onAction?: () => void;
}): ReactElement {
	return (
		<Card
			emphasis="strong"
			padding="md"
			data-sb-view="device-approval"
			data-device-page-state={props.state}
		>
			<div className="flex flex-col gap-4">
				<Alert variant={props.tone}>
					<div>
						<AlertTitle>{props.title}</AlertTitle>
						<AlertDescription>{props.message}</AlertDescription>
					</div>
				</Alert>
				<div className="flex">
					{props.onAction !== undefined ? (
						<Button type="button" onClick={props.onAction}>
							{props.actionLabel}
						</Button>
					) : (
						<a href={props.actionHref ?? '/device'} className={buttonVariants()}>
							{props.actionLabel}
						</a>
					)}
				</div>
			</div>
		</Card>
	);
}
