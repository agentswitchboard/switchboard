import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { ConfirmedDestructiveButton } from '@agent-collaboration/switchboard-ui/ui/confirmed-destructive-button';
import { DestructiveConfirmDialog } from '@agent-collaboration/switchboard-ui/ui/destructive-confirm-dialog';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { Select } from '@agent-collaboration/switchboard-ui/ui/select';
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
import {
	AlertCircleIcon,
	ChevronDownIcon,
	LogOutIcon,
	ShieldAlertIcon,
	ShieldCheckIcon,
	UserMinusIcon,
	UserPlusIcon,
} from 'lucide-react';
import { useId, useRef, useState, type ReactElement, type ReactNode } from 'react';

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

export interface WorkspaceMemberAddInput {
	readonly personId: string;
	readonly role: AssignableWorkspaceRole;
}

/**
 * What looking up one exact email found. `not-found` is the same answer for an invitation, a
 * removed member, another organization's member and an unknown email, so it never says which.
 */
export type WorkspaceMemberCandidateLookup =
	| { readonly kind: 'candidate'; readonly candidate: WorkspaceMemberCandidate }
	| { readonly kind: 'not-found' }
	| { readonly kind: 'refused' }
	| { readonly kind: 'unavailable' };

interface WorkspaceMemberAddActions {
	readonly adding?: boolean;
	readonly onAddMember: (input: WorkspaceMemberAddInput) => void;
}

/**
 * How Add member finds the person: chosen from preloaded candidates (fixtures and GenUI), or
 * looked up by exact email (the live page, which holds no organization roster).
 */
