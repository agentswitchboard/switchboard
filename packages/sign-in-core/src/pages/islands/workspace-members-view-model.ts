import {
	formatShortId,
	type WorkspaceJoinRequestRow,
	type WorkspaceMemberRow,
	type WorkspaceMembershipRefusal as SheetMembershipRefusal,
	type WorkspaceMembershipStatus,
	type WorkspaceRole,
} from '@agent-collaboration/switchboard-auth-ui/admin';

import type {
	OrganizationWorkspace,
	OrganizationWorkspaceListEntry,
} from '#sign-in-core/person-link/person-link-calls';
import type {
	CallerWorkspaceMembership,
	WireWorkspaceRole,
	WorkspaceJoinRequestRecord,
	WorkspaceMemberRecord,
	WorkspaceMembershipRefusal,
} from '#sign-in-core/person-link/workspace-membership-wire';

/** Pure mappings from 0028 wire records to the switchboard-auth-ui membership views. */

export interface PersonDescription {
	readonly displayName: string;
	readonly email: string | null;
}

export type DescribePerson = (personId: string) => PersonDescription | undefined;

/**
 * A row's membership badge and actions: each active role exactly as central lists it, a pending
 * join request of the caller's, or not joined. Both unjoined kinds keep the Org Owner's self-join.
 */
export function workspaceMembershipStatusOf(props: {
	readonly callerMembership: CallerWorkspaceMembership;
	readonly workspace: Pick<OrganizationWorkspace, 'state'>;
	readonly canJoinAsOwner: boolean;
}): WorkspaceMembershipStatus {
	const archived = props.workspace.state !== 'active';
	switch (props.callerMembership) {
		case 'activeManager':
			return { kind: 'joined', role: 'workspace_manager' };
		case 'activeOperator':
			return { kind: 'joined', role: 'workspace_operator' };
		case 'activeMember':
			return { kind: 'joined', role: 'workspace_member' };
		case 'joinPending':
			return { kind: 'joinPending', canJoinAsOwner: props.canJoinAsOwner, archived };
		case 'notMember':
			return { kind: 'notJoined', canJoinAsOwner: props.canJoinAsOwner, archived };
		default:
			return props.callerMembership satisfies never;
	}
}

/** Whether a caller membership is an active one (any role), as opposed to unjoined or pending. */
export function isActiveCallerMembership(membership: CallerWorkspaceMembership): boolean {
	return (
		membership === 'activeManager' ||
		membership === 'activeOperator' ||
		membership === 'activeMember'
	);
}

/** The caller's own membership of one workspace, as a directory listing names it. */
export interface CallerMembershipEntry {
	readonly workspaceId: string;
	readonly callerMembership: CallerWorkspaceMembership;
}

/** The caller memberships a `ListOrganizationWorkspaces` listing carries, keyed by workspace. */
export function callerMembershipsOfEntries(
	entries: readonly OrganizationWorkspaceListEntry[],
): readonly CallerMembershipEntry[] {
	return entries.map((entry) => ({
		workspaceId: entry.workspace.workspaceId,
		callerMembership: entry.callerMembership,
	}));
}

/**
 * One directory listing's caller memberships, stamped with when its read started on the page's
 * membership order clock (one count shared by directory reads and membership call answers).
 */
export interface DirectoryKeyRange {
	readonly afterExclusive: string | null;
	readonly throughInclusive: string | null;
}

export const fullDirectoryKeyRange: DirectoryKeyRange = {
	afterExclusive: null,
	throughInclusive: null,
};

export function isWorkspaceIdInRange(id: string, range: DirectoryKeyRange): boolean {
	return (
		(range.afterExclusive === null || id > range.afterExclusive) &&
		(range.throughInclusive === null || id <= range.throughInclusive)
	);
}

export interface DirectorySnapshot {
	readonly entries: readonly CallerMembershipEntry[];
	readonly startedAt: number;
	readonly coveredRange?: DirectoryKeyRange;
}

/**
 * The caller memberships after a complete directory listing. Each workspace takes the listing's
 * word, unless a membership call answered for it after the listing's read started (that answer is
 * newer); an answer from before the read started is superseded. A known workspace the listing
 * omits is one central no longer lists for the caller, so it becomes `notMember`: a lost membership
 * is invalidated like a `notMember` answer, and one already hidden stays hidden (R8).
 */
