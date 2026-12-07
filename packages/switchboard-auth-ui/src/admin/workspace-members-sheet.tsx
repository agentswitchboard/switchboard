import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { ConfirmedDestructiveButton } from '@agent-collaboration/switchboard-ui/ui/confirmed-destructive-button';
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
import { AlertCircleIcon, LogOutIcon, UserMinusIcon, UserPlusIcon } from 'lucide-react';
import { useId, useState, type ReactElement, type ReactNode } from 'react';

import {
	WorkspaceJoinRequestsSection,
	type WorkspaceJoinRequestsSectionProps,
} from './workspace-join-requests-section';
import {
	ASSIGNABLE_WORKSPACE_ROLES,
	assignableWorkspaceRoleSchema,
	formatWorkspaceMembershipRefusal,
	formatWorkspaceRoleLabel,
	type AssignableWorkspaceRole,
	type WorkspaceMemberCandidate,
	type WorkspaceMemberRow,
	type WorkspaceMembershipRefusal,
	type WorkspaceRole,
} from './workspace-membership-schema';

/** Compact horizontal padding, so all three member columns fit a 390px phone sheet. */
const MEMBER_TABLE_CELL_CLASS = 'px-2.5 sm:px-3';

const ROLE_SELECT_CLASS =
	'h-8 w-full min-w-0 max-w-full rounded-md border border-border bg-elevated px-2 text-xs text-foreground disabled:opacity-45';

export interface WorkspaceMemberAddInput {
	readonly personId: string;
	readonly role: AssignableWorkspaceRole;
}

export interface WorkspaceMemberAddProps {
	/** Active organization members who are not yet in this workspace. */
	readonly candidates: readonly WorkspaceMemberCandidate[];
	readonly adding?: boolean;
	readonly onAddMember: (input: WorkspaceMemberAddInput) => void;
}

export interface WorkspaceMembersSheetProps {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	readonly workspaceId: string;
	readonly workspaceName: string;
	/** Members in `membership_id` order; `onLoadMore` appends the next page. */
	readonly members: readonly WorkspaceMemberRow[];
	readonly loading?: boolean;
	/** Why the members could not be read; shown as an error, never as an empty roster. */
	readonly loadError?: string | null;
	readonly hasMore: boolean;
	readonly loadingMore?: boolean;
	readonly onLoadMore: () => void;
	/** Explicit capability (D123): add, change role, and remove are shown only when true. */
	readonly canManageMembers: boolean;
	/** Leaving would leave the workspace without a Workspace Manager. */
	readonly viewerIsLastWorkspaceManager: boolean;
	/** True while any membership mutation is in flight; every mutation control is disabled. */
	readonly busy?: boolean;
	readonly refusal?: WorkspaceMembershipRefusal | null;
	/** 900s second-factor step-up prompt for add, change role, and remove. */
	readonly stepUpSlot?: ReactNode;
	readonly addMember?: WorkspaceMemberAddProps;
	readonly onChangeMemberRole: (membershipId: string, role: AssignableWorkspaceRole) => void;
	readonly onRemoveMember: (membershipId: string) => void;
	/**
	 * Voluntary leave; no second factor (R7). Omitted when the viewer is not an active member (for
	 * example after a `NotMember` answer): the sheet then offers no Leave control at all.
	 */
	readonly onLeaveWorkspace?: () => void;
	/** The workspace's join requests; shown only to an active Workspace Manager (`canManageMembers`). */
	readonly joinRequests?: WorkspaceJoinRequestsSectionProps;
}

function WorkspaceRoleOptions(): ReactElement {
	return (
		<>
			{ASSIGNABLE_WORKSPACE_ROLES.map((role) => (
				<option key={role} value={role}>
					{formatWorkspaceRoleLabel(role)}
				</option>
			))}
			<option value="workspace_member" disabled>
				{formatWorkspaceRoleLabel('workspace_member')}
			</option>
		</>
	);
}

