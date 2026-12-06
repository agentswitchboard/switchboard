import type {
	OrganizationAdminCallOutcome,
	OrganizationAdminLink,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type { PersonLinkCallAnswer } from '#sign-in-core/person-link/person-link-calls';
import type {
	CallerMembershipsOutcome,
	ShouldContinue,
	WorkspaceJoinRequestPort,
	WorkspaceMembershipPort,
	WorkspaceSendOutcome,
} from '#sign-in-core/person-link/workspace-membership-client';
import type {
	CallerWorkspaceMembership,
	WorkspaceJoinRequestOp,
	WorkspaceJoinRequestReply,
	WorkspaceMembershipReply,
	WorkspaceMembershipRequest,
} from '#sign-in-core/person-link/workspace-membership-wire';

/** The caller's own membership of each workspace the page's directory listing carried. */
export type ReadCallerMemberships = () => readonly {
	readonly workspaceId: string;
	readonly callerMembership: CallerWorkspaceMembership;
}[];

/**
 * One send's outcome as the port answers it. A refusal by the link itself, like no answer, leaves
 * the same request safe to resend; a send no longer wanted before any frame went out is cancelled.
 */
function sendOutcomeOf<Name extends 'workspaceMembership' | 'workspaceJoinRequest'>(
	outcome: OrganizationAdminCallOutcome<Name>,
): WorkspaceSendOutcome<PersonLinkCallAnswer<Name>> {
	switch (outcome.kind) {
		case 'answered':
			return { kind: 'answered', reply: outcome.answer };
		case 'not-confirmed':
			return { kind: 'cancelled' };
		case 'link-refused':
		case 'unavailable':
			return { kind: 'unavailable' };
		default:
			return outcome satisfies never;
	}
}

/**
 * Migration 0028's workspace membership and join-request frames over the person's own link
 * (`workspaceMembership` and `workspaceJoinRequest`). Each send goes once: the clients own the
 * step-up and keep a lost reply's operation ID, and renew the link after a confirmed step-up.
 */
export interface PersonLinkWorkspacePorts {
	readonly membershipPort: WorkspaceMembershipPort;
	readonly joinRequestPort: WorkspaceJoinRequestPort;
}

export function createPersonLinkWorkspacePorts(props: {
	readonly link: OrganizationAdminLink;
	/**
	 * The caller memberships the page's `listOrganizationWorkspaces` entries already carry; read
	 * there, never asked of central again. Absent, no membership is shown rather than one invented.
	 */
	readonly readCallerMemberships?: ReadCallerMemberships;
}): PersonLinkWorkspacePorts {
	const { link, readCallerMemberships } = props;
	return {
		membershipPort: {
			send: async (
				request: WorkspaceMembershipRequest,
				shouldContinue?: ShouldContinue,
			): Promise<WorkspaceSendOutcome<WorkspaceMembershipReply>> =>
				sendOutcomeOf(
					await link.sendOnce({ call: 'workspaceMembership', body: request }, shouldContinue),
				),
			renewAfterSecondFactor: (): Promise<void> => link.renewLink(),
			// The directory listing carries each caller membership: no call of its own is sent.
			listCallerMemberships: (): Promise<CallerMembershipsOutcome> =>
				Promise.resolve({ kind: 'listed', entries: readCallerMemberships?.() ?? [] }),
		},
		joinRequestPort: {
			send: async (
				request: WorkspaceJoinRequestOp,
				shouldContinue?: ShouldContinue,
			): Promise<WorkspaceSendOutcome<WorkspaceJoinRequestReply>> =>
				sendOutcomeOf(
					await link.sendOnce({ call: 'workspaceJoinRequest', body: request }, shouldContinue),
				),
			renewAfterSecondFactor: (): Promise<void> => link.renewLink(),
		},
	};
}