export function withDirectoryMemberships(props: {
	readonly current: ReadonlyMap<string, CallerWorkspaceMembership>;
	readonly snapshot: DirectorySnapshot;
	/** When each workspace's latest membership call answer arrived, on the same order clock. */
	readonly answeredAt: ReadonlyMap<string, number>;
}): ReadonlyMap<string, CallerWorkspaceMembership> {
	const listed = new Map(
		props.snapshot.entries.map((entry) => [entry.workspaceId, entry.callerMembership]),
	);
	const next = new Map(props.current);
	const range = props.snapshot.coveredRange ?? fullDirectoryKeyRange;
	for (const workspaceId of new Set([...props.current.keys(), ...listed.keys()]))
		if (
			(listed.has(workspaceId) || isWorkspaceIdInRange(workspaceId, range)) &&
			(props.answeredAt.get(workspaceId) ?? 0) <= props.snapshot.startedAt
		)
			next.set(workspaceId, listed.get(workspaceId) ?? 'notMember');
	return next;
}

/** Each workspace's membership badge, for the workspaces whose caller membership is known. */
export function membershipStatusByWorkspace(props: {
	readonly workspaces: readonly OrganizationWorkspace[];
	readonly callerMemberships: ReadonlyMap<string, CallerWorkspaceMembership>;
	readonly canJoinAsOwner: boolean;
}): Record<string, WorkspaceMembershipStatus> {
	const statuses: Record<string, WorkspaceMembershipStatus> = {};
	for (const workspace of props.workspaces) {
		const callerMembership = props.callerMemberships.get(workspace.workspaceId);
		if (callerMembership === undefined) continue;
		statuses[workspace.workspaceId] = workspaceMembershipStatusOf({
			callerMembership,
			workspace,
			canJoinAsOwner: props.canJoinAsOwner,
		});
	}
	return statuses;
}

/**
 * Directory privacy (R8): an Org Owner sees every workspace, `Not joined` ones included; anyone
 * else loses a workspace once its membership is `notMember` (listed so, answered so by a
 * membership call, or left), while a `joinPending` one stays, as the caller's own pending request.
 * A workspace whose membership is not known yet stays: central listed it for this caller.
 *
 * Until Central's DEL-04 rollout only an Org Owner holds `workspace:discover`, so central lists a
 * non-owner only their own memberships. Once a non-owner discover holder exists, a listed
 * `notMember` should stay visible to them and only a membership call's `notMember` should hide it.
 */
export function visibleWorkspacesOf(props: {
	readonly workspaces: readonly OrganizationWorkspace[];
	readonly callerMemberships: ReadonlyMap<string, CallerWorkspaceMembership>;
	readonly callerIsOrganizationOwner: boolean;
}): readonly OrganizationWorkspace[] {
	if (props.callerIsOrganizationOwner) return props.workspaces;
	const visible = props.workspaces.filter(
		(workspace) => props.callerMemberships.get(workspace.workspaceId) !== 'notMember',
	);
	// The same list back when nothing is hidden, so callers can compare by identity.
	return visible.length === props.workspaces.length ? props.workspaces : visible;
}

/**
 * The workspaces hidden from this caller (R8), judged by membership alone and not by whichever
 * directory listing is current: for a non-owner, every workspace central answered `notMember` for
 * (or that they left) until a membership is re-established; for an Org Owner, none.
 */
export function hiddenWorkspaceIdsOf(props: {
	readonly callerMemberships: ReadonlyMap<string, CallerWorkspaceMembership>;
	readonly callerIsOrganizationOwner: boolean;
}): ReadonlySet<string> {
	if (props.callerIsOrganizationOwner) return new Set();
	return new Set(
		Array.from(props.callerMemberships)
			.filter(([, callerMembership]) => callerMembership === 'notMember')
			.map(([workspaceId]) => workspaceId),
	);
}

/**
 * Central's role spelling (`workspaceManager`) as the UI spells it (`workspace_manager`). This
 * pair is the only place the two spellings meet.
 */
export function wireRoleToUiRole(role: WireWorkspaceRole): WorkspaceRole {
	switch (role) {
		case 'workspaceManager':
			return 'workspace_manager';
		case 'workspaceOperator':
			return 'workspace_operator';
		case 'workspaceMember':
			return 'workspace_member';
		default:
			return role satisfies never;
	}
}

/** The UI's role spelling as central's wire spells it. */
export function uiRoleToWireRole(role: WorkspaceRole): WireWorkspaceRole {
	switch (role) {
		case 'workspace_manager':
			return 'workspaceManager';
		case 'workspace_operator':
			return 'workspaceOperator';
		case 'workspace_member':
			return 'workspaceMember';
		default:
			return role satisfies never;
	}
}