function MemberRoleControl(props: {
	readonly member: WorkspaceMemberRow;
	readonly canManageMembers: boolean;
	readonly busy: boolean;
	readonly onChangeMemberRole: (membershipId: string, role: AssignableWorkspaceRole) => void;
}): ReactElement {
	const { member } = props;
	if (!props.canManageMembers) {
		return <Badge variant="accent">{formatWorkspaceRoleLabel(member.role)}</Badge>;
	}
	const isReserved = member.role === 'workspace_member';
	return (
		<div className="flex flex-col gap-1">
			<select
				aria-label={`Role for ${member.displayName}`}
				value={member.role}
				disabled={props.busy || isReserved || member.isLastWorkspaceManager}
				className={ROLE_SELECT_CLASS}
				onChange={(event): void => {
					const parsed = assignableWorkspaceRoleSchema.safeParse(event.target.value);
					if (!parsed.success || parsed.data === member.role) return;
					props.onChangeMemberRole(member.membershipId, parsed.data);
				}}
			>
				<WorkspaceRoleOptions />
			</select>
			{member.isLastWorkspaceManager ? (
				<span className="text-xs text-faint-foreground">Last manager</span>
			) : null}
		</div>
	);
}

function MemberLoadingRows(props: { readonly columnCount: number }): ReactElement {
	return (
		<>
			{[0, 1].map((row) => (
				<TableRow
					key={row}
					{...(row === 0 ? { 'aria-busy': true, 'aria-label': 'Loading members' } : {})}
				>
					{Array.from({ length: props.columnCount }, (_, index) => (
						<TableCell key={index}>
							<Skeleton size={index === 0 ? 'md' : 'sm'} />
						</TableCell>
					))}
				</TableRow>
			))}
		</>
	);
}

function MembersLoadError(props: { readonly message: string }): ReactElement {
	return (
		<Alert variant="destructive" data-sb-members-load-error="">
			<AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
			<AlertDescription>Members could not be loaded. {props.message}</AlertDescription>
		</Alert>
	);
}

function AddWorkspaceMemberForm(props: {
	readonly addMember: WorkspaceMemberAddProps;
	readonly busy: boolean;
}): ReactElement {
	const fieldIdPrefix = useId();
	const [personId, setPersonId] = useState('');
	const [role, setRole] = useState<AssignableWorkspaceRole>('workspace_operator');
	const adding = props.addMember.adding === true;
	const hasCandidates = props.addMember.candidates.length > 0;
	const personSelected = props.addMember.candidates.some(
		(candidate) => candidate.personId === personId,
	);

	return (
		<section
			aria-labelledby={`${fieldIdPrefix}-heading`}
			className="flex flex-col gap-3 border-t border-border-subtle pt-4"
		>
			<h3 id={`${fieldIdPrefix}-heading`} className="text-sm font-semibold text-foreground">
				Add organization member
			</h3>
			<form
				className="flex flex-col gap-3"
				onSubmit={(event): void => {
					event.preventDefault();
					if (!personSelected || adding || props.busy) return;
					props.addMember.onAddMember({ personId, role });
				}}
			>
				<div className="flex flex-col gap-1.5">
					<label
						htmlFor={`${fieldIdPrefix}-person`}
						className="text-xs font-medium text-muted-foreground"
					>
						Person
					</label>
					<select
						id={`${fieldIdPrefix}-person`}
						value={personId}
						disabled={!hasCandidates || adding || props.busy}
						className={ROLE_SELECT_CLASS}
						onChange={(event): void => {
							setPersonId(event.target.value);
						}}
					>
						<option value="">
							{hasCandidates ? 'Choose a person' : 'Everyone active is already a member'}
						</option>
						{props.addMember.candidates.map((candidate) => (
							<option key={candidate.personId} value={candidate.personId}>
								{candidate.email === null
									? candidate.displayName
									: `${candidate.displayName} (${candidate.email})`}
							</option>
						))}
					</select>
				</div>
				<div className="flex flex-col gap-1.5">
					<label
						htmlFor={`${fieldIdPrefix}-role`}
						className="text-xs font-medium text-muted-foreground"
					>
						Workspace role
					</label>
					<select
						id={`${fieldIdPrefix}-role`}
						value={role}
						disabled={adding || props.busy}
						className={ROLE_SELECT_CLASS}
						onChange={(event): void => {
							const parsed = assignableWorkspaceRoleSchema.safeParse(event.target.value);
							if (parsed.success) setRole(parsed.data);
						}}
					>
						<WorkspaceRoleOptions />
					</select>
				</div>
				<div className="flex">
					<Button type="submit" size="sm" disabled={!personSelected || adding || props.busy}>
						{adding ? <Spinner /> : <UserPlusIcon className="size-3.5" aria-hidden="true" />}
						<span>Add member</span>
					</Button>
				</div>
			</form>
		</section>
	);
}