export type WorkspaceMemberAddProps = WorkspaceMemberAddActions &
	(
		| {
				/** Active organization members who are not yet in this workspace. */
				readonly candidates: readonly WorkspaceMemberCandidate[];
				readonly onLookupCandidate?: never;
		  }
		| {
				readonly onLookupCandidate: (email: string) => Promise<WorkspaceMemberCandidateLookup>;
				readonly candidates?: never;
		  }
	);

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
		return (
			<Badge variant="neutral">
				{member.role === 'workspace_member' ? null : (
					<ShieldCheckIcon className="size-3" aria-hidden="true" />
				)}
				{formatWorkspaceRoleLabel(member.role)}
			</Badge>
		);
	}
	const isReserved = member.role === 'workspace_member';
	return (
		<div className="flex flex-col gap-1 -mx-2">
			<Select
				selectSize="sm"
				surface="elevated"
				aria-label={`Role for ${member.displayName}`}
				value={member.role}
				disabled={props.busy || isReserved || member.isLastWorkspaceManager}
				onChange={(event): void => {
					const parsed = assignableWorkspaceRoleSchema.safeParse(event.target.value);
					if (!parsed.success || parsed.data === member.role) return;
					props.onChangeMemberRole(member.membershipId, parsed.data);
				}}
			>
				<WorkspaceRoleOptions />
			</Select>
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

function WorkspaceRoleField(props: {
	readonly id: string;
	readonly role: AssignableWorkspaceRole;
	readonly disabled: boolean;
	readonly onRoleChange: (role: AssignableWorkspaceRole) => void;
}): ReactElement {
	return (
		<div className="flex flex-col gap-1.5">
			<label htmlFor={props.id} className="text-xs font-medium text-muted-foreground">
				Workspace role
			</label>
			<Select
				selectSize="sm"
				surface="elevated"
				id={props.id}
				value={props.role}
				disabled={props.disabled}
				onChange={(event): void => {
					const parsed = assignableWorkspaceRoleSchema.safeParse(event.target.value);
					if (parsed.success) props.onRoleChange(parsed.data);
				}}
			>
				<WorkspaceRoleOptions />
			</Select>
		</div>
	);
}

/** A finished lookup that added no one: what the person is told, in neutral words. */
type UnresolvedLookup = Exclude<WorkspaceMemberCandidateLookup, { readonly kind: 'candidate' }>;

const unresolvedLookupWords: Readonly<Record<UnresolvedLookup['kind'], string>> = {
	'not-found': 'No active organization member matched that email.',
	refused: 'You can’t look up members of this organization.',
	unavailable: 'Members could not be looked up right now. Try again.',
};

/**
 * Add member by exact email: the email resolves to one active organization member, who is then
 * added in the chosen role. Nothing is listed, so no other person's address is ever shown.
 */
function LookUpWorkspaceMemberForm(props: {
	readonly fieldIdPrefix: string;
	readonly onLookupCandidate: (email: string) => Promise<WorkspaceMemberCandidateLookup>;
	readonly onAddMember: (input: WorkspaceMemberAddInput) => void;
	readonly disabled: boolean;
}): ReactElement {
	const [email, setEmail] = useState('');
	const [role, setRole] = useState<AssignableWorkspaceRole>('workspace_operator');
	const [lookingUp, setLookingUp] = useState(false);
	const [unresolved, setUnresolved] = useState<UnresolvedLookup | null>(null);
	const formRef = useRef<HTMLFormElement | null>(null);
	const requestedEmail = email.trim();
	const disabled = props.disabled || lookingUp;

	async function lookUpAndAdd(): Promise<void> {
		setLookingUp(true);
		setUnresolved(null);
		let found: WorkspaceMemberCandidateLookup;
		try {
			found = await props.onLookupCandidate(requestedEmail);
		} catch {
			found = { kind: 'unavailable' };
		}
		if (formRef.current?.isConnected !== true) return;
		setLookingUp(false);
		if (found.kind !== 'candidate') {
			setUnresolved(found);
			return;
		}
		setEmail('');
		props.onAddMember({ personId: found.candidate.personId, role });
	}

	return (
		<form
			ref={formRef}
			className="flex flex-col gap-3"
			onSubmit={(event): void => {
				event.preventDefault();
				if (requestedEmail.length === 0 || disabled) return;
				void lookUpAndAdd();
			}}
		>
			<div className="flex flex-col gap-1.5">
				<label
					htmlFor={`${props.fieldIdPrefix}-email`}
					className="text-xs font-medium text-muted-foreground"
				>
					Email
				</label>
				<Input
					id={`${props.fieldIdPrefix}-email`}
					type="email"
					autoComplete="off"
					spellCheck={false}
					value={email}
					disabled={disabled}
					onChange={(event): void => {
						setEmail(event.target.value);
						setUnresolved(null);
					}}
				/>
			</div>
			<WorkspaceRoleField
				id={`${props.fieldIdPrefix}-role`}
				role={role}
				disabled={disabled}
				onRoleChange={setRole}
			/>
			{unresolved === null ? null : (
				<p
					role="status"
					data-sb-member-lookup={unresolved.kind}
					className="text-xs text-muted-foreground"
				>
					{unresolvedLookupWords[unresolved.kind]}
				</p>
			)}
			<div className="flex">
				<Button type="submit" size="sm" disabled={requestedEmail.length === 0 || disabled}>
					{lookingUp || props.disabled ? (
						<Spinner />
					) : (
						<UserPlusIcon className="size-3.5" aria-hidden="true" />
					)}
					<span>Add member</span>
				</Button>
			</div>
		</form>
	);
}

function AddWorkspaceMemberForm(props: {
	readonly addMember: WorkspaceMemberAddProps;
	readonly busy: boolean;
}): ReactElement {
	const fieldIdPrefix = useId();
	const { addMember } = props;
	const adding = addMember.adding === true;

	return (
		<section
			aria-labelledby={`${fieldIdPrefix}-heading`}
			className="flex flex-col gap-3 border-t border-border-subtle pt-4"
		>
			<h3 id={`${fieldIdPrefix}-heading`} className="text-sm font-semibold text-foreground">
				Add organization member
			</h3>
			{addMember.onLookupCandidate === undefined ? (
				<ChooseWorkspaceMemberForm
					fieldIdPrefix={fieldIdPrefix}
					candidates={addMember.candidates}
					onAddMember={addMember.onAddMember}
					adding={adding}
					busy={props.busy}
				/>
			) : (
				<LookUpWorkspaceMemberForm
					fieldIdPrefix={fieldIdPrefix}
					onLookupCandidate={addMember.onLookupCandidate}
					onAddMember={addMember.onAddMember}
					disabled={adding || props.busy}
				/>
			)}
		</section>
	);
}

/** Add member by choosing one of the preloaded candidates. */
function ChooseWorkspaceMemberForm(props: {
	readonly fieldIdPrefix: string;
	readonly candidates: readonly WorkspaceMemberCandidate[];
	readonly onAddMember: (input: WorkspaceMemberAddInput) => void;
	readonly adding: boolean;
	readonly busy: boolean;
}): ReactElement {
	const { fieldIdPrefix, adding } = props;
	const [personId, setPersonId] = useState('');
	const [role, setRole] = useState<AssignableWorkspaceRole>('workspace_operator');
	const hasCandidates = props.candidates.length > 0;
	const personSelected = props.candidates.some((candidate) => candidate.personId === personId);

	return (
		<form
			className="flex flex-col gap-3"
			onSubmit={(event): void => {
				event.preventDefault();
				if (!personSelected || adding || props.busy) return;
				props.onAddMember({ personId, role });
			}}
		>
			<div className="flex flex-col gap-1.5">
				<label
					htmlFor={`${fieldIdPrefix}-person`}
					className="text-xs font-medium text-muted-foreground"
				>
					Person
				</label>
				<Select
					selectSize="sm"
					surface="elevated"
					id={`${fieldIdPrefix}-person`}
					value={personId}
					disabled={!hasCandidates || adding || props.busy}
					onChange={(event): void => {
						setPersonId(event.target.value);
					}}
				>
					<option value="">
						{hasCandidates ? 'Choose a person' : 'Everyone active is already a member'}
					</option>
					{props.candidates.map((candidate) => (
						<option key={candidate.personId} value={candidate.personId}>
							{candidate.email === null
								? candidate.displayName
								: `${candidate.displayName} (${candidate.email})`}
						</option>
					))}
				</Select>
			</div>
			<WorkspaceRoleField
				id={`${fieldIdPrefix}-role`}
				role={role}
				disabled={adding || props.busy}
				onRoleChange={setRole}
			/>
			<div className="flex">
				<Button type="submit" size="sm" disabled={!personSelected || adding || props.busy}>
					{adding ? <Spinner /> : <UserPlusIcon className="size-3.5" aria-hidden="true" />}
					<span>Add member</span>
				</Button>
			</div>
		</form>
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
	const [pendingDemotion, setPendingDemotion] = useState<WorkspaceMemberRow | null>(null);
	if (
		pendingDemotion &&
		(!props.open ||
			!props.canManageMembers ||
			busy ||
			!props.members.some(
				(member) =>
					member.membershipId === pendingDemotion.membershipId &&
					member.role === 'workspace_manager' &&
					!member.isLastWorkspaceManager,
			))
	)
		setPendingDemotion(null);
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
			<SheetContent side="right" size="lg" data-sb-workspace-members={props.workspaceId}>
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

					<Table aria-label="Workspace members" layout="fixed">
						<TableHeader>
							<TableRow>
								<TableHead
									density="compact"
									className={props.canManageMembers ? 'w-4/12' : 'w-3/5'}
								>
									Member
								</TableHead>
								<TableHead
									density="compact"
									className={props.canManageMembers ? 'w-6/12 sm:w-5/12' : 'w-2/5'}
								>
									Role
								</TableHead>
								{props.canManageMembers ? (
									<TableHead density="compact" className="w-2/12 sm:w-3/12">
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
									<TableCell colSpan={columnCount} tone="muted" density="compact">
										{failedEmpty
											? 'Members unavailable. Refresh to try again.'
											: 'No members to show.'}
									</TableCell>
								</TableRow>
							) : (
								props.members.map((member) => (
									<TableRow
										key={member.membershipId}
										data-workspace-member-row={member.membershipId}
									>
										<TableCell density="compact">
											<div className="flex min-w-0 flex-col gap-0.5">
												<span className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
													<span className="truncate" title={member.displayName}>
														{member.displayName}
													</span>
													{member.isSelf ? <Badge variant="neutral">You</Badge> : null}
												</span>
												{member.email !== null ? (
													<span
														className="truncate text-xs text-faint-foreground"
														title={member.email}
													>
														{member.email}
													</span>
												) : null}
											</div>
										</TableCell>
										<TableCell density="compact">
											<MemberRoleControl
												member={member}
												canManageMembers={props.canManageMembers}
												busy={busy}
												onChangeMemberRole={(
													membershipId: string,
													role: AssignableWorkspaceRole,
												): void => {
													if (
														member.role === 'workspace_manager' &&
														role === 'workspace_operator'
													) {
														setPendingDemotion(member);
														return;
													}
													props.onChangeMemberRole(membershipId, role);
												}}
											/>
										</TableCell>
										{props.canManageMembers ? (
											<TableCell density="compact">
												{member.isSelf ? null : (
													<ConfirmedDestructiveButton
														label="Remove"
														armedLabel="Confirm remove"
														variant="destructive-outline"
														size="xs"
														phoneIconOnly
														wrap
														icon={<UserMinusIcon className="size-3.5" aria-hidden="true" />}
														disabled={busy || member.isLastWorkspaceManager}
														dialogTitle={`Remove ${member.displayName} from ${props.workspaceName}?`}
														dialogDescription="Remove this member’s workspace access."
														dialogTarget={{
															label: member.displayName,
															subtitle: props.workspaceName,
															metadata: [
																{ label: 'Role', value: formatWorkspaceRoleLabel(member.role) },
															],
														}}
														dialogConsequences={[
															describeMemberRemovalRepercussions(member.role),
															'Their organization membership is not affected.',
														]}
														dialogReversibility="A Workspace Manager can add them again."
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
								{props.loadingMore === true ? (
									<Spinner />
								) : (
									<ChevronDownIcon className="size-3.5" aria-hidden="true" />
								)}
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
								dialogTarget={{ label: props.workspaceName }}
								dialogConsequences={[
									'Your workspace membership ends.',
									'Your organization membership is not affected.',
								]}
								dialogReversibility="A Workspace Manager can add you again."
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
				{pendingDemotion === null ? null : (
					<DestructiveConfirmDialog
						severity="warning"
						open
						onOpenChange={(open: boolean): void => {
							if (!open) setPendingDemotion(null);
						}}
						title={`Demote ${pendingDemotion.displayName} to Operator?`}
						summary="This removes their permission to manage members in this workspace."
						target={{
							label: pendingDemotion.displayName,
							...(pendingDemotion.email ? { subtitle: pendingDemotion.email } : {}),
							metadata: [
								{ label: 'Workspace', value: props.workspaceName },
								{ label: 'Role change', value: 'Workspace Manager → Workspace Operator' },
							],
						}}
						consequences={[
							'They can no longer add, remove, or change roles for members in this workspace.',
							'They keep Operator access to machines, boards, and approvals in this workspace.',
						]}
						reversibility="A Workspace Manager can promote them back to Manager at any time."
						confirmLabel="Demote to Operator"
						confirmIcon={<ShieldAlertIcon className="size-3.5" aria-hidden="true" />}
						onConfirm={(): void =>
							props.onChangeMemberRole(pendingDemotion.membershipId, 'workspace_operator')
						}
					/>
				)}
			</SheetContent>
		</Sheet>
	);
}