/** What the caller's own membership became once central answered with their record. */
export function callerMembershipForRole(role: WireWorkspaceRole): CallerWorkspaceMembership {
	switch (role) {
		case 'workspaceManager':
			return 'activeManager';
		case 'workspaceOperator':
			return 'activeOperator';
		case 'workspaceMember':
			return 'activeMember';
		default:
			return role satisfies never;
	}
}

/**
 * Active members as sheet rows. "Last manager" is known only once every page is loaded; while
 * more remain, rows say nothing and central's `lastWorkspaceManager` refusal stays the guard.
 */
export function workspaceMemberRowsOf(props: {
	readonly records: readonly WorkspaceMemberRecord[];
	readonly complete: boolean;
	readonly viewerPersonId: string | undefined;
	readonly describePerson: DescribePerson | undefined;
}): readonly WorkspaceMemberRow[] {
	const active = props.records.filter((record) => record.state === 'active');
	const managers = active.filter((record) => record.role === 'workspaceManager').length;
	return active.map((record) => {
		const description = props.describePerson?.(record.personId);
		return {
			membershipId: record.membershipId,
			personId: record.personId,
			displayName: description?.displayName ?? formatShortId(record.personId),
			email: description?.email ?? null,
			role: wireRoleToUiRole(record.role),
			isSelf: props.viewerPersonId !== undefined && record.personId === props.viewerPersonId,
			isLastWorkspaceManager:
				props.complete && record.role === 'workspaceManager' && managers === 1,
		};
	});
}

/** Join requests as the section's rows, naming each requester where the page knows them. */
export function workspaceJoinRequestRowsOf(
	requests: readonly WorkspaceJoinRequestRecord[],
	describePerson: DescribePerson | undefined,
): readonly WorkspaceJoinRequestRow[] {
	return requests.map((request) => ({
		joinRequestId: request.joinRequestId,
		requesterPersonId: request.requesterPersonId,
		requesterLabel: describePerson?.(request.requesterPersonId)?.displayName ?? null,
		requestedRole: wireRoleToUiRole(request.requestedRole),
		note: request.note,
		state: request.state,
		resolutionReason: request.resolutionReason,
	}));
}

/** Replaces the person's record, or appends it in `membershipId` order. */
export function upsertMemberRecord(
	records: readonly WorkspaceMemberRecord[],
	record: WorkspaceMemberRecord,
): readonly WorkspaceMemberRecord[] {
	const others = records.filter((existing) => existing.personId !== record.personId);
	return [...others, record].toSorted((left, right) =>
		left.membershipId.localeCompare(right.membershipId),
	);
}

/**
 * Appends a later members page, one record per person: a member a committed write already shows
 * (for example a just-added one) is replaced by the page's record, read after that write.
 */
export function appendMemberPage(
	records: readonly WorkspaceMemberRecord[],
	page: readonly WorkspaceMemberRecord[],
): readonly WorkspaceMemberRecord[] {
	const paged = new Set(page.map((record) => record.personId));
	return [...records.filter((record) => !paged.has(record.personId)), ...page].toSorted(
		(left, right) => left.membershipId.localeCompare(right.membershipId),
	);
}

export function withoutMemberRecord(
	records: readonly WorkspaceMemberRecord[],
	personId: string,
): readonly WorkspaceMemberRecord[] {
	return records.filter((record) => record.personId !== personId);
}

/**
 * The refusals the sheet shows as its own banner; the rest are page status messages. `notMember`
 * keeps the sheet's single neutral copy for hidden and missing workspaces alike.
 */
export function sheetRefusalOf(refusal: WorkspaceMembershipRefusal): SheetMembershipRefusal | null {
	switch (refusal.kind) {
		case 'lastWorkspaceManager':
			return 'LastWorkspaceManager';
		case 'secondFactorRequired':
			return 'SecondFactorRequired';
		case 'workspaceArchived':
			return 'WorkspaceArchived';
		case 'targetPersonInactive':
			return 'TargetPersonInactive';
		case 'targetNotMember':
			return 'TargetNotMember';
		case 'notMember':
			return 'NotMember';
		case 'notPermitted':
		case 'workspaceNotFound':
		case 'notWorkspaceManager':
		case 'alreadyMember':
		case 'invalidCursor':
		case 'operationConflict':
			return null;
		default:
			return refusal satisfies never;
	}
}