function assertNever(value: never): never {
	throw new Error(`Unhandled workspace role: ${JSON.stringify(value)}`);
}

/** What removal takes away, per role (D123): only the access that role actually grants. */
function describeMemberRemovalRepercussions(role: WorkspaceRole): string {
	switch (role) {
		case 'workspace_manager':
			return "They lose access to this workspace's machines and bots and can no longer manage its members.";
		case 'workspace_operator':
			return "They lose access to this workspace's machines and bots.";
		case 'workspace_member':
			return "They lose access to this workspace's Board and workspace bots.";
		default:
			return assertNever(role);
	}
}

/**
 * Workspace members for one joined workspace (DEL-04): paginated list, add, change role, two-stage
 * remove, and voluntary leave. Pure and prop-driven so static routes and GenUI render it alike.
 */
export function WorkspaceMembersSheet(props: WorkspaceMembersSheetProps): ReactElement {
	const busy = props.busy === true;
	const columnCount = props.canManageMembers ? 3 : 2;
	const refusal = props.refusal ?? null;
	const loadError =
		props.loading !== true &&
		props.loadError !== undefined &&
		props.loadError !== null &&
		props.loadError.length > 0
			? props.loadError
			: null;
	const failedEmpty = loadError !== null && props.members.length === 0;

	return (
		<Sheet open={props.open} onOpenChange={props.onOpenChange}>
			<SheetContent
				side="right"
				className="sm:max-w-lg"
				data-sb-workspace-members={props.workspaceId}
			>
				<SheetHeader>
					<SheetTitle>Members of {props.workspaceName}</SheetTitle>
					<SheetDescription>
						Workspace roles control who manages members and who runs machines and bots.
					</SheetDescription>
				</SheetHeader>
				<div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto">
					{refusal !== null ? (
						<Alert
							variant={refusal === 'SecondFactorRequired' ? 'warning' : 'destructive'}
							data-sb-membership-refusal={refusal}
						>
							<AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							<AlertDescription>{formatWorkspaceMembershipRefusal(refusal)}</AlertDescription>
						</Alert>
					) : null}
					{props.stepUpSlot}
					{loadError !== null ? <MembersLoadError message={loadError} /> : null}

					<Table aria-label="Workspace members" className="table-fixed">
						<TableHeader>
							<TableRow>
								<TableHead
									className={
										props.canManageMembers ? 'w-5/12 px-2.5 sm:px-3' : 'w-3/5 px-2.5 sm:px-3'
									}
								>
									Member
								</TableHead>
								<TableHead
									className={
										props.canManageMembers ? 'w-4/12 px-2.5 sm:px-3' : 'w-2/5 px-2.5 sm:px-3'
									}
								>
									Role
								</TableHead>
								{props.canManageMembers ? (
									<TableHead className="w-3/12 px-2 sm:px-3">
										<span className="sr-only">Actions</span>
									</TableHead>
								) : null}
							</TableRow>
						</TableHeader>
						<TableBody>
							{props.loading === true ? (
								<MemberLoadingRows columnCount={columnCount} />
							) : props.members.length === 0 ? (
								<TableRow>
									<TableCell colSpan={columnCount} tone="muted" className={MEMBER_TABLE_CELL_CLASS}>
										{failedEmpty ? 'Members unavailable.' : 'No members to show.'}
									</TableCell>
								</TableRow>
							) : (
								props.members.map((member) => (
									<TableRow
										key={member.membershipId}
										data-workspace-member-row={member.membershipId}
									>
										<TableCell className={MEMBER_TABLE_CELL_CLASS}>
											<div className="flex min-w-0 flex-col gap-0.5">
												<span className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
													<span className="truncate">{member.displayName}</span>
													{member.isSelf ? <Badge variant="neutral">You</Badge> : null}
												</span>
												{member.email !== null ? (
													<span className="truncate text-xs text-faint-foreground">
														{member.email}
													</span>
												) : null}
											</div>
										</TableCell>
										<TableCell className={MEMBER_TABLE_CELL_CLASS}>
											<MemberRoleControl
												member={member}
												canManageMembers={props.canManageMembers}
												busy={busy}
												onChangeMemberRole={props.onChangeMemberRole}
											/>
										</TableCell>
										{props.canManageMembers ? (
											<TableCell className={MEMBER_TABLE_CELL_CLASS}>
												{member.isSelf ? null : (
													<ConfirmedDestructiveButton
														label="Remove"
														armedLabel="Confirm remove"
														size="xs"
														phoneIconOnly
														className="h-auto max-w-full whitespace-normal py-1 text-center"
														icon={<UserMinusIcon className="size-3.5" aria-hidden="true" />}
														disabled={busy || member.isLastWorkspaceManager}
														dialogTitle={`Remove ${member.displayName} from ${props.workspaceName}?`}
														dialogDescription={`${describeMemberRemovalRepercussions(member.role)} Their organization membership is not affected.`}
														dialogConfirmLabel="Remove member"
														onConfirm={(): void => {
															props.onRemoveMember(member.membershipId);
														}}
													/>
												)}
											</TableCell>
										) : null}
									</TableRow>
								))
							)}
						</TableBody>
					</Table>

					{props.hasMore ? (
						<div className="flex justify-center">
							<Button
								type="button"
								size="sm"
								variant="secondary"
								disabled={props.loadingMore === true}
								onClick={props.onLoadMore}
							>
								{props.loadingMore === true ? <Spinner /> : null}
								<span>Load more</span>
							</Button>
						</div>
					) : null}

					{props.canManageMembers && props.addMember !== undefined ? (
						<AddWorkspaceMemberForm addMember={props.addMember} busy={busy} />
					) : null}

					{props.canManageMembers && props.joinRequests !== undefined ? (
						<WorkspaceJoinRequestsSection {...props.joinRequests} />
					) : null}
				</div>
				{props.onLeaveWorkspace === undefined ? null : (
					<SheetFooter>
						<div className="flex min-w-0 flex-1 flex-col gap-1.5">
							<ConfirmedDestructiveButton
								label="Leave workspace"
								armedLabel="Confirm leave"
								variant="secondary"
								icon={<LogOutIcon className="size-3.5" aria-hidden="true" />}
								disabled={busy || props.viewerIsLastWorkspaceManager}
								dialogTitle={`Leave ${props.workspaceName}?`}
								dialogDescription="You lose access to this workspace until a Workspace Manager adds you again."
								dialogConfirmLabel="Leave workspace"
								onConfirm={props.onLeaveWorkspace}
							/>
							{props.viewerIsLastWorkspaceManager ? (
								<p className="text-xs text-faint-foreground">
									Make someone else a Workspace Manager before you leave.
								</p>
							) : null}
						</div>
					</SheetFooter>
				)}
			</SheetContent>
		</Sheet>
	);
}
