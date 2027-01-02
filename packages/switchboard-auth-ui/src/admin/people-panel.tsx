import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { ConfirmedDestructiveButton } from '@agent-collaboration/switchboard-ui/ui/confirmed-destructive-button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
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
	CheckCircle2Icon,
	ChevronLeftIcon,
	ChevronRightIcon,
	RefreshCwIcon,
	SearchIcon,
	SendIcon,
	UserMinusIcon,
} from 'lucide-react';
import { Fragment, type MouseEvent, type ReactElement, type ReactNode } from 'react';

export interface PersonMemberRow {
	readonly id: string;
	readonly name: string;
	readonly email: string;
	readonly roleLabel: string;
	readonly statusLabel?: string;
	readonly securitySummary?: string;
	readonly removable?: boolean;
}

export interface PersonInvitationRow {
	readonly email: string;
	readonly roleLabel: string;
}

export type MemberRemovalState =
	| { readonly kind: 'idle' }
	| { readonly kind: 'removing'; readonly email: string };

export interface PeoplePaginationProps {
	readonly pageNumber: number;
	readonly canPrevious: boolean;
	readonly canNext: boolean;
	readonly onPrevious: () => void;
	readonly onNext: () => void;
}

export interface PeopleLookupProps {
	readonly email: string;
	readonly invalid: boolean;
	readonly pending: boolean;
	readonly resultMessage: string;
	readonly onEmailChange: (email: string) => void;
	readonly onSubmit: () => void;
}

export interface PeopleInviteProps {
	readonly email: string;
	readonly invalid: boolean;
	readonly sending: boolean;
	readonly status: { readonly tone: 'positive' | 'destructive'; readonly message: string } | null;
	readonly onEmailChange: (email: string) => void;
	readonly onSubmit: () => void;
}

export interface PeoplePanelProps {
	readonly organizationName?: string;
	readonly memberTotal?: number | null;
	readonly members: readonly PersonMemberRow[];
	/** The member a person was brought to from `⌘K`: highlighted and scrolled into view. */
	readonly highlightedMemberId?: string | null;
	readonly membersLoading?: boolean;
	readonly membersErrorMessage?: string | null;
	readonly onRetryMembers?: () => void;
	readonly invitations?: readonly PersonInvitationRow[];
	readonly invitationsUnavailable?: boolean;
	readonly onRetryInvitations?: () => void;
	readonly pagination?: PeoplePaginationProps;
	readonly lookup?: PeopleLookupProps;
	readonly invite?: PeopleInviteProps;
	readonly removal?: MemberRemovalState;
	readonly removeStatus?: {
		readonly tone: 'positive' | 'destructive';
		readonly message: string;
	} | null;
	readonly stepUpSlot?: ReactNode;
	readonly onLookupEmail?: (email: string) => void;
	readonly armDelayMs?: number;
	readonly onConfirmRemoveMember?: (email: string) => void;
}

function PeopleLoadingRows(props: { readonly columns: number }): ReactElement {
	return (
		<>
			{[0, 1, 2].map((row) => (
				<TableRow
					key={row}
					aria-busy="true"
					{...(row === 0 ? { 'aria-label': 'Loading people' } : {})}
				>
					{Array.from({ length: props.columns }, (_, column) => (
						<TableCell key={column}>
							<Skeleton size="sm" />
						</TableCell>
					))}
				</TableRow>
			))}
		</>
	);
}

function stopRowPropagation(event: MouseEvent<HTMLElement>): void {
	event.stopPropagation();
}

function renderSemanticEmail(email: string): ReactNode {
	const segments = email.split(/(?<=[@.])/u);
	return segments.map((segment: string, index: number): ReactElement => (
		<Fragment key={index}>
			{segment}
			{index < segments.length - 1 ? <wbr /> : null}
		</Fragment>
	));
}

function scrollRowIntoView(row: HTMLTableRowElement | null): void {
	row?.scrollIntoView?.({ block: 'center' });
}

