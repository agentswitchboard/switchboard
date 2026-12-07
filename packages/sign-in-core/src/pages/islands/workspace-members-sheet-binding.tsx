/** @jsxImportSource react */
import {
	WorkspaceMembersSheet,
	type AssignableWorkspaceRole,
	type WorkspaceMemberAddProps,
	type WorkspaceMemberCandidate,
	type WorkspaceMemberCandidateLookup,
	type WorkspaceMembershipRefusal as SheetMembershipRefusal,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import type { ReactElement, ReactNode } from 'react';

import type { WorkspaceJoinRequestsView } from '#sign-in-core/pages/islands/workspace-join-requests-controller';
import {
	isActiveCallerMembership,
	workspaceJoinRequestRowsOf,
	workspaceMemberRowsOf,
	type DescribePerson,
} from '#sign-in-core/pages/islands/workspace-members-view-model';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';
import type {
	CallerWorkspaceMembership,
	MembershipCursor,
	WorkspaceMemberRecord,
} from '#sign-in-core/person-link/workspace-membership-wire';

/** The open sheet's roster as the members controller holds it. */
export interface MembersView {
	readonly workspaceId: string;
	readonly records: readonly WorkspaceMemberRecord[];
	readonly next: MembershipCursor | null;
	readonly loading: boolean;
	readonly loadingMore: boolean;
	/** Why the last members read failed; never shown as an empty roster. */
	readonly loadError: string | null;
}

/** What the person can do in the sheet; each names its target by person ID. */
export interface MembersSheetActions {
	readonly close: () => void;
	readonly loadMore: (after: MembershipCursor) => void;
	readonly addMember: (personId: string, role: AssignableWorkspaceRole) => void;
	readonly changeRole: (personId: string, role: AssignableWorkspaceRole) => void;
	readonly remove: (personId: string) => void;
	readonly leave: () => void;
}

export interface WorkspaceMembersSheetBindingProps {
	readonly view: MembersView;
	/** The open workspace as the directory lists it (its name, and whether it is archived). */
	readonly workspace: OrganizationWorkspace | undefined;
	readonly callerMembership: CallerWorkspaceMembership | undefined;
	readonly viewerPersonId: string | undefined;
	readonly describePerson: DescribePerson | undefined;
	/** Active organization members who could be added, chosen from a list (fixtures and GenUI). */
	readonly addMemberCandidates: readonly WorkspaceMemberCandidate[] | undefined;
	/**
	 * Resolves an exact email to one active organization member (the live page). Used when no
	 * candidates are preloaded; without either, the sheet offers no add form.
	 */
	readonly lookupAddMemberCandidate?:
		| ((email: string) => Promise<WorkspaceMemberCandidateLookup>)
		| undefined;
	readonly busy: boolean;
	readonly refusal: SheetMembershipRefusal | null;
	readonly stepUpSlot: ReactNode;
	readonly actions: MembersSheetActions;
	/** The workspace's join requests when 0028's port is wired; shown to an active manager only. */
	readonly joinRequests: WorkspaceJoinRequestsView | undefined;
}

/**
 * The members controller's state as `WorkspaceMembersSheet` props: rows from wire records, the
 * caller's capabilities from their membership, and actions keyed by person ID. A workspace hidden
 * by `notMember` shows no step-up prompt and no Leave control.
 */
export function WorkspaceMembersSheetBinding(
	props: WorkspaceMembersSheetBindingProps,
): ReactElement {
	const { view, actions, joinRequests } = props;
	const rows = workspaceMemberRowsOf({
		records: view.records,
		complete: view.next === null && !view.loading,
		viewerPersonId: props.viewerPersonId,
		describePerson: props.describePerson,
	});
	const memberPersonIds = new Set(rows.map((row) => row.personId));
	// Not a member: hidden (`notMember`), or only asking to join (`joinPending`).
	const hidden =
		props.callerMembership !== undefined && !isActiveCallerMembership(props.callerMembership);
	const isManager = props.callerMembership === 'activeManager';
	const archived = props.workspace !== undefined && props.workspace.state !== 'active';
	const targetOf = (membershipId: string): string | undefined =>
		view.records.find((record) => record.membershipId === membershipId)?.personId;
	const onAddMember = (input: {
		readonly personId: string;
		readonly role: AssignableWorkspaceRole;
	}): void => {
		actions.addMember(input.personId, input.role);
	};
	const addMember: WorkspaceMemberAddProps | undefined =
		props.addMemberCandidates !== undefined
			? {
					candidates: props.addMemberCandidates.filter(
						(candidate) => !memberPersonIds.has(candidate.personId),
					),
					adding: props.busy,
					onAddMember,
				}
			: props.lookupAddMemberCandidate !== undefined
				? { onLookupCandidate: props.lookupAddMemberCandidate, adding: props.busy, onAddMember }
				: undefined;
	return (
		<WorkspaceMembersSheet
			open
			onOpenChange={(open): void => {
				if (!open) actions.close();
			}}
			workspaceId={view.workspaceId}
			workspaceName={props.workspace?.name ?? view.workspaceId}
			members={rows}
			loading={view.loading}
			loadError={view.loadError}
			hasMore={view.next !== null}
			loadingMore={view.loadingMore}
			onLoadMore={(): void => {
				if (view.next !== null) actions.loadMore(view.next);
			}}
			canManageMembers={isManager}
			viewerIsLastWorkspaceManager={rows.some((row) => row.isSelf && row.isLastWorkspaceManager)}
			busy={props.busy}
			refusal={props.refusal}
			stepUpSlot={hidden ? undefined : props.stepUpSlot}
			{...(addMember === undefined ? {} : { addMember })}
			onChangeMemberRole={(membershipId, role): void => {
				const personId = targetOf(membershipId);
				if (personId !== undefined) actions.changeRole(personId, role);
			}}
			onRemoveMember={(membershipId): void => {
				const personId = targetOf(membershipId);
				if (personId !== undefined) actions.remove(personId);
			}}
			// Only an active member can leave; a hidden (`notMember`) workspace offers no Leave.
			{...(hidden ? {} : { onLeaveWorkspace: actions.leave })}
			// Private to an active Workspace Manager: never handed to the sheet for anyone else.
			{...(joinRequests === undefined || !isManager
				? {}
				: {
						joinRequests: {
							requests: workspaceJoinRequestRowsOf(joinRequests.requests, props.describePerson),
							loading: joinRequests.loading,
							loadError: joinRequests.loadError,
							statusMessage: joinRequests.statusMessage,
							hasMore: joinRequests.hasMore,
							loadingMore: joinRequests.loadingMore,
							onLoadMore: joinRequests.loadMore,
							busyRequestIds: joinRequests.busyRequestIds,
							archived,
							onDecide: joinRequests.decide,
						},
					})}
		/>
	);
}