export function PeoplePanel(props: PeoplePanelProps): ReactElement {
	const hasExtendedColumns = props.members.some(
		(member) => member.statusLabel !== undefined || member.securitySummary !== undefined,
	);
	const membersError = props.membersLoading ? null : (props.membersErrorMessage ?? null);
	const invitationsError = !props.membersLoading && props.invitationsUnavailable === true;
	const memberColumnCount = hasExtendedColumns ? 4 : 3;

	return (
		<div data-sb-view="people" className="flex flex-col gap-5">
			<div className="flex flex-col gap-0.5">
				<h1 className="sr-only sm:not-sr-only text-xl font-semibold tracking-tight text-foreground">
					People
				</h1>
				{props.organizationName !== undefined ? (
					<p className="text-xs break-words text-muted-foreground">{props.organizationName}</p>
				) : null}
			</div>

			{props.stepUpSlot}

			<Card data-sb-first-content="" padding="flush">
				<div className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground">
					Members
					{props.memberTotal !== undefined && props.memberTotal !== null
						? ` (${props.memberTotal})`
						: ''}
				</div>
				{membersError !== null ? (
					<div className="p-4">
						<Alert variant="destructive" data-sb-people-members-error="">
							<AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							<AlertDescription>{membersError}</AlertDescription>
							{props.onRetryMembers !== undefined ? (
								<Button
									type="button"
									size="xs"
									variant="secondary"
									className="ml-auto shrink-0"
									onClick={props.onRetryMembers}
								>
									<RefreshCwIcon className="size-3.5" aria-hidden="true" />
									Retry
								</Button>
							) : null}
						</Alert>
					</div>
				) : (
					<Table aria-label="Members">
						<TableHeader>
							<TableRow>
								{hasExtendedColumns ? (
									<>
										<TableHead>Person</TableHead>
										<TableHead>Role</TableHead>
										<TableHead>Status</TableHead>
										<TableHead>Security</TableHead>
									</>
								) : (
									<>
										<TableHead density="compact">Name</TableHead>
										<TableHead density="compact">Email</TableHead>
										<TableHead density="compact">Role</TableHead>
									</>
								)}
							</TableRow>
						</TableHeader>
						<TableBody>
							{props.membersLoading === true ? (
								<PeopleLoadingRows columns={memberColumnCount} />
							) : props.members.length === 0 ? (
								<TableRow>
									<TableCell colSpan={memberColumnCount} tone="muted">
										No members on this page.
									</TableCell>
								</TableRow>
							) : (
								props.members.map((member) => {
									const highlighted = member.id === props.highlightedMemberId;
									const highlight = {
										highlighted,
										...(highlighted ? { ref: scrollRowIntoView } : {}),
									};
									const removal = props.removal ?? { kind: 'idle' };
									const removing = removal.kind === 'removing' && removal.email === member.email;
									const removeControl =
										member.removable === true && props.onConfirmRemoveMember !== undefined ? (
											<span onClick={stopRowPropagation}>
												<ConfirmedDestructiveButton
													label={`Remove ${member.email}`}
													armedLabel="Confirm remove"
													pendingLabel="Removing…"
													variant="destructive-outline"
													iconOnly
													wrap
													phoneHitbox
													size="xs"
													icon={<UserMinusIcon className="size-3.5" aria-hidden="true" />}
													{...(props.armDelayMs === undefined
														? {}
														: { armDelayMs: props.armDelayMs })}
													pending={removing}
													disabled={removal.kind === 'removing'}
													dialogTitle={`Remove ${member.name} from ${props.organizationName ?? 'this organization'}?`}
													dialogDescription="This removes their access to this organization and its workspaces."
													dialogTarget={{
														label: member.name,
														subtitle: member.email,
														metadata: [{ label: 'Role', value: member.roleLabel }],
													}}
													dialogConsequences={[
														'They immediately lose access to this organization and every workspace in it.',
														'Active sessions in this organization stop working.',
													]}
													dialogReversibility="An organization owner can invite them again later."
													dialogConfirmLabel="Remove member"
													dialogConfirmIcon={
														<UserMinusIcon className="size-3.5" aria-hidden="true" />
													}
													onConfirm={(): void => props.onConfirmRemoveMember?.(member.email)}
												/>
											</span>
										) : null;
									const emailCell =
										props.onLookupEmail !== undefined ? (
											<button
												type="button"
												aria-label={`Look up ${member.email}`}
												onClick={(event): void => {
													event.stopPropagation();
													props.onLookupEmail?.(member.email);
												}}
												className="cursor-pointer break-normal text-left font-mono text-xs text-primary-text hover:underline"
											>
												{renderSemanticEmail(member.email)}
											</button>
										) : (
											<span className="break-normal font-mono text-xs text-faint-foreground">
												{renderSemanticEmail(member.email)}
											</span>
										);

									if (hasExtendedColumns) {
										return (
											<TableRow
												key={member.id}
												{...highlight}
												onClick={(): void => {
													props.onLookupEmail?.(member.email);
												}}
											>
												<TableCell>
													<div className="font-semibold text-foreground">{member.name}</div>
													<div>{emailCell}</div>
												</TableCell>
												<TableCell>
													<Badge variant="neutral">{member.roleLabel}</Badge>
												</TableCell>
												<TableCell>
													<StatusBadge tone="positive" dot>
														{member.statusLabel ?? 'Active'}
													</StatusBadge>
												</TableCell>
												<TableCell tone="muted">
													<div className="flex items-center justify-between gap-2">
														<span>{member.securitySummary ?? ''}</span>
														{removeControl}
													</div>
												</TableCell>
											</TableRow>
										);
									}

									return (
										<TableRow
											key={member.id}
											{...highlight}
											onClick={(): void => {
												props.onLookupEmail?.(member.email);
											}}
										>
											<TableCell density="compact" weight="medium">
												{member.name}
											</TableCell>
											<TableCell density="compact">{emailCell}</TableCell>
											<TableCell density="compact">
												<div className="flex items-center justify-between gap-2">
													<Badge variant="neutral">{member.roleLabel}</Badge>
													{removeControl}
												</div>
											</TableCell>
										</TableRow>
									);
								})
							)}
						</TableBody>
					</Table>
				)}

				{props.removeStatus !== undefined && props.removeStatus !== null ? (
					<div className="border-t border-border-subtle px-4 py-3">
						<Alert
							id="remove-member-status"
							role={props.removeStatus.tone === 'positive' ? 'status' : 'alert'}
							variant={props.removeStatus.tone}
						>
							{props.removeStatus.tone === 'destructive' ? (
								<AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							) : (
								<CheckCircle2Icon
									className="mt-0.5 size-4 shrink-0 text-positive"
									aria-hidden="true"
								/>
							)}
							<AlertDescription>{props.removeStatus.message}</AlertDescription>
						</Alert>
					</div>
				) : null}

				{props.pagination !== undefined &&
				(props.pagination.canPrevious || props.pagination.canNext) ? (
					<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-4 py-3">
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={!props.pagination.canPrevious}
							onClick={props.pagination.onPrevious}
						>
							<ChevronLeftIcon className="size-3.5" aria-hidden="true" />
							<span>Previous</span>
						</Button>
						<span className="text-xs text-muted-foreground">
							Page {props.pagination.pageNumber}
						</span>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={!props.pagination.canNext}
							onClick={props.pagination.onNext}
						>
							<span>Next</span>
							<ChevronRightIcon className="size-3.5" aria-hidden="true" />
						</Button>
					</div>
				) : null}
			</Card>

			{props.invitations !== undefined || invitationsError ? (
				<Card padding="flush">
					<div className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground">
						Invitations
					</div>
					{invitationsError ? (
						<div className="p-4">
							<Alert variant="warning" data-sb-people-invitations-error="">
								<AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
								<AlertDescription>Invitations unavailable. Refresh to try again.</AlertDescription>
								{props.onRetryInvitations !== undefined ? (
									<Button
										type="button"
										size="xs"
										variant="secondary"
										className="ml-auto shrink-0"
										onClick={props.onRetryInvitations}
									>
										<RefreshCwIcon className="size-3.5" aria-hidden="true" />
										Retry
									</Button>
								) : null}
							</Alert>
						</div>
					) : (
						<Table aria-label="Invitations">
							<TableHeader>
								<TableRow>
									<TableHead density="compact">Email</TableHead>
									<TableHead density="compact">Role</TableHead>
									<TableHead density="compact">Status</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{props.membersLoading === true ? (
									<PeopleLoadingRows columns={3} />
								) : props.invitations === undefined || props.invitations.length === 0 ? (
									<TableRow>
										<TableCell colSpan={3} tone="muted">
											No pending invitations.
										</TableCell>
									</TableRow>
								) : (
									props.invitations.map((invitation) => (
										<TableRow
											key={invitation.email}
											onClick={(): void => {
												props.onLookupEmail?.(invitation.email);
											}}
										>
											<TableCell density="compact">
												{props.onLookupEmail !== undefined ? (
													<button
														type="button"
														aria-label={`Look up ${invitation.email}`}
														onClick={(event): void => {
															event.stopPropagation();
															props.onLookupEmail?.(invitation.email);
														}}
														className="cursor-pointer break-normal text-left font-mono text-xs text-primary-text hover:underline"
													>
														{renderSemanticEmail(invitation.email)}
													</button>
												) : (
													<span className="break-normal font-mono text-xs text-foreground">
														{renderSemanticEmail(invitation.email)}
													</span>
												)}
											</TableCell>
											<TableCell density="compact">
												<Badge variant="neutral">{invitation.roleLabel}</Badge>
											</TableCell>
											<TableCell density="compact">
												<Badge variant="warning">Invited</Badge>
											</TableCell>
										</TableRow>
									))
								)}
							</TableBody>
						</Table>
					)}
				</Card>
			) : null}

			{props.lookup !== undefined || props.invite !== undefined ? (
				<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
					{props.lookup !== undefined ? (
						<Card padding="md">
							<section aria-labelledby="lookup-heading" className="flex flex-col gap-3">
								<h2 id="lookup-heading" className="text-sm font-semibold text-foreground">
									Look up a person
								</h2>
								<form
									noValidate
									className="flex flex-col gap-3"
									onSubmit={(event): void => {
										event.preventDefault();
										props.lookup?.onSubmit();
									}}
								>
									<div className="flex flex-col gap-1.5">
										<label
											htmlFor="membership-email"
											className="text-xs font-medium text-muted-foreground"
										>
											Email
										</label>
										<Input
											id="membership-email"
											type="email"
											value={props.lookup.email}
											autoComplete="off"
											aria-invalid={props.lookup.invalid}
											aria-describedby="membership-email-help"
											onChange={(event): void => {
												props.lookup?.onEmailChange(event.target.value);
											}}
										/>
										<p id="membership-email-help" className="text-xs text-muted-foreground">
											Look up one person's membership in this organization.
										</p>
									</div>
									<div className="flex">
										<Button type="submit" variant="secondary" disabled={props.lookup.pending}>
											{props.lookup.pending ? (
												<Spinner />
											) : (
												<SearchIcon className="size-4" aria-hidden="true" />
											)}
											<span>Look up</span>
										</Button>
									</div>
									<div
										role="status"
										aria-live="polite"
										aria-label="Membership result"
										className="text-xs text-foreground"
									>
										{props.lookup.resultMessage}
									</div>
								</form>
							</section>
						</Card>
					) : null}

					{props.invite !== undefined ? (
						<Card padding="md">
							<section aria-labelledby="invite-heading" className="flex flex-col gap-3">
								<h2 id="invite-heading" className="text-sm font-semibold text-foreground">
									Invite a person
								</h2>
								<form
									id="invite-person"
									noValidate
									className="flex flex-col gap-3"
									onSubmit={(event): void => {
										event.preventDefault();
										props.invite?.onSubmit();
									}}
								>
									<div className="flex flex-col gap-1.5">
										<label
											htmlFor="invite-email"
											className="text-xs font-medium text-muted-foreground"
										>
											Person to invite
										</label>
										<Input
											id="invite-email"
											type="email"
											value={props.invite.email}
											autoComplete="off"
											disabled={props.invite.sending}
											aria-invalid={props.invite.invalid}
											aria-describedby="invite-email-help"
											onChange={(event): void => {
												props.invite?.onEmailChange(event.target.value);
											}}
										/>
										<p id="invite-email-help" className="text-xs text-muted-foreground">
											{props.invite.invalid
												? 'Enter a valid email.'
												: 'They join as a member once they sign in with this email.'}
										</p>
									</div>
									<div className="flex">
										<Button type="submit" disabled={props.invite.sending}>
											{props.invite.sending ? (
												<Spinner />
											) : (
												<SendIcon className="size-4" aria-hidden="true" />
											)}
											<span>{props.invite.sending ? 'Sending…' : 'Send invite'}</span>
										</Button>
									</div>
								</form>
								{props.invite.status !== null ? (
									<p
										id="invite-status"
										role={props.invite.status.tone === 'positive' ? 'status' : 'alert'}
										className={
											props.invite.status.tone === 'positive'
												? 'text-xs text-positive'
												: 'text-xs text-destructive'
										}
									>
										{props.invite.status.message}
									</p>
								) : null}
							</section>
						</Card>
					) : null}
				</div>
			) : null}
		</div>
	);
}
